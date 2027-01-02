# ACP Server 迁移设计（pi-acp → pi-tachikoma）

状态：**P0–P4 完成；P5 核心路径已实现；P6–P7 与插件入口（`extensions/acp.ts`）已完成；P1 Windows 实机无弹窗及 P5 同 cwd 模型集合变化广播与可取消 CLI 探测仍待补齐。** 单包的构建和启动方式见 [ACP 指南](acp.md)，插件入口实施细节见 [ACP 插件入口实施记录](acp-plugin-entry-plan.md)。当前精确锁定 SDK `2.15.0`，v1 与实验性 v2 使用并列适配器。协议覆盖与限制见 §6 与 §10。

本文描述把 [`razorbackdb/pi-acp`](https://github.com/razorbackdb/pi-acp) 的 Agent Client Protocol 适配层迁入 `pi-tachikoma`，并补全到 ACP **v2 完整实现**的方案。协议矩阵、缓存设计、平台边界、测试与分期见后文。

上游基线：`@razorbackdb/pi-acp@0.0.37`，提交 `5d8c4b8`，`src/` 6,548 行，43 个单测 + 12 个手工冒烟脚本。许可证 MIT，作者 Sergii Kozak。

---

## 1. 目标与非目标

### 目标

| # | 目标 |
| --- | --- |
| G1 | 任何 ACP 客户端（Zed、JetBrains、Neovim 插件）能启动本包并完成一次完整会话 |
| G2 | ACP **v2** 协议实现完整：不再出现"方法注册了但能力不广告"或"能力广告了但方法没实现" |
| G3 | 与 `pi-tachikoma` 自身能力（Agent Suite、Workflow、HUD 上下文计量）在同一 Pi 会话里共存，不互相污染 |
| G4 | Windows 上不弹控制台窗口 |
| G5 | 复用现有 `src/` 分层与测试约定（kebab-case 文件名、架构测试、`node --experimental-strip-types`） |

### 非目标

- **不做** 进程内 SDK 会话实现。翻译层建立在 `pi --mode rpc` 的事件流上，改成 SDK 事件会翻掉整个 `translate/`，收益只是省一个进程。
- **不做** Zed/JetBrains 侧的原生 UI 集成（客户端自己的事）。
- **不将子会话暴露为独立可交互会话**：ACP 会话支持把内置 `Agent` / `Workflow` 子会话只读投影到客户端（见 §6.7），但拒绝针对子会话的 `session/prompt`、`session/load`、`session/resume`、`session/fork`、`session/set_title`、`session/close`、`session/delete`、`session/set_config_option`。
- **不实现** Pi 做不到的协议语义（单工具取消、多工作区根、`session/systemPrompt`），见 §6.1 / §6.2。

---

## 2. 架构决策

### 2.1 形态：一个 npm 包，独立的 ACP 服务进程

根包只提供插件入口 `pi --mode rpc --acp`。`extensions/acp.ts` 通过私有 IPC 管理随包服务 `dist/acp/server.mjs`，服务为每个活动会话启动一个 `pi --mode rpc`；当宿主进程退出或私有 IPC 断开（`!process.connected` / `disconnect`）时服务立即清理子进程并退出（不支持无 IPC 直接裸跑 `dist/acp/server.mjs`）。

`npm run build:acp-assets` 使用 esbuild 打包服务及 MCP bootstrap，发布前由 `npm run check:acp-assets` 校验产物字节、Git 跟踪与 `npm pack` 清单。服务通过 RPC 调用 Pi，不导入 Pi SDK；普通 Pi 插件加载时也不导入 ACP SDK。

### 2.2 为什么每会话一个子进程

| 方案 | 判定 |
| --- | --- |
| 进程内 SDK 会话 | 与 `translate/*` 的事件模型不匹配；重新实现成本 > 收益 |
| 全部会话共享一个 `pi` 子进程 | Pi RPC 的 `switch_session` 是全局状态，并发会话会互相踩；上游 `session-manager.ts` 的满分页/重连逻辑已解决 |
| 每会话一个 `pi --mode rpc` | **采用。** 与 `pi --resume` 互通，崩溃隔离，`src/pi-rpc/respawn-guard.ts` 的重生预算可复用 |

会话文件仍落在 `~/.pi/agent/sessions/`，因此 ACP 创建的会话能在终端 `pi --resume` 打开，反之亦然。

### 2.3 双栈兼容与解构（v1 冻结保底 + v2 一等公民）

**必须兼容 v1**：`@agentclientprotocol/sdk@2.15.0` 中 v2 仍在 `./experimental/v2`（draft），现网主流 ACP 客户端（Zed、JetBrains、Neovim 插件）默认仍发送 `initialize({ protocolVersion: 1 })`。放弃 v1 会违背 G1。

上游 `src/acp/connection.ts` 已具备首包路由（`protocolVersion >= 2` 走 v2，否则走 v1），但上游采用了 **“v2 套壳在 v1 内核外面”** 的结构：`PiAcpAgent` 与 `translate/*` 直接绑定 v1 SDK 类型，导致信息提前丢失（发不出 `terminal_update` / `tool_call_content_chunk` / `subagent_update` / `userMessageId`）且 `v2/connection.ts` 遍布 `as never` 强转。

**解构方案**：保留首包路由，在 P3 升级 SDK 时将内核与协议层切出 **3 道接缝**，把 `v1` 和 `v2` 拉平为并列薄适配层：

```
                   connection.ts（首包路由：protocolVersion >= 2 ? v2 : v1）
                       ┌────────────────────┴────────────────────┐
                       ▼                                         ▼
           adapters/v1/（冻结保底）                    adapters/v2/（一等公民）
           - connection.ts                            - connection.ts
           - wire.ts（中性 → v1 降级）                - wire.ts（中性 → v2 1:1）
                       └────────────────────┬────────────────────┘
                                            ▼
                     core/（协议无关内核，零 v1/v2 SDK 类型依赖）
                     - agent.ts / session.ts / session-config.ts / catalog.ts
                     - pi-sessions.ts / translate/*（产出中性 AgentEvent）
                                            ▼
                     pi-rpc/（子进程、JSONL、Windows/Herdr 边界）
```

1. **中性事件流 `AgentEvent`**：`core/session.ts` + `core/translate/*` 不再直接 emit v1 `SessionUpdate`，而是 emit 协议无关的内部事件（`turn_state`、`user_message`、`message_chunk`、`message_complete`、`tool_call_*`、`terminal_*`、`config_updated`、`commands_updated`、`replay_completed` 等）。`adapters/v1/wire.ts` 做降级折叠（忽略 v1 无对应项，把 `terminal_*` 折回 `tool_call_update` 的 `terminal` content，`configId`→`id`）；`adapters/v2/wire.ts` 1:1 直出。
2. **中性内核方法签名**：`core/agent.ts` 接收超集、协议无关的内部参数与返回值：
   - `prompt({ sessionId, prompt, idempotencyKey }, signal)` → `{ userMessageId, stopReason, usage }`（v1 取 `{ stopReason, usage }`，v2 取 `{ messageId: userMessageId }`）；
   - `loadSession` 全量重放；v1 `session/resume` 保留上游的**不重放**行为（2.15.0 v1 schema 明确区分 resume 与 load）。v2 `resumeSession({ ..., replayFrom, configOptions })` 的重放策略按 §6.1 在 P4 实现。
   - `setConfigOption({ sessionId, configId, value })` → 中性 `ConfigOption[]`（内核统一用 `configId`，v1 适配器转回 `id`，v2 适配器直通并做 `type` 校验与 `-32602`）；
   - v2 独有方法（`session/options`、`session/status`、`session/set_title`）仅由 `adapters/v2/connection.ts` 注册，v1 不暴露。
3. **v1 冻结策略**：`adapters/v1/` 功能冻结在上游 0.0.37 水平（保留 `session/load`、`setMode` 等），自动受益于 `core/` 和 `pi-rpc/` 的所有底层修复（Windows/Herdr/子会话过滤/清理/取消串行化），P4–P6 不再改动 `adapters/v1/`。

### 2.4 目录映射

| 上游 | 本项目 | 说明 |
| --- | --- | --- |
| `src/index.ts` | `src/acp/main.ts` | **必须改名**：架构测试禁止 `index.` 文件名 |
| `src/acp/connection.ts` | `src/acp/connection.ts` | 首包协议版本路由（v1 / v2） |
| `src/acp/agent.ts`、`session.ts`、`translate/*` 等 | `src/acp/core/*` | 协议无关内核（P0 先原样迁入，P3 切入 `core/`） |
| `src/acp/connection.ts` 中 `buildV1App` | `src/acp/adapters/v1/*` | v1 薄适配层（冻结保底） |
| `src/acp/v2/*` | `src/acp/adapters/v2/*` | v2 薄适配层（对齐 2.15.0） |
| `src/pi-rpc/*` | `src/pi-rpc/*` | 同名迁移 |
| `src/pi-extension/mcp-bootstrap.js` | `src/acp/mcp-bootstrap.ts` | 统一 `.ts` 并归入 `acp` 层，不单独增层 |
| `test/unit/*.test.ts` | `tests/acp/*.test.mts` | 改用 `--experimental-strip-types`，不用 `tsx` |
| `scripts/smoke-*.mjs` | `scripts/acp/smoke-*.mjs` | 手工冒烟，不进入默认 `npm test` |

`.mjs`/`.js` 的 import 后缀统一改为 `.ts`（本项目源码全 `.ts`）。

---

## 3. 依赖与版本

ACP SDK、cross-spawn、zod 和 esbuild 均由根 `package.json` 的 `devDependencies` 管理，发布的服务使用随包 bundle。

**为什么必须升到 2.15.0**：上游锁的是 `^2.0.2`，该版本的 v2 schema（`schema/v2/schema.unstable.json`）里**不存在** `SessionOptionsRequest`、`SessionStatusRequest`、`SetSessionTitleRequest`、`ArchiveSessionRequest`、`RewindSessionRequest`、`replay_complete`、`cursor_update`、`session_rewound`。上游 `src/acp/v2/connection.ts:23` 的注释直接写明 `zAgentCapabilities (alpha.9) only defines session.prompt, mcp, delete`。

2.15.0 的 `methodsV2.agent.session` 已导出：
`new, list, delete, fork, rewind, archive, unarchive, status, options, setTitle, resume, close, setConfigOption, prompt, cancel`。

**升级与解构的连带修改**：上游 `src/acp/v2/connection.ts:40` 的 `toV2SessionResponse()` 把 `id` 改成 `configId` 是因为原内核输出的是 v1 结构。按 §2.3 解构后，内核 `core/` 统一使用 `configId`，`adapters/v2` 直接透传，不再保留 `toV2SessionResponse()`；改为在 `adapters/v1/wire.ts` 里做 `configId` → `id` 映射。

---

## 4. 平台与进程边界

### 4.1 Windows 控制台窗口

上游只有 `src/pi-rpc/version.ts:42` 的 `taskkill` 传了 `windowsHide: true`。真正启动 `pi` 的三处都没传：

| 位置 | 用途 | 弹窗频率 |
| --- | --- | --- |
| `src/pi-rpc/process.ts:303` | 每会话 `pi --mode rpc` | **每次 newSession** |
| `src/pi-rpc/version.ts:64` | `pi --version` 探测 | 每次 spawn 前 |
| `src/acp/startup-info.ts:19` | `runCapture()` 各种探测 | 启动时 |

登录由普通交互 Pi 处理；支持完整启动命令的客户端可以直接打开 Pi。

两层修复：

1. **三处加 `windowsHide: true`**（保险）。
2. **绕开 `cmd.exe`**（根治）。`getPiCommand()` 在 win32 返回 `pi.cmd`，`shouldUseShellForPiCommand()` 因此走 `cross-spawn`，进程链是 `node → cmd.exe → node(pi.cmd) → pi`。`windowsHide` 只对直接子进程生效，`cmd.exe` 之后再拉起的 node 可能拿到新控制台。

```ts
// Windows 上 .cmd/.bat 只是 node 的转发壳：先通过 PATH 解析绝对路径，再展开 %dp0% 解析真实脚本入口，避免 cmd.exe 多跳一层
export function resolveWindowsLauncher(cmd: string): { command: string; args: string[] } | null {
  if (process.platform !== "win32") return null;
  const resolvedCmd = resolveOnPath(cmd); // 遍历 process.env.PATH + PATHEXT；已是路径则直接校验存在性
  if (!resolvedCmd || !/\.(cmd|bat)$/i.test(resolvedCmd)) return null;
  const text = readFileSync(resolvedCmd, "utf8");
  // 兼容 npm shim 的 `"%_prog%" "%dp0%\node_modules\...\cli.js"` 与直接 `node "...\cli.js"`
  const match = /"([^"\r\n]+?\.(?:c|m)?js)"/i.exec(text);
  if (!match) return null;
  const dir = dirname(resolvedCmd);
  const scriptPath = match[1].replace(/%~?dp0[\\/]?/gi, `${dir}${sep}`);
  return existsSync(scriptPath) ? { command: process.execPath, args: [scriptPath] } : null;
}
```

解析失败（例如非标准包装脚本）时安全回退到 `cross-spawn` + `windowsHide: true`。本项目已有同类模式：`src/agents/herdr/transport.ts:83`、`src/agents/core/worktree.ts:12` 统一走 `execFile(..., { windowsHide: true })`。

### 4.2 Herdr 环境变量必须从子进程剥掉

`pi` 子进程继承 ACP 服务器的 `process.env`（`src/pi-rpc/process.ts:296` 的 `{ ...process.env }`）。若用户在 Herdr 终端里启动 Zed，则 ACP 会话里的每个 `pi` 子进程都会认为自己在 Herdr 终端里：

- `src/agents/herdr/transport.ts:51` 的 `resolveHerdrEndpoint()` 会拿到 `HC_TERMINAL_ID`；
- `src/agents/herdr/bridge.ts:104` 的 `bind()` 会**真的去连 socket 并写 `tachikoma.*` 终端标签**；
- 结果：ACP 会话在 Herdr 侧边栏冒出一堆标签，与真实 TUI 会话的标签 namespace 打架。

迁移时在 spawn 前显式清除：

```ts
for (const key of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET", "HERDR_ENV"]) delete childEnv[key];
```

同时清掉上游自己的 `PI_ACP_MCP_DESCRIPTOR_ENV`（已有逻辑）。

### 4.3 配置目录约定（零 Pi SDK 依赖）

按 §2.1 决策，ACP 独立进程不 import `@earendil-works/pi-coding-agent`。`src/acp/core/paths.ts` 内保留单一的 `getPiAgentDir()`（读 `PI_CODING_AGENT_DIR` 并展开 `~` / `~/`，Windows 还支持 `~\`，否则 `join(homedir(), ".pi", "agent")`）；普通相对路径与 Pi 一样原样保留。settings、sessions、slash prompts 与启动信息共用此函数，不重复拷贝。

### 4.4 stdout 卫生与 RPC 下的 tool contract

`src/transcript/theme/terminal-theme.ts:42` 有 `process.stdout.write(...)`，但门槛是 `ctx.hasUI && ctx.mode === "tui"`（`src/transcript/theme/palette.ts:391`），且 `bindTerminalSession` 只在 `src/transcript/register.ts:71` 被调用，其前有 `if (!ctx.hasUI || ctx.mode !== "tui") return`。**RPC 下安全，ACP 的 stdout 不会被 TUI 写入污染。**

`registerToolExecutors()`（`src/transcript/register.ts:69`）在 **UI 检查之前**执行，用的 `bashIntent` 来自同一行上文的 `createPreferences({ cwd, userSettingsPath })`——`src/transcript/preferences.ts` 与 `src/transcript/tools/execution.ts` 都不读 `ctx.hasUI` / `ctx.mode` / `ctx.ui`。因此 **RPC 会话与 TUI 会话拿到相同的 bash 工具 schema**（默认 `bashIntent: "model"`，`src/transcript/bash/intent.ts:13`）。

对 ACP 的含义：客户端看到的 `bash` 工具定义带可选的 `displaySummary` 参数。这是预期行为，不需要修。

---

## 5. 会话与数据边界

### 5.1 `session/list` 必须排除子会话（上游不会暴露的 bug）

本项目把子会话写在会话目录的子目录里：

| 内容 | 路径 | 证据 |
| --- | --- | --- |
| Subagent | `<sessionDir>/subagents/<sessionId>/` | `src/agents/suite.ts:229` |
| Workflow agent | `<sessionDir>/workflows/<runId>/agents/` | `src/agents/workflow-suite.ts:202`、`src/agents/core/recovery.ts:37` |
| Worktree 会话 | `<sessionDir>/worktree-sessions/` | `src/agents/tools/worktree.ts:58` |

上游 `listPiSessions()`（`src/acp/pi-sessions.ts:263`）用 `walkJsonlFiles()` **无过滤递归**扫描整个 `~/.pi/agent/sessions`（`src/acp/pi-sessions.ts:52`）。后果：ACP 客户端的会话历史面板会把**所有子 agent 会话和 workflow agent 会话**当成用户会话列出来。

必须加排除规则，且**按路径段匹配**（避免 `my-subagents-project` 这类 cwd 被误杀）：

```ts
const NESTED = new Set(["subagents", "workflows", "worktree-sessions"]);
function isNested(relativeSegments: string[]): boolean {
  return relativeSegments.some((segment) => NESTED.has(segment));
}
```

### 5.2 `session/delete` 的清理范围

上游 `deleteSession()`（`src/acp/agent.ts:757`）只 `unlinkSync(sessionFile)`。迁入后需要补：

- 删除 `<sessionDir>/subagents/<sessionId>/` 整个目录（`agent-*.meta.json`、`agent-*.output.md`）
- 删除 `<sessionDir>/workflows/<sessionId>/`
- 扫描 `<sessionDir>/worktree-sessions/*.jsonl` 首行 header，删除 `parentSession` 等于被删会话路径的克隆文件
- 若目标是子会话本身（5.1 修好后客户端看不到，但协议仍可能收到），返回 `-32002` 而不是删掉留下悬空引用

`src/agents/core/recovery.ts:29` 的 `readAgentRecords()` 在 `/reload` 时会重扫，孤儿元数据不会崩，但会在磁盘上无限累积。

### 5.3 会话 ID 查找与路径校验

不使用 Pi 的 `SessionManager.findById(cwd, id, sessionDir)`：核对 Pi 1.10.0 实现（`dist/core/session-manager.js:1467`），它不递归且强制按 `cwd` 过滤，无法覆盖只传 `sessionId` 的 `session/delete`/`session/status`/`session/set_title` 或跨 `cwd` 的 `session/resume`，且会引入 Pi SDK 耦合。

改为保留上游 `findPiSession()`，补两项收敛：
1. 入口先对 `sessionId` 做 `/^[\w-]+$/` 校验（与 `src/agents/core/recovery.ts:30` 一致），避免路径穿越；
2. 复用 §5.1 的子目录排除规则，并维护 `sessionId → filePath` 内存缓存（命中后先 `existsSync` 校验，失效再全量重扫），避免每次线性扫全盘。

---

## 6. 协议实现矩阵

### 6.1 v2 方法

| 方法 | 上游 | 目标 | 实现要点 |
| --- | --- | --- | --- |
| `initialize` | ✅ | ✅ | 广告 §6.2 的能力位 |
| `session/new` | ✅ | ✅ | 接受 `configOptions` 初值（**上游完全忽略**），见 §7.5 |
| `session/resume` | ✅ | ✅ | 按 `replayFrom` 控制重放（省略/`null` 不重放，`{ type: "start" }` 全量重放，畸形/不支持 cursor 返回 `-32602`）；重放结束发 `replay_complete`；响应前**必发**当前态 `state_update` 快照；接受 `configOptions` 初值（§7.5） |
| `session/load` | v1 only | ⬜ | v2 无此方法 |
| `session/list` | ✅ | ✅ | 加 §5.1 过滤 |
| `session/delete` | ✅ | ✅ | 加 §5.2 清理 |
| `session/close` | ✅ | ✅ | — |
| `session/fork` | ✅ | ✅ | 接受 `configOptions` 初值（§7.5） |
| `session/prompt` | ✅ | ✅ | **修 `messageId` 语义**（§6.4）；支持 `idempotencyKey` 去重与 `1..255` 校验（§6.6） |
| `session/cancel` | ✅ | ✅ | 需等 `agent_settled`，见 §6.5 |
| `$/cancel_request` | ❌ | ✅ | `CancelRequestNotification`：将 SDK 透传的 `AbortSignal` 接到 `pi --list-models` 等慢操作，见 §6.6 |
| `session/set_config_option` | ✅ | ✅ | 删掉 `id`→`configId` 转换；按 `type`（`"id"`/`"boolean"`/`other`）判别，未知 `configId`、非法值或不支持的 `type` 返回 `-32602` 且保持原配置不变 |
| `session/options` | ❌ | ✅ | 新增；支持可选 `sessionId` 分支（未知返回 `-32002`）；`availableCommands` 一期省略，见 §7 |
| `session/status` | ❌ | ✅ | 有活跃进程 → `open` + `getState()` 快照；否则 `saved` |
| `session/set_title` | ❌ | ✅ | 已打开走 `set_session_name` RPC 并补发 `session_info_update`；未打开直接向该 `.jsonl` 追加标准 `session_info` 记录（不耦合 Pi SDK）；响应**必须返回** `{ title }`（规范化后的实际存储标题） |
| `session/archive` / `unarchive` | ❌ | ❌ | Pi 无归档概念；做旁路索引会与 `delete` 语义打架。**不广告** |
| `session/rewind` | ❌ | ❌ | `SessionManager.branch()` 可做，但会触发 `session_before_tree` 等扩展事件，RPC 下未验证。**先不广告**，二期评估 |
| `auth/login` / `auth/logout` / `auth/status` | ❌（v1 `authenticate` no-op） | ❌ | Pi 自己管凭据。保持 no-op，使用普通交互 Pi 登录 |
| `providers/list` | ✅（空列表） | ❌ | 与 §6.2 不广告 `capabilities.providers` 保持一致，不暴露 |
| `providers/set` / `providers/disable` / `quota/status` | ❌ | ❌ | 不广告 |
| `tool_call/cancel` | ❌ | ❌ | Pi 只有整回合 `abort`。**不广告** |
| `terminal/cancel` | ❌ | 🟡 | 可用 `abort_bash` 近似，但语义不完全等价。一期不广告 |
| `mcp/message` | ✅ | ✅ | `type: "acp"` 通过 SDK Caller 与 HTTP Bridge 按会话绑定，Pi ≥ 1.8.0 使用 MCP 2026-07-28 |

### 6.2 能力位（`InitializeResponse.capabilities`）

2.15.0 的 `SessionCapabilities` 字段：`prompt`、`mcp`、`delete`、`additionalDirectories`、`systemPrompt`、`fork`、`archive`、`status`、`options`、`title`。注意 v2 中 `prompt` 的子能力都是**对象 `{}` 或省略/`null`**，不是 v1 的布尔值。

目标值：

```jsonc
{
  "session": {
    "prompt": { "image": {} },   // 支持项填 {}；audio / embeddedContext / skill 省略（若设 PI_ACP_ENABLE_EMBEDDED_CONTEXT 则补 "embeddedContext": {}）
    "mcp": { "stdio": {}, "http": {}, "acp": {} },
    "delete": {},
    "fork": {},
    "status": {},
    "options": {},
    "title": {}
  }
}
```

`additionalDirectories`、`systemPrompt`、`archive`、`prompt.skill`、`providers` **不广告**。原则：**凡是 Pi 做不到的或一期不实现的，不广告**——客户端的可见面才是一致的。因不广告 `prompt.skill`，`availableCommands` **不得**发送 v2 `type: "skill"` 变体条目；Pi 的 `skill:*` 按普通 `type: "command"` 透出（是否包含受 `enableSkillCommands` 控制）。

### 6.3 `session/update` 变体映射

上游 `src/acp/v2/updates.ts:60` 的 `translateUpdate()` 已覆盖一部分。2.15.0 的完整变体列表与目标：

| v2 变体 | 上游 | 目标 | 说明 |
| --- | --- | --- | --- |
| `user_message_chunk` / `agent_message_chunk` / `agent_thought_chunk` | ✅ 补 `messageId` | ✅ | — |
| `agent_message` / `agent_thought` / `user_message` | ❌ | ✅ | 回合结束补终态（同 `messageId` 做 patch） |
| `state_update` | 仅 `running`/`idle` | ✅ | 输出 `running` / `idle`（含 `background` 快照）；`session/resume` 响应前必发当前态快照；`requires_action` 暂不实现（二期评估） |
| `tool_call_update` | ✅ | ✅ | v2 无独立 `tool_call` 创建变体 |
| `tool_call_content_chunk` | 声明了，**从未发送** | ✅ | 工具输出流式增量 |
| `terminal_update` / `terminal_output_chunk` | 声明了，**从未发送**；bash 仍走 v1 的 `content: [{type:"terminal"}]` | ✅ | 拆 `translate/bash.ts` |
| `plan_update` | ✅ | ✅ | v1 `plan` → `planId: "plan"` |
| `plan_removed` | ❌ 丢弃 | ✅ | 2.15.0 有此变体 |
| `available_commands_update` | ✅ | ✅ | v1 `{hint}` → v2 `{type:"text", hint}`；不广告 `prompt.skill` 时不发 `skill` 变体条目 |
| `config_option_update` | ✅ | ✅ | 删 `id`→`configId` 转换 |
| `session_info_update` / `usage_update` / `notice` / `compaction_update` / `compaction_summary_chunk` | ✅ | ✅ | 直通 |
| `replay_complete` | ❌ | ✅ | `session/resume` 重放结束 |
| `session_rewound` / `cursor_update` | ❌ | ❌ | 依赖 `session/rewind`，二期 |
| `prompt_suggestions_update` | ❌ | ⬜ | 可选，二期 |
| `subagent_update` | ❌ 丢弃 | ✅ | 由 `SubagentBridge` 从子会话 JSONL/meta 投影，v2 发原生 `subagent_update` 并在工具卡片附 `session` 引用（见 §6.7） |
| `session_message` / `session_message_chunk` | ❌ 丢弃 | ✅ | v2 适配器直通映射 |

### 6.4 `PromptResponse.messageId` 的语义错误（必须修）

v2 spec：`PromptResponse.messageId` 标识**被插入的用户消息**。上游 `src/acp/v2/connection.ts:104-118` 的 `promptWithTurnState()`：

```ts
lastAgentMessageIds.delete(params.sessionId);
const v1Response = await implementation.prompt(params, signal);
return { messageId: lastAgentMessageIds.get(params.sessionId) ?? nextFallbackId() };
```

返回的是 **assistant 消息 id**（由 `agent_message_chunk` 回调写入）。客户端拿它去匹配 `user_message` 会永远匹配不上。

修法：在发 `user_message` update 时生成 id 并保存，响应返回该 id。

### 6.5 取消语义

Pi 只有整回合 `abort`。`session/cancel` 发 `abort` 后，`agent_settled` 是异步到达的；ACP 协议允许客户端在 cancel 后立刻发新 prompt，因此**不能**返回 `-32603` 或放断言崩溃。

实现：复用 `PiAcpSession` 的 `turnQueue` 与 `agent_settled` 收尾：
- 收到 `session/cancel`（或活跃请求的 `AbortSignal`）时立即清空排队中的未执行 prompt 并解析为 `cancelled`，随后发送 `abort`（若处于 Lonewolf 预检/提交窗口，同步下发 `/lonewolf cancel-submission`）；
- 新到达的 `session/prompt` 进入 `turnQueue`，等前一回合收到 `agent_settled` 完成收尾后再启动；
- **卡死兜底**：发出 `abort` 后启动 10 s 取消超时；若子进程卡死始终未发 `agent_settled`，记录 stderr 告警并 `dispose('cancelled')` 终止子进程，后续请求由 `restoreSession` 自动重建。

### 6.6 `idempotencyKey` 与请求级取消（`$/cancel_request`）

- **`PromptRequest.idempotencyKey`（v2 MUST）**：凡广告 `capabilities.session` 的 Agent 必须支持。
  - 省略或显式 `null` 表示无 key，不做去重；
  - 其余值必须是长度 `1..255` 的字符串，否则 **MUST 返回 `-32602`**（不得当省略处理）；
  - 每会话在内存中记录 `idempotencyKey → Promise<PromptResult>`（仅在活跃连接期内有效，不跨重启持久化）：收到已记录的 key 直接复用原 Promise 与 `messageId`，不重复插入消息；请求异常失败时删除该 key 允许客户端重试；
  - **内存上限与回收**：单会话最多保留 1,000 条（超限时按 FIFO 淘汰最早一条），在 `session/close`、`session/delete` 与连接关闭（`agent.dispose()`）时清理。
- **`$/cancel_request`（`CancelRequestNotification`）**：独立于 `session/cancel`，用于取消任意挂起请求（按 `requestId`）。SDK 自动触发 handler 的 `AbortSignal`；消息插入前取消返回 `-32800`，插入后不撤销已提交的 prompt。

### 6.7 子会话投影、Lonewolf 双阶段回合、MCP-over-ACP 与单会话并发边界

- **Subagent / Workflow 只读投影（`src/acp/core/subagent-bridge.ts`）**：
  - 监听父会话专属目录下的 `subagents/<parentPiId>/` 与 `workflows/<parentPiId>/<runId>/agents/`（严格校验父目录及路径段无符号链接逃逸，最大嵌套深度 8），按持久化 JSONL 消息边界转发子消息、思考与工具结果；
  - v2 通过 `subagent_update` 声明子会话并在父 `Agent` 工具卡片附 `{ type: "session", sessionId }`，重放时每个子会话各自发 `replay_complete`；v1 降级回父 `sessionId` 并保留 `_meta` 指针；
  - 子会话仅支持 `session/status`、`session/options` 与（当 `capabilities.cancel` 存在时的）`session/cancel`，其余写/生命周期方法返回 `-32602`（`reason: "subagent_read_only"`）。
- **Lonewolf Prompt Enhancement 双阶段回合（`src/acp/core/session.ts`）**：
  - 启用 `tachikoma.lonewolf.promptEnhancement` 时，新链首条任务是一次 ACP prompt 对应两次 Pi run（优化草稿 + 执行回合）；ACP 保持原 prompt、排队与取消打开，直到执行回合结算或提交失败；
  - 自动 handoff（`pi-tachikoma:lonewolf-deferred`）会切换底层 Pi session ID，ACP 通过同一 RPC 进程的 `get_state` 校验新会话身份后继续追踪，保持外部 ACP `sessionId` 不变；协议接入细则见 [docs/acp.md](acp.md)。
- **MCP-over-ACP 信任边界与生命周期（`src/acp/adapters/acp.ts`、`src/acp/mcp-bootstrap.ts`）**：
  - 每个 ACP 连接持有一个 `SessionMcp`（`McpOverAcpCaller` + `McpOverAcpHttpBridge`），为每次会话 setup 分配随机虚拟 `serverId` 与临时认证 loopback HTTP endpoint；
  - **激活与隔离不变量**：setup 响应实际写入 wire（`mcp.sent()`）后才绑定真实 `sessionId`，此前仅放行 `server/discover` 与 `tools/list`（不带 `sessionId`）；`session/close`、setup 取消或 Pi 子进程退出立即撤销路由；临时 endpoint/header 不写入 `session-map.json`，`mcp-bootstrap.ts` 借 `src/shared/child-session-context.ts` 阻断向子 agent 透传；
  - 热 `session/resume` 要求客户端重复相同的 `mcpServers` 声明（否则返回 `-32602` 要求先关闭会话）；`PI_ACP_MCP_STRICT=1/true` 时校验失败直接报错，否则降级跳过并发 `notice` 告警。
- **单会话并发、崩溃与多窗口边界**：
  - 同一 `sessionId` 的冷启动/恢复通过 `restoringSessions` 串行复用；`session/load` 若检测到正在恢复则直接返回 `-32602`；`session/close` 与 `session/delete` 先等待进行中的恢复完成再回收进程；
  - 活动 Pi 子进程崩溃时，进行中的 `prompt` 以错误/取消结束并撤销其 MCP 绑定，下次请求受 `RespawnGuard` 预算保护按需重建；
  - 多编辑器窗口/多 ACP 连接不提供跨进程会话锁或全局进程索引，并发打开同一 `.jsonl` 会话文件属未定义写入，由使用者避免。

---

## 7. `session/options` 与模型目录缓存

### 7.1 为什么不 spawn 完整会话

v2 spec 明确：`session/options` MUST NOT 创建/恢复会话、发送 `session/update`、在 `session/list` 中新增条目，且 **SHOULD NOT 连接 MCP 服务器**。一个 `pi --mode rpc` 子进程就是启动了完整 runtime（含 MCP），不可接受。

但 `pi --list-models` 走的是 `main.js:94-95` 的 `plain runtime metadata command` 加 `:326` 的 `no-session` 分支：不建会话、不连 MCP。§7.2 的实测确认这是唯一能看见扩展虚拟模型的途径。

### 7.2 数据来源：以 `pi --list-models` 为唯一冷启动真源，不再回退 `ModelRuntime`

**实测结论（Pi 1.10.0，本机）。** 两个来源的模型集合**不相等**：

| 来源 | 模型数 | 说明 |
| --- | --- | --- |
| `get_available_models`（RPC） | **11** | 含 `pokemon/pichu`、`pokemon/pikachu`、`pokemon/raichu` |
| `pi --list-models` | **11** | 与 RPC 一致 |
| `ModelRuntime.getAvailable()` | **8** | 不含上述三个 |
| RPC + `--no-extensions` | **8** | 与 `ModelRuntime` 一致 |

差异原因：`pokemon` 是扩展（`pi-model-groups`）注册的**虚拟模型**（`~/.pi/agent/model-groups.json` 把 `pichu/pikachu/raichu` 映射到其他 provider 的模型）。`ModelRuntime.create()` **不加载扩展**，所以看不见；`pi --list-models` 先加载扩展再列，且实测（0.82 s）比 `ModelRuntime.create()`（1.02 s）还快。

**不再保留 `ModelRuntime` 回退**：如果 `pi --list-models` 失败（ENOENT / 损坏），后续 `pi --mode rpc` 也无法启动任何会话；留着 `ModelRuntime` 只会引入 `@earendil-works/pi-coding-agent` 的 `peerDependency` 耦合和双路径维护，换来一个残缺的模型列表。失败时直接向客户端报错并记录 stderr。

#### 表格解析

`pi --list-models` 输出是人类可读固定宽表（`dist/cli/list-models.js:23-81`）：

- 列序固定：`provider  model  context  max-out  thinking  images`
- 行内用 `join("  ")`（两个空格），按 `/\s{2,}/` 切分，跳过第一列为 `provider` 的 header 行
- **取第 1、2、5 列**（`provider`、`model`、`thinking`），丢掉已压缩的 `context`/`max-out` 数值列

#### thinking levels：三级叠加，只升不降（零 SDK 依赖）

`dist/cli/list-models.js` 第 5 列 `thinking` 来自 `m.reasoning ? "yes" : "no"`；`models-store.json` 是 `FileModelsStore` 保存动态刷新 provider 目录的缓存（静态/自定义/虚拟模型不落此文件，本机为 `{}`），但若条目带 `thinkingLevelMap` 可作无 SDK 依赖的静态提精度。因此按精度从低到高三级叠加：

1. **基线（`pi --list-models` 第 5 列）**：
   - `thinking === "no"` → `["off"]`（非推理模型不再误给 5 档）
   - `thinking === "yes"` → 基础 5 档 `["off", "minimal", "low", "medium", "high"]`
2. **静态补充（可选读取 `models-store.json` 与 `models.json`，纯 `JSON.parse`）**：
   - 若某 `provider/model` 存在 `thinkingLevelMap` 对象，按与 Pi 一致的过滤规则补出 `xhigh`/`max` 或剔除显式 `null` 档位；文件缺失、格式变更或解析失败均静默降级到基线。
3. **运行期精确值（`session/new` / `session/resume`）**：
   - 子进程 RPC（`get_available_thinking_levels` / `getSessionConfiguration()`）返回真实档位后，按 `provider/model` 写入缓存并标 `precision: "exact"`。
   - 后续再跑 `pi --list-models` 时，**只更新模型增删**与尚未获得 `exact` 的新模型，**绝不降级覆盖**已有 `exact` 档位。

### 7.3 缓存作用域与失效

```ts
// key 含 agentDir、PI_ACP_PI_COMMAND 与 cwd：pi --list-models 与 RPC 会加载全局与项目 .pi/settings.json 及扩展
// 同时记录 models.json / models-store.json / settings.json / .pi/settings.json 的 mtimeMs:size 指纹自动失效
const MAX_CACHED_CATALOGS = 64
const catalogs = new Map<string, { stamp: string; pending: Promise<{ models: Model[]; defaultOptions: ConfigOption[] }> }>()
const exactThinking = new Map<string, Map<string, string[]>>()
```

规则：

| 事件 | 行为 |
| --- | --- |
| ACP 服务器启动 | **不阻塞握手**，不做启动预跑 |
| `session/options`（缓存未命中或配置文件指纹变化） | 懒加载 `pi --list-models`（cwd 传请求的 `cwd`）+ 可选静态补充；同一 key 并发请求共用 `pending` Promise 去重；缓存上限 64 个 key（FIFO 淘汰） |
| `session/options`（缓存命中且指纹未变） | 直接读缓存（不做 60 s 定时过期重跑，避免频繁起子进程与降级震荡）；按请求的 `modelId` 优先取 `exactThinking`，否则取对应模型的静态 `levels` |
| `pi --list-models` 失败 | 清理失败中的缓存占位并直接返回错误，不回退 `ModelRuntime` |
| `session/new` / `session/resume` / `session/fork` 成功 | 子进程 `getSessionConfiguration()` 返回精确 thinking levels → 写入 `exactThinking`（只升不降，**不覆盖 `currentModelId`**） |
| 缓存**模型集合**发生变化 | 向同 `(agentDir, cwd)` 其他已打开会话广播 `config_option_update`（**待补齐**，禁止因低精度刷新触发广播） |
| `session/options`（带 `sessionId`） | 校验 `sessionId`（复用 §5.3），找不到时 **MUST 返回 `-32002`**；存在则返回该会话 `session/resume` 时会拿到的 `configOptions`（已打开取活跃会话当前值，已知子会话取子会话模型/档位，未打开取 jsonl 中最后模型/档位叠加环境目录）；`availableCommands` 一期省略 |

**`resume` 的特殊处理**：`resume` 恢复的是旧会话，它的 model 可能已从 `models.json` 删除或凭据过期。其 `configOptions` 只设到该 sessionId，**不回写全局快照的 `currentModelId`**。

### 7.4 拆分"环境事实"与"会话选择"

上游把两者混在同一个 `SessionConfigOption[]` 里（`currentValue` 是数组元素的一部分）。迁移后需要拆：

- **环境事实**（可缓存、可广播）：模型集合、每个模型的可用 thinking level
- **会话选择**（每会话独立）：当前 model、当前 thinking level

否则一次 `resume` 就会把全局快照带偏。

### 7.5 Session Setup 请求的 `configOptions` 初值（上游完全忽略）

v2 规定：广告 `capabilities.session.options: {}` 即意味着**所有 session setup 请求**（`session/new`、`session/resume`、`session/fork`）都接受初始 `configOptions`。上游 `src/acp/agent.ts:288` 只处理了 `additionalDirectories`（warn）和 `mcpServers`（存起来），`configOptions` 根本没读。

实现：抽公共 helper `applyInitialConfigOptions(session, configOptions)`，供 `session/new`、`session/resume`、`session/fork` 复用，按 `configId` 映射：

| `configId` | 动作 |
| --- | --- |
| `model` | `set_model` RPC |
| `thought_level` | `set_thinking_level` RPC |
| 未知 / type 不匹配 / 值不允许 | **静默忽略**（v2 spec 要求：setup 时的非法初值忽略而非报错；对比 `session/set_config_option` 必须返回 `-32602`） |

注意：环境变量 `PI_ACP_ENABLE_EMBEDDED_CONTEXT` 控制的 `embeddedContext` 能力位保持上游行为，默认省略（启用时为 `"embeddedContext": {}`）。

---

## 8. 测试

### 8.1 分层

| 层 | 内容 | 位置 |
| --- | --- | --- |
| 单元 | 43 个上游单测迁移 | `tests/acp/`（`.mts`） |
| 架构 | 分层规则、kebab-case、无 `index.`、禁 import Pi SDK | `tests/architecture.test.mts` 扩展 |
| 集成 | 真实 `pi` 子进程 + loopback provider，验证一次完整回合 | `tests/acp/*.test.mts`（可标记 opt-in） |
| 手工冒烟 | 12 个上游 smoke 脚本 | `scripts/acp/smoke-*.mjs` |

### 8.2 架构测试变更（必须，否则红）

`tests/architecture.test.mts` 扫描 `src/**` 与 `extensions/**`，ACP 与 Pi RPC 相关分层规则（先匹配者生效）：

```ts
{ layer: "ACP core", matches: /^src\/acp\/core\//, mayImport: [/^src\/acp\/core\//, /^src\/pi-rpc\//] },
{ layer: "ACP v1 adapter", matches: /^src\/acp\/adapters\/v1\//, mayImport: [/^src\/acp\/adapters\/v1\//, /^src\/acp\/adapters\/(?:request|acp)\.ts$/, /^src\/acp\/core\//] },
{ layer: "ACP v2 adapter", matches: /^src\/acp\/adapters\/v2\//, mayImport: [/^src\/acp\/adapters\/v2\//, /^src\/acp\/adapters\/(?:request|acp)\.ts$/, /^src\/acp\/core\//] },
{ layer: "ACP shared adapters", matches: /^src\/acp\/adapters\/(?:request|acp)\.ts$/, mayImport: [/^src\/acp\/core\//] },
{ layer: "Pi MCP bootstrap", matches: /^src\/acp\/mcp-bootstrap\.ts$/, mayImport: [/^src\/shared\/child-session-context\.ts$/] },
{ layer: "acp", matches: /^src\/acp\//, mayImport: [/^src\/acp\//, /^src\/pi-rpc\//] },
{ layer: "pi rpc", matches: /^src\/pi-rpc\//, mayImport: [/^src\/pi-rpc\//] },
```

同时有两条硬禁令：
- `src/acp/**` 与 `src/pi-rpc/**` 不得 import `@earendil-works/pi-coding-agent` / `@earendil-works/pi-tui` / `@earendil-works/pi-ai`（确保随包服务零 Pi SDK 依赖）；
- `src/acp/core/**` 只允许依赖 `core/` 和 `pi-rpc/`，不得 import `@agentclientprotocol/sdk`（含 type-only import 和 SDK 子路径），且 v1/v2 适配器不得互相导入。

同时注意现有禁令：

- 文件名不得是 `index` / `utils` / `helpers` / `common` / `misc` → 上游 `src/index.ts` 必须改成 `src/acp/main.ts`
- 文件名必须 kebab-case → 上游全部满足
- `src/agents/core/**` 不得 import `@earendil-works/pi-tui` → ACP 层不涉及

### 8.3 必须新增的回归用例

| 用例 | 覆盖 |
| --- | --- |
| `session/list` 不返回子会话 | §5.1 |
| `session/delete` 清理 `subagents`/`workflows`/`worktree-sessions` | §5.2 |
| `PromptResponse.messageId` 等于 `user_message.messageId` | §6.4 |
| `session/prompt` 的 `idempotencyKey` 去重与非法值返回 `-32602` | §6.6 |
| `session/cancel` 后立刻发 `session/prompt` 串行等待 `agent_settled` | §6.5 |
| `session/set_config_option` 的 `type` 判别，以及未知 `configId`/非法值返回 `-32602` | §6.1 |
| `session/options` 不产生新会话文件；不同 cwd 缓存隔离；高精度档位不被低精度覆盖；带未知 `sessionId` 返回 `-32002` | §7.1–7.3 |
| `session/new` / `session/resume` / `session/fork` 带合法与非法 `configOptions` | §7.5 |
| `session/resume` 的 `replayFrom`（省略不重放、`start` 重放并收 `replay_complete`、非法 cursor 返回 `-32602`）且响应前必发 `state_update` | §6.1 / §6.3 |
| `initialize` 返回的 `capabilities.session.prompt` 通过 2.15.0 v2 schema 校验（对象而非布尔） | §6.2 |
| Windows spawn 不弹窗且 `%dp0%` shim 正确展开 | §4.1（Windows CI / 单测） |
| ACP 子进程环境不含 `HC_TERMINAL_ID` | §4.2 |

---

## 9. 待决项与风险

D1–D4 已用实测脚本验证（Pi 1.10.0，本机），结论已回写 §7.2/§7.3。

| # | 项 | 状态 |
| --- | --- | --- |
| D1 | `get_available_models` 与 `ModelRuntime.getAvailable()` 集合是否相等 | **已验完：不相等。** RPC / `--list-models` = 11，`ModelRuntime` = 8；差的是扩展注册的虚拟模型（`pokemon/*`）。设计已改为：以 `pi --list-models` 为唯一冷启动真源，删掉 `ModelRuntime` 回退 |
| D2 | `pi --list-models` 是否 cwd 敏感 | **已收敛：** 原 D2 仅测了 `ModelRuntime.create()`，不代表 `pi --list-models` 与 RPC（会加载项目 `.pi/settings.json` 与 `.pi/extensions/`）。缓存 key 保留 `(agentDir, cwd)`，P5 阶段补实测 |
| D3 | ~~RPC 会话的 bash 工具 schema 与 TUI 不一致~~ | **已排除：不是问题。** `registerToolExecutors()`（`src/transcript/register.ts:69`）在 UI 检查之前执行，读的是 `createPreferences()` 的结果；`preferences.ts` 与 `tools/execution.ts` 都不依赖 `hasUI`/`mode`。RPC 与 TUI 的 bash schema 一致（默认 `bashIntent: "model"`） |
| D4 | thinking levels 提取 | **已定稿：** 零 SDK 依赖三级叠加（`--list-models` 第 5 列基线 → 可选 `models-store.json`/`models.json` `thinkingLevelMap` 静态补充 → RPC `exact` 覆盖且只升不降） |
| D5 | `session/rewind` 触发 `session_before_tree` 扩展事件 | **未验，已用"不广告"绕开**（§6.1） |
| D6 | v2 SDK 仍是 draft | **锁版本管理。** 精确锁 `2.15.0`，升级前 diff `schema/v2/schema.unstable.json` |
| D7 | 同一 ACP 连接上并发 `session/prompt` | **P3 已验证（v1/v2）**：A 尚在运行时创建 B，两条 prompt 均正常完成；v2 各自返回本会话的用户消息 ID（`concurrent-session-prompts.test.mts`）。 |
| D8 | 单包 `esbuild` bundle 与插件入口兼容 | **已收口为单包随包产物（Linux 已验证）**：不再拆分 monorepo 或独立 bin，根包通过 `extensions/acp.ts` 拉起随包打包的 `dist/acp/server.mjs`（与 `dist/acp/mcp-bootstrap.mjs`）；由 `npm run check:acp-assets` 校验产物与打包清单，真实 Pi + 回环模型覆盖 v1/v2。 |

## 10. 分期实施

### P0 验收记录

- 固定迁入 `5d8c4b874f9ec0a5615d95fee9bfdcac5eef201d`；SDK 暂锁 `2.0.2`，P3 再升级。
- `npm ci`、`npm run build:acp-assets`、`npm run typecheck` 均通过。
- `npm test`：1080 通过、0 失败、1 跳过；43 个上游单测文件全部迁入并通过。另加同连接并发、独立 bin 与 opt-in 回环测试。
- Node 22.18.0 / 26.13.1 的独立 bin 握手通过；实际 tarball 安装与 Linux `pi install` 主包安装通过。
- 真实 Pi 1.10.0 + 本地回环模型：v1/v2 均完成 new → prompt → reply → close，使用隔离 HOME 和配置，不调用外部模型。
- `node scripts/acp/repro-newsession-cascade.mjs` 通过；其余上游手工冒烟脚本已迁入，未逐个执行。
- 根测试原有缺失 peer 依赖通过 `npm ci` 补齐；Pi 1.10.0 的 codemode 测试替身补上 `getPendingNamespaces()`，未改动主包运行时代码。
- Windows 无弹窗、Herdr 环境清理与子会话数据边界未验证或修复，按 P1/P2 继续。

### P1 实施与验证记录

- RPC 启动、MCP 版本探测、启动信息探测三处均传 `windowsHide: true`；`--terminal-login` 保持原行为。
- `pi-rpc/command.ts` 按请求 cwd、PATH / PATHEXT 查找 Windows launcher，支持绝对/相对路径、带空格路径、npm `%dp0%` / `%~dp0` 与直接 Node shim。脚本不存在或转发形式不受支持时保留 `cross-spawn` 回退；启动版本探测也遵守 `PI_ACP_PI_COMMAND`。
- `pi-rpc/environment.ts` 统一复制并清理 Herdr 四个变量（含大小写变体）及继承的 MCP descriptor；仅 RPC 启动重新注入本会话 descriptor，不修改父进程环境。
- `acp/paths.ts` 统一 Pi 配置目录；settings、sessions、全局 slash prompts、启动信息的 skills/prompts/extensions/settings 均使用它。
- 新增 `process-boundaries.test.mts`、`pi-paths.test.mts` 并扩展 `pi-command.test.mts`；真实 Node 子进程验证 RPC 与两种探测环境，覆盖本会话 MCP 注入/清理、父环境不变、Windows shim 展开与失败回退。
- `npm run typecheck`、独立 ACP 构建通过；全仓库测试 **1084 通过、0 失败、1 跳过**；ACP 子包测试 **286 通过、0 失败、1 跳过**。
- opt-in 真实 Pi + 本地回环模型测试通过（v1/v2）；不调用外部模型。
- **验收边界：当前为 Linux 环境，Windows 分支由模拟平台 + 真实 Node 子进程验证；Windows 桌面 newSession 无弹窗与 Herdr UI 无新增标签仍待实机验证。** 非标准 launcher 回退仍经过 shell，不能据此保证所有自定义包装脚本都无弹窗。

### P2 实施与验证记录

- `acp/pi-sessions.ts` 在目录遍历时按完整路径段排除 `subagents` / `workflows` / `worktree-sessions`，保留 `my-subagents-project` 等正常项目；不跟随扫描到的符号链接。
- ID 入口按 `/^[\w-]+$/` 校验。文件路径缓存按当前 sessions 根目录隔离，命中后检查存在性、路径及 header 身份，再读取最新标题/时间；失效重新扫描，切换 `PI_CODING_AGENT_DIR` 或 `settings.sessionDir` 时清空。不存在的 ID 不做永久负缓存。
- `acp/session-deletion.ts` 使用文件 header 的 **Pi ID** 清理同级 `subagents/<id>`、`workflows/<id>`，而非假设 ACP 映射 ID 与 Pi ID 相同。仅删除 header 的 `parentSession` 匹配父文件的 worktree 克隆；无有效 header 或属于其他父会话的文件保留。
- 隐藏子会话的直接删除返回 `-32002`，包括通过 SessionStore 别名访问；旧映射也不能绕过恢复/派生时的子会话过滤。真正不存在的 ID 仍幂等返回 `{}`。
- 删除先关闭本连接的会话进程，再清理关联数据，最后删除父 JSONL 和映射。清理出错返回错误并保留父文件/映射供重试；关联根目录为符号链接时拒绝清理。对 sessions 根目录内经符号链接祖先跳转的旧映射，也拒绝恢复/删除；正常自定义目录仍支持。
- 新增 `pi-sessions.test.mts`、`session-data-boundaries.test.mts` 共 11 个回归；包含目录过滤、缓存失效/隔离、Pi ID 别名、子会话拒删、无效 ID、失败重试、符号链接（含祖先路径）与其他会话保留。既有删除/恢复/生命周期测试继续通过。
- `npm run typecheck`、独立 ACP 构建通过；全仓库测试 **1095 通过、0 失败、1 跳过**；opt-in 真实 Pi + 本地回环模型（v1/v2）通过。
- **边界：Windows 原生符号链接测试未运行；删除不跨进程锁定其他 Pi/TUI 实例，也不删除 Git worktree 或其中的工作文件。**

### P3 实施与验证记录

- 子包和锁文件均固定 `@agentclientprotocol/sdk@2.15.0`。`connection.ts` 使用 SDK 的 `agentProtocolRouter()` 协商版本，不再预建一个 v1 agent 再为 v2 替换。
- `core/` 持有 Pi 会话、方法参数、错误与 `AgentEvent`。架构测试禁止内核导入 ACP SDK 或适配器，也禁止 v1/v2 相互导入。`configId` 为内核唯一配置标识；仅 v1 在响应和通知边界改名为 `id`。
- v1 保留认证通知、`session/load` 全量重放、`session/resume` 不重放、旧配置与终端报文。v2 使用对象能力位、带标签的普通命令和独立终端更新；`session/prompt` 返回同一次 `user_message` 的 ID。`providers/list` 只在 v1 注册。
- Linux 上 `npm run typecheck`、独立子包构建、`npm test` 均通过（**1092 通过、0 失败、1 跳过**）。跳过的是 opt-in 集成测试：已单独启用，真实 Pi 1.10.0 + 本地回环模型在两版协议上均完成 new → prompt → close → resume → fork，未调用外部模型。无 Pi 的独立 bin 握手、同连接双会话并发及配置响应/通知也已覆盖。
- 仓库测试 **1100 通过、0 失败、1 跳过**；ACP 子包测试 **301 通过、0 失败、1 跳过**。`npm run typecheck`、ACP 独立构建和 `git diff --check` 均通过。

### P5–P7 实施记录

- P5 核心路径：对象化的 `session/options` 能力位；`pi --list-models` 缓存按 agentDir/cwd 作用域生成配置选项，不启动 RPC session；可选 `sessionId` 返回活动配置或 JSONL 中保存的选择；setup 请求接受 `type: "id"` 的合法初值并忽略不支持/非法值；静态与运行期精确 thinking levels 按 modelId 只升不降。模型集合变化广播尚未实现。
- P6 增加 v2 `agent_message`、`agent_thought` 最终更新和 `tool_call_content_chunk` 流式内容；`terminal_update`/`terminal_output_chunk` 与 `plan_removed` 已有映射。v1 继续丢弃 v2 专属事件。
- P7 新增 [`docs/acp.md`](acp.md)，更新根 README；第三方许可声明已随 `dist/acp/THIRD-PARTY-NOTICES.md` 与根 `THIRD-PARTY-NOTICES.md` 保留。
- **明确限制**：模型集合变化尚未向同 cwd 其他活动 session 广播配置选项更新；请求取消会在 CLI 子进程完成后拒绝响应，当前不会因 AbortSignal 提前终止共享模型探测进程；`state_update` 暂不发 `requires_action`；多窗口/多 ACP 连接不提供跨进程 `.jsonl` 锁。

- v2 `initialize` 广告对象能力位 `status`、`title`；SDK 2.15.0 握手校验通过。v2 增加 `session/status` 与 `session/set_title`，未知会话按 `-32002` 返回，未打开会话不启动 Pi 进程。
- `session/prompt` 校验 `idempotencyKey` 长度并在连接内按会话去重；重复请求复用原消息 ID，不重复提交。请求取消在消息插入前返回 `-32800`，插入后不撤销 prompt。复用 `PiAcpSession` 的 prompt 队列与 `agent_settled` 收尾，确保 `session/cancel` 后的下一条 prompt 等待前一回合结束。
- v2 resume 支持 `{ type: "start" }` 全量重放；重放期间暂存 Pi 的实时 session updates，按序发送历史、`replay_complete`、暂存的实时更新和当前 `state_update` 快照，再返回。省略/null 不重放，不支持的 cursor 返回 `-32602`。
- `session/set_config_option` 只接受已广告 select option 中的值；未知配置、非法值和不匹配的 v2 value type 返回 `-32602`，不修改 Pi 配置。未打开会话的标题追加标准 Pi `session_info` JSONL entry，包含 entry id、parentId 与时间戳；打开会话走 `set_session_name` 并在响应前通知标题。
- 新增/扩展幂等、取消串行、resume、status/title、能力和配置验证回归。
- ACP 子包测试：**301 通过、0 失败、1 跳过**；仓库测试 **1100 通过、0 失败、1 跳过**；`npm run typecheck`、ACP 独立构建和 `git diff --check` 通过。跳过项仍为 opt-in 真实 Pi + loopback 集成测试（P3 已单独执行通过）。
- **边界：**`session/status` 的 `open` 当前按本 ACP 连接的内存会话判定；跨 ACP 连接的进程索引仍未实现，多窗口同时打开同一历史会话不提供跨进程锁。幂等 key 保留在活动 ACP 连接内存中（单会话上限 1,000 条，关闭/删除会话时清理），不跨进程重启持久化。`$/cancel_request` 由 SDK 匹配并触发 handler 的 `AbortSignal`，不注册为应用 notification。

| 阶段 | 内容 | 出口条件 |
| --- | --- | --- |
| **P0 搬运与打包** | 在根包内建立 ACP 模块；迁入 `acp/` + `pi-rpc/` + `acp/mcp-bootstrap.ts`；`.js`→`.ts`；`src/index.ts`→`src/acp/main.ts`；`esbuild` 构建 `dist/acp/server.mjs`；架构测试规则（含禁 import Pi SDK） | `npm test` 与 `npm run typecheck` 通过；上游 43 个单测全绿；`dist/acp/server.mjs` 可由插件加载 |
| **P1 进程边界** | `windowsHide` ×3；`resolveWindowsLauncher()`（`PATH` + `%dp0%`）；§4.2 环境变量清理；包内单一 `getPiAgentDir()` | Windows 上 newSession 无弹窗；ACP 子进程环境不含 Herdr 变量 |
| **P2 数据边界（已完成）** | §5.1 会话列表过滤；§5.2 删除清理（含 `worktree-sessions`）；§5.3 `findPiSession()` 校验与缓存 | 新增回归用例全绿 |
| **P3 SDK 升级与双栈解构（已完成）** | 升级 `@agentclientprotocol/sdk@2.15.0`；按 §2.3 切出 `core/` + `adapters/v1/` + `adapters/v2/`（中性 `AgentEvent`、中性方法签名、统一 `configId`、删除 `toV2SessionResponse()`）；启用 `core/**` 禁 import `@agentclientprotocol/sdk` 架构规则 | v1 与 v2 单测全绿；`core/**` 零 SDK 协议类型依赖；`adapters/v1/` 冻结 |
| **P4 协议修正（已完成）** | §6.2 `capabilities` 对象化（去布尔值、下掉 `providers/list`、不发 `skill` 命令变体）；§6.4 `messageId`；§6.5 取消后通过 session prompt 队列等待 `agent_settled`；§6.6 `idempotencyKey` 与 `$/cancel_request`；`session/resume`（`replayFrom` + `replay_complete` + 必发 `state_update`）；`session/set_config_option`（`type` 判别 + `-32602`）；`session/status`；`session/set_title`（返回 `{ title }` + 未打开直接写 jsonl） | 协议矩阵对应行打勾；`initialize` 响应通过 2.15.0 zod/schema 校验 |
| **P5 options（核心路径已实现）** | §7 核心路径（session/options + setup configOptions + 三档 thinking 精度升级）；模型集合变化广播 / 取消探测清理列为已知限制 | 核心路径覆盖；model-set sibling 广播待补齐 |
| **P6 update 变体（已完成）** | `agent_message`/`terminal_*`/`tool_call_content_chunk`/`plan_removed` | 更新映射表对应行打勾 |
| **P7 文档（已完成）** | `docs/acp.md`（用户向）、README 一节、`THIRD-PARTY-NOTICES.md` 加 pi-acp（MIT，Sergii Kozak） | — |

**不做**：`archive`、`rewind`、`auth/*`、`providers/set`、`tool_call/cancel`、`additionalDirectories` 真多根、`session/systemPrompt`。

---

## 11. 文档与许可

- `README.md` 链接 ACP 用户指南 [`docs/acp.md`](acp.md)；本文记录协议实现与边界。
- `THIRD-PARTY-NOTICES.md` 与 ACP 子包许可文件已包含 pi-acp（MIT，Sergii Kozak）的声明。

```
pi-acp — MIT License
Copyright (c) Sergii Kozak
https://github.com/razorbackdb/pi-acp
```

- 环境变量保留上游命名（`PI_ACP_*`），不改成 `PI_TACHIKOMA_*`：这些是 ACP 客户端 `env` 里的用户可见配置项，改名会造成迁移噪音。若将来统一，需在 `src/shared/legacy-names.ts` 登记。

---

## 12. 证据索引

| 结论 | 位置 |
| --- | --- |
| 上游只给 taskkill 传了 `windowsHide` | `src/pi-rpc/version.ts:42`，对比 `process.ts:303` |
| 上游递归扫描会话目录 | `src/acp/pi-sessions.ts:52,266` |
| 上游 `deleteSession` 只删 jsonl | `src/acp/agent.ts:757` |
| 上游 v2 能力位残缺 | `src/acp/v2/connection.ts:23` |
| `messageId` 取的是 assistant id | `src/acp/v2/connection.ts:104-118` |
| `session/new` 忽略 `configOptions` | `src/acp/agent.ts:288-300` |
| `--list-models` 直接转调 `getAvailable()`，但**先加载扩展** | `dist/cli/list-models.js:23`、`dist/main.js:810-813` |
| `--list-models` 走 no-session 快速路径 | `dist/main.js:94-95`、`:326` |
| `formatTokenCount()` 压缩数值 | `dist/cli/list-models.js:9-20` |
| `enabledModels` 是模型范围的设置键 | `docs/settings.md:18` |
| thinking level 的实际计算 | `pi-ai` bundle 的 `getSupportedThinkingLevels`；RPC 侧 `dist/core/agent-session.js:2308` |
| `session/options` 的 spec 约束 | ACP v2 schema `SessionOptionsRequest.description` |
| `SessionManager.findById()` 不递归且按 `cwd` 过滤 | `dist/core/session-manager.js:1467-1482` |
| `models-store.json` 仅存动态刷新 provider 目录 | `dist/core/models-store.js:24-34`（`FileModelsStore`） |
| RPC 模式下 extension 已整体降级 | `src/transcript/register.ts:70-71` |
| 子会话目录结构 | `src/agents/suite.ts:229`、`src/agents/core/recovery.ts:29-48` |
| Herdr 桥接只看环境变量 | `src/agents/herdr/transport.ts:51`、`bridge.ts:104` |
