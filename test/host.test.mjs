import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as plugin from '../lib/index.js';

const ROUTE = '/api/coral-pet/state';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-coral-pet-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(code, headers = {}) {
      this.status = code;
      this.headers = headers;
    },
    end(body = '') {
      this.body = body;
    },
  };
}

async function callRoute(route, method = 'GET') {
  const res = makeRes();
  await route.handler({ method, url: route.path }, res);
  return res;
}

function makeCtx(agentsRef) {
  const state = {
    events: new Map(),
    effects: [],
    routes: [],
    logs: [],
    listenerCleanups: [],
    disposed: false,
  };
  const ctx = {
    logger: {
      info(message) {
        state.logs.push(String(message));
      },
    },
    get(service) {
      return service === 'agents' ? agentsRef.value : undefined;
    },
    on(event, handler) {
      if (!state.events.has(event)) state.events.set(event, []);
      state.events.get(event).push(handler);
      const cleanup = () => {
        const list = state.events.get(event) || [];
        const idx = list.indexOf(handler);
        if (idx >= 0) list.splice(idx, 1);
      };
      state.listenerCleanups.push(cleanup);
      return cleanup;
    },
    effect(fn, label) {
      const cleanup = fn();
      const entry = {
        label,
        disposed: false,
        dispose() {
          if (entry.disposed) return;
          entry.disposed = true;
          if (typeof cleanup === 'function') cleanup();
        },
      };
      state.effects.push(entry);
      return () => entry.dispose();
    },
    webServer: {
      register(options) {
        state.routes.push(options);
        return () => {
          options.__disposed = true;
        };
      },
    },
  };
  state.emit = (event, payload) => {
    for (const handler of [...(state.events.get(event) || [])]) handler(payload);
  };
  state.dispose = () => {
    if (state.disposed) return;
    state.disposed = true;
    for (const effect of state.effects) effect.dispose();
    for (const cleanup of state.listenerCleanups) cleanup();
  };
  return { ctx, state };
}

test('plugin shape, exact route registration, and HTTP contract', async (t) => {
  const agentsRef = { value: { list: () => [] } };
  const { ctx, state } = makeCtx(agentsRef);
  t.after(() => state.dispose());

  assert.equal(plugin.name, 'coral-pet');
  assert.deepEqual(plugin.inject, ['webServer']);
  assert.equal(typeof plugin.apply, 'function');
  assert.equal(plugin.DEFAULT_ROUTE, ROUTE);

  plugin.apply(ctx);
  assert.equal(state.effects.length, 2);
  assert.equal(state.routes.length, 1);
  const route = state.routes[0];
  assert.equal(route.kind, 'exact');
  assert.equal(route.path, ROUTE);

  const post = await callRoute(route, 'POST');
  assert.equal(post.status, 405);
  assert.equal(post.body, 'method not allowed');

  const get = await callRoute(route);
  assert.equal(get.status, 200);
  assert.match(get.headers['content-type'], /application\/json/);
  const body = JSON.parse(get.body);
  assert.equal(body.state, 'idle');
  assert.equal(body.running, false);
  assert.equal(typeof body.since, 'number');
  assert.ok(Math.abs(body.since - Date.now()) < 5000);
  assert.equal(typeof body.ts, 'number');
  assert.equal(body.lastEventAt, null);

  const custom = makeCtx(agentsRef);
  t.after(() => custom.state.dispose());
  plugin.apply(custom.ctx, { route: '/api/custom-coral' });
  assert.equal(custom.state.routes[0].path, '/api/custom-coral');
});

test('authoritative state, missed-event self-healing, and event latency fallback', async (t) => {
  const agentsRef = { value: { list: () => [{ status: 'idle' }] } };
  const { ctx, state } = makeCtx(agentsRef);
  t.after(() => state.dispose());
  plugin.apply(ctx, { heartbeatMs: 500 });
  const route = state.routes[0];

  agentsRef.value = { list: () => [{ status: 'idle' }, { status: 'running' }] };
  const working = JSON.parse((await callRoute(route)).body);
  assert.equal(working.state, 'working');
  assert.equal(working.running, true);

  agentsRef.value = { list: () => [{ status: 'idle' }, { status: 'idle' }] };
  const idle = JSON.parse((await callRoute(route)).body);
  assert.equal(idle.state, 'idle');
  assert.equal(idle.running, false);

  // No route calls and no events: the periodic sync alone updates internal state.
  agentsRef.value = { list: () => [{ status: 'running' }] };
  await sleep(650);
  agentsRef.value = undefined;
  const afterPoll = JSON.parse((await callRoute(route)).body);
  assert.equal(afterPoll.state, 'working');
  assert.equal('running' in afterPoll, false);

  // With agents service unavailable, edge events still update the fallback state.
  state.emit('agent/status', { status: 'idle' });
  assert.equal(JSON.parse((await callRoute(route)).body).state, 'idle');
  state.emit('agent/status', { status: 'running' });
  const fromEvent = JSON.parse((await callRoute(route)).body);
  assert.equal(fromEvent.state, 'working');
  assert.equal(typeof fromEvent.lastEventAt, 'number');
  assert.ok(fromEvent.lastEventAt > 0);

  state.emit('agent/status', undefined);
  state.emit('agent/status', { status: 'unknown' });
  assert.equal(JSON.parse((await callRoute(route)).body).state, 'working');

  for (const broken of [{ list: 'not-a-function' }, { list() { throw new Error('boom'); } }]) {
    agentsRef.value = broken;
    const res = await callRoute(route);
    assert.equal(res.status, 200);
    assert.equal('running' in JSON.parse(res.body), false);
  }
});

