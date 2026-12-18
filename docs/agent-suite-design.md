# pi-tachikoma Agent Suite 设计：对齐 Claude Code 的子 agent / Agent Teams / Workflow

这是以 Pi 1.6.0 为基准的原始设计稿，不是当前发布状态。原实施顺序见[同期计划](agent-suite-implementation-plan.md)；本稿示意图中的 `domain/` 后来迁为 `src/agents/core/`。现行目录、UI 和验证结果见 [UI 迁移计划](ui-migration-plan.md)。原设计核对基准：Claude Code 官方文档（文中出现的最高版本号为 v2.1.327）、Pi 1.6.0、pi-tachikoma 1.0.0。

本文所列的内置研究预设、Herdr 桌面侧栏和面板是当时的设计范围；现行包不附带研究预设，桌面界面由独立插件维护。

文中三种标记：**[CC]** 为官方文档核实的事实，**[设计]** 为本方案的取舍，**[待验证]** 为动手前必须先试的假设。

## 1. 结论

pi-tachikoma 自己实现一套与 Claude Code 同名同参的工具和命令。实现分三层：

1. **核心层**，与后端无关：agent 定义、运行登记、策略、邮箱、任务列表、team、workflow 引擎。
2. **两个抽象，同时定义**：
   - 功能抽象 `AgentExecutor`：怎么启动、转向、中断、停止、恢复一个 agent。
   - 展示抽象 `AgentPresenter`：怎么把 agent 和 workflow 给用户看，怎么把用户的操作交回核心层。
3. **两个后端，各自实现这两个抽象**：
   - 进程内后端：用 Pi SDK 的 `createAgentSession()` 执行；用 Pi TUI 里的 agent 面板、转录查看器、workflow 视图展示。
   - Herdr 后端：用现有的 `hc run` 子进程执行；普通子 agent 用侧栏树和 panel 切换展示。Agent Teams 默认主会话在左侧、所有团队子 agent 在右侧同一列等高纵向拆分显示。

工具和命令只和核心层打交道，不知道后端是谁。Claude Code 的 teammate 也分两种运行和显示方式：in-process 和 split-pane（tmux/iTerm2），由 `teammateMode` 选择 **[CC]**。

做完后 `@tintinweb/pi-subagents` 不再需要安装。

## 2. Claude Code 实际有什么

你说的三类基本对，补两点：第 2 类的正式名称是 **Agent Teams**；官方把并行方式分成五种 **[CC]**：

| 方式 | 谁持有计划 | 本方案 |
| --- | --- | --- |
| Subagents | Claude 逐轮决定 | 实现 |
| Agent Teams（实验性，默认关闭） | lead 逐轮决定，共享任务列表 + 互发消息 | 实现 |
| Dynamic Workflows | 脚本 | 实现 |
| Agent view（`claude agents`、`/background`、后台会话守护进程） | 用户自己派发 | 不实现，Herdr 侧边栏承担同样角色 |
| Projects（云端线程） | 云端 | 不实现 |

三类的关键差别 **[CC]**：

| | Subagents | Agent Teams | Workflows |
| --- | --- | --- | --- |
| 中间结果在哪 | 父会话上下文 | 共享任务列表 | 脚本变量 |
| 规模 | 每轮几个 | 少量长期存活的同伴 | 每次运行几十到几百，上限 1,000 |
| 结果去向 | 返回调用者 | 同伴互发消息，空闲时通知 lead | 只把最终结果给主会话 |
| 被打断后 | 重跑该轮 | 同伴继续跑 | 同一会话内可续跑 |

## 3. 现状与差距

现在 `extensions/agents.ts` 是一个路由器，按环境三选一：

| 环境 | 后端 | 工具 |
| --- | --- | --- |
| Windows + Herdr Core | 内置（`core.ts`） | `core_subagent`、`core_subagent_interrupt/cancel/resume`、`core_subagents_list` |
| 其他 Herdr | `pi-herdr-agents` | `subagent`、`subagent_*` |
| 普通终端 | `@tintinweb/pi-subagents` | `Agent`、`SubagentWorkflow`、`get_subagent_result`、`steer_subagent` |

问题：三套参数互不兼容；内置后端只有后台子 agent；没有 fork、命名寻址、嵌套、worktree 隔离、消息、任务列表、team、workflow；普通终端完全依赖外部插件。

规模参考：tintinweb 的 `src/` 共 26,360 行，其中 workflow 约 7,700 行、UI 约 5,900 行，只覆盖进程内的 subagent + workflow，没有 team，也没有后端抽象。pi-tachikoma 的 `extensions/agents/` 目前 824 行。这是一次大改，必须分期。

## 4. 架构：功能和展示各一个抽象，两个后端分别实现

### 4.1 分层

```text
  工具  Agent / SendMessage / TaskStop / Workflow / Task* ...
  命令  /agents /tasks /subtask /workflows /list-agents ...
                          │
 ┌────────────────────────┴─────────────────────────────┐
 │ 核心层（与后端无关）                                  │
 │ definitions · registry · policy · mailbox · tasks     │
 │ team · worktree · workflow 引擎 · 视图模型            │
 └──────────┬──────────────────────────────┬────────────┘
     功能抽象 AgentExecutor          展示抽象 AgentPresenter
            │                              │
 ┌──────────┴──────────────────────────────┴────────────┐
 │ 进程内后端                                            │
 │   执行：createAgentSession()                          │
 │   展示：Pi TUI 面板 / 转录查看器 / workflow 视图      │
 ├───────────────────────────────────────────────────────┤
 │ Herdr 后端                                            │
 │   执行：hc run + core-child.ts                        │
 │   展示：侧栏 agent 树 / terminal.show 切换 panel      │
 └───────────────────────────────────────────────────────┘
```

目录按这个结构组织：

```text
src/agents/
  contracts.ts            两个抽象和视图模型的类型，没有实现
  suite.ts                组合根：选后端，注册工具和命令
  domain/                 核心层：definitions registry policy mailbox task-board team worktree
                          view-model workflow/（引擎、worker、日志、保存）
  backends/in-process/    executor.ts presenter.ts ui/（面板、查看器、workflow 视图）
  backends/herdr/         executor.ts（原 core.ts）child* bootstrap protocol presenter.ts
  tools/  commands/
herdr/mods/               Herdr 侧的展示代码（已有）
```

### 4.2 功能抽象 [设计]

