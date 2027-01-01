import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CLIENT_URL = new URL('../lib/client.js', import.meta.url);
const SOURCE = readFileSync(CLIENT_URL, 'utf8');
const COMPILED = new vm.Script(SOURCE, { filename: 'lib/client.js' });

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function toHtml(node) {
  if (node === null || node === undefined) return '';
  if (Array.isArray(node)) return node.map(toHtml).join('');
  if (typeof node !== 'object') return escapeHtml(node);
  const attrs = [];
  for (const [key, value] of Object.entries(node.props)) {
    if (key === 'children' || typeof value === 'function' || value === undefined || value === null) continue;
    if (key === 'style' && typeof value === 'object') {
      const css = Object.entries(value).map(([k, v]) => `${k}:${v}`).join(';');
      attrs.push(`style="${escapeHtml(css)}"`);
    } else {
      const name = key === 'className' ? 'class' : key;
      attrs.push(`${name}="${escapeHtml(value)}"`);
    }
  }
  return `<${node.tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${node.children.map(toHtml).join('')}</${node.tag}>`;
}

function findAll(node, predicate, out = []) {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) findAll(child, predicate, out);
  return out;
}

function byClass(cls) {
  return (node) => typeof node.props.className === 'string'
    && node.props.className.split(/\s+/).includes(cls);
}

function createHarness({ fetchImpl, width = 1200, height = 800, config } = {}) {
  const intervals = new Map();
  const timeouts = new Map();
  const listeners = new Map();
  const styles = [];
  let nextTimer = 1;
  let loaded = null;

  const hooks = [];
  let cursor = 0;
  let pendingEffects = [];
  let dirty = true;
  let resolvedTree = null;

  const React = {
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false);
      return { type, props: Object.assign({}, props || {}, { children: flat }) };
    },
    useState(initial) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { value: typeof initial === 'function' ? initial() : initial };
      const hook = hooks[index];
      return [hook.value, (next) => {
        const value = typeof next === 'function' ? next(hook.value) : next;
        if (!Object.is(value, hook.value)) {
          hook.value = value;
          dirty = true;
        }
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = { current: initial };
      return hooks[index];
    },
    useEffect(fn, deps) {
      const index = cursor++;
      const previous = hooks[index];
      const changed = !previous
        || !deps
        || !previous.deps
        || deps.length !== previous.deps.length
        || deps.some((d, i) => !Object.is(d, previous.deps[i]));
      if (changed) {
        const hook = { deps: deps ? [...deps] : undefined, cleanup: previous && previous.cleanup };
        hooks[index] = hook;
        pendingEffects.push({ hook, fn });
      }
    },
  };

  function addListener(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  }
  function removeListener(type, fn) {
    listeners.get(type)?.delete(fn);
  }

  const windowObj = {
    innerWidth: width,
    innerHeight: height,
    __ModuleLoader__: {
      load(descriptor) {
        loaded = descriptor;
      },
    },
    addEventListener: addListener,
    removeEventListener: removeListener,
  };

  const sandbox = {
    window: windowObj,
    document: {
      createElement(tag) {
        return {
          tagName: tag.toUpperCase(),
          attributes: {},
          textContent: '',
          setAttribute(k, v) { this.attributes[k] = String(v); },
        };
      },
      head: {
        appendChild(el) { styles.push(el); },
      },
    },
    fetch: (...args) => fetchImpl(...args),
    setInterval(fn, ms) {
      const id = nextTimer++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) { intervals.delete(id); },
    setTimeout(fn, ms) {
      const id = nextTimer++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) { timeouts.delete(id); },
    Date,
    Math,
    Number,
    String,
    Object,
    Array,
    Promise,
    Error,
  };

  COMPILED.runInNewContext(sandbox, { timeout: 1000 });
  assert.ok(loaded, 'client registered with __ModuleLoader__');

  function resolveNode(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return null;
    if (Array.isArray(node)) return node.map(resolveNode).filter((n) => n !== null);
    if (typeof node !== 'object') return String(node);
    if (typeof node.type === 'function') return resolveNode(node.type(node.props));
    const children = (node.props.children || []).map(resolveNode).filter((n) => n !== null);
    return { tag: node.type, props: node.props, children };
  }

  async function settle() {
    let rootFactory = null;
    if (!settle.rootFactory) throw new Error('mount() must be called before settle()');
    rootFactory = settle.rootFactory;
    for (let round = 0; round < 15; round++) {
      cursor = 0;
      pendingEffects = [];
      dirty = false;
      resolvedTree = resolveNode(rootFactory());
      const batch = pendingEffects.splice(0);
      for (const { hook, fn } of batch) {
        if (typeof hook.cleanup === 'function') hook.cleanup();
        hook.cleanup = fn();
      }
      await new Promise((resolve) => setImmediate(resolve));
      if (!dirty && pendingEffects.length === 0) return resolvedTree;
    }
    throw new Error('component did not settle');
  }

  const exportsObj = loaded.factory((id) => {
    assert.equal(id, 'react');
    return React;
  });

  let slotRegistration = null;
  const ctx = {
    slots: {
      inject(slotName, generatorFactory) {
        assert.equal(slotName, 'shell.overlay');
        const generator = generatorFactory();
        const first = generator.next();
        assert.equal(first.done, false);
        slotRegistration = first.value;
      },
      register(entry, render) {
        return { entry, render };
      },
    },
  };

  return {
    exportsObj,
    loaded,
    styles,
    intervals,
    timeouts,
    listeners,
    window: windowObj,
    async mount() {
      exportsObj.apply(ctx, config || {});
      assert.ok(slotRegistration);
      assert.equal(slotRegistration.entry.name, 'shell.overlay');
      assert.equal(slotRegistration.entry.id, 'coral-pet');
      assert.equal(slotRegistration.entry.order, 1001);
      settle.rootFactory = () => slotRegistration.render({});
      return settle();
    },
    settle,
    tree() { return resolvedTree; },
    html() { return toHtml(resolvedTree); },
    async tickInterval(ms) {
      for (const item of [...intervals.values()]) {
        if (item.ms === ms) item.fn();
      }
      return settle();
    },
    async runTimeouts() {
      for (const [id, item] of [...timeouts.entries()]) {
        timeouts.delete(id);
        item.fn();
      }
      return settle();
    },
    emitWindow(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    unmount() {
      for (const hook of hooks) {
        if (hook && typeof hook.cleanup === 'function') {
          hook.cleanup();
          hook.cleanup = null;
        }
      }
    },
  };
}

