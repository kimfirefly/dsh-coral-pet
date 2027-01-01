# dsh-coral-pet

住在 DSH Web 右下角的通用程序化 SVG 小桌宠（默认名 `Coral`）。它会随宿主 agent 状态切换摆动节奏与气泡，支持点击互动和按住拖动。零图片素材、零构建步骤，任意分辨率下都清晰。

- **纯程序化绘制**：分枝是三次贝塞尔路径，末端小触手是圆点，动作由 CSS transform 动画驱动。
- **标准两半插件结构**：`lib/index.js` 是 Node/Cordis 宿主半边，`lib/client.js` 是浏览器 React 半边。
- **状态自愈**：正确性靠每个周期现算权威事实，事件只负责降低延迟。
- **默认零文件耦合**：文件心跳默认关闭，不写 cwd 或任何本机固定目录。

## 外观与交互

| 状态 | 外观与气泡 |
| --- | --- |
| `working` | 摆动周期加快到 2.4s，分枝末端圆点脉动，顶部多出 3 个浮动小圆点，徽标显示 `Coral · Working`，进入状态时弹出工作语气泡 |
| `idle` | 缓慢呼吸摆动（5.6s），徽标显示 `Coral · Idle`；若上一轮工作时间 >= 1 秒，按宿主给的 `since` 计算并提示本轮跑了多少秒；空闲时每 45 秒偶尔自言自语 |

代码真实实现的交互细节：

- **单击（未拖动）**：弹出 3 秒点击气泡。
- **按住拖动**：用鼠标移动位置并限制在视口内；窗口缩放时也会自动收回屏幕内。刷新页面后位置恢复默认右下角。
- **断线提示**：连续 3 次轮询抛错或返回非 2xx 后，徽标变为 `<名称> · Offline`，本体变淡停止摆动，徽标 tooltip 显示状态路由和最近一次错误，避免把「路由没挂上」误当成「真的空闲」。恢复成功后自动回到正常状态。
- **默认名字**：`Coral`；当浏览器半边拿到 config 时可用 `label` 或 `name` 自定义。

下面是一段纯静态示意 SVG（运行时的完整分枝与动画由 React 现场生成）：

```html
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 115" width="120">
  <path d="M50 108 C50 92 48 80 47 68 M47 68 C44 56 36 50 28 42 M47 68 C50 56 60 50 68 41"
        fill="none" stroke="#ff7a9c" stroke-width="5" stroke-linecap="round"/>
  <circle cx="28" cy="42" r="3.5" fill="#ffd0dc"/>
  <circle cx="68" cy="41" r="3.5" fill="#ffd0dc"/>
</svg>
```

## 架构与状态正确性

```
lib/index.js      宿主半边（Node + Cordis）：现算 agent 状态 -> HTTP 路由 + 可选文件心跳
lib/client.js     浏览器半边（运行时向宿主 require('react')）：SVG、800ms 轮询、气泡、拖拽
cordis.patch.yml  bundle patch：往配置树插入 id 为 coral-pet 的条目
```

### 为什么事件只用来降延迟，权威事实每个周期现算

`agent/status` 是**边沿触发**事件，只在状态变化时发一次。如果漏掉一条 `idle`（插件晚挂载、宿主重启窗口期等），只靠事件的消费者就可能永远卡在「工作中」。

`lib/index.js` 通过 `ctx.get('agents').list()` 现算权威事实（存在 `status === 'running'` 的 agent 就是 `working`，否则 `idle`）：

1. **启动与周期同步**：每 `heartbeatMs`（默认 5000ms）执行一次 `sync` 更新内部 `state` 和 `since`。定时器调用 `unref()`，并由 `ctx.effect` 返回的清理函数 `clearInterval`。
2. **每次请求现算**：`GET` 状态路由每次请求都重新读 agents 注册表再返回，所以浏览器轮询本身就是自愈回路。
3. **边沿事件**：`agent/status` 收到 `running` / `idle` 时立刻改状态，把延迟从一个周期压到接近即时；事件不是正确性的唯一依据。

宿主依赖的 `ctx` 接口：

- `ctx.webServer.register({ kind: 'exact', path, handler })`（返回 disposer，放在 `ctx.effect` 里）。
- `ctx.on('agent/status', cb)`、`ctx.effect(fn, label)`，可选 `ctx.logger.info`。
- `ctx.get('agents').list()` 返回 agent 数组，`status` 为 `'running'` 或 `'idle'`。若该服务缺失、抛错或返回形状不符，宿主保持当前/事件回退状态并在 JSON 中省略 `running` 字段，HTTP 仍返回 200，不会让插件崩掉。