```ts
interface AgentExecutor {
  readonly backend: "in-process" | "herdr";
  start(spec: AgentSpec): Promise<AgentHandle>;
  resume(record: AgentRecord, message: string): Promise<AgentHandle>;
}

interface AgentHandle {
  readonly id: string;
  deliver(message: AgentMessage): Promise<void>; // 运行中转向，或排到本轮之后
  interrupt(): Promise<void>;                     // 中断当前轮，会话保留
  stop(): Promise<void>;                          // 终止，确认退出后才 resolve
  readonly settled: Promise<AgentOutcome>;        // completed | failed | stopped，可带 partial
  onEvent(listener: (event: AgentEvent) => void): () => void; // 工具调用、token、状态变化
}
```

模型、工具集、信任、嵌套深度都由 `domain/policy.ts` 用纯函数算好，写进 `AgentSpec` 再交给执行器。执行器只负责"在哪跑"，不做任何策略判断。

### 4.3 展示抽象 [设计]

展示抽象由三部分组成：一份后端无关的**视图模型**，一个**展示器接口**，一组**用户操作**。

视图模型由核心层根据登记表生成，两个后端渲染的是同一份数据：

```ts
type AgentState = "starting" | "running" | "idle" | "interrupted" | "completed" | "failed" | "stopped";

interface AgentView {
  id: string; name: string; backend: "in-process" | "herdr";
  kind: "subagent" | "fork" | "teammate" | "workflow-agent";
  type: string; description: string; color?: string; model: string;
  parentId?: string; descendantCount: number;
  state: AgentState; partial?: boolean; attempt?: number;
  activity?: string;              // 当前在做什么，如 "read src/auth/token.ts"
  toolCount: number; tokens: number; startedAt: number; endedAt?: number;
  error?: string;
}

interface WorkflowView {
  runId: string; name: string; description: string;
  state: "running" | "paused" | "completed" | "failed" | "stopped";
  phases: Array<{ title: string; total: number; done: number; running: number; failed: number; agentIds: string[] }>;
  agentTotal: number; agentDone: number; tokens: number; startedAt: number;
  logs: string[]; warning?: string; // 如 "Large workflow"
}

interface SuiteSnapshot { agents: AgentView[]; workflows: WorkflowView[]; tasks: TaskView[]; }
```

展示器接口：

```ts
interface AgentPresenter {
  readonly backend: "in-process" | "herdr";
  update(snapshot: SuiteSnapshot): void;        // 状态变化时由核心层调用，已节流
  open(target: ViewTarget): Promise<boolean>;   // 打开详情；不归自己管时返回 false
  dispose(): void;
}

type ViewTarget =
  | { agent: string }
  | { workflow: string; phase?: string; agent?: string }
  | { list: "tasks" | "workflows" | "agents" };
```

用户操作由展示器调用，统一回到核心层，展示器不直接碰执行器：

```ts
interface SuiteActions {
  stop(agentId: string): Promise<void>;
  interrupt(agentId: string): Promise<void>;
  message(agentId: string, text: string): Promise<void>;
  dismiss(agentId: string): void;
  pauseWorkflow(runId: string): void;
  resumeWorkflow(runId: string): void;
  stopWorkflow(runId: string): Promise<void>;
  restartWorkflowAgent(runId: string, agentId: string): void;
  saveWorkflow(runId: string, scope: "project" | "user"): Promise<string>;
}
```

这样做的结果：`/tasks` 按 `x` 和模型调用 `TaskStop` 走的是同一条路径；加第三个后端只需要实现这两个接口。

### 4.4 两个后端的实现对照

功能：

| 功能 | 进程内后端 | Herdr 后端 |
| --- | --- | --- |
| 启动 | 父进程内 `createAgentSession()` | `hc run --parent …` 启动 `core-child.ts` |
| 转向和后续消息 | 会话的 `steer()` / `followUp()` | 写入邮箱文件，子扩展监听后注入 |
| 中断当前轮 | 会话的 `abort()` | `hc keys <终端> esc` |
| 停止 | `dispose()` | `hc kill`，等退出码确认 |
| 恢复 | 用保存的会话文件重开 | 现有的带互斥锁的恢复 |
| 进度事件 | `session.subscribe()` | 活动文件，需要补上工具计数和 token |
| 凭据 | 共用父进程的模型运行时 | 现有的一次性 bootstrap 通道 |
| 非交互模式（`-p`、RPC、JSON） | 支持 | 不支持 |
| 父进程退出后继续跑 | 否 | 是 |
| 崩溃隔离 | 无 | 有 |
| fork 完整对话、结构化输出 | 支持 | 首版不做 |

展示：

| 视图 | 进程内后端 | Herdr 后端 |
| --- | --- | --- |
| agent 列表 | 输入框下方的面板（5.2） | 侧栏 Agents 树，按 Core `parent` 成树（已有） |
| agent 状态 | 行内图标、当前活动、计数 | Pi 自己上报的状态，侧栏显示 working / blocked / idle（已有） |
| agent 详情 | 转录查看器（5.3） | `terminal.show` 把该终端换进当前 panel（已有） |
| 给 agent 发消息 | 查看器底部输入框 | 切到该终端直接打字 |
| 停止 | 面板或 `/tasks` 里按 `x` | `/tasks` 里按 `x`；或在 Herdr 里关闭终端，监控器发现退出 |
| 结束后 | 成功的行立即移除，失败和被停的保留 30 秒 | 确认退出后清理终端（已有） |
| workflow | 汇总行加 `/workflows` 视图（5.5） | 不单独实现，见 4.5 |

Herdr 后端现有的保证全部保留：退出码确认、所有权标签、不确定的启动不自动重试、摘要 16 KB 上限、恢复互斥锁、凭据不落盘、8 个未结束启动上限。

### 4.5 后端选择，展示跟随执行 [设计]

设置 `agents.backend`：`auto`（默认）、`in-process`、`herdr`，对应 Claude Code 的 `teammateMode`。`auto` 的规则（已确认：在 Herdr 里，子 agent 和 teammate 都和现在一样用 Herdr 命令开终端进程）：

| 种类 | 普通终端 | Herdr |
| --- | --- | --- |
| 子 agent（后台，默认） | 进程内 | Herdr |
| 子 agent（前台等待） | 进程内 | Herdr，工具调用等到结果返回 |
| fork | 进程内 | 进程内 |
| teammate | 进程内 | Herdr |
| workflow 内的 agent | 进程内 | 进程内 |

三条规则：

