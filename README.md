# dsh-coral-pet

A procedural SVG companion that reacts to agent status in DSH Web. It lives in the bottom-right corner, sways and rests with your agents, talks in small bubbles when clicked, and can be dragged around.

- **Pure procedural SVG**: branches are cubic Bezier paths and polyps are circles. Zero image assets, zero build step, sharp at any display resolution.
- **Two halves, standard DSH layout**: a Node/Cordis host plugin (`lib/index.js`) and a browser React plugin (`lib/client.js`).
- **Self-healing state**: correctness comes from recomputing authoritative agent state, not from hoping every edge event arrived.
- **No local file coupling by default**: optional JSON file heartbeats are off unless you explicitly opt in.

## What it looks like and does

| State | Visual and UI behavior |
| --- | --- |
| `working` | Faster sway cycle (2.4s), pulsing polyp dots, three extra floating dots above the branch, badge `Coral · Working`, work-themed speech bubble on transition |
| `idle` | Slow breathing sway (5.6s), polyp pulse, badge `Coral · Idle`, bubble reporting the previous run duration computed from the host's `since` timestamp (when >= 1s), occasional idle bubble every 45s |

Interaction and diagnostics implemented in `lib/client.js`:

- **Click** without moving shows a short click bubble (3s).
- **Press and drag** moves the pet with the mouse, clamped to the viewport; window resize also pulls it back on screen. Position resets on page reload.
- **Connection indicator**: after 3 consecutive failed polls or non-2xx responses, the badge changes to `<label> · Offline`, the coral dims, and the badge tooltip includes the route and last error. Three HTTP failures are distinguished from a genuinely idle agent. Successful polls clear the error state.
- **Default name**: `Coral`, customizable with `label` or `name` when the client receives config.

Illustrative static SVG snippet (the live pet draws richer branches and animations in React):

```html
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 115" width="120">
  <path d="M50 108 C50 92 48 80 47 68 M47 68 C44 56 36 50 28 42 M47 68 C50 56 60 50 68 41"
        fill="none" stroke="#ff7a9c" stroke-width="5" stroke-linecap="round"/>
  <circle cx="28" cy="42" r="3.5" fill="#ffd0dc"/>
  <circle cx="68" cy="41" r="3.5" fill="#ffd0dc"/>
</svg>
```

## Architecture

```
lib/index.js    Host half (Node + Cordis): agent state -> HTTP route + optional file heartbeat
lib/client.js   Browser half (React via host require): SVG pet, polling, bubbles, mouse drag
cordis.patch.yml  Bundle patch inserting plugin id `coral-pet` into the DSH config tree
```

### Host half: why events only reduce latency

`agent/status` is edge-triggered: it fires once when a status changes. If an `idle` event is missed because the plugin mounted late, another consumer interfered, or the host restarted in the gap, an event-only consumer can stay stuck in `working` forever.

`lib/index.js` treats edge events as a latency optimization and recomputes authoritative state from `ctx.get('agents').list()` (any agent with `status === 'running'` means `working`, otherwise `idle`):

1. **Boot and periodic sync** (`heartbeatMs`, default 5000ms) recomputes state and syncs the internal `state` / `since` pair. The interval is `unref()`-ed and cleared by the `ctx.effect` disposer.
2. **Per-request sync**: every `GET` to the state route recomputes from the agents registry before responding, so browser polling itself is a self-healing loop.
3. **`agent/status` listener** updates state immediately on `running` / `idle` events to avoid waiting up to one heartbeat period.

Host `ctx` requirements:

- `ctx.webServer.register({ kind: 'exact', path, handler })` returning a disposer (used inside `ctx.effect`).
- `ctx.on('agent/status', cb)` and `ctx.effect(fn, label)`.
- Optional `ctx.logger.info(...)`.
- `ctx.get('agents').list()` returning an array of agents whose `status` is `'running'` or `'idle'`. If this service is missing, throws, or returns an unexpected shape, the host keeps its last/event-driven `state` and omits `running` from the JSON response instead of failing.

The host runs in Node and cannot touch browser DOM; state crosses to the browser over the `webServer` HTTP route. The plugin does not use DOM attributes as a bridge.

