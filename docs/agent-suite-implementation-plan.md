# pi-cockpit Agent Suite 实施计划

配套文档：[设计稿](agent-suite-design.md)。设计稿回答"做成什么样"，本文回答"按什么顺序改哪些文件、怎么命名、怎么验收"。

本文保留原 Agent Suite 计划，以 pi-cockpit 1.0.0、Pi 1.6.0、Node 24.16.0 编写时的仓库为基线。下文的 `domain/` 是**当时**的目录名，不再是新代码的目标路径；后续 UI 迁移将源码和对应测试改为 `core/`。现行路径和验收结果见[UI 迁移计划](ui-migration-plan.md)。

## 0. 已确认的前提

| 决定 | 内容 |
| --- | --- |
| 抽象 | 功能（`AgentExecutor`）和展示（`AgentPresenter`）同时抽象，两个后端各自实现 |
| Herdr 后端 | 调 `hc` 命令开终端进程。普通子 agent 用侧栏和 panel 切换；Agent Teams 默认主会话在左、所有团队子 agent 在右侧同一列等高纵向拆分，进程内后端不采用此布局 |
| 进程内后端 | 新做，含 agent 面板、转录查看器、workflow 视图 |
| 顺序 | 重构 → 子 agent → fork/嵌套/worktree → Team → Workflow → 收尾 |
| Workflow | 按 Claude Code 实现，不做 Herdr 侧视图 |
| tintinweb | 完全不引用代码，只参考思路 |

以下三项已获得授权并执行，后续按实施计划自主推进，无需逐期等待验收：

1. 在本目录 `git init` 并提交基线。现在这里不是 git 仓库，没有回滚手段。
2. 把入口文件 `extensions/index.ts` 改名为 `extensions/context-meter.ts`（见第 2 节）。
3. 期 1 结束时从 `~/.pi/agent/settings.json` 的 `packages` 里移除 `npm:@tintinweb/pi-subagents`，改之前备份。

## 1. 工作方式

### 1.1 这个目录是线上安装

`~/.pi/agent/extensions/pi-cockpit` 就是 Pi 正在加载的扩展。在这里改坏一个文件，下一次 `/reload` 或新会话就会受影响。所以：

- **在另一个目录开发。** 基线提交后，用 `git worktree add` 在 `~/.pi` 之外建工作副本，开发和测试都在那里做。测试找不到 Pi 时设置 `PI_PKG_ROOT`（README 已说明）。
- **每个增量验证通过后合回本目录。** 开发在 worktree 中进行，不等待人工逐期验收。
- 期 1 先用 `PI_COCKPIT_AGENT_SUITE=1` 验证统一工具；真实 CLI/Core 验证通过后已删除开关及旧父级工具/路由，统一工具默认启用。

### 1.2 提交规则

- **先搬后改。** 移动和改名单独提交，不夹带行为变化；这类提交的验收标准是测试结果与搬之前完全一致。
- **每个提交都能通过 `npm test`。** 不留"下一个提交再修"的中间状态。
- **不为格式而改。** 现有代码用制表符缩进、双引号、分号、长行，新代码照此写，不整体重排。
- 提交说明写清是"搬移""改名""行为变化"中的哪一种。

### 1.3 每步的验证命令

```bash
npm test                    # 默认回归
npm run typecheck           # 重构期新增，见 R0
npm pack --dry-run          # 发布内容检查
node --experimental-strip-types scripts/check-core-lifecycle.mts --run     # 改动 Herdr 后端时
node --experimental-strip-types scripts/check-core-gui.mts --run           # 改动侧栏或标签时
```

后三个是现有的手动系统检查，需要真实的 Core 和 Herdr App。

## 2. 目标目录结构

```text
pi-cockpit/
├─ package.json
├─ tsconfig.json               只用于类型检查
├─ extensions/                 Pi 入口。每个文件只调用 src 里的一个 register 函数
│  ├─ context-meter.ts         原 index.ts
│  ├─ footer.ts
│  ├─ command-aliases.ts
│  └─ agents.ts
├─ src/
│  ├─ hud/                     context-meter.ts  footer.ts
│  ├─ commands/                aliases.ts（/clear /exit；期 4 加 /effort）
│  ├─ shared/                  legacy-names.ts  atomic-file.ts  file-lock.ts  redact.ts
│  └─ agents/
│     ├─ contracts.ts          两个抽象、用户操作、视图类型。只有类型
│     ├─ suite.ts              组合根：选后端，装配，注册工具和命令
│     ├─ session-agent-suite.ts  --agents、--agent、initialPrompt 的接线     期 5
│     ├─ settings.ts           设置和环境变量
│     ├─ domain/               与后端无关的核心层
│     │  ├─ definitions.ts     builtin-definitions.ts
│     │  ├─ tool-provenance.ts 工具属于哪个委派包
│     │  ├─ policy.ts          模型、工具集、信任、深度、并发
│     │  ├─ registry.ts        运行登记和状态机
│     │  ├─ notifications.ts   结果送达父会话
│     │  ├─ parent-wake.ts     唤醒父会话的消息何时送出
│     │  ├─ session-agent.ts   主会话套用定义                               期 5
│     │  ├─ view-model.ts      生成 SuiteSnapshot
│     │  ├─ mailbox.ts
│     │  ├─ worktree.ts                                   期 2
│     │  ├─ task-board.ts  team.ts                        期 3
│     │  └─ workflow/  engine.ts worker.ts journal.ts
│     │               script-meta.ts output-schema.ts saved-workflows.ts   期 4
│     ├─ backends/
│     │  ├─ select-backend.ts
│     │  ├─ in-process/
│     │  │  ├─ executor.ts  session-factory.ts  child-session-context.ts
│     │  │  ├─ presenter.ts
│     │  │  └─ ui/  glyphs.ts agent-panel.ts transcript-viewer.ts
│     │  │         background-list.ts cards.ts
│     │  │         task-list.ts                            期 3
│     │  │         workflow-view.ts workflow-approval.ts   期 4
│     │  └─ herdr/
│     │     ├─ executor.ts  run-state.ts  hc-cli.ts  terminal-ownership.ts  monitor.ts
│     │     │  launch.ts  resume.ts  credential-bootstrap.ts  protocol.ts
│     │     ├─ presenter.ts
│     │     └─ child/  main.ts  extension.ts
│     ├─ tools/                agent.ts send-message.ts task-stop.ts list-agents.ts
│     │                        worktree.ts（期 2） task-board.ts（期 3） workflow.ts（期 4）
│     ├─ commands/             agents.ts tasks.ts list-agents.ts agent-backend.ts
│     │                        subtask.ts（期 2） workflows.ts（期 4） batch-command.ts（期 5）
│     └─ routing/              foreign-tool-gate.ts（期 1 之前是 legacy-routing.ts）
├─ skills/workflow-authoring/SKILL.md                     期 4
├─ skills/batch/SKILL.md                                  期 5
├─ workflows/deep-research.js                             期 4
├─ herdr/                      Herdr App 模块，不动
├─ compat/herdr/               已删除（期 5 之后退役）
├─ tests/
│  ├─ support/                 harness.mts fake-timers.mts fake-hc.mts fixtures/
│  ├─ architecture.test.mts    依赖方向和命名检查
│  ├─ hud/  commands/
│  └─ agents/  domain/ contract/ in-process/ herdr/ tools/ commands/ routing/
├─ scripts/                    只放手动运行的脚本：check-*.mts install-*.mts
└─ docs/
```

核心层的目录叫 `domain/` 而不是 `core/`：现有代码里 "Core" 一直指 Herdr Core（`core.ts`、`CoreRun`、`hc`），两个含义放在一起会读错。

### 2.1 依赖方向

| 模块 | 可以依赖 | 不可以依赖 |
| --- | --- | --- |
| `extensions/*` | `src/*` 的 register 函数 | 任何实现细节 |
| `agents/contracts.ts` | 无 | 一切 |
| `agents/domain/*` | `contracts.ts`、`shared/`、`settings.ts` | `backends/`、`tools/`、`commands/`、Pi TUI |
| `agents/backends/in-process/*` | `contracts.ts`、`domain/` 的类型、`shared/` | `backends/herdr/` |
| `agents/backends/herdr/*` | 同上 | `backends/in-process/` |
| `backends/*/ui/*` | 本后端的展示器、`contracts.ts` | 执行器、`domain/` 的可变状态 |
| `agents/tools/*`、`agents/commands/*` | `suite.ts` 暴露的接口、`contracts.ts` | `backends/` |
| `agents/suite.ts` | 以上全部 | - |