1. **谁执行，谁展示。** 每个 agent 只出现在执行它的那个后端的展示里，不会重复。Herdr 会话里两个展示器同时在：Herdr 终端里的 agent 在侧栏，进程内的 agent 在 Pi 的面板。这延续了现在"提示栏上方不重复显示侧栏已有的子代理"的决定。
2. **workflow 永远进程内执行，所以永远用进程内的展示。** 默认 16 并发、单次上限 1,000 个 agent，每个都开一个 Pi 进程和终端不现实。在 Herdr 里，workflow 视图显示在发起它的那个终端里，侧栏只看到该终端在工作。
3. **命令是统一的。** `/tasks`、`/workflows` 显示完整快照，包含两个后端的条目；按 Enter 时核心层把 `open()` 交给拥有该条目的展示器，进程内的打开查看器，Herdr 的切换 panel。

Herdr 终端里的 agent 本身是一个完整的 Pi，它自己再派生的 agent 用进程内后端，显示在它自己终端的面板里。

非 Windows 的 Herdr 在 Herdr 后端验证之前按普通终端处理。

### 4.6 怎么保证两个后端行为一致 [设计]

- **执行器合约测试**：同一组用例对两个执行器各跑一遍，覆盖启动、转向、中断、停止、恢复、结果送达一次、退出确认。
- **展示器用固定快照测试**：进程内的每个视图是 `render(snapshot, width) → string[]` 的纯函数，用固定的 `SuiteSnapshot` 断言输出。
- **视图模型只在核心层生成**，后端不能自己加字段。某个后端拿不到的数据（如 Herdr 子进程的 token 数）在视图模型里留空，由展示器决定不显示。

## 5. 展示设计

### 5.1 进程内后端能用的 Pi 接口

| 接口 | 用途 |
| --- | --- |
| `ctx.ui.setWidget(key, 组件工厂, { placement: "belowEditor" })` | agent 面板、workflow 汇总行 |
| `ctx.ui.onTerminalInput()` | 空输入框按 `↓` 进入面板，面板内的按键 |
| `ctx.ui.custom(工厂, { overlay: true })` | 转录查看器、`/tasks`、`/workflows` |
| 工具的 `renderCall` / `renderResult` | 对话流里 `Agent`、`Workflow` 调用的卡片 |
| `pi.registerMessageRenderer()` | 后台结果通知的卡片 |
| `ctx.ui.addAutocompleteProvider()` | `@名字` 补全 |

tintinweb 的 `fleet-list.ts` 用同样的三个接口（`setWidget` 的 `belowEditor`、`onTerminalInput`、overlay）做出了空输入框按 `↓` 进入列表的效果，所以可行。tachikoma 自己嵌在输入框上边框里的用量显示用的是另一套机制，结构上不冲突（见 12.1）。

状态图标，所有视图共用：

| 图标 | 状态 |
| --- | --- |
| `⠋`（动画） | starting、running |
| `◌` | idle（teammate 等消息）、排队 |
| `⏸` | interrupted、workflow 暂停 |
| `✔` | completed |
| `✗` | failed |
| `■` | stopped |

### 5.2 agent 面板

位置在输入框下方、页脚上方。没有进程内 agent 和 workflow 时不显示。

```text
───────────────────────────────────────────── 296k (59%) ──
> _
────────────────────────────────────────────────────────────
  ● main
  ⠋ reviewer      code-reviewer · read src/auth/token.ts · 12 tool uses · 18.4k tokens · 42s
  ⠋ ├ verify-1    Explorer · grep "verify" · 3 tool uses · 9s
  ✗ └ verify-2    failed: model is not authenticated
  ◌ researcher    teammate · idle                                      (+2)
  ⠋ audit-routes  workflow · Audit 11/38 · 12/40 agents · 210k · 1m12s
  ↓ select
~/proj (main)                                    sonnet • high
```

行为：

- **进入和退出**：空输入框按 `↓` 进入，光标 `❯` 出现在选中行；`Esc` 回到输入框 **[CC]**。
- **按键** **[CC]**：`↑`/`↓` 移动；`Enter` 打开转录查看器，workflow 行打开 workflow 视图；`x` 停止运行中的行，或移除已结束的行。
- **树**：嵌套 agent 缩进显示在父行下。被折叠的后代用 `(+N)` 计数 **[CC]**。
- **结束后** **[CC]**：成功的行立即移除，页脚显示 30 秒 `/tasks 查看子 agent`；失败和被停的行保留 30 秒。
- **空闲 teammate** **[CC]**：超过 3 个空闲时，多出的折叠成一行 `N 个空闲 agent`，选中按 Enter 展开；全部空闲 30 秒后隐藏，下次活动时重新出现。
- **行数上限 [设计]**：最多 8 行，超出时折叠成 `… 还有 N 个，/tasks 查看全部`。运行中的优先于空闲的。
- **`main` 行**：标 `●` 表示当前看的是主会话；打开某个 agent 的查看器后 `●` 移到那一行。
- **颜色**：名字用定义文件里的 `color`。

### 5.3 转录查看器

全高浮层，实时跟随该 agent 的会话事件。

```text
╭ reviewer · code-reviewer · sonnet · running · 12 tool uses · 18.4k tokens · 42s ─╮
│ ▸ Task                                                                       │
│   Review token validation and expiry handling in src/auth.                   │
│                                                                              │
│ ● First, find where token validation starts.                                 │
│   ⎿ read src/auth/token.ts                                                   │
│   ⎿ grep "verify" (14 matches)                                               │
│ ● verifyToken does not check exp…                                            │
│   ⠋ read src/auth/session.ts                                                 │
├──────────────────────────────────────────────────────────────────────────────┤
│ > Message reviewer                                                           │
╰ ⏎ send · ctrl+c interrupt · pgup/pgdn scroll · esc back ──────────────────────╯
```

- 底部输入框发出的文字走 `SuiteActions.message()`：agent 在跑就转向，已结束就恢复 **[CC]**。
- agent 结束后查看器保持打开 **[CC]**。
- 查看器打开时，`/compact`、`/clear` 这类命令作用于主会话，执行前要确认 **[CC]**。
- 用户手动停掉的 agent 不会被模型的消息自动恢复，但用户在这里打字可以恢复它 **[CC]**。

### 5.4 `/tasks`