宿主在 Node 里，碰不到浏览器 DOM，因此不采用「往 `<html>` 写属性」之类的伪通道，而是通过 `webServer` HTTP 路由把状态交给浏览器。

### 浏览器半边加载方式

`lib/client.js` 通过 `window.__ModuleLoader__.load({ id: 'dsh-coral-pet', factory })` 注册。`factory` 内的同步 `require('react')` 复用宿主外壳的 React（不重复打包），只用 `React.createElement`，CSS 以内联 `<style data-coral-pet="1">` 注入一次。

组件通过 `shell.overlay` 插槽注册（`id: 'coral-pet'`、`order: 1001`），每 **800ms** 轮询一次 `GET /api/coral-pet/state`。卸载时组件 effect 清理函数会清除轮询/闲聊定时器、气泡 timeout 和 window 事件监听，并让迟到的 fetch 结果失效。

## 安装到 DSH

下面路径统一用 `<...>` 占位符。`react@^18.2.0` 与 `@deepseek-ai/cordis` 是宿主提供的 peerDependencies；离线测试不需要安装它们，也不需要联网。

### 方式 A：pnpm 本地包装入 profile（bundle patch 流程）

1. 把本仓库放到 `<package-dir>`。
2. 在 DSH Web profile 目录 `<profile-dir>`（含 profile `package.json` 的目录）执行：

   ```sh
   pnpm add 'dsh-coral-pet@file:<absolute-path-to-package-dir>'
   ```

3. 确认 `dsh-coral-pet` 在 profile 的 `dsh.profile.bundles` 列表中。包内 `package.json` 已声明 `dsh.bundle.patch: ./cordis.patch.yml` 与 `dsh.client`（`platform: "web"`，声明客户端运行时和插槽包注入），DSH 据此加载宿主插件（`id: coral-pet`，`name: 'dsh-coral-pet'`），并向页面提供 `/plugins/dsh-coral-pet/client.js`。
4. 重启 DSH Web 让两半同时生效。若徽标显示 `Offline`，打开浏览器开发者工具查看 `/api/coral-pet/state` 请求与宿主日志。

注意：pnpm 对本地 `file:` 依赖可能使用硬链接。本地改了源码后，应重新安装或强制刷新该依赖，不要指望普通 `pnpm install` 一定重新链接改动。

### 方式 B：DSH 插件 / bundle 管理器

若你的部署提供插件或 bundle 管理器，在其中安装并启用包 **`dsh-coral-pet`**（按管理器要求填 `<package-source>`：包名、压缩包或本地目录），然后重启对应 DSH Web profile。

### 卸载

从 profile 依赖与 `dsh.profile.bundles` 移除（或在插件管理器里禁用），重启 DSH Web。如果曾显式开启过 `heartbeatFile`，可自行决定是否保留外部生成的 JSON 文件；默认配置下插件不会生成该文件。

## 配置项

### 宿主配置（`cordis.patch.yml` 或 profile 覆盖配置）

```yaml
- insert:
    - id: coral-pet
      name: 'dsh-coral-pet'
      config:
        route: '/api/coral-pet/state'
        heartbeatMs: 5000
        # 可选，默认不写任何状态文件：
        # heartbeatFile: '<absolute-path-to-status-json>'
```

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `route` | `'/api/coral-pet/state'` | `webServer` 注册的精确路由。非 GET 返回 `405`；GET 返回 `{ state, running, since, ts, lastEventAt }`（`since`/`ts`/`lastEventAt` 为毫秒，未收到事件时 `lastEventAt` 为 `null`）。 |
| `heartbeatMs` | `5000` | 周期同步与文件心跳间隔（ms）。小于 `500` 或非有限数时回退为 `5000`。 |
| `heartbeatFile` | 不设置（关闭） | 显式指定外部 JSON 状态文件路径才开启。先写 `<file>.tmp` 再 rename 原子替换，自动创建父目录；写入失败静默捕获，不影响路由和主功能。 |
| `DSH_CORAL_PET_HEARTBEAT_FILE`（环境变量） | 不设置（关闭） | `heartbeatFile` 的环境变量替代项；两者同时设置时以显式 `config.heartbeatFile` 为准。 |

开启文件心跳后的 JSON 结构：

```json
{ "state": "idle", "ts": 1798761600.123, "since": 1798761595000, "source": "dsh-coral-pet" }
```