`tests/architecture.test.mts` 扫描 `import` 语句强制这张表，违反即测试失败。

### 2.2 现有文件的去向

| 现有文件 | 去向 | 方式 |
| --- | --- | --- |
| `extensions/index.ts` | 实现到 `src/hud/context-meter.ts`，入口改名 `extensions/context-meter.ts` | 搬移 |
| `extensions/footer.ts` | 实现到 `src/hud/footer.ts`，入口保留 | 搬移 |
| `extensions/command-aliases.ts` | 实现到 `src/commands/aliases.ts`，入口保留 | 搬移 |
| `extensions/agents.ts` | 入口保留变薄；路由逻辑到 `src/agents/routing/`，期 1 末尾收缩 | 搬移，后改 |
| `extensions/agents/backends.ts` | `src/agents/domain/tool-provenance.ts`。子进程工具策略和路由都要用它，所以放在核心层 | 搬移 |
| `extensions/agents/core.ts` | 拆成 `backends/herdr/` 下 7 个文件，五个 `core_*` 工具暂放 `legacy-tools.ts`；角色发现到 `domain/definitions.ts`；结果送达到 `domain/notifications.ts` | 拆分 |
| `extensions/agents/core-protocol.ts` | `backends/herdr/protocol.ts`；`redactDiagnostic` 到 `shared/redact.ts` | 搬移 |
| `extensions/agents/core-bootstrap.ts` | `backends/herdr/credential-bootstrap.ts` | 搬移 |
| `extensions/agents/core-child.ts` | `backends/herdr/child/main.ts` | 搬移 |
| `extensions/agents/core-child-extension.ts` | `backends/herdr/child/extension.ts` | 搬移 |
| `scripts/regression-*.test.mts` | `tests/` 下对应目录，见 6.2 | 搬移 |
| `scripts/test-harness.mts` | `tests/support/harness.mts`、`fake-timers.mts` | 拆分 |
| `scripts/check-*.mts`、`install-herdr-panel.mts` | 留在 `scripts/` | 只改 import 路径 |
| `herdr/`、`compat/`、`docs/` | 不动 | - |

`core.ts` 的拆分边界：

| 新文件 | 承接的现有内容 |
| --- | --- |
| `run-state.ts` | `HerdrRun`、`HerdrRuntime`、`HerdrTerminal` 三个类型和跨 `/reload` 的全局运行表 |
| `hc-cli.ts` | `nativeBinding`、`coreCommand`、`missingTerminal`：`hc` 的调用和错误分类 |
| `terminal-ownership.ts` | `ownedTerminal`、`resolveTarget`：按启动 ID 和所有权标签确认终端 |
| `monitor.ts` | `startMonitor`：轮询、退出确认、清理、结果缓存 |
| `launch.ts` | `launch` 的准备和派发：准入名额、模型和工具校验、写启动文件、`hc run` |
| `resume.ts` | 恢复工具里的校验：会话归属、互斥锁、上一次是否确认退出 |
| `executor.ts` | 把运行表绑定到当前会话（`runtimeFor`、会话开始和结束的处理）；期 1 起实现 `AgentExecutor` |

搬移对旧会话的恢复没有影响：`childExtensionPath` 每次启动都用 `import.meta.url` 重新计算（`core.ts` 第 307 行），不读旧启动文件里存的路径。

## 3. 命名规范

### 3.1 文件和目录

- 一律 kebab-case：`agent-panel.ts`、`select-backend.ts`。
- 文件名说明它导出什么。不用 `utils.ts`、`helpers.ts`、`common.ts`、`misc.ts`，也不建只做转发的 `index.ts`。
- 一个文件一个主题。超过约 300 行或出现第二个主题时拆分。
- 测试文件与源文件路径对应：`src/agents/domain/registry.ts` 对 `tests/agents/domain/registry.test.mts`。
- 手动脚本以动词开头：`check-*.mts`、`install-*.mts`。
- 相对导入带 `.ts` 扩展名（`--experimental-strip-types` 的要求，现有代码已如此），类型用 `import type`。
- 只有 Pi 要求的入口（`extensions/*.ts`、`child/extension.ts`）用默认导出，其余全部具名导出。

### 3.2 领域词汇

同一个概念只用一个词，代码、注释、文档一致。

| 用这个词 | 含义 | 不要用 |
| --- | --- | --- |
| agent | 任何被派生出来的会话的统称 | child、worker |
| subagent | 普通子 agent，结果返回调用者 | - |
| fork | 继承完整对话的子 agent | clone |
| teammate / lead / team | team 成员 / 主会话 / 一个会话的 team | member、leader |
| definition | agent 定义文件解析后的结果 | role（现有 `CoreRole`） |
| backend | 进程内或 Herdr | host、runtime |
| executor / presenter | 功能抽象 / 展示抽象的实现 | runner、renderer |
| snapshot / view | 展示用的只读数据 | state、model |
| mailbox / inbox / message | 邮箱机制 / 某个 agent 的收件文件 / 一条消息 | queue、mail |
| task | 任务列表里的一项 | todo、job |
| background entry | `/tasks` 里的一行（agent 或 workflow 运行） | task（避免与上一行混淆） |
| workflow / run / phase | 脚本 / 脚本的一次执行 / 进度分组 | job、stage |
| terminal | Herdr Core 的终端 | pane（pane 是 Herdr App 的界面概念） |

"Core" 只指 Herdr Core 这个产品。现有的 `Core*` 标识符在重构期改成 `Herdr*`（见 3.6）。

Claude Code 的 `TaskStop` 接受 agent 和 workflow 运行，`task_id` 这个参数名照搬，但内部类型叫 `StopTarget`，不叫 task。

### 3.3 类型

PascalCase，接口不加 `I` 前缀。后缀有固定含义：

| 后缀 | 含义 | 例子 |
| --- | --- | --- |
| `*Spec` | 启动所需的全部输入，已经过策略解析 | `AgentSpec` |
| `*Record` | 落盘的持久状态 | `AgentRecord`、`TaskRecord` |
| `*Handle` | 运行中对象的控制句柄 | `AgentHandle` |
| `*Outcome` | 终态结果 | `AgentOutcome` |
| `*View` | 展示数据 | `AgentView`、`WorkflowView` |
| `*Event` | 事件 | `AgentEvent` |
| `*Input` / `*Output` | 工具的入参和返回，字段与 Claude Code 一致 | `AgentInput`、`WorkflowOutput` |
| `*Options` | 可选配置 | `PanelOptions` |

联合类型的字面量用 kebab-case 字符串：`"in-process"`、`"workflow-agent"`。

### 3.4 函数、变量、常量

- 函数 camelCase，动词开头。前缀有固定含义：

  | 前缀 | 含义 |
  | --- | --- |
  | `register*` | 向 Pi 注册工具、命令、事件 |
  | `create*` | 构造并返回对象 |
  | `resolve*` | 纯函数，由输入算出决定（`resolveToolSet`、`resolveModel`） |
  | `read*` / `write*` | 文件读写 |
  | `render*` | 纯函数，返回 `string[]` |
  | `is*` / `has*` / `can*` | 返回布尔值 |
  | `on*` | 事件处理器 |

- 异步函数不加 `Async` 后缀。
- 变量用完整单词，沿用现有风格：`extensionApi`、`context`、`parameters`，不写 `pi`、`ctx`、`params`。循环下标之外不用单字母。
- 布尔值用肯定式：`isRunning`，不写 `notStopped`。
- 带单位：`timeoutMs`、`durationMs`、`summaryLimitBytes`、`tokenCount`。时间点用 `*At`（毫秒时间戳）：`startedAt`。
- 标识符：`agentId`、`runId`、`taskId`、`launchId`、`sessionId`、`terminalAddress`。集合用复数，映射用 `*ById`。
- 模块级常量 UPPER_SNAKE_CASE：上限 `MAX_*`，默认值 `DEFAULT_*`，TypeBox 模式 `*_SCHEMA`（`AGENT_INPUT_SCHEMA`）。

### 3.5 对外的名字

这些名字是接口的一部分，按下表写死，不按内部规范改写：