```text
Background tasks
  running
❯ ⠋ reviewer       subagent · code-reviewer          42s    18.4k
  ⠋ audit-routes   workflow · Audit 11/38           1m12s    210k
  ◌ researcher     teammate · idle                     5m     64k
  ⠋ worker-3       subagent · Herdr terminal            2m
  finished
  ✔ explore-1      subagent · Explorer                  18s      9k
  ■ verify-2       subagent · stopped
↑↓ select · ⏎ open · x stop · esc close
```

- 这是统一命令，列出两个后端的全部条目。Herdr 终端里的条目标注来源，token 一列留空。
- 已完成的排在运行中的下面，保留 30 秒，发过消息的保留更久 **[CC]**。更早结束的收进"本会话更早的"一行，可以重新打开转录 **[CC]**。
- Enter：进程内的条目打开查看器；Herdr 的条目触发侧栏模块现有的 `panel:<终端>` 命令，把它换进当前 panel。

### 5.5 workflow 视图

三层：运行 → 阶段 → agent，对应上游 `/workflows` 的进度视图 **[CC]**。状态、表头、按键提示和示例输出统一用英文；文档说明保持中文。只有一个运行时 `/workflows` 跳过列表直接打开它 **[CC]**。

**汇总行**在 agent 面板里，一个运行一行（见 5.2）。超过 25 个 agent 时行尾加 `⚠ Large workflow` **[CC]**。

**运行视图**：

```text
audit-routes · Audit route authorization
running · 12/40 agents · 210k tokens · 1m12s                    ⚠ Large workflow
  Found 41 route files

  Phase               Done   Running   Failed
  ✔ Discover          1/1
❯ ⠋ Audit            11/38      16        1
  ◌ Verify            0/1

↑↓ select · ⏎/→ open · p pause · x stop run · s save as command · esc close
```

`log()` 的输出显示在阶段表上方 **[CC]**。没有在 `meta.phases` 里声明的 `phase()` 标题自成一组 **[CC]**。

**阶段视图**：

```text
audit-routes › Audit                                   filter: all · 11/38
❯ ✔ src/routes/user.ts             Explorer · 9 tool uses · 14k tokens · 31s
  ⠋ src/routes/admin.ts (attempt 2) Explorer · 4 tool uses · 12s
  ✗ src/routes/pay.ts              stalled after 6 attempts
  ◌ src/routes/report.ts           queued

↑↓ select · ⏎/→ details · f filter · x stop agent · r restart · esc/← back
```

每行的名字来自 `agent()` 的 `label`。停滞后重启的行加 `(retry N)` **[CC]**。`f` 在全部、运行中、失败、完成之间循环 **[CC]**。

**agent 详情**：

```text
audit-routes › Audit › src/routes/admin.ts            running · attempt 2
Prompt
  Audit authorization checks in src/routes/admin.ts.
Recent tool calls
  ✔ read src/routes/admin.ts
  ⠋ grep "requireAuth"
Result
  (no result yet)

⏎ expand · j/k scroll · x stop · r restart · esc/← back
```

按 Enter 展开后提示和结果显示全文，每个工具调用显示入参和结果开头 **[CC]**。agent 自己有任务列表时一并显示 **[CC]**。

按键汇总 **[CC]**：

| 键 | 动作 |
| --- | --- |
| `↑` / `↓` | 选择阶段或 agent |
| `Enter` 或 `→` | 进入阶段，再进入 agent 详情；在详情里是展开和收起 |
| `Esc` 或 `←` | 返回上一层 |
| `j` / `k` | 详情内滚动 |
| `f` | 按状态过滤 |
| `p` | 暂停或继续运行 |
| `x` | 停止选中的 agent；焦点在运行上时停止整个 workflow |
| `r` | 重启选中的运行中 agent |
| `s` | 保存脚本为命令，对话框里 Tab 切换项目级和用户级 |

**权限适配（用户已确认）**：沿用 Pi 活动工具、项目可信状态及模型范围，不新增 tachikoma 审批弹窗、许可缓存或非交互授权设置。Workflow 调用本身接受与其他工具相同的 Pi 策略；查看脚本是可选操作，不是第二套批准流程。

### 5.6 对话流里的卡片

已实现，文案按 Claude Code 的英文样式，逐项见 [agent-backends.md](agent-backends.md) 的“对话流里的展示”。下表是设计时的草案。

| 位置 | 内容 |
| --- | --- |
| `Agent` 工具调用（后台） | 一行：`⠋ reviewer（code-reviewer）审查鉴权逻辑 · 后台运行` |
| `Agent` 工具调用（前台） | 运行时显示当前活动和计数，结束后显示结果前几行 |
| `Workflow` 工具调用 | 一行：名字、阶段列表、`Running in the background (/workflows to view)` |
| 后台结果通知 | 一行：`✔ reviewer 完成 · 12 工具 · 18.4k · 42s`，可展开看全文 |
| 收到 agent 消息 | 一行暗色预览：`› 来自 @researcher：迁移已完成`，可展开 **[CC]** |

### 5.7 非 TUI 模式的降级

| 模式 | 面板 | 详情视图 | 审批 |
| --- | --- | --- | --- |
| TUI | 完整 | 完整 | Pi 现有工具策略 |
| RPC | 纯文本列表 | `/tasks`、`/workflows` 文本命令 | Pi 现有工具策略 |
| `-p`、JSON | 无 | 结果进入日志/输出 | Pi 现有工具策略 |

### 5.8 Herdr 后端的展示

侧栏树、点击切换 panel、"返回原面板"按钮在当时的桌面实现中已验证（现在由独立插件维护）。普通子 agent 保持该展示方式。**Agent Teams 在 Herdr 后端默认采用拆分布局：主会话留在左侧，团队里的所有子 agent 在右侧同一列等高排列，每个 agent 一个 panel；新增成员追加到右列，关闭成员移除它自己的 panel。** 该规则只适用于 Herdr，进程内后端继续使用 Pi 终端内的列表和查看器；Workflow 也维持进程内展示。需要补的：

- **启动时带上角色信息**：给终端加标签 `tachikoma_kind`（subagent / teammate）和 `tachikoma_name`，侧栏据此区分 teammate 和普通子 agent。
- **空闲的 teammate**：终端保持打开（现有的 `interactive` 行为），侧栏显示 idle。
- **从 Pi 这边打开**：`/tasks` 里对 Herdr 条目按 Enter，调用侧栏模块现有的 `panel:<终端>` 命令。
- **workflow**：不做 Herdr 侧的视图（已确认）。以后要做的话，`hc label` 可以在运行期把进度写到发起终端的标签上。

## 6. 工具