### Browser half: loading and polling

`lib/client.js` is loaded by DSH's web module system through `window.__ModuleLoader__.load({ id: 'dsh-coral-pet', factory })`. The factory receives a synchronous `require` and calls `require('react')` so React comes from the host shell rather than a duplicate bundle. It uses `React.createElement` only and injects one `<style data-coral-pet="1">` tag.

The component registers a `shell.overlay` slot entry with `id: 'coral-pet'`, `order: 1001`, polls `GET /api/coral-pet/state` every **800ms**, and renders the response. With default config the host route is also `/api/coral-pet/state` (package `dsh` metadata points DSH at `cordis.patch.yml` and `./client`). Component cleanup stops polling/chatter intervals, bubble timeouts, and window listeners, and ignores late fetch results after unmount.

## Installation into DSH

Paths and directories below use `<...>` placeholders. React 18 and `@deepseek-ai/cordis` are host-provided peer dependencies; offline tests do not install them.

### Option A: local package with pnpm (bundle patch flow)

1. Place this repository at `<package-dir>`.
2. In your DSH Web profile directory `<profile-dir>` (the directory with the profile `package.json`), install the local package:

   ```sh
   pnpm add 'dsh-coral-pet@file:<absolute-path-to-package-dir>'
   ```

3. Make sure `dsh-coral-pet` is included in the profile's `dsh.profile.bundles` list. The package's `package.json` declares `dsh.bundle.patch: ./cordis.patch.yml` and `dsh.client` (`platform: "web"`, injected client runtime/UI slot packages), so DSH can both insert the host plugin entry (`id: coral-pet`, `name: 'dsh-coral-pet'`) and serve the browser entry as `/plugins/dsh-coral-pet/client.js`.
4. Restart DSH Web so both halves load. Open browser devtools and check for requests to `/api/coral-pet/state` if the pet shows `Offline`.

Note on local `file:` dependencies: pnpm may hard-link them from the store. After editing source locally, reinstall or force-refresh the dependency rather than assuming a plain `pnpm install` relinks changed files.

### Option B: DSH plugin / bundle manager

If your DSH deployment provides a plugin or bundle manager, install and enable the package **`dsh-coral-pet`** there, using `<package-source>` (registry name, archive, or local folder) as required by that manager, then restart the DSH Web profile.

### Uninstall

Remove `dsh-coral-pet` from the profile dependencies and from `dsh.profile.bundles` (or disable it in your plugin manager), then restart DSH Web. Remove any custom `heartbeatFile` only if you no longer need the external JSON file it produced; the plugin never creates one by default.

## Configuration

### Host config (in `cordis.patch.yml` or a profile override)

```yaml
- insert:
    - id: coral-pet
      name: 'dsh-coral-pet'
      config:
        route: '/api/coral-pet/state'
        heartbeatMs: 5000
        # Optional; omitted by default:
        # heartbeatFile: '<absolute-path-to-status-json>'
```

| Key | Default | Meaning |
| --- | --- | --- |
| `route` | `'/api/coral-pet/state'` | Exact HTTP route registered by `webServer`. Non-GET methods get `405`; `GET` gets `{ state, running, since, ts, lastEventAt }` (`since`/`ts`/`lastEventAt` in ms, `lastEventAt` null until an event). |
| `heartbeatMs` | `5000` | Periodic sync and file-heartbeat interval in ms. Values `< 500` or non-finite values fall back to `5000`. |
| `heartbeatFile` | unset (off) | Opt-in path for an external JSON status file. Written atomically via `<file>.tmp` + rename, creating parent directories as needed. Failures are caught silently and never break the route or plugin. |
| `DSH_CORAL_PET_HEARTBEAT_FILE` (env) | unset (off) | Environment alternative for `heartbeatFile`. An explicit `config.heartbeatFile` wins if both are set. |

When file heartbeat is enabled, the JSON schema is:

```json
{ "state": "idle", "ts": 1798761600.123, "since": 1798761595000, "source": "dsh-coral-pet" }
```