| 类别 | 规则 | 例子 |
| --- | --- | --- |
| 工具名 | 与 Claude Code 完全一致 | `Agent`、`SendMessage`、`TaskStop` |
| 工具参数 | 与 Claude Code 完全一致，包括它混用的两种写法 | `subagent_type`、`run_in_background`、`task_id`；`taskId`、`addBlockedBy`、`scriptPath` |
| 命令 | kebab-case | `/list-agents`、`/deep-research` |
| 定义文件字段 | 与 Claude Code 一致 | `disallowedTools`、`maxTurns` |
| 环境变量 | `PI_COCKPIT_` 前缀 | `PI_COCKPIT_AGENT_TEAMS`、`PI_COCKPIT_DISABLE_WORKFLOWS` |
| 设置键 | camelCase，在 `cockpit.agents` 下 | `backend`、`maxDepth`、`workflows.sizeGuideline` |
| 消息类型、widget 键 | `pi-cockpit:` 前缀加 kebab-case | `pi-cockpit:agent-result`、`pi-cockpit:agent-panel` |
| `pi.events` 事件 | `cockpit:` 前缀加 kebab-case | `cockpit:subagent-stop`、`cockpit:teammate-idle` |
| Herdr 标签 | snake_case，`cockpit_` 前缀 | `cockpit_kind`、`cockpit_name` |
| 落盘文件 | kebab-case；JSON 键 camelCase；每个文件带 `version` | `agent-<agentId>.meta.json` |

工具参数到内部命名的转换只发生在 `tools/*.ts` 里。`domain/` 和 `backends/` 里不出现 `subagent_type` 这样的写法。

环境变量全表：

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `PI_COCKPIT_AGENT_SUITE` | 期 1 的临时开关，验收后删除 | 关 |
| `PI_COCKPIT_AGENT_BACKEND` | `auto`、`in-process`、`herdr` | `auto` |
| `PI_COCKPIT_MAX_SUBAGENT_DEPTH` | 主会话之下的层数 | 3 |
| `PI_COCKPIT_MAX_CONCURRENT_SUBAGENTS` | 进程内并发上限 | 20 |
| `PI_COCKPIT_AGENT_STALL_TIMEOUT_MS` | 停滞窗口 | 期 4 确定 |
| `PI_COCKPIT_AGENT_TEAMS` | 启用 team | 关 |
| `PI_COCKPIT_DISABLE_WORKFLOWS` | 关闭 workflow | 关 |
| `PI_COCKPIT_WORKFLOW_MAX_CONCURRENT_AGENTS` | 1–256 | 16 |

### 3.6 旧名字

已经写进会话文件、终端标签、环境的名字不能改，否则旧会话和正在跑的子进程会失联。它们集中放在 `src/shared/legacy-names.ts`，其他文件只引用常量：

| 现有名字 | 用途 |
| --- | --- |
| `PI_CONTEXT_METER_CORE_CHILD`、`PI_CONTEXT_METER_CORE_RUNTIME_AUTH` | 子进程环境标记 |
| `pi_context_meter_owner` | 终端所有权标签 |
| `pi-context-meter:core-result`、`pi-context-meter:refresh-error` | 会话里的消息类型 |
| `pi-context-meter-core-agents` | 旧 widget 键，`/reload` 时清理 |
| `pi-context-meter:patched-editor-top-border` | 编辑器补丁标记 |
| `__piContextMeterCoreRuntimes`、`__piContextMeterCoreChildHeaders` | 跨 `/reload` 的全局表 |
| 包名 `pi-context-meter`、`pi-context-meter-herdr-compat` | 归属判断里的旧包名 |

代码内部的标识符可以改，重构期一次改完：

| 现有 | 改为 |
| --- | --- |
| `CoreRun`、`CoreRuntime`、`CoreTerminal` | `HerdrRun`、`HerdrRuntime`、`HerdrTerminal` |
| `CoreLaunch`、`CoreOutcome`、`CoreActivity`、`CorePhase` | `HerdrLaunch`、`HerdrOutcome`、`HerdrActivity`、`HerdrChildPhase` |
| `CoreRole`、`discoverRoles` | `AgentDefinition`、`discoverDefinitions` |
| `CoreThinking`、`CORE_THINKING_LEVELS` | `ThinkingLevel`、`THINKING_LEVELS` |
| `coreCommand` | `runHc` |
| `createCoreBootstrap`、`readCoreBootstrap` | `createCredentialBootstrap`、`readCredentialBootstrap` |
| `registerCoreAgents` | `registerLegacyCoreTools`，期 1 末尾删除 |
| `AgentBackend`（`"herdr" \| "subagents" \| "core"`） | `DelegationPackage`，表示工具属于哪个外部委派包 |
| `BACKENDS`、`backendForSource` | `DELEGATION_PACKAGES`、`delegationPackageForSource` |
| `detectBackend` | `selectBackend`，返回 `"in-process" \| "herdr"` |
| `agentRoutingExtension` | `registerAgents` |

### 3.7 语言

- 标识符和代码注释用英文，与现有 `agents/` 代码一致。
- 给用户看的界面文字和通知用中文，与现有通知一致。
- 工具描述、系统提示片段、返回给模型的错误信息用英文，与现有一致。
- 测试名是一句英文陈述："主语 + 预期行为"，如 `a stopped agent refuses messages from the model`。

### 3.8 怎么强制

`tests/architecture.test.mts` 检查：

- `src/` 和 `tests/` 下的文件名是 kebab-case，没有被禁用的文件名。
- 2.1 的依赖方向。
- `legacy-names.ts` 之外没有 `PI_CONTEXT_METER`、`pi_context_meter`、`pi-context-meter` 字面量。
- `src/` 里没有 `Core[A-Z]` 开头的标识符。
- `domain/` 和 `backends/` 里没有 `subagent_type`、`run_in_background`、`task_id` 字面量。

类型后缀和函数前缀靠评审，不做自动检查。

## 4. 重构期（R）：只调结构，不改行为

状态：**已完成**。结果见 4.1。

验收标准：工具、命令、提示词、落盘格式全部不变；`npm test` 仍是 108 个用例加两个独立脚本全部通过；三个系统检查通过。

| 步 | 内容 | 验证 |
| --- | --- | --- |
| R0 | `git init`，提交基线。记录 `npm test` 结果。加 `tsconfig.json` 和 `npm run typecheck`：README 说做过 TypeScript 5.9.3 NodeNext 严格检查，但仓库里没有配置，命令也没有记录 | 基线通过并记录 |
| R1 | 测试搬到 `tests/`，按 6.2 改名；`test-harness.mts` 拆进 `tests/support/`；`npm test` 改用通配而不是逐个列文件；更新 `package.json` 的 `files` | 用例数仍是 108 |
| R2 | 建 `src/`。HUD、页脚、命令别名的实现搬进去，`extensions/` 只留入口。`index.ts` 改名并更新 `pi.extensions` | `npm test`；新开一个 Pi 会话确认用量显示和页脚正常 |
| R3 | 建 `shared/legacy-names.ts`，把 3.6 第一张表的字面量全部换成常量引用 | `npm test`；全文搜索确认字面量只剩一处 |
| R4 | `core-protocol.ts`、`core-bootstrap.ts`、`core-child*.ts`、`backends.ts` 搬到 2.2 的位置，改 import | `npm test`；`check-core-lifecycle` |
| R5 | 按 2.2 的边界拆 `core.ts`。五个 `core_*` 工具的注册暂时放在 `backends/herdr/legacy-tools.ts`，调用拆出来的模块 | `npm test`；`check-core-lifecycle`；`check-core-gui` |
| R6 | 路由逻辑搬到 `routing/`，`extensions/agents.ts` 变薄 | `npm test`；`check-core-coexistence` |
| R7 | 按 3.6 第二张表改内部标识符 | `npm test`；`typecheck` |
| R8 | 加 `tests/architecture.test.mts` | 新测试通过 |
| R9 | 更新 README 的测试说明和 `agent-backends.md` 里的文件路径 | - |

R4 到 R7 每一步是一个或几个纯搬移、纯改名的提交。合回线上目录的时机是 R9 之后。

### 4.1 重构期的结果