### 6.1 父会话工具

参数名照搬 Claude Code **[CC]**，"Pi 侧适配"一列是 **[设计]**。

| 工具 | Claude Code 入参 | Pi 侧适配 | 期 |
| --- | --- | --- | --- |
| `Agent` | `description`、`prompt`、`subagent_type?`、`model?`、`effort?`、`run_in_background?`、`name?`、`isolation?` | `model` 接受 `inherit`、精确的 `provider/model-id`、或设置里定义的别名（Claude Code 的枚举是 `sonnet/opus/haiku/fable`，Pi 是多供应商）。`effort` 映射到 Pi 的 thinking 级别。`isolation` 只支持 `worktree`，`remote` 报错。已废弃的 `team_name`、`mode` 不收 | 1 |
| `SendMessage` | `to`、`summary?`；正文字段名公开文档没有列出，暂定 `message` | `to` 为 agent ID 或名字。目标在跑则转向，已结束则以同一 ID 在后台恢复。team 协议消息见 9.2 | 1 |
| `TaskStop` | `task_id` | 接受 agent ID、名字、workflow 运行的任务 ID | 1 |
| `ListAgents` | 公开文档没有列出入参，按无参处理 | 列出本会话的子 agent 和 teammate。其他会话、云端会话不列 | 1 |
| `EnterWorktree` | `name?`、`path?`（互斥） | 目录用 `.pi/worktrees/` | 2 |
| `ExitWorktree` | `action: keep \| remove`、`discard_changes?` | 同 | 2 |
| `Workflow` | `script?`、`name?`、`scriptPath?`、`args?`、`resumeFromRunId?` | 三者至少一个；`scriptPath` 优先。`title`、`description` 上游已忽略，不收 | 4 |
| `TaskCreate` | `subject`、`description`、`activeForm?`、`metadata?` | 仅在启用 team 或 `agents.tasks` 时注册，省上下文 | 3 |
| `TaskUpdate` | `taskId`、`status?`、`subject?`、`description?`、`activeForm?`、`addBlocks?`、`addBlockedBy?`、`owner?`、`metadata?` | `status` 含 `deleted` | 3 |
| `TaskGet` / `TaskList` | `taskId` / 无 | 同 | 3 |

`Agent` 的返回值按 `status` 区分 **[CC]**：前台是 `completed`（`agentId`、`content`、token 和工具计数），后台是 `async_launched`（`agentId`、`outputFile`），结果随后以通知送达。`Workflow` 立即返回 `async_launched`（`taskId`、`runId`、`workflowName`、`scriptPath`、`transcriptDir`）；脚本语法错误时同样是 `async_launched` 但带 `error`，表示没有启动。

### 6.2 子会话工具 [设计]

| 角色 | 工具集 |
| --- | --- |
| 普通子 agent | 定义里的 `tools` 减去 `disallowedTools`，再与父会话的活动工具集取交集。未到深度上限时加 `Agent` |
| fork | 与父会话相同，但不能再 fork |
| teammate | 同普通子 agent，另加 `SendMessage` 和四个 Task 工具，即使定义里禁用了也保留 **[CC]**。不能再创建 teammate |
| workflow agent | 同普通子 agent，不给 `Workflow` |

### 6.3 现有工具的去向

| 现有 | 之后 |
| --- | --- |
| `core_subagent` | `Agent` |
| `core_subagent_cancel` | `TaskStop` |
| `core_subagent_resume` | 对已结束的 agent 调 `SendMessage` |
| `core_subagents_list` | `ListAgents` |
| `core_subagent_interrupt` | 从模型工具里移除，改成 `/tasks` 里的按键。Claude Code 没有给模型的中断工具，纠偏用 `SendMessage` |
| 子进程的 `core_subagent_done` | 保留为Herdr 后端内部协议。默认以最后一条助手消息作为结果 |
| 子进程的 `core_caller_ping` | 移除。子 agent 把问题作为结果返回，父会话用 `SendMessage` 恢复它 |
| `cwd`、`tools`、`systemPrompt`、`interactive` 调用参数 | 移到 agent 定义文件；`interactive` 的语义由 teammate 承担 |

### 6.4 明确不做

| 项 | 原因 |
| --- | --- |
| `TaskOutput` | 上游 v2.1.277 已删除，改为用 `Read` 读输出文件 **[CC]** |
| `Monitor`、`CronCreate/Delete/List`、`ScheduleWakeup` | 属于后台命令和定时任务，不是 agent 编排 |
| `isolation: "remote"`、`RemoteTrigger`、跨机器消息 | 依赖 Anthropic 云端 |
| `SubagentHandback` | 上游只在 auto 权限模式下提供，并由分类器审查；Pi 没有对应机制 |
| `permissionMode`、按权限模式弹审批 | Pi 没有权限模式，默认不逐次审批工具调用。能约束的只有工具白名单和项目信任 |
| teammate 的 plan 审批 | 依赖 plan mode，Pi 没有 |
| 用量上限自动暂停/续跑 | 只针对 claude.ai 订阅 |

## 7. 命令

| 命令 | Claude Code 行为 [CC] | 本方案 [设计] | 期 |
| --- | --- | --- | --- |
| `/agents` | 提示去哪里编辑定义文件（v2.1.197 之前是交互式管理界面） | 列出所有定义及来源（内置 / 用户 / 项目），给出路径 | 1 |
| `/tasks`（别名 `/bashes`） | 查看和管理本会话的后台工作，含已结束的子 agent | 列出子 agent、teammate、workflow 运行。Enter 打开转录或切换到该 Herdr 终端，`x` 停止 | 1 |
| `/list-agents`（别名 `/peers`） | 列出可以发消息的对象及其名字 | 同，范围限本会话 | 1 |
| `/agent-backend` | 无 | 保留，改为显示当前的后端选择 | 1 |
| `/subtask <task>` | 启动 fork 子 agent，继承完整对话，后台运行 | 同 | 2 |
| `/fork [prompt]` | 把对话复制成一个新的后台会话 | **不覆盖**。Pi 自带 `/fork`（会话树分叉）和 `/clone`，语义不同 | - |
| `/workflows` | 运行列表和进度视图。`p` 暂停/继续，`x` 停止，`r` 重启选中 agent，`s` 保存为命令，`f` 按状态过滤 | 同 | 4 |
| `/workflow-authoring` | 加载脚本编写参考（内置 skill） | pi-tachikoma 自带同名 skill | 4 |
| `/deep-research <question>` | 内置 workflow：多角度搜索、交叉核对、带引用的报告 | 同。需要会话里有网页搜索工具，否则禁用并说明 | 4 |
| `/<name>` | 保存的 workflow 自动成为命令 | 同，从 `.pi/workflows/` 和 `~/.pi/agent/workflows/` 加载 | 4 |
| `/effort ultracode [on\|off]` | 本会话对每个实质任务自动规划 workflow | Pi 没有 `/effort`（有 `/thinking`）。新增 `/effort`：级别参数转给 thinking，`ultracode` 切换开关 | 4 |
| `/batch <instruction>` | skill：拆成 5–30 个 worktree 隔离的子 agent | 用户调用的 skill，由同名命令加载；只用现有的 `Agent` 与 worktree 隔离，不自行推送或开 PR | 5 |
| `/background`、`/stop`、`claude agents` 等 | Agent view | 不做 | - |