test('client syntax, module loader contract, and procedural SVG states', async (t) => {
  let agentState = 'idle';
  const requested = [];
  const h = createHarness({
    fetchImpl: async (url, options) => {
      requested.push([url, options]);
      return {
        ok: true,
        async json() {
          return { state: agentState, since: Date.now() - 4500, ts: Date.now() };
        },
      };
    },
  });
  t.after(() => h.unmount());

  assert.equal(h.loaded.id, 'dsh-coral-pet');
  assert.deepEqual(Array.from(h.exportsObj.inject), ['slots']);
  assert.equal(h.exportsObj.name, 'coral-pet');

  await h.mount();
  let tree = h.tree();
  let svg = findAll(tree, (n) => n.tag === 'svg')[0];
  assert.ok(svg, 'renders an <svg> root');
  assert.equal(svg.props.viewBox, '0 0 100 115');
  assert.match(svg.props.className, /cp-sway-slow/);
  assert.equal(findAll(tree, (n) => n.tag === 'path').length, 14);
  assert.equal(findAll(tree, byClass('cp-polyp')).length, 13);
  assert.equal(findAll(tree, byClass('cp-dot')).length, 0);
  assert.ok(h.html().includes('<svg'));
  assert.equal(h.html().includes('<image'), false);
  assert.equal(findAll(tree, byClass('cp-badge'))[0].children.join(''), 'Coral · Idle');
  assert.equal(requested[0][0], '/api/coral-pet/state');
  assert.equal(h.styles.length, 1);
  assert.equal(h.styles[0].attributes['data-coral-pet'], '1');
  assert.match(h.styles[0].textContent, /--cp-main/);

  agentState = 'working';
  await h.tickInterval(800);
  tree = h.tree();
  svg = findAll(tree, (n) => n.tag === 'svg')[0];
  assert.match(findAll(tree, byClass('cp-root'))[0].props.className, /is-working/);
  assert.match(svg.props.className, /cp-sway-fast/);
  assert.equal(findAll(tree, byClass('cp-dot')).length, 3);
  assert.equal(findAll(tree, byClass('cp-badge'))[0].children.join(''), 'Coral · Working');
  assert.ok(findAll(tree, byClass('cp-bubble')).length === 1);

  agentState = 'idle';
  await h.tickInterval(800);
  tree = h.tree();
  assert.equal(findAll(tree, byClass('cp-dot')).length, 0);
  assert.equal(findAll(tree, byClass('cp-badge'))[0].children.join(''), 'Coral · Idle');
  const bubble = findAll(tree, byClass('cp-bubble'))[0];
  assert.match(bubble.children.join(''), /^Resting after a \d+s run\.$/);

  h.unmount();
  assert.equal(h.intervals.size, 0);
  assert.equal(h.timeouts.size, 0);
  for (const set of h.listeners.values()) assert.equal(set.size, 0);
});