- 工作副本在 `~/Workspace/pi-cockpit-dev`，分支 `refactor/structure`，共 10 个提交，每个提交都通过 `npm test`。
- `npm test`：115 个用例通过，即原有 108 个加 7 条结构规则；两个独立 HUD 脚本通过。`npm run typecheck` 通过。
- `check-core-coexistence` 和 `check-core-lifecycle`（隔离的 Core 实例）通过。`check-core-gui` 没有运行：重构期没有改动 `herdr/` 下的模块，而它要操作正在使用的 Herdr 窗口。
- 与计划的三处出入：
  - 实际顺序是 R0、R1、R2、R4、R5、R6、R3、R7、R8、R9。集中旧名字（R3）放在拆分之后做，避免同一批文件改两遍。
  - `core.ts` 拆出了第 7 个文件 `run-state.ts`，放共享的类型和全局运行表，否则 `hc-cli.ts` 和 `executor.ts` 会互相引用。
  - `provenance.ts` 进了 `domain/` 而不是 `routing/`，原因见 2.2。
- 两个独立 HUD 脚本改名为 `*.standalone.mts`，这样通配的 `*.test.mts` 不会把它们算进用例数。

## 5. 功能期

每期开头列出依赖，每步写明产出文件。测试与实现同一步提交。

### 期 1：统一的子 agent 接口

依赖：重构期完成。

状态：**1.1 到 1.14 已实现，在开关后面**；1.15 的切换和 1.16 尚未做。详见 5.1。

| 步 | 内容 | 产出 |
| --- | --- | --- |
| 1.1 | 定义两个抽象、`SuiteActions`、视图类型、`AgentSpec`/`AgentRecord`/`AgentOutcome`/`AgentEvent`。确定设置存放位置（先验证 `pi.getSettings()` 是否保留未知键） | `contracts.ts`、`settings.ts` |
| 1.2 | 定义文件解析：新字段 `disallowedTools`、`effort`、`maxTurns`、`background`、`color`；工具名大小写不敏感；三个内置类型；同名时项目优先、用户定义覆盖内置 | `domain/definitions.ts`、`builtin-definitions.ts` |
| 1.3 | 策略纯函数：模型解析（`inherit`、精确 ID、别名）、`effort` 到 thinking 的映射、工具集（`tools` 减 `disallowedTools` 再与父会话取交集）、信任继承、并发上限。从 `launch.ts` 里把现有的同类判断抽出来共用 | `domain/policy.ts` |
| 1.4 | 运行登记：ID 生成、名字到 ID 的映射和重名保护、状态机、父子关系、元数据落盘 | `domain/registry.ts` |
| 1.5 | 结果送达：只送一次、16 KB 截断并给出完整结果路径、写输出文件。最小邮箱：向运行中的 agent 投递、向已结束的 agent 投递即恢复、拒绝向用户手动停掉的 agent 投递 | `domain/notifications.ts`、`domain/mailbox.ts` |
| 1.6 | 执行器合约测试，先用假执行器跑通：启动、转向、中断、停止、恢复、结果只到一次、停止后确认退出 | `tests/agents/contract/` |
| 1.7 | Herdr 执行器实现 `AgentExecutor`：启动文件升到版本 2（加 `kind`、`depth`、收件文件路径，仍能读版本 1）；子扩展监听收件文件并注入；启动时写 `cockpit_kind`、`cockpit_name` 标签；前台调用等待结果；活动文件补工具计数。去掉 `core_caller_ping` | `backends/herdr/*` |
| 1.8 | 进程内执行器：用 `AsyncLocalStorage` 标记子会话构造，cockpit 的入口见到标记就不注册；共用父会话的模型运行时（先验证公开取法，否则用 `getApiKeyAndHeaders`）；工具限制；转录写到会话目录；事件转成 `AgentEvent`；`maxTurns` 到限时返回 partial；恢复 | `backends/in-process/executor.ts`、`session-factory.ts`、`child-session-context.ts` |
| 1.9 | 两个执行器都通过 1.6 的合约测试 | `tests/agents/contract/*` |
| 1.10 | 视图模型和进程内展示器：agent 面板、转录查看器、对话流卡片；RPC 模式降级为文本行 | `domain/view-model.ts`、`backends/in-process/presenter.ts`、`ui/*` |
| 1.11 | Herdr 展示器：`open()` 触发侧栏模块现有的 `panel:<终端>` 命令 | `backends/herdr/presenter.ts` |
| 1.12 | 后端选择和组合根 | `backends/select-backend.ts`、`suite.ts` |
| 1.13 | 四个工具和系统提示片段 | `tools/agent.ts`、`send-message.ts`、`task-stop.ts`、`list-agents.ts` |
| 1.14 | 四个命令 | `commands/agents.ts`、`tasks.ts`、`list-agents.ts`、`agent-backend.ts`、`ui/background-list.ts` |
| 1.15 | 用开关在线上试用。通过后：开关默认开并删除；删除 `legacy-tools.ts` 和三选一路由；`routing/` 收缩为"拦截其他委派包的工具并在启动时提示移除"；按 6.3 迁移测试 | 删除旧路径 |
| 1.16 | 备份并修改 `settings.json` 移除 tintinweb（需要你授权）。重写 `agent-backends.md`，更新 README | 文档 |

验收：

- 普通终端下不装 tintinweb，能派生、在面板里看到、打开转录、发消息转向、停止、对已结束的 agent 发消息恢复。
- Herdr 下以上操作通过侧栏和终端完成，`check-core-lifecycle` 和 `check-core-gui` 通过。
- 两个执行器通过同一套合约测试。
- `-p` 模式下前台子 agent 能返回结果。
- 模型看到的工具只有 `Agent`、`SendMessage`、`TaskStop`、`ListAgents`，没有 `core_*`。

### 5.1 期 1 的进度

统一工具已完成默认路径切换，删除临时开关、旧父级 core_* 工具和三选一路由。两个执行器及两个展示器均由 suite 装配，权限使用 Pi 的现有判定。

已实现并验证：

- 定义、策略、登记、结果送达、邮箱、状态快照，四个工具和相关命令。
- 进程内执行、面板、转录查看器、任务列表及对话流结果卡片。
- Herdr 启动文件版本 2（兼容版本 1）、kind/name 标签、轮次上限、工具/token 统计、收件文件和未读消息续跑。
- 旧控制工具 core_caller_ping 已撤下；旧持久化文件中的该工具名仅作为恢复过滤项保留。
- tintinweb 已通过 Pi remove 卸载；配置、npm 清单与锁文件备份于 ~/.pi/agent/backups/remove-tintinweb-2026-11-24T01-48-50-152Z/。
- README 和 agent-backends.md 已改为统一工具的用法。

| 验证 | 当前证据 |
| --- | --- |
| 默认回归 | 134 项通过，另有两份 standalone HUD 脚本通过 |
| 类型检查 | 通过，TypeScript 5.9.3 |
| 真实 Pi CLI 共存 | 不安装 tintinweb 可启动；保留 Herdr 兼容配置和无关资源 |
| 隔离真实 Core + Pi 子进程 | 默认统一工具路径通过单个/并行、自动结果、消息、中断、停止、恢复、reload、失败/显式完成、凭据及中文路径；原 Core PID 9336 未变 |
| Herdr 真实 GUI | 默认统一工具路径通过 Agents 树、现有 panel 切换、返回、reload、恢复、确认停止；证据 pi-cockpit-gui-evidence-3Rv5cb |
| RPC 命令降级 | 真实 SDK 命令测试通过；真实 CLI 可加载命令 |
| Herdr maxTurns | 真实 SDK 子扩展验证到限时完成当前工具并返回 partial，显式完成不误报 partial |

生命周期证据：C:/Users/maojiaxing/DevTools/msys/tmp/pi-cockpit-test-aUQ1oU/Windows space 中文。GUI 夹具最初缺 UI 方法导致失败，补齐后重跑通过。

当时尚需补齐的阶段 1 验证：单份参数化 executor 合约与进程内真实终端交互。后续验收及仍保留的限制见第 11 节。

当期已确认的差异：Pi 未公开父模型 runtime accessor，目前使用 ModelRegistry 的非公开 runtime 并提供正常凭据构造回退；命令集中在 agent-commands.ts。父进程重启恢复在后续交付增量中补充，见下文验收记录。

### 5.1 期 2 / 3 已验证增量（2026-11-24）

以下是当前增量的证据，不替代上面 `210ce5c` 的历史结果。