命令行参数用 `pi.registerFlag` 注册：`--agents <json>`（本次会话的定义，优先级高于文件）、`--agent <name>`（主会话以某个定义运行）、`--teammate-mode`。期 5 已实现，行为见 [agent-backends.md](agent-backends.md) 的“主会话以定义运行”。与 Claude Code 的差别：`--agents` 不接受文件路径；没有 `agent` 设置项；参数无法满足时会话不运行，而不是退回默认 agent。

## 8. Agent 定义

位置沿用现有的 `~/.pi/agent/agents/*.md` 和受信任项目的 `.pi/agents/*.md`，项目优先。frontmatter 对齐 Claude Code：

| 字段 | 处理 |
| --- | --- |
| `name`、`description`、`tools`、`model` | 已支持 |
| `disallowedTools` | 新增。与 `tools` 同时出现时以它为准 **[CC]** |
| `effort` | 新增，现有的 `thinking` 保留为别名 |
| `maxTurns` | 新增。到上限时返回标记为 partial 的结果，可用 `SendMessage` 续跑 **[CC]** |
| `background` | 新增。为 `true` 时即使调用方要等待也留在后台 |
| `isolation: worktree` | 新增（期 2）。无改动时自动清理 worktree **[CC]** |
| `color` | 新增，仅用于显示 |
| `skills` | 期 2：启动时把 skill 全文注入上下文 |
| `omitClaudeMd` | 期 2：不加载 AGENTS.md 等上下文文件 **[待验证]** Herdr 后端是否有对应的启动参数 |
| `initialPrompt` | 期 5 已实现，只在 `--agent` 时使用 |
| `mcpServers` | 已支持：已有服务器名或当前 agent 专属的内联配置；普通工具边界不变，内联 MCP 是用户确认的例外 |
| `memory`、`autoCompactWindow` | 继续忽略。期 5 的评估见实施计划 5.5 节 |
| `permissionMode`、`hooks`、`experimental` | 不适用，忽略 |
| `cwd`、`disable-model-invocation` | Pi 侧现有字段，保留 |

工具名大小写不敏感匹配，这样 Claude Code 的定义文件（`Read, Grep, Bash`）可以直接拿来用。MCP 工具可用 `mcp__server__*` 选择整台服务器；`disallowedTools` 的 `mcp__server` 或通配符优先拒绝。资源调用使用 Pi 的精确服务器名，必须显式写 `server`，不能借通用资源工具访问定义之外的服务器。

`mcpServers` 接受列表中的服务器名及以名字为键的内联配置，也接受逗号分隔名字或配置映射。配置引用以父会话的 namespace/alias/exposure、活动工具和已有 MCP 策略取交集；未就绪、失败或仅提供资源等无法证明可调用的引用报 `currently unavailable`。嵌套和续跑保留授权快照；续跑还会重新验证当前父工具、MCP reach、祖先范围、模型和项目 trust，旧快照不能重新开启已撤销的权限。MCP 名称区分大小写，长工具名通过 namespace 识别。只有新的内联 namespace 可增加权限；注册表及用户/受信项目 `mcp.json` 中的同名或规范化 namespace 冲突会拒绝启动。

Pi 1.6.0 支持 stdio 和 streamable HTTP，不支持旧 SSE。项目定义仍要求项目受信任，项目内联配置不接受 `auth`。内联服务器只注册到运行该定义的会话（含主会话 `--agent`），不增加父会话或 fork 的权限；`codemode` / `tool_search` 的间接调用也执行同一策略。连接配置错误拒绝启动；运行时连接失败保留 Pi 的失败状态，并在 agent 结束时关闭连接。

进程内子会话关闭时只清理它拥有的内建 MCP 连接，再 `dispose()`；不向与父会话共享模块状态的文件扩展广播伪造的 `session_shutdown(quit)`。Herdr 子进程按 Pi 自身生命周期清理。

内置类型：`Generalist`（全部工具）、`Explorer`（只读，禁写入和编辑）、`Planner`（只读）。同名的用户或项目定义覆盖内置 **[CC]**。省略 `subagent_type` 时落到 `Generalist`。

## 9. 三类能力

### 9.1 Subagents（期 1–2）

- **前台 / 后台**：默认后台 **[CC]**。后台结果用 `pi.sendMessage(..., { triggerTurn: true, deliverAs: "followUp" })` 唤醒父会话，只送达一次。前台调用阻塞到结果返回，响应中断信号。
- **输出文件**：每次运行写 `agent-<id>.output.md`，模型用 `read` 查看。
- **恢复**：每次调用是新实例。对已结束的 agent 发 `SendMessage` 会在后台以同一 ID 恢复，保留完整历史和原工具集 **[CC]**。用户手动停掉的不自动恢复，消息被拒并告知已取消 **[CC]**。
- **名字**：`name` 让 agent 可寻址。名字被新 agent 占用后，按名字发送会被拒绝并提示改用 ID **[CC]**。
- **fork**：继承完整对话、系统提示、工具和模型；只把最终结果带回；fork 不能再 fork **[CC]**。
- **嵌套**：主会话之下默认最多 3 层，到上限时不给 `Agent` 工具 **[CC]**。Herdr 终端里的 agent 再派生时用进程内后端。
- **并发**：进程内默认 20 个，超出时报 `Concurrent subagent limit reached` 并告诉模型不要重试 **[CC]**。Herdr 后端 8 个。
- **worktree 隔离**：`.pi/worktrees/<name>`，默认从仓库默认分支拉出 **[CC]**。

### 9.2 Agent Teams（期 3）