test('click bubble, drag-to-move, and viewport clamping', async (t) => {
  const h = createHarness({
    fetchImpl: async () => ({ ok: true, async json() { return { state: 'idle', since: Date.now() }; } }),
  });
  t.after(() => h.unmount());
  await h.mount();

  const root = () => findAll(h.tree(), byClass('cp-root'))[0];
  const startLeft = parseFloat(root().props.style.left);
  const startTop = parseFloat(root().props.style.top);
  const body = () => findAll(h.tree(), byClass('cp-body'))[0];
  const preventDefault = () => {};

  body().props.onMouseDown({ clientX: 200, clientY: 200, preventDefault });
  h.emitWindow('mousemove', { clientX: 160, clientY: 170 });
  await h.settle();
  h.emitWindow('mouseup');
  await h.settle();
  assert.equal(parseFloat(root().props.style.left), startLeft - 40);
  assert.equal(parseFloat(root().props.style.top), startTop - 30);
  assert.equal(findAll(h.tree(), byClass('cp-bubble')).length, 0);

  body().props.onMouseDown({ clientX: 500, clientY: 500, preventDefault });
  h.emitWindow('mouseup');
  await h.settle();
  assert.equal(findAll(h.tree(), byClass('cp-bubble')).length, 1);

  await h.runTimeouts();
  assert.equal(findAll(h.tree(), byClass('cp-bubble')).length, 0);

  h.window.innerWidth = 240;
  h.emitWindow('resize');
  await h.settle();
  assert.ok(parseFloat(root().props.style.left) <= 240 - 132 - 8);
});

test('custom label, size, colors, and link-loss indicator', async (t) => {
  let shouldFail = false;
  const h = createHarness({
    config: { label: 'Sunny', name: 'Ignored', size: 96, colors: { main: '#123456', dark: '#654321' } },
    fetchImpl: async () => {
      if (shouldFail) throw new Error('network down');
      return { ok: true, async json() { return { state: 'idle', since: Date.now() }; } };
    },
  });
  t.after(() => h.unmount());
  await h.mount();

  let tree = h.tree();
  assert.equal(findAll(tree, (n) => n.tag === 'svg')[0].props.width, 96);
  assert.equal(findAll(tree, byClass('cp-badge'))[0].children.join(''), 'Sunny · Idle');
  assert.match(findAll(tree, byClass('cp-body'))[0].props.title, /^Sunny ·/);
  assert.equal(findAll(tree, byClass('cp-root'))[0].props.style['--cp-main'], '#123456');
  assert.equal(findAll(tree, byClass('cp-root'))[0].props.style['--cp-dark'], '#654321');

  shouldFail = true;
  await h.tickInterval(800);
  await h.tickInterval(800);
  tree = h.tree();
  assert.equal(findAll(tree, byClass('cp-badge'))[0].children.join(''), 'Sunny · Idle');
  await h.tickInterval(800);
  tree = h.tree();
  assert.match(findAll(tree, byClass('cp-root'))[0].props.className, /is-lost/);
  assert.equal(findAll(tree, byClass('cp-badge'))[0].children.join(''), 'Sunny · Offline');
  assert.match(findAll(tree, byClass('cp-badge'))[0].props.title, /network down/);
});

test('client config name fallback works when label is omitted', async (t) => {
  const h = createHarness({
    config: { name: 'Pebble' },
    fetchImpl: async () => ({ ok: false, status: 503, async json() { return {}; } }),
  });
  t.after(() => h.unmount());
  await h.mount();
  assert.equal(findAll(h.tree(), byClass('cp-badge'))[0].children.join(''), 'Pebble · Idle');
});