- `/subtask` 从当前分支创建独立会话并继承父提示词，不改动主会话 ID。
- 嵌套 `Agent` 共用主 suite 的登记、权限和并发预算；默认最多三层，最深层移除 `Agent`。teammate 不创建 team 或嵌套 suite。
- worktree 子 agent 自动清理干净目录，修改文件或新提交始终保留；`/enter-worktree`、`/exit-worktree` 通过 Pi 原生 session switching 更换 cwd。普通工具上下文无法切换当前会话时明确提示使用命令。
- Teams 支持成员表、带发送者身份的邮箱、共享任务与依赖、OS 文件锁下的单一认领、保留空闲会话、复用消息、带 request ID 的关闭同意/拒绝，以及退出时删除 team 配置并保留任务历史。
- Herdr Teams 使用现有终端的左 lead / 右列布局；仅精确成员列的 relative weights 被均分，成员增减不触碰无关 pane。普通 subagent 仍使用侧栏 fullscreen 切换。
- 进程内 Tasks viewer、空闲成员折叠、生命周期/任务事件和 `--teammate-mode auto|in-process|split-pane` 已补上。

| 检查 | 当前结果 |
| --- | --- |
| `npm test` | 150/150；两个 HUD standalone PASS；`phase23-bounded-all.log`，EXIT 0 |
| 新增定向回归 | 23/23；`phase23-final-unit.log`，EXIT 0 |
| `npm run typecheck` | TypeScript 5.9.3，EXIT 0；`phase23-verification.log` |
| `git diff --check` | 通过 |
| `npm pack --dry-run --json` | 112 files；EXIT 0 |
| 当前真实 Herdr GUI | `phase23-diagnostic-gui.log`，EXIT 0；证据 `pi-cockpit-gui-evidence-msFwsh` |
| 三成员 / 移除中间 / 新增底部 | 行高 `[9,9,9]` → `[15,15]` → `[9,9,9]`；侧栏、reload、resume、确认退出和无关 pane 保持均通过 |

此前默认全并发回归有一次认证用例超时（149 pass / 1 cancelled），认证单测随后通过；将默认测试文件并发限制为 4 后完整回归通过。此前 GUI 探针曾超过外部超时（EXIT null）；增加阶段诊断后的当前检查完整通过。两次不完整检查不计作通过证据。

该阶段尚未宣称完成（后续进展见下文）：当时的期 2 / 3 隔离 Core 全生命周期重跑、两后端各三个 teammate 的完整消息/任务系统检查、操作系统窗口 resize、完整父进程重启恢复、单份参数化 executor 合约和进程内真实终端交互。期 4 Workflow 在该阶段只有依赖准备，运行器随后在期 4 实现。

### 期 2：fork、嵌套、worktree

依赖：期 1。

| 步 | 内容 | 产出 |
| --- | --- | --- |
| 2.1 | 嵌套：`AgentSpec` 带深度，未到上限时给子 agent `Agent` 工具，到上限时不给。Herdr 终端里的 agent 以子模式加载 cockpit，再派生时用进程内后端。面板显示树和 `(+N)` | `domain/policy.ts`、`suite.ts`、`ui/agent-panel.ts` |
| 2.2 | 并发上限：超出时报 `Concurrent subagent limit reached` 并告诉模型不要重试；恢复不占检查 | `domain/registry.ts` |
| 2.3 | fork：复制父会话当前分支到子会话，沿用父会话的系统提示、工具、模型；fork 不能再 fork。`/subtask` 命令 | `backends/in-process/session-factory.ts`、`commands/subtask.ts` |
| 2.4 | worktree：在 `.pi/worktrees/` 创建，从默认分支拉出；无改动时自动清理；有改动时保留并在结果里给出路径和分支 | `domain/worktree.ts` |
| 2.5 | `Agent` 的 `isolation: "worktree"`、定义文件的 `isolation`；`EnterWorktree`、`ExitWorktree` | `tools/agent.ts`、`tools/worktree.ts` |
| 2.6 | 定义文件的 `skills`（启动时注入全文）和 `omitClaudeMd`（先验证 Herdr 子进程有无对应启动参数） | `domain/definitions.ts`、两个执行器 |

验收：三层嵌套在面板里显示为树，第四层没有 `Agent` 工具；`/subtask` 的结果回到主会话；两个 worktree 隔离的子 agent 同时改同一个文件互不影响。

### 期 3：Agent Teams

依赖：期 1 的邮箱和登记。默认关闭，`PI_COCKPIT_AGENT_TEAMS=1` 开启。

| 步 | 内容 | 产出 |
| --- | --- | --- |
| 3.1 | team 身份：名字 `session-<会话 ID 前 8 位>`，配置文件含成员表，lead 的类型为 `team-lead`；会话结束删除配置目录 | `domain/team.ts` |
| 3.2 | 完整邮箱：每个 agent 一个收件文件；原子写加文件锁；读取时校验格式，丢弃坏条目并保留好的；写失败时发送方收到错误；接收方看到的消息标明来自哪个 agent 而不是用户 | `domain/mailbox.ts`、`shared/atomic-file.ts`、`shared/file-lock.ts` |
| 3.3 | 任务列表：三种状态、依赖和自动解除阻塞、认领用文件锁、任务目录在会话结束后保留 | `domain/task-board.ts` |
| 3.4 | 四个 Task 工具，仅在启用 team 或 `tasks` 设置时注册 | `tools/task-board.ts` |
| 3.5 | teammate 的形成：team 启用、交互模式、主会话调用带 `name` 的 `Agent`、不是 fork、调用上没有 `isolation` 时启动 teammate。工具集加 `SendMessage` 和 Task 工具；不能再建 teammate | `tools/agent.ts`、`domain/policy.ts` |
| 3.6 | teammate 生命周期：进程内的会话在空闲时保留，收到消息继续；Herdr 的终端保持打开。空闲时自动通知 lead 并附最终回答，出错时通知失败原因；做完后自动认领下一个未分配且未阻塞的任务 | 两个执行器、`domain/team.ts` |
| 3.7 | 关闭协议：请求、同意或拒绝并说明。消息字段自行定义，写进 `contracts.ts` | `domain/team.ts`、`tools/send-message.ts` |
| 3.8 | 展示：进程内面板里的 teammate 行、3 个以上空闲时折叠、全部空闲 30 秒后隐藏；任务列表视图。Herdr Teams 默认主会话左侧，团队内所有子 agent 在右侧一列等高 panel；新增/结束成员同步维护右列，侧栏仍显示父子树 | `ui/agent-panel.ts`、`ui/task-list.ts`、`backends/herdr/presenter.ts`、`herdr/mods/cockpit-agents/` |
| 3.9 | 在 `pi.events` 上发 `cockpit:subagent-start`、`subagent-stop`、`teammate-idle`、`task-created`、`task-completed`。`--teammate-mode` 参数 | `domain/team.ts`、`suite.ts` |

验收：两个后端下各起三个 teammate；Herdr 默认形成“左侧主会话 + 右侧三个等高 panel”，新增或关闭成员后，右列重新均分全部高度，主会话与其他 panel 的尺寸保留，进程内展示不变。能互发消息、认领任务、依赖任务按序解锁；一个 teammate 空闲时 lead 被唤醒并拿到它的回答；请求关闭后 teammate 退出；会话结束后配置目录消失、任务目录还在。并发认领同一任务只有一个成功。

### 期 4：Workflow

依赖：期 1 的进程内后端。