test('writes no file by default, even across heartbeat ticks and cwd checks', async (t) => {
  const workDir = makeTempDir(t);
  const originalCwd = process.cwd();
  const agentsRef = { value: { list: () => [{ status: 'running' }] } };
  const { ctx, state } = makeCtx(agentsRef);
  process.chdir(workDir);
  try {
    plugin.apply(ctx, { heartbeatMs: 500 });
    state.emit('agent/status', { status: 'running' });
    await callRoute(state.routes[0]);
    await sleep(650);
    assert.deepEqual(readdirSync(workDir), []);
  } finally {
    state.dispose();
    process.chdir(originalCwd);
  }
});

test('explicit heartbeatFile writes atomic valid JSON and survives write failures', async (t) => {
  const dir = makeTempDir(t);
  const file = join(dir, 'nested', 'heartbeat.json');
  const agentsRef = { value: { list: () => [] } };
  const { ctx, state } = makeCtx(agentsRef);
  t.after(() => state.dispose());

  plugin.apply(ctx, { heartbeatFile: file, heartbeatMs: 500 });
  assert.equal(existsSync(file), true);
  assert.equal(existsSync(`${file}.tmp`), false);
  const initial = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(initial).sort(), ['since', 'source', 'state', 'ts']);
  assert.equal(initial.state, 'idle');
  assert.equal(initial.source, 'dsh-coral-pet');
  assert.ok(initial.ts > 1e9 && initial.ts < 1e11);
  assert.ok(Math.abs(initial.ts * 1000 - Date.now()) < 5000);

  agentsRef.value = { list: () => [{ status: 'running' }] };
  await callRoute(state.routes[0]);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).state, 'working');

  // A regular file used as a parent directory forces mkdir to fail.
  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'x', 'utf8');
  const failing = makeCtx(agentsRef);
  t.after(() => failing.state.dispose());
  assert.doesNotThrow(() => plugin.apply(failing.ctx, { heartbeatFile: join(blocker, 'status.json') }));
  const res = await callRoute(failing.state.routes[0]);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).state, 'working');
});

test('heartbeat environment variable works and explicit config takes precedence', (t) => {
  const dir = makeTempDir(t);
  const envFile = join(dir, 'env.json');
  const configFile = join(dir, 'config.json');
  const envKey = 'DSH_CORAL_PET_HEARTBEAT_FILE';
  const previous = process.env[envKey];
  t.after(() => {
    if (previous === undefined) delete process.env[envKey];
    else process.env[envKey] = previous;
  });
  process.env[envKey] = envFile;

  const envOnly = makeCtx({ value: { list: () => [] } });
  t.after(() => envOnly.state.dispose());
  plugin.apply(envOnly.ctx, {});
  assert.equal(JSON.parse(readFileSync(envFile, 'utf8')).source, 'dsh-coral-pet');

  const both = makeCtx({ value: { list: () => [] } });
  t.after(() => both.state.dispose());
  plugin.apply(both.ctx, { heartbeatFile: configFile });
  assert.equal(existsSync(configFile), true);
});

test('dispose clears timers, route registration, and event handlers', async (t) => {
  const dir = makeTempDir(t);
  const file = join(dir, 'heartbeat.json');
  const agentsRef = { value: { list: () => [] } };
  const { ctx, state } = makeCtx(agentsRef);

  plugin.apply(ctx, { heartbeatFile: file, heartbeatMs: 500 });
  agentsRef.value = { list: () => [{ status: 'running' }] };
  await callRoute(state.routes[0]);
  const beforeDispose = readFileSync(file, 'utf8');
  const route = state.routes[0];

  state.dispose();
  assert.equal(route.__disposed, true);
  assert.equal(state.events.get('agent/status').length, 0);
  state.emit('agent/status', { status: 'idle' });
  agentsRef.value = { list: () => [{ status: 'idle' }] };
  await sleep(650);
  assert.equal(readFileSync(file, 'utf8'), beforeDispose);
});