默认关闭，用 `PI_TACHIKOMA_AGENT_TEAMS=1` 或设置开启，与上游的实验性开关一致。

- **怎么形成**：team 启用时，主会话在交互模式下调用带 `name` 的 `Agent`，且不是 fork、调用上没有 `isolation`，就启动 teammate 而不是子 agent **[CC]**。非交互模式下仍是普通子 agent **[CC]**。
- **约束**：一个会话一个 team，名字是 `session-` 加会话 ID 前 8 位；lead 固定为主会话；teammate 不能再建 team **[CC]**。
- **生命周期**：干活 → 空闲时自动通知 lead 并附上最终回答 → 收到消息继续干。以 API 错误结束时通知 lead 失败原因 **[CC]**。
- **邮箱**：每个 agent 一个 `inboxes/<name>.json`。写入成功才算发送成功，写失败时发送方收到错误 **[CC]**。两个后端都用它：进程内直接调用会话的 `steer()`，Herdr 子进程由子扩展监听文件再注入。
- **消息来源标注**：接收方被告知消息来自另一个 agent 而不是用户；任何 agent 消息都不能替用户授权，也不能改对方的配置 **[CC]**。
- **关闭**：lead 发关闭请求，teammate 可以同意退出或拒绝并说明理由 **[CC]**。
- **任务列表**：状态为 `pending`、`in_progress`、`completed`；支持依赖，前置任务完成后自动解除阻塞；认领用文件锁防竞争；teammate 做完后自动认领下一个未分配且未阻塞的任务 **[CC]**。
- **显示**：Herdr 后端下每个 teammate 一个终端，用户切过去直接对话。进程内后端下在输入框下方的面板里选中后打开转录并输入（5.2、5.3）。
- **清理**：会话结束删除 team 配置目录，任务目录保留 **[CC]**。
- **事件**：上游的 `TeammateIdle`、`TaskCreated`、`TaskCompleted`、`SubagentStart`、`SubagentStop` 是 hook。Pi 没有 hook 系统，改为在 `pi.events` 上发同名事件，其他扩展可以订阅。

`shutdown_request`、`plan_approval_response` 这类协议消息，公开文档只给了类型名，没有给字段。字段由我们自己定义。

### 9.3 Workflows（期 4）

- **脚本格式 [CC]**：第一条语句是 `export const meta = { name, description, phases? }`，必须是纯字面量。正文是带顶层 `await` 的普通 JavaScript，可用 `agent()`、`parallel()`、`pipeline()`、`phase()`、`log()` 和全局 `args`。
- **`agent(prompt, options)` [CC]**：`schema` 让 agent 返回符合 JSON Schema 的结果，校验失败最多重试 5 次；自相矛盾的 schema 在启动前就报错。`label` 是显示名，`stallMs` 是停滞窗口。被停止或遇到不可恢复错误时返回 `null`；在 `parallel()`、`pipeline()` 里失败不中断运行，直接 `await` 的失败则结束运行。
- **限制 [CC]**：脚本本身不能碰文件系统和 shell，不能 `import()`；`Date.now()`、`Math.random()`、无参 `new Date()` 抛错，保证重放时调用序列一致；默认 16 并发（CPU 少时更低，可调到 1–256）；单次 `parallel()`/`pipeline()` 最多 4,096 项；每次运行最多 1,000 个 agent；运行中不接受用户输入。
- **续跑 [CC]**：`resumeFromRunId` 只在同一会话内有效。按 agent 启动顺序重放，已完成的返回缓存结果；第一个提示词变了的 agent 及其之后全部重跑；失败的 agent 及其之后全部重跑。找不到缓存时报 `nothing to resume`，不自动从头开始。旧运行的 agent 还没退出时拒绝重新启动。
- **停滞重启 [CC]**：输出停滞超过窗口就用同一提示词重来，最多 5 次，第 6 次仍停滞则该调用失败。
- **保存 [CC]**：项目级 `.pi/workflows/`、用户级 `~/.pi/agent/workflows/`，同名时项目优先。写入前检查符号链接。
- **权限 [Pi 适配]**：Workflow 由 Pi 活动工具白名单决定；scriptPath 要求现有 read；项目发现/保存沿用 Pi trust。不增加独立审批或许可缓存。
- **触发 [CC]**：提示里写 `ultracode` 或直接说"用 workflow"。关键词只对用户亲手输入的提示生效，放在反引号里不触发。用 Pi 的 `input` 事件实现，只认 `source === "interactive"`。
- **规模提示 [CC]**：`small` 少于 5 个，`medium` 少于 10 个，`large` 少于 50 个，`unrestricted` 不限。只是给模型的建议。超过 25 个 agent 时在进度行显示 `Large workflow` 警告。
- **关闭 [设计]**：`PI_TACHIKOMA_DISABLE_WORKFLOWS=1` 或设置。关闭后工具、命令、skill 都不提供，已在跑的继续。
- **运行时 [设计]**：脚本放在 worker 线程里，唯一能做的事是通过消息向主线程请求启动 agent，所以并发和总数上限绕不过去。这能防住写错的脚本，不是安全沙箱；它不承诺抵抗恶意脚本；权限控制仍由 Pi 的活动工具、项目 trust 和模型范围决定。
- **不做**：共享提示缓存前缀的错峰启动、用量上限暂停。

`agent()` 除 `schema`、`label`、`stallMs` 之外的选项名（指定模型、agent 类型、隔离）在公开页面上没有列出，定义在上游的 `/workflow-authoring` skill 里。**[待验证]** 需要拿到那份 skill 原文再定，不能照抄 tintinweb 的同名 skill 当依据。

## 10. 状态与存储 [设计]

| 内容 | 路径 | 上游对应 |
| --- | --- | --- |
| 子 agent 转录和元数据 | `<会话目录>/subagents/agent-<id>.jsonl`、`.meta.json` | `~/.claude/projects/<project>/<session>/subagents/` |
| workflow 运行 | `<会话目录>/workflows/<runId>/`（脚本、日志、各 agent 转录） | 会话目录下 |
| team 配置和邮箱 | `~/.pi/agent/teams/session-<8位>/config.json`、`inboxes/` | `~/.claude/teams/` |
| 任务列表 | `~/.pi/agent/tasks/session-<8位>/` | `~/.claude/tasks/` |
| 保存的 workflow | `.pi/workflows/`、`~/.pi/agent/workflows/` | `.claude/workflows/`、`~/.claude/workflows/` |
| worktree | `.pi/worktrees/` | `.claude/worktrees/` |