| 步 | 内容 | 产出 |
| --- | --- | --- |
| 4.0 | 拿到上游 `/workflow-authoring` skill 的原文，确定 `agent()` 除 `schema`、`label`、`stallMs` 之外的选项名 | 记入设计稿 |
| 4.1 | 脚本检查：`meta` 是第一条语句且为纯字面量；含 `import()` 则拒绝；语法错误在启动前报出 | `domain/workflow/script-meta.ts` |
| 4.2 | worker 运行时：脚本在 worker 线程里跑，只能通过消息请求启动 agent；`Date.now()`、`Math.random()`、无参 `new Date()` 抛错 | `domain/workflow/worker.ts` |
| 4.3 | 引擎：`agent`、`parallel`、`pipeline`、`phase`、`log`、`args`；并发信号量；单次 4,096 项和每次运行 1,000 个 agent 的上限；`parallel`/`pipeline` 里失败给 `null`，直接 `await` 的失败结束运行；暂停、继续、停止 | `domain/workflow/engine.ts` |
| 4.4 | 结构化输出：启动前检查自相矛盾的模式，校验失败最多重试 5 次。新增依赖 `ajv` | `domain/workflow/output-schema.ts`、`package.json` |
| 4.5 | 停滞检测和重启，最多 5 次；等待自己的工具调用不计入窗口 | `domain/workflow/engine.ts` |
| 4.6 | 日志和续跑：按启动顺序重放，第一个提示词变化或失败的 agent 及其之后全部重跑；找不到记录报 `nothing to resume`；旧运行的 agent 未退出时拒绝重启 | `domain/workflow/journal.ts` |
| 4.7 | `Workflow` 工具：三种来源、脚本写入会话目录、`scriptPath` 要求会话有读取工具、返回 `async_launched`；沿用 Pi 活动工具、读取工具与项目 trust，不加独立审批 | `tools/workflow.ts` |
| 4.8 | 展示：面板汇总行、三层视图和全部按键、`Large workflow` 警告、`/workflows` | `ui/workflow-view.ts`、`commands/workflows.ts` |
| 4.9 | 保存和加载：项目级与用户级目录、同名时项目优先、写入前检查符号链接、保存对话框、保存后成为 `/<name>` | `domain/workflow/saved-workflows.ts` |
| 4.10 | `/deep-research`、`workflow-authoring` skill、`ultracode` 关键词（只认用户亲手输入、反引号内不触发）、`/effort`、规模建议、关闭开关 | `workflows/`、`skills/`、`src/commands/aliases.ts` |

验收：40 个文件的审计 workflow 跑完并返回一个汇总结果；中途停止后续跑，已完成的 agent 不重跑；改动第 N 个 agent 的提示词后，第 N 个及之后重跑；超过上限的 `parallel()` 报错而不是悄悄截断；Herdr 下视图显示在发起终端里。

### 5.2 Workflow 已实现增量（验证记录）

- 已补脚本纯字面量检查、worker/VM 受限运行时、并发队列、4096/1000 上限、parallel/pipeline、schema 与 stall 五次重试、journal 成功前缀重放、暂停/继续/停止。
- Workflow 通过共享 suite 固定使用进程内后端；结果及转录按 run 保存。StructuredOutput 提交经 Ajv 校验的 JSON。
- 三种脚本来源、TaskStop、/workflows 三层视图与文本控制、保存命令、/workflow-authoring、/deep-research、ultracode 与 /effort、关闭开关已接入。
- reload 不重复启动已有 agent；后续阶段绑定新 suite。关闭新 workflows 后既有 run 仍继续。保存项目命令沿用 Pi trust，Windows junction/符号链接路径拒绝。
- 撤销早期的独立 workflow 审批设计，统一遵循 Pi 当前工具、项目 trust 和模型范围。
- 一手 API 与未公开选项边界详见 [workflow-api-evidence.md](workflow-api-evidence.md)。第三方镜像 skill 不是官方验证依据。

已取得的阶段证据：

| 检查 | 结果 |
| --- | --- |
| 完整回归，后续细节修正前 | 171/171、HUD 两个 PASS；workflow-final-all.log（总 TAP 通过，无 wrapper EXIT 行） |
| 最新 Workflow SDK | 8/8，EXIT 0；workflow-latest-sdk.log |
| 快速引擎定向 | 9/9，EXIT 0；workflow-fast-engine.log，含 40 项审计+报告 |
| 保存 / UI / 架构 | 11/11；workflow-boundary-final.log；Windows junction 回归修复后通过 |
| 类型、diff、打包快照 | TYPECHECK 0 / DIFF 0 / PACK 0；workflow-check-final.log，133 files |

最新冻结快照完整回归 **172/172**、两个 HUD PASS、EXIT 0（workflow-snapshot-final.log）；类型 / diff / 打包通过（workflow-snapshot-package.log，133 files）；最新真实 CLI 共存检查通过（workflow-coexistence.log，EXIT 0）。隔离真实 Core 生命周期重跑通过（workflow-real-lifecycle-2.log，EXIT 0），覆盖统一工具、消息/停止/恢复/reload/认证和中文路径；证据 pi-cockpit-test-uT3kzO/Windows space 中文，原 Core PID 9336 保持不变。当前 Herdr App 窗口不在线（公共 ls 在启动前报 connection refused），因此 Workflow 后的 GUI 重跑没有启动，不把它记为行为失败或通过；不自动打开/替换用户窗口。前一增量 GUI 通过证据仍为 pi-cockpit-gui-evidence-msFwsh。

剩余未宣称完成：真实 Herdr 下的 workflow 视图键盘系统检查、两后端各三个 teammate 的完整任务/关闭系统检查、主会话 worktree native switching 全系统验收、单份参数化 executor 合约、跨平台 Herdr 和期 5。

### 期 5：收尾

| 步 | 内容 |
| --- | --- |
| 5.1 | `--agents <json>`、`--agent <name>`、定义文件的 `initialPrompt` |
| 5.2 | `/batch` skill |
| 5.3 | 在非 Windows 上验证 Herdr 后端 |
| 5.4 | 评估退役 `pi-herdr-agents` 和 `compat/herdr` |
| 5.5 | 评估 `memory`、`mcpServers`、`autoCompactWindow` |

### 5.3 期 5 已实现增量（2026-11-24）

基线 `2eedd4a`。两个提交：先修复一个原有的送达缺陷，再加期 5 功能。

**送达缺陷（期 5 之前就存在）。** Pi 在一次运行结束前最后查看一次消息队列。后台结果若在这之后、运行结算之前以 steer 入队，就留在队列里，直到用户下一次输入才被处理：父会话没有被唤醒。是否命中取决于两条异步链的先后，任何扩展多注册一个 `turn_start` 处理器就能改变结果。在未改动的 `2eedd4a` 上，`tests/agents/tools/result-delivery.test.mts` 的 7 种负载中有 1 种稳定失败（phase5-delivery-baseline-2eedd4a.log）；期 5 的接线刚好多注册了一个处理器，把失败移到了默认负载上，缺陷因此暴露。修复是 `domain/parent-wake.ts`：从运行的最后一轮（没有工具调用的 `turn_end`）或 `agent_end` 起，到 `agent_settled` 或下一个 `turn_start` 为止，唤醒父会话的消息先暂存，之后立刻送出。agent 结果、teammate 空闲通知、team 邮件和 workflow 结果都经过它。单独应用该修复的完整回归 184/184（phase5-fix-only-full.log）。

这个时间窗里只有微任务：Pi 最后一次查看队列之后到标记运行结束之前没有 I/O 等待（依据是 Pi 1.6.0 `agent-session.js` 的运行循环，是读代码得出的，需随 Pi 升级复核）。所以只有与父运行结束落在同一轮事件循环里的发送方会遇到它，也就是进程内 agent 的结算链；真实使用中这要求两边的最后一段响应在同一轮到达，概率很低，在测试夹具里则是确定的。由定时器或进程消息驱动的发送方（Herdr 子进程的收件箱轮询、Herdr monitor、team 邮件泵、workflow worker）进不了这个窗口；其中经过 suite 的几条路径仍统一走 `parent-wake.ts`，Herdr 子进程的收件箱没有改动。

**5.1 `--agents`、`--agent`、`initialPrompt`。** 行为见 [agent-backends.md](agent-backends.md) 的“主会话以定义运行”。要点：

- `--agents` 的定义来源记为 `cli`，优先级高于项目、用户和内置。文件定义与 JSON 条目共用一个字段解析函数。JSON 是用户为本次会话亲手写的，所以结构错误直接报错而不是跳过；`tools`、`disallowedTools` 类型不对也报错，避免写错的工具列表变成“拥有全部工具”。
- `--agent` 不建第二套策略：工具用 `policy.ts` 的同一筛选规则在 Pi 当前活动工具里收窄，模型用同一个 `resolveModel`（已认证、在模型范围内），skills 用同一个 `applyAgentPrompt`。
- 无法满足时会话什么都不运行，不退回默认 agent。
- Herdr 子进程启动 artifact 新增可选字段 `sessionDefinitions`（原始 JSON 字符串），供能继续委派的子进程解析同一批类型；旧 artifact 没有该字段，仍可恢复。进程内的嵌套调用本来就经父 suite 解析。
- 命令行是否带了 prompt 靠 Pi 导出的 `parseArgs(process.argv.slice(2))` 判断。这是对 Pi 参数格式的依赖，需要随 Pi 升级复核。

