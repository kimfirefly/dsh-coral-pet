/**
 * dsh-coral-pet host half (Node.js / Cordis plugin).
 *
 * The host computes authoritative agent state from ctx.get('agents').list() and
 * exposes it over a webServer route. agent/status events only reduce latency;
 * the periodic sync and per-request sync recover from missed events, late mount,
 * or host restarts.
 *
 * Optional file heartbeat is disabled unless heartbeatFile is configured (or
 * DSH_CORAL_PET_HEARTBEAT_FILE is set).
 */

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const name = 'coral-pet';

export const inject = ['webServer'];

export const DEFAULT_ROUTE = '/api/coral-pet/state';
const DEFAULT_HEARTBEAT_MS = 5000;
const HEARTBEAT_ENV = 'DSH_CORAL_PET_HEARTBEAT_FILE';

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

export function anyAgentRunning(ctx) {
  try {
    const agents = ctx.get('agents');
    if (agents === undefined || agents === null || typeof agents.list !== 'function') return undefined;
    const list = agents.list();
    if (!Array.isArray(list)) return undefined;
    return list.some((agent) => agent !== null && agent !== undefined && agent.status === 'running');
  } catch {
    return undefined;
  }
}

export function apply(ctx, config) {
  const cfg = config && typeof config === 'object' ? config : {};
  const route = nonEmptyString(cfg.route) || DEFAULT_ROUTE;
  const heartbeatFile = nonEmptyString(cfg.heartbeatFile)
    || nonEmptyString(process.env[HEARTBEAT_ENV])
    || null;
  const heartbeatMs = Number.isFinite(cfg.heartbeatMs) && cfg.heartbeatMs >= 500
    ? cfg.heartbeatMs
    : DEFAULT_HEARTBEAT_MS;

  let state = 'idle';
  let since = Date.now();
  let lastEventAt = 0;

  function log(message) {
    try {
      ctx.logger?.info?.(`[coral-pet] ${message}`);
    } catch {
      // Logging must never break status reporting.
    }
  }

  function writeStatus() {
    if (!heartbeatFile) return;
    const payload = {
      state,
      ts: Date.now() / 1000,
      since,
      source: 'dsh-coral-pet',
    };
    try {
      mkdirSync(dirname(heartbeatFile), { recursive: true });
      const tmp = `${heartbeatFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      renameSync(tmp, heartbeatFile);
    } catch {
      // Optional heartbeat consumers must not affect the HTTP plugin.
    }
  }

  function setState(next, why) {
    if (next === state) return;
    state = next;
    since = Date.now();
    log(`${next} (${why})`);
    writeStatus();
  }

  function sync(why) {
    const running = anyAgentRunning(ctx);
    if (running === undefined) return undefined;
    setState(running ? 'working' : 'idle', why);
    return running;
  }

  ctx.on('agent/status', (payload) => {
    if (!payload) return;
    lastEventAt = Date.now();
    if (payload.status === 'running') setState('working', 'event:running');
    else if (payload.status === 'idle') setState('idle', 'event:idle');
  });

  ctx.effect(() => {
    sync('boot');
    writeStatus();
    const timer = setInterval(() => {
      sync('poll');
      writeStatus();
    }, heartbeatMs);
    if (typeof timer.unref === 'function') timer.unref();
    return () => clearInterval(timer);
  }, 'coral-pet: state sync and optional file heartbeat');

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: route,
    handler: async (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('method not allowed');
        return;
      }
      const running = sync('route');
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        state,
        running,
        since,
        ts: Date.now(),
        lastEventAt: lastEventAt || null,
      }));
    },
  }), `coral-pet: ${route} route`);

  log(`mounted (route=${route}, heartbeatMs=${heartbeatMs}, fileHeartbeat=${heartbeatFile ? 'enabled' : 'off'})`);
}
