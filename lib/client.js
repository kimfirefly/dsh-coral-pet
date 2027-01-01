/**
 * dsh-coral-pet browser half.
 *
 * A procedural SVG companion that reacts to agent status. Branches are cubic
 * Bezier paths, polyps are circles, and motion uses CSS transforms, so there are
 * no image assets, no bundling step, and crisp rendering at any resolution.
 *
 * DSH web module contract:
 * - register via window.__ModuleLoader__.load({ id, factory })
 * - obtain React from the synchronous require passed to factory (never bundle it)
 * - use React.createElement only and inject CSS as an inline <style> string
 *
 * State comes from polling GET /api/coral-pet/state every 800ms. The host route
 * recomputes authoritative agent state on every request, so polling self-heals
 * after missed events, late mounts, or host restarts.
 */
window.__ModuleLoader__.load({
  id: 'dsh-coral-pet',

  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;

    const NAME = 'coral-pet';
    const STATE_ROUTE = '/api/coral-pet/state';
    const STATE_POLL_MS = 800;
    const inject = ['slots'];

    const IDLE_LINES = [
      'Here if you need me.',
      'Small steps add up.',
      'Ready when you are.',
      'Take a breath.',
      'Quiet branch, calm mind.',
      'Back to a gentle sway.',
    ];
    const WORK_LINES = ['Growing through it.', 'Busy branches.', 'Working away.', 'On it.'];
    const CLICK_LINES = [
      'Hi there.',
      'A little nudge goes a long way.',
      'Still standing, still branching.',
      'Thanks for the pat.',
      'Shall we make something?',
    ];

    function pick(list) { return list[Math.floor(Math.random() * list.length)]; }

    const BRANCHES = [
      ['M50 108 C50 92 48 80 47 68', 7.5],
      ['M47 68 C44 56 36 50 28 42', 5.2],
      ['M47 68 C50 56 60 50 68 41', 5.2],
      ['M47 68 C47 58 46 52 45 44', 3.4],
      ['M28 42 C24 34 20 30 16 24', 3.6],
      ['M28 42 C31 33 33 29 35 22', 3.4],
      ['M68 41 C72 33 76 29 80 23', 3.6],
      ['M68 41 C65 32 63 28 61 21', 3.4],
      ['M48 84 C43 80 38 78 32 75', 3.2],
      ['M48 92 C54 88 59 86 65 83', 3.0],
      ['M32 75 C28 70 26 67 23 63', 2.6],
      ['M65 83 C70 79 73 76 76 72', 2.6],
      ['M35 22 C36 18 37 16 38 13', 2.4],
      ['M61 21 C60 17 59 15 58 12', 2.4],
    ];
    const POLYPS = [
      [16, 24, 3.4], [38, 13, 3.0], [35, 22, 2.6],
      [80, 23, 3.4], [58, 12, 3.0], [61, 21, 2.6],
      [23, 63, 2.8], [76, 72, 2.8], [32, 75, 2.6], [65, 83, 2.6],
      [45, 44, 2.6], [47, 68, 2.8], [50, 108, 4.6],
    ];

    function Coral(props) {
      const state = props.state;
      const S = props.size;
      const sway = state === 'working' ? 'cp-sway-fast' : 'cp-sway-slow';
      return h('svg', {
        className: 'cp-coral ' + sway,
        width: S, height: S * 1.15, viewBox: '0 0 100 115',
        xmlns: 'http://www.w3.org/2000/svg',
      },
        h('defs', null,
          h('linearGradient', { id: 'cp-g', x1: '0', y1: '1', x2: '0', y2: '0' },
            h('stop', { offset: '0%', stopColor: 'var(--cp-dark)' }),
            h('stop', { offset: '55%', stopColor: 'var(--cp-main)' }),
            h('stop', { offset: '100%', stopColor: 'var(--cp-light)' })),
          h('radialGradient', { id: 'cp-p', cx: '50%', cy: '50%', r: '50%' },
            h('stop', { offset: '0%', stopColor: '#fff4f7' }),
            h('stop', { offset: '100%', stopColor: 'var(--cp-polyp)' }))),
        h('ellipse', { cx: 50, cy: 111, rx: 24, ry: 5, fill: '#00000016' }),
        h('ellipse', { cx: 50, cy: 108.5, rx: 14, ry: 3.6, fill: '#c98b9a55' }),
        ...BRANCHES.map(([d, w], i) => h('path', {
          key: 'b' + i, d: d, fill: 'none', stroke: 'url(#cp-g)',
          strokeWidth: w, strokeLinecap: 'round',
        })),
        ...POLYPS.map(([x, y, r], i) => h('circle', {
          key: 'p' + i, cx: x, cy: y, r: r, fill: 'url(#cp-p)',
          className: 'cp-polyp', style: { animationDelay: (i * 0.17).toFixed(2) + 's' },
        })),
        state === 'working'
          ? h('g', null,
              [0, 1, 2].map(i => h('circle', {
                key: 'd' + i, cx: 78 + i * 8, cy: 6, r: 2.2, fill: 'var(--cp-main)',
                className: 'cp-dot', style: { animationDelay: (i * 0.2).toFixed(2) + 's' },
              })))
          : null,
      );
    }

    function CoralPet(props) {
      const cfg = props.config || {};
      const size = Number.isFinite(cfg.size) && cfg.size > 0 ? cfg.size : 132;
      const label = (typeof cfg.label === 'string' && cfg.label.trim())
        || (typeof cfg.name === 'string' && cfg.name.trim())
        || 'Coral';

      const [state, setState] = useState('idle');
      const [link, setLink] = useState('init');
      const [bubble, setBubble] = useState(null);
      const [pos, setPos] = useState(() => ({
        x: window.innerWidth - size - 36,
        y: window.innerHeight - size * 1.15 - 44,
      }));
      const drag = useRef(null);
      const bubbleTimer = useRef(null);
      const workingSince = useRef(0);
      const lastErr = useRef('');

      function say(text, ms) {
        setBubble(text);
        if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
        bubbleTimer.current = setTimeout(() => {
          bubbleTimer.current = null;
          setBubble(null);
        }, ms || 3200);
      }

      useEffect(() => () => {
        if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
        bubbleTimer.current = null;
      }, []);

      useEffect(() => {
        let alive = true;
        let fails = 0;
        const read = async () => {
          try {
            const r = await fetch(STATE_ROUTE, { headers: { accept: 'application/json' } });
            if (!alive) return;
            if (!r.ok) {
              fails++;
              lastErr.current = 'HTTP ' + r.status;
              if (fails >= 3) setLink('lost');
              return;
            }
            const j = await r.json();
            if (!alive || !j) return;
            fails = 0;
            setLink('ok');
            const next = j.state === 'working' ? 'working' : 'idle';
            if (next === 'working') workingSince.current = Number(j.since) || Date.now();
            setState(next);
          } catch (e) {
            fails++;
            lastErr.current = String((e && e.message) || e);
            if (fails >= 3) setLink('lost');
          }
        };
        read();
        const t = setInterval(read, STATE_POLL_MS);
        return () => { alive = false; clearInterval(t); };
      }, []);

      const prev = useRef(state);
      useEffect(() => {
        if (prev.current !== state) {
          if (state === 'working') {
            say(pick(WORK_LINES), 2400);
          } else {
            const w = workingSince.current;
            const sec = w > 0 ? Math.round((Date.now() - w) / 1000) : 0;
            say(sec >= 1 ? `Resting after a ${sec}s run.` : pick(IDLE_LINES), 2600);
            workingSince.current = 0;
          }
          prev.current = state;
        }
      }, [state]);

      useEffect(() => {
        if (state !== 'idle') return;
        const t = setInterval(() => {
          if (bubbleTimer.current === null) say(pick(IDLE_LINES), 2600);
        }, 45000);
        return () => clearInterval(t);
      }, [state]);

      useEffect(() => {
        const onResize = () => setPos(p => ({
          x: Math.min(p.x, window.innerWidth - size - 8),
          y: Math.min(p.y, window.innerHeight - size * 1.15 - 40),
        }));
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
      }, [size]);

      function onDown(e) {
        e.preventDefault();
        drag.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, moved: false };
      }
      useEffect(() => {
        function onMove(e) {
          if (!drag.current) return;
          drag.current.moved = true;
          setPos({
            x: Math.max(4, Math.min(window.innerWidth - size - 4, e.clientX - drag.current.dx)),
            y: Math.max(4, Math.min(window.innerHeight - size * 1.15 - 4, e.clientY - drag.current.dy)),
          });
        }
        function onUp() {
          if (drag.current && !drag.current.moved) {
            say(state === 'working' ? pick(WORK_LINES) : pick(CLICK_LINES), 3000);
          }
          drag.current = null;
        }
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return () => {
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
        };
      }, [state, size]);

      const style = {
        left: pos.x + 'px',
        top: pos.y + 'px',
        width: size + 'px',
      };
      const colors = cfg.colors && typeof cfg.colors === 'object' ? cfg.colors : {};
      const colorKeys = { dark: '--cp-dark', main: '--cp-main', light: '--cp-light', polyp: '--cp-polyp' };
      for (const [key, cssVar] of Object.entries(colorKeys)) {
        if (typeof colors[key] === 'string' && colors[key].trim()) style[cssVar] = colors[key];
      }
      if (typeof cfg.color === 'string' && cfg.color.trim()) style['--cp-main'] = cfg.color;

      const statusText = link === 'lost' ? 'Offline' : (state === 'working' ? 'Working' : 'Idle');
      return h('div', {
        className: 'cp-root' + (state === 'working' ? ' is-working' : '') + (link === 'lost' ? ' is-lost' : ''),
        style,
      },
        bubble ? h('div', { className: 'cp-bubble' }, bubble) : null,
        h('div', { className: 'cp-body', onMouseDown: onDown, title: `${label} · Click to chat, drag to move` },
          h(Coral, { state: state, size: size })),
        h('div', {
          className: 'cp-badge',
          title: link === 'lost'
            ? (`Cannot reach ${STATE_ROUTE} (${lastErr.current}). Check that the host plugin is loaded and DSH has restarted.`)
            : (`Status from ${STATE_ROUTE}`),
        }, `${label} · ${statusText}`),
      );
    }

    const CSS = `
.cp-root{--cp-dark:#b4364f;--cp-main:#ff7a9c;--cp-light:#ffc2d1;--cp-polyp:#ffd0dc;position:fixed;z-index:41;user-select:none;pointer-events:none;font:12px/1.5 system-ui,"Segoe UI",sans-serif}
.cp-body{pointer-events:auto;cursor:grab;filter:drop-shadow(0 6px 10px rgba(180,54,79,.22))}
.cp-body:active{cursor:grabbing}
.cp-coral{transform-origin:50% 100%;animation:cp-breathe 4.6s ease-in-out infinite}
.cp-sway-fast{animation:cp-breathe 2.4s ease-in-out infinite}
.cp-sway-slow{animation:cp-breathe 5.6s ease-in-out infinite}
@keyframes cp-breathe{0%,100%{transform:scale(1,1) rotate(0deg)}50%{transform:scale(1.035,.975) rotate(1.2deg)}}
.cp-polyp{animation:cp-pulse 2.6s ease-in-out infinite;transform-origin:center;transform-box:fill-box}
@keyframes cp-pulse{0%,100%{opacity:.85;transform:scale(1)}50%{opacity:1;transform:scale(1.35)}}
.cp-dot{animation:cp-dot 1.1s ease-in-out infinite}
@keyframes cp-dot{0%,100%{opacity:.25;transform:translateY(0)}50%{opacity:1;transform:translateY(-3px)}}
.cp-bubble{position:absolute;bottom:100%;left:50%;transform:translateX(-50%);margin-bottom:6px;
  background:rgba(255,255,255,.97);color:#5a2733;border:1px solid rgba(255,122,156,.5);
  border-radius:10px;padding:6px 10px;white-space:nowrap;max-width:260px;overflow:hidden;
  text-overflow:ellipsis;box-shadow:0 4px 14px rgba(180,54,79,.18);pointer-events:none}
.cp-bubble:after{content:'';position:absolute;top:100%;left:50%;transform:translateX(-50%);
  border:5px solid transparent;border-top-color:rgba(255,255,255,.97)}
.cp-badge{position:absolute;top:100%;left:50%;transform:translateX(-50%);margin-top:2px;
  font-size:10px;color:#b4364f;opacity:.75;pointer-events:none;white-space:nowrap}
.cp-root.is-lost .cp-badge{color:#8a6a2f;opacity:.95;font-weight:600}
.cp-root.is-lost .cp-coral{opacity:.5;animation:none}
.cp-root.is-lost .cp-polyp{animation:none;opacity:.4}
`;

    let styleInjected = false;
    function ensureCss() {
      if (styleInjected) return;
      styleInjected = true;
      const el = document.createElement('style');
      el.setAttribute('data-coral-pet', '1');
      el.textContent = CSS;
      document.head.appendChild(el);
    }

    function apply(ctx, config) {
      ensureCss();
      ctx.slots.inject('shell.overlay', function* () {
        yield ctx.slots.register({
          name: 'shell.overlay',
          id: 'coral-pet',
          order: 1001,
        }, (ownerProps) => h(CoralPet, Object.assign({}, ownerProps, {
          config: Object.assign({}, config || {}, (ownerProps && ownerProps.config) || {}),
        })));
      });
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.name = NAME;
    return module.exports;
  },
});