**5.2 `/batch`。** `skills/batch/SKILL.md` 是用户调用的 skill（`disable-model-invocation: true`），平时不占上下文；`/batch <说明>` 经 Pi 自己的 skill 展开提交，等同于 `/skill:batch <说明>`。skill 只给出做法，不授予任何工具；没有活动的 `Agent` 工具时命令直接说明并停止。每个单元用 `Agent` 的 `isolation: "worktree"`，推送或开 PR 只在用户的说明要求时才做。`batch` 加入了保存 workflow 的保留名。没有用真实模型跑过一次完整的 batch：验证只到“skill 全文和说明按预期送到模型”。

验证（证据在 `%TEMP%\pi-cockpit-r0\`）：

| 检查 | 结果 |
| --- | --- |
| 完整回归 | **203/203**，两个 HUD PASS，EXIT 0；phase5-final-full.log |
| 期 5 定向 | session-agent 14/14、batch 2/2、Herdr 执行器与子进程定义 26/26、parent-wake 5/5、result-delivery 7/7 |
| 真实 Pi CLI（`scripts/check-session-agent.mts --run`） | 8 项 PASS，EXIT 0；phase5-real-cli-4.log。print/rpc 模式，以及隔离 Core 伪终端里的真实终端界面；原 Core PID 9336 未变 |
| 类型、diff、打包 | TYPECHECK 0 / DIFF 0 / PACK 0，144 files；phase5-package.log |

期 5 其余三步：

- **5.3 未做。** 本机只有 Windows。而且 `isHerdrAvailable()` 只在 `win32` 返回 true，其他平台一律走进程内后端：非 Windows 的 Herdr 后端是未实现，不只是未验证。
- **5.4 已按用户确认退役（2026-11-25，`366670a`）。** `pi-herdr-agents` 与 `compat/herdr` 在任何环境都已不承担委派：用户设置里的兼容扩展条目先移除，随后卸载旧包，并删除本包兼容目录、相关测试与共存检查。`tool-provenance.ts` 保留旧来源识别，其他机器若仍加载旧包，其委派工具仍会被撤下。无需等非 Windows Herdr 后端；后者目前明确未实现。
- **5.5 MCP 已获用户确认并实现；其余两个字段继续忽略。** 内联 MCP 是 agent 定义可新增权限的明确例外，普通工具、父子权限交集和 fork 的边界不变。定义解析、两后端调用策略与主会话 `--agent` 使用同一 MCP access 数据。

| 字段 | 在 Pi 1.6.0 上怎么做 | 为什么现在不做 |
| --- | --- | --- |
| `mcpServers` | 支持已有服务器名及内联配置；stdio / streamable HTTP；`tools` / `disallowedTools` 通配符、精确资源服务器限制、间接调用策略；主会话和两个后端同口径 | 已实现，仍须完成交付前权限与生命周期回归。项目定义要求 trust，项目内联配置禁止 `auth`；不支持 SSE；不广播子会话伪造 quit 到共享文件扩展 |
| `memory` | 每个定义一个目录加一段系统提示，启动时读入 `MEMORY.md` 的开头 | Claude Code 会为此自动打开读写工具，这同样会超出定义的 `tools`；做的话只能在已有工具内读写。没有使用需求 |
| `autoCompactWindow` | 子会话扩展在 `turn_end` 按 `ctx.getContextUsage()` 调 `ctx.compact()`，两个后端都能用 | 没有使用需求；Pi 自己的 `compaction.reserveTokens` 已按模型生效 |

### 5.4 展示增量（2026-11-24，用户反馈后）

用户的三点反馈：状态标签直接用英文；workflow 的样式参考 Claude Code；启动子 agent 和子 agent 回传的展示也参考 Claude Code，而当时模型是在 codemode 脚本里调用 `Agent` 的。

- **状态标签。** 各视图里的中文状态对照表删除，直接显示状态值；用量统一为 `N tool uses · X tokens · 时长`。
- **不再经 codemode 调用。** 原因是 codemode 开启时，Pi 给每个已声明工具的描述加上“可以在脚本里调用”的说明，模型于是把 `Agent` 写进脚本，界面上只剩一行 codemode 调用。四个委派工具改为 `model-only` 后，脚本里 `tools.Agent` 不存在（真实 CLI 中的报错：`tools.Agent does not exist`）。
- **对话流卡片。** 设计稿 5.6 节原先只实现了后台结果通知。现在 `Agent`、`Workflow` 的调用与结果、两类结果通知、agent 消息和 teammate 空闲都有渲染器；等待中的 `Agent` 通过 `SpawnRequest.onProgress` 把当前活动和计数送到卡片上。
- **workflow 视图。** 按设计稿 5.5 节重写：进度行、`log()` 输出、阶段表、agent 行（重试次数、类型、用量、失败原因）、详情（提示词、工具调用、结果）、`f` 四档过滤、单个运行时跳过列表、已结束的运行不再提示和响应暂停/停止/重启。详情里的工具调用从 agent 的会话文件解析，原先是把整个文件原样输出。

与设计稿的差别：状态和表头用英文；Claude Code 详情视图里“agent 自己的任务列表”没有做；agent 行不显示当前活动（运行记录里没有这一项）。

验证（证据在 `%TEMP%\pi-cockpit-r0\`）：完整回归 **219/219**、两个 HUD PASS（display-final-full.log）；`scripts/check-agent-display.mts --run` 4 项 PASS（display-final.log）；`check-session-agent.mts --run` 迁到共用的伪终端辅助模块后 8 项 PASS（session-agent-final.log）；TYPECHECK 0 / DIFF 0 / PACK 0，147 files（display-package.log）；原 Core PID 9336 未变。运行中的 `/workflows` 画面是在调试时把刷新间隔临时调到 1.5 秒后读到的（display-running-view.log），正式脚本只核对已结束的运行，因为 `hc read` 在 200 ms 重绘的画面上不返回。

**进程内列表的真实终端输入。** `scripts/check-agent-panel.mts --run` 4 项 PASS（panel-1.log）：↓ 选中、Enter 打开转录并输入转向、ctrl+c 中断、`x` 停止与移除。`/workflows` 的 Enter 与 Esc 在 `check-agent-display.mts` 里也是真实按键，但那是进程内后端的终端；以 Herdr 终端为父会话时的同一检查没有做。

期 4 之后列出的剩余项里仍未完成的：以 Herdr 终端为父会话的 workflow 视图键盘检查、两后端各三个 teammate 的完整任务/关闭系统检查、主会话 worktree native switching 全系统验收、单份参数化 executor 合约、父进程重启后的监控恢复。

## 6. 测试

### 6.1 分层

| 层 | 内容 | 位置 |
| --- | --- | --- |
| 单元 | `domain/` 的每个模块；策略和视图模型是纯函数，直接断言 | `tests/agents/domain/` |
| 合约 | 同一组用例对两个执行器各跑一遍 | `tests/agents/contract/` |
| 展示 | `render*` 函数用固定快照和固定宽度断言输出行 | `tests/agents/in-process/` |
| 集成 | 真实 Pi SDK、本地确定性模型、假的 `hc`（沿用现有做法） | `tests/agents/herdr/`、`tools/`、`commands/` |
| 结构 | 依赖方向和命名 | `tests/architecture.test.mts` |
| 系统 | 真实 Core 和 Herdr App，手动运行 | `scripts/check-*.mts` |

默认回归不调用任何真实模型账户，这一点保持不变。

### 6.2 现有测试的新位置

| 现有 | 新位置 |
| --- | --- |
| `regression-stale-timer`、`regression-top-border` | `tests/hud/stale-timer.standalone.mts`、`top-border.standalone.mts` |
| `regression-refresh-recovery`、`regression-footer-env` | `tests/hud/` 下同名去掉 `regression-` 前缀 |
| `regression-command-aliases` | `tests/commands/aliases.test.mts` |
| `regression-agent-routing`、`regression-core-routing`、`regression-herdr-compat` | `tests/agents/routing/` 下的 `backend-routing`、`windows-core-routing`、`herdr-compat` |
| `regression-core-host` | `tests/agents/herdr/executor.test.mts` |
| `regression-core-policy` | `tests/agents/herdr/child-policy.test.mts` |
| `regression-core-child` | `tests/agents/herdr/child-main.test.mts` |
| `regression-core-bootstrap` | `tests/agents/herdr/credential-bootstrap.test.mts` |
| `regression-herdr-panel` | `tests/agents/herdr/panel-navigation.test.mts` |

`stale-timer` 和 `top-border` 现在是不用测试运行器的独立脚本，搬移时保持原样，`npm test` 里继续单独运行。

### 6.3 期 1 切换时的测试迁移

| 现有用例 | 处理 |
| --- | --- |
| 路由：按环境选后端的用例（`non-Herdr context selects pi-subagents`、`Herdr context selects native Herdr tools`、`session replacement rechecks the environment`，以及 `core-routing` 的 1 个） | 改写为后端选择：普通终端选进程内，Herdr 选 Herdr |
| 路由：拦截另一个后端的工具、不误判无关包、按清单判断归属、不改动无变化的工具集等 10 个用例 | 保留，对象改为"其他委派包的工具" |
| 路由：缺少所选后端时警告、晚注册检查、未激活的启动工具不可用共 3 个用例 | 改写为"检测到 tintinweb 时提示移除" |
| Herdr 执行器的 20 个用例 | 保留断言，调用入口从 `core_subagent*` 改为执行器接口；`hidden named agents cannot be launched` 等策略类用例移到 `domain/policy.test.mts` |
| 子进程策略、子进程启动、凭据通道共 12 个用例 | 保留；如有涉及 `core_caller_ping` 的断言，随该工具一起删除 |

现在的 108 是运行时的用例数（部分用例按环境参数化）。迁移后不少于这个数，每个被删除或改写的用例在提交说明里写明原因。

## 7. 兼容和迁移

| 项 | 做法 |
| --- | --- |
| 正在运行的旧子进程 | 环境标记和所有权标签不变（3.6），监控和清理继续有效 |
| 旧子会话的恢复 | 代码路径每次重新计算，搬移文件不影响。启动文件版本 2 的读取函数仍接受版本 1 |
| 会话历史里的 `core_subagent` 调用 | 只是历史记录，不需要工具仍然存在 |
| 旧的结果消息类型 | 渲染器保留对 `pi-context-meter:core-result` 的注册 |
| `settings.json` | 期 1 末尾移除 tintinweb 一项，改前备份并记录前后哈希，沿用上次启用 compat 入口时的做法 |
| 用户的定义文件 | `.pi/agents/*.md` 现有字段全部继续有效，`thinking` 作为 `effort` 的别名 |
| 包内容 | `package.json` 的 `files` 加 `src`、`skills`、`workflows`、`tests`；加 `pi.skills` |

## 8. 风险

| 风险 | 应对 |
| --- | --- |
| 改坏线上扩展 | 1.1 的工作副本和开关 |
| 拆 `core.ts` 时改变了时序（监控、准入名额、取消与获取的竞争） | R5 只搬不改；20 个执行器用例和 `check-core-lifecycle` 是护栏；有疑问的地方保持原函数体不动，只换文件 |
| 进程内子会话拖垮父进程（没有崩溃隔离） | 并发上限；子会话的异常在执行器边界捕获并转成 failed；Herdr 下默认仍用终端 |
| 取不到父会话的模型运行时 | 1.8 先验证；退路是现有的 `getApiKeyAndHeaders` |
| 面板按键与编辑器冲突 | 1.10 先做最小面板验证按键，再做其余界面 |
| workflow 的 worker 被当成安全边界 | 文档写明 VM 不是安全沙箱；控制点是 Pi 活动工具策略和可信资源 |
| Herdr 子进程带 `--single-threaded` 启动，worker 线程在其中的行为未知 | 不给子 agent `Workflow` 工具，workflow 只在发起会话的进程里跑 |
| 两个后端行为逐渐分叉 | 合约测试；视图模型只在核心层生成 |

## 9. 每期完成的定义

1. 本期验收项全部通过。
2. `npm test`、`npm run typecheck`、`npm pack --dry-run` 通过，`tests/architecture.test.mts` 通过。
3. 改动了 Herdr 后端的，相应系统检查通过。
4. 没有遗留的临时开关、被注释掉的代码、未使用的导出。
5. README、`agent-backends.md`、设计稿里与本期相关的内容已更新。
6. 合回线上目录，新开一个 Pi 会话确认加载正常。

## 10. 仍待验证

| 项 | 在哪一步解决 |
| --- | --- |
| `pi.getSettings()` 是否保留未知键 | 1.1 |
| 是否有公开方式取得父会话的模型运行时 | 1.8 |
| Herdr 子进程是否有不加载上下文文件的启动参数 | 2.6 |
| `agent()` 的其余选项名 | 4.0 |
| worker 线程在 `--single-threaded` 下的行为 | Node 24.16.0 最小探针通过；正式 worker 不继承该参数，子 agent 不获得 Workflow |

## 11. 交付增量与验收边界

本轮补充 `mcpServers` 的父授权交集与资源限制、进程内 MCP 连接关闭、Windows 启动诊断、英文命令文案，以及父进程重启后的记录加载与 Herdr 监控重连。配置引用必须有父会话已经注册且可调用的 namespace 证据；未就绪、失败或仅提供资源而无法证明可调用的引用会报 `currently unavailable`。只有新的内联 namespace 可增加权限；用户及受信项目配置里的同名/同 namespace 冲突拒绝启动。

- `tests/agents/contract/executor.test.mts` 对两个生产执行器运行同一份合约，覆盖事件/取消监听、消息、中断、停止、结果和会话续跑；本轮 6/6 通过。
- `scripts/check-team-system.mts` 在最终源码上验证两个后端各三个 teammate 的三方消息身份、任务依赖/认领/完成、拒绝和批准关闭、父退出清理，共 10 项通过。复跑发现并修正 scripted provider 只看最后一条消息的问题：Pi 可把多条收件箱消息合并到一个请求，验收现在逐条处理未执行指令；失败轮次和通过轮次的私有 Core 均已清理。
- `scripts/check-native-session.mts` 已通过真实键盘 worktree 进入/退出和 Workflow 的 run、phase、filter、transcript、expand、Esc 操作。完整 Pi 父进程重启实测 PID `47964 → 48472`，同父会话、同 Core terminal 恢复记录与监控，最终结果投递 1 次并确认退出码 0；私有 Core 已清理。
- 重启恢复不包含更换 terminal 或重启整个 Core。绑定变化会显示 `monitor unavailable`；进程内活跃记录在父进程丢失后标为 `stopped`，可发送新消息继续已保存的对话。
- `scripts/check-herdr-startup-timing.mjs` 的 23 次独立受控 launch 验证 dispatch 不确定窗口以及 heartbeat/active 分离。未清空 Windows 文件缓存，未定位用户生产失败的根因。CLI 检测 3 秒和命令 10 秒预算保持不变。
- `scripts/check-agent-panel.mts` 在最终整合源码上通过真实键盘检查：空输入 Down 选中、Enter 转录及发信、ctrl+c 中断、Esc 返回、x 停止及再次 x 移除；用户 Core PID `9336` 不变。
- `scripts/check-core-lifecycle.mts` 在整合源码上重跑通过，覆盖单个/并行子进程、环境/runtime/CLI 凭据、字面 headers、收信、中断/停止/续跑、reload、失败/完成、中文及空格路径；用户 Core PID `9336` 不变。
- 非 Windows Herdr 后端仍未实现。验收使用短 `--session-dir` 避开 Windows 289 字符路径下的 SQLite 打开失败，该平台路径问题未在本包修复。未操作或重启用户 Core/GUI，操作系统窗口 resize 仍无本轮证据。

最终冻结源码验证：完整 Node 测试 **316/316**，两个 HUD standalone 均通过，零失败/取消/跳过；严格类型检查通过。`npm pack --dry-run --json` 包含 163 个文件，无旧 compat、node_modules 或测试日志；`git diff --check` 通过，src/extensions 没有中文界面文案。真实 Core 生命周期、两后端三成员团队、native worktree/Workflow、父进程重启和进程内面板按键的证据均已保留。

15 个命令的同名/同类参照及实际差异见 [command-reference.md](command-reference.md)。本轮还修正 Ultracode 非法参数误切换、禁用时误报开启，以及 worktree 切换后缺少结果通知；真实键盘检查确认新 context 会显示删除/保留路径，并保留有修改的 worktree。Agent/Workflow 卡片测试 11/11 通过，其中包含与 `pi-claude-code-ui@1.0.114` 的加载顺序及 reload 合约；私有 API 的未来版本兼容性仍需复测。