`ts` is Unix **seconds** (fractional, useful for staleness checks by external consumers), while `since` is in **milliseconds**. Choose `heartbeatMs` comfortably below your consumer's staleness threshold (for example, a 5s heartbeat for a consumer with a 30s expiry).

**Custom `route` caveat**: `lib/client.js` polls the constant `/api/coral-pet/state`. Keep `route` at its default unless you also update `STATE_ROUTE` in `lib/client.js` to match.

### Browser / appearance config

`lib/client.js` accepts `config` from its `apply(ctx, config)` registration (merged with `ownerProps.config` from the slot):

| Key | Default | Meaning |
| --- | --- | --- |
| `label` (or `name`) | `'Coral'` | Display name in the badge and hover tooltip. `label` takes precedence over `name`. |
| `size` | `132` | SVG width in px; rendered height is `size * 1.15`. |
| `colors` | theme defaults | Object overriding CSS custom properties: `dark`, `main`, `light`, `polyp` (mapped to `--cp-dark`, `--cp-main`, `--cp-light`, `--cp-polyp`). |
| `color` | unset | Shorthand overriding only `--cp-main` (applied after `colors`, so it wins over `colors.main` when both are set). |

Some DSH versions deliver `{}` to the browser half's config due to client config pipeline limits. Even then, you can theme the pet without changing JS because all branch colors use CSS variables on `.cp-root`:

```css
.cp-root {
  --cp-dark: #7a2845;
  --cp-main: #e05a86;
  --cp-light: #ffc2d1;
  --cp-polyp: #ffe3ec;
}
```

## Testing

Requires Node 22+ (developed and verified with Node 24.24.0). All tests run offline with Node's built-in `node:test`; no `npm install` is needed.

```sh
npm test
```

What is covered:

- `test/host.test.mjs`: mock Cordis `ctx` verifying plugin shape, exact route and custom route, 405/200 responses, `working`/`idle` transitions, periodic self-healing after missed events, degradation when `agents` is unavailable/malformed, **zero disk writes by default** (including across heartbeat ticks in a temp cwd), opt-in `heartbeatFile` and env-var JSON output, silent write-failure handling, and timer/route/event cleanup on dispose.
- `test/client.test.mjs`: `vm.Script` compilation plus execution in a mocked `window`/`document` with a minimal React hooks runtime. Checks `<svg>` output, absence of `<image>` assets, working vs idle branch classes/dots, duration bubble, click bubble, drag and viewport clamping, custom label/size/colors, link-loss badge after 3 failures, and unmount cleanup of fake timers/listeners.
- `test/meta.test.mjs`: package/CI layout and repository hygiene (UTF-8 without BOM, LF only, no local absolute drive paths or internal identifiers, no `.py` patches or runtime `status.json` residue).

### Enabling CI

The workflow lives at `ci/test.yml` (Ubuntu latest, Node 22, `npm test`). To enable it on GitHub, copy it into the workflows directory:

```sh
mkdir -p .github/workflows
cp ci/test.yml .github/workflows/test.yml
```

## Known limitations

- **No live DSH Web visual integration run for this staging package**: verification here is offline unit testing and a VM-based React/DOM harness. It has not been mounted and visually inspected inside a specific live DSH Web build or browser in this staging pass.
- **Host service contract required**: depends on DSH's `webServer` service and the `agents` service shape `ctx.get('agents').list()` with `status` values `'running'` / `'idle'`. Service absence degrades gracefully but cannot report fresh authoritative state.
- **Browser config delivery depends on DSH**: if the host client pipeline passes `{}` to browser plugins, `label`/`size`/`colors` props fall back to defaults (CSS custom-property overrides still work).
- **Desktop mouse events**: dragging uses `mousedown`/`mousemove`/`mouseup`; there are no dedicated touch handlers, and position is not persisted across reloads.
- **Overlay placement**: uses a fixed `z-index: 41` in `shell.overlay`; another overlay with a higher stacking order could cover it.

## License and independence

MIT License, Copyright (c) 2027 kimfirefly. See [LICENSE](./LICENSE).

Independent community plugin, not affiliated with, sponsored by, or endorsed by DeepSeek or any other vendor. Product names are used only to describe compatibility.