新环境变量用 `PI_TACHIKOMA_` 前缀。现有的 `PI_CONTEXT_METER_*` 标记和所有权标签不改名。

## 11. 去掉 tintinweb 依赖

- 完全不引用它的代码（已确认），只参考实现思路。它的 `package.json` 没有 `main` 和 `exports`，只是一个扩展入口（`src/index.ts`，3,911 行），内部模块不是公开接口；而且它只有进程内执行，没有后端抽象。
- 可以参考的部分：进程内运行（`agent-runner.ts` 同样基于 `createAgentSession`）、子会话标记、面板进入方式、workflow worker。它是 MIT 许可，如果有整段照搬的代码要保留版权声明。
- pi-tachikoma 自己可以加 npm 依赖，目前只需要一个 JSON Schema 校验库（如 `ajv`）。
- 路由器收缩成一条规则：tachikoma 的工具始终启用；检测到 `@tintinweb/pi-subagents` 的工具时停用并拦截（沿用现有的按包归属判断），启动时提示从 `settings.json` 的 `packages` 里移除它。
- 同名工具不会让 Pi 加载失败，但谁生效取决于加载顺序（见 12.1），所以启用新接口前必须先移除 tintinweb。tachikoma 启动时检测到它就给出明确提示。同名的 `workflow-authoring` skill 同理。
- `pi-herdr-agents` 和 `compat/herdr` 已在期 5 之后按用户决定退役（见 [agent-backends.md](agent-backends.md) 的“外部包迁移”）。它们在任何环境都已不承担委派，所以没有等非 Windows 的 Herdr 后端。

## 12. 分期

| 期 | 内容 | 完成标志 |
| --- | --- | --- |
| 0 | 动手前的验证 | 已完成，结论见 12.1 |
| 1 | `contracts.ts` 里的两个抽象和视图模型；核心层的登记、策略、定义、最小邮箱；两个后端各自的执行器和展示器（进程内：面板、转录查看器、`/tasks`；Herdr：`core.ts` 重构，补标签）；`Agent`、`SendMessage`、`TaskStop`、`ListAgents`；`/agents`、`/tasks`、`/list-agents` | 执行器合约测试两个后端都通过；普通终端不装 tintinweb 也能派生、查看、转向、恢复、停止；Herdr 下行为不退步；现有 108 个用例迁移后通过 |
| 2 | `/subtask` 和 fork；嵌套和并发上限；worktree 隔离；`EnterWorktree`、`ExitWorktree`；`skills`、`omitClaudeMd` | |
| 3 | 完整邮箱、任务列表和四个 Task 工具、teammate、空闲通知、关闭协议、`--teammate-mode`；面板里的空闲折叠和任务列表显示 | 两个后端下 teammate 能互发消息并认领任务 |
| 4 | workflow 引擎、`Workflow`、workflow 视图和 `/workflows`、保存和加载、`/deep-research`、`workflow-authoring` skill、`ultracode` | 中断后能按 9.3 的规则续跑 |
| 5 | `--agents`、`--agent`、`/batch`、`mcpServers`；非 Windows 的 Herdr 后端未实现；旧包已按用户决定退役 | |

team 排在 workflow 前面（已确认）。期 1 的最小邮箱在期 3 扩成完整邮箱；期 4 的 workflow 只依赖进程内后端，不受 team 影响。

### 12.1 期 0 的验证结论

| 问题 | 结论 | 依据 |
| --- | --- | --- |
| 两个扩展注册同名工具 | Pi 不报加载错误，两个扩展都保留，只产生一条诊断，谁生效由加载顺序决定。所以 tintinweb 必须从 `settings.json` 的 `packages` 里移除：如果它的 `Agent` 生效，tachikoma 的路由器会按包归属把它拦掉，结果是没有可用的 `Agent` | Pi 1.6.0 `dist/core/resource-loader.js` 的 `detectExtensionConflicts` |
| 扩展命令和内置命令同名 | Pi 保留内置命令，扩展命令被改名后才能调用。所以不注册 `/fork` | `dist/modes/interactive/interactive-mode.js` 的 `getBuiltInCommandConflictDiagnostics` |
| 进程内子会话的工具限制 | `createAgentSession` 接受 `tools`、`excludeTools`、`customTools`、`resourceLoader`、`sessionManager` | `dist/core/sdk.d.ts` 的 `CreateAgentSessionOptions` |
| 进程内子会话共用凭据 | `createAgentSession` 接受 `modelRuntime`。tintinweb 从 `ctx.modelRegistry` 的非公开字段 `runtime` 取父会话的运行时。**[待验证]** 是否有公开的取法；没有的话用 `getApiKeyAndHeaders` 解析后传入，和 Herdr 后端现在的做法一致 | 同上；tintinweb `agent-runner.ts` |
| 阻止 tachikoma 在子会话里重复注册 | 用 `AsyncLocalStorage` 标记"正在构造子会话"，扩展工厂发现标记就直接返回。并发安全，不依赖环境变量 | tintinweb `child-context.ts` 的做法，可行 |
| 面板按键与输入框边框 | tachikoma 的用量显示是给编辑器上边框的渲染打补丁，不占用 widget 和终端输入，结构上不冲突。实际按键手感在期 1 做面板时确认 | `extensions/index.ts` |
| Core 运行期更新标签 | 支持：`hc label <终端> k=v` | `hc --help` |
| 扩展设置放哪 | **[待验证]** `pi.getSettings()` 是否原样保留未知的键。保留就用 `settings.json` 里的 `tachikoma.agents`，否则用 `~/.pi/agent/pi-tachikoma.json` | Pi `docs/extensions.md` |

## 13. 来源

Claude Code 官方文档（`https://code.claude.com/docs/en/` 下）：`agents`、`sub-agents`、`agent-teams`、`workflows`、`agent-view`、`cross-session-messaging`、`tools-reference`、`commands`、`agent-sdk/typescript`（工具入参和返回类型）。

本机：Pi 1.6.0 的 `docs/sdk.md`、`docs/extensions.md`、`docs/slash-commands.md`、`docs/security.md`；`@tintinweb/pi-subagents@0.26.2` 的 `package.json` 和 `src/`；pi-tachikoma 的 `extensions/agents*` 和 `docs/agent-backends.md`。

Workflow 一手来源与未验证选项边界详见 [workflow-api-evidence.md](workflow-api-evidence.md)。