其中 `ts` 是 Unix **秒**（带小数，便于外部消费方判断新鲜度），`since` 是**毫秒**时间戳。`heartbeatMs` 应明显小于外部消费方的过期阈值（例如消费方 30 秒过期时用 5 秒心跳）。

**自定义 `route` 注意**：`lib/client.js` 轮询的是常量 `/api/coral-pet/state`。除非同步修改 `lib/client.js` 里的 `STATE_ROUTE`，否则请保持默认路由不变。

### 浏览器外观配置

`lib/client.js` 的 `apply(ctx, config)` 会把 `config`（与插槽传入的 `ownerProps.config` 合并）传给组件：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `label`（或 `name`） | `'Coral'` | 徽标和 tooltip 里显示的名字；两者都给时优先 `label`。 |
| `size` | `132` | SVG 宽度（px），高度为 `size * 1.15`。 |
| `colors` | 默认粉色系 | 覆盖颜色 CSS 变量：`dark`、`main`、`light`、`polyp`（分别映射到 `--cp-dark`、`--cp-main`、`--cp-light`、`--cp-polyp`）。 |
| `color` | 不设置 | 只覆盖主色 `--cp-main` 的简写（在 `colors` 之后应用）。 |

部分 DSH 版本的客户端配置管线会传给浏览器半边 `{}`（原实现已记录这一上游限制）。即使拿不到 config，也可以通过 CSS 自定义属性覆盖配色，无需改 JS：

```css
.cp-root {
  --cp-dark: #7a2845;
  --cp-main: #e05a86;
  --cp-light: #ffc2d1;
  --cp-polyp: #ffe3ec;
}
```

## 测试

要求 Node 22+（本次用 Node 24.24.0 实测）。测试全部离线运行，使用 Node 内置 `node:test`，无需先跑 `npm install`：

```sh
npm test
```

测试内容：

- `test/host.test.mjs`：mock Cordis `ctx`，验证插件导出形状、默认与自定义精确路由、405/200 响应、`working`/`idle` 切换、无事件时周期自愈、`agents` 服务缺失/形状异常时降级、**默认配置跨心跳周期也不向磁盘写文件**（在临时 cwd 下检查）、显式 `heartbeatFile` 与环境变量写出合法 JSON、写入失败静默降级，以及 dispose 清理定时器/路由/事件。
- `test/client.test.mjs`：用 `vm.Script` 编译检查，并在 mock `window`/`document` 与轻量 React hooks 运行时中真实执行模块加载与组件逻辑。验证输出 `<svg>` 且无 `<image>` 外部图片引用、working/idle 渲染参数差异、`since` 收工时长气泡、单击气泡与拖拽区分、视口边界钳制、自定义名称/尺寸/颜色、连续 3 次失败后的断线徽标、卸载后无残留假定时器与监听器。
- `test/meta.test.mjs`：校验包元数据、CI 路径以及全仓卫生（UTF-8 无 BOM、CR 字节为 0、无本机盘符绝对路径、无内部标识、无 `.py` 补丁脚本或运行残留 `status.json`）。

### 启用 GitHub Actions CI

工作流文件位于 `ci/test.yml`（`ubuntu-latest` + Node 22 + `npm test`）。推送到 GitHub 仓库前如需启用，把它复制到 workflows 目录：

```sh
mkdir -p .github/workflows
cp ci/test.yml .github/workflows/test.yml
```

## 已知限制

- **本 staging 包未做真实 DSH Web 视觉挂载联测**：这里的验证是离线单元测试与 VM 中的 React/DOM mock 测试；本轮未在具体真实 DSH Web 构建和浏览器里挂载截图验收。
- **依赖宿主服务接口**：需要宿主提供 `webServer` 服务，且 `ctx.get('agents').list()` 返回带 `'running'` / `'idle'` 状态的 agent 列表。服务不可用时会降级，但无法给出新的权威状态。
- **浏览器 config 受宿主管线限制**：若 DSH 客户端管线给浏览器插件传 `{}`，`label`/`size`/`colors` 会走默认值；用 `.cp-root` 的 CSS 变量覆盖配色不受此限制。
- **仅鼠标事件**：拖拽基于 `mousedown`/`mousemove`/`mouseup`，没有专门触屏事件，位置也不跨刷新持久化。
- **浮层层级**：使用固定 `z-index: 41` 挂在 `shell.overlay`，更高层级的浮层可能遮挡它。

## License 与独立性声明

MIT License，Copyright (c) 2027 kimfirefly，见 [LICENSE](./LICENSE)。

本项目为独立社区插件，与 DeepSeek 或其他任何厂商无隶属、赞助或背书关系。相关名称仅用于说明兼容对象。
