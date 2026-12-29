# `lonewolf`（独狼模式）插件设计文档

适用于 `pi-tachikoma`，基于 `@earendil-works/pi-coding-agent` Extension API。本设计让 Agent 在长周期、高复杂度任务中保持**单主会话独立推进**，通过**上下文硬控与轮次软控联动**触发交接，以模拟用户输入驱动模型生成契约式交接文档，并在新会话中无缝接力，同时深度融入 `pi-tachikoma` 的目录分层、架构门禁、跨扩展 HUD（输入框上边框）与多终端并发防冲突体系。

> **语言与命名规范**：
> - 代码、路径、命令、临时目录与状态标识符统一使用单词 **`lonewolf`**（不使用 `lone-wolf`）；HUD 与状态栏标识统一使用全称 **`LONEWOLF`**（不使用 `LW` 简写）。
> - 插件向用户、终端 UI、模型及交接文档输出的所有运行时文本（通知、HUD 标签、`setStatus` 兜底文案、命令用法、拦截原因、系统约束、模拟用户指令、`write_handoff` Schema、交接 Markdown 模板、脱敏占位符及续接 Prompt）统一使用 **English**，并集中维护在 `src/lonewolf/messages.ts` 中；用户输入参数（如 `[name]`、`[focus]` 与仓库路径/标识符）按原样透传。

---

## 1. 核心设计原则

* **单兵作战（No Subagents）**：开启独狼模式后，从 **Tool Loadout 撤回**（`pi.setActiveTools()` + `event.systemPromptOptions.selectedTools`）、**System Prompt 约束段**（`event.systemPromptOptions.sections.pi_tachikoma_lonewolf`）与 **`tool_call` 硬拦截**三层限制 `pi-tachikoma` 自身及第三方多 Agent 工具（`Agent`、`Workflow`、`SendMessage` 等），并拦截 `bash` / `powershell` 递归拉起子 `pi` 进程。
* **非对称阈值控制**：上下文达到 `170,000 tokens` 为**硬控上限**，无论轮次多少均强制交接；`70` 轮为**软控阈值**，需结合最小交接上下文门槛（默认 `140,000 tokens`）共同触发交接，若仍未满足条件，每个链段最迟在第 `85` 个已完成执行轮次交接，即使上下文用量未知。
* **交接指令投递**：循环继续时在轮次边界提交指令；若自动压缩发生在队列已取出之后，则在下一次模型请求的 `context` 中注入指令。没有后续请求时由 `agent_settled` 发送，不轮询队列或等待固定时长。
* **契约式轻量交接**：交接文档定位为“运输中的临时契约”，遵循 **OS 临时目录存放、只引用不复制、强制脱敏、区分事实与假设、记录已否决方案、按下一棒焦点裁剪** 六项要点。
* **按 `chainId` 隔离防冲突**：不使用全局单指针文件；每条任务链拥有独立目录，配合 `O_EXCL` 长周期进程锁（`active.lock`）、PID 存活检测与仓库共享的原子写入（`writeFileAtomic`）及短事务文件锁（`withFileLock`），避免多终端覆盖与重复认领。
* **先写后归档（Write-Before-Archive）**：在 `write_handoff` 工具内部按“原子写新单 → 旧单移入 `archive/` → 原子更新 `meta.json` → 滚动清理 `archive/`”闭环执行，避免新文档写入失败导致活跃状态真空。
* **单一顶层命令入口**：全部交互收拢到 `/lonewolf` 子命令下，保持斜杠命令列表精简统一。
* **与现有 HUD 无缝融合**：通过 `src/shared/lonewolf-hud.ts` 与 [src/hud/context-meter.ts](file:///root/workspace/pi-tachikoma/src/hud/context-meter.ts) 集成（方案 A），在标准 TUI 与 Herdr 终端的输入框上边框统一显示 `LONEWOLF` 状态，零额外行高；同时保留 `ctx.ui.setStatus("lonewolf", ...)` 兼容排除 `context-meter` 时的 Pi 原生 Footer。

---

## 2. 目录分层、架构门禁与模块职责

严格遵循 `pi-tachikoma` 的**薄入口壳 + `src/` 分层 + 禁止 `index.ts` + 复用 `src/shared/`** 规范（详见 [tests/architecture.test.mts](file:///root/workspace/pi-tachikoma/tests/architecture.test.mts) 与 [tsconfig.json](file:///root/workspace/pi-tachikoma/tsconfig.json)）：

```text
pi-tachikoma/
├── package.json                        # pi.extensions 新增 "./extensions/lonewolf.ts"（必须排在 "./extensions/agents.ts" 之后）
├── README.md                           # 同步补充 Lonewolf 模式与 tachikoma.lonewolf 配置说明
├── docs/
│   └── command-reference.md            # 同步补充 /lonewolf 子命令参考
├── extensions/
│   └── lonewolf.ts                     # 薄入口壳：isChildSessionContext() 守卫 + registerLonewolf(pi)
├── src/
│   ├── shared/
│   │   ├── atomic-file.ts              # 复用现有 writeFileAtomic()
│   │   ├── background-activity.ts      # 复用现有 activeBackgroundWorkCount()（/lonewolf on 后台任务预警）
│   │   ├── child-session-context.ts    # 复用现有 isChildSessionContext()
│   │   ├── file-lock.ts                # 复用现有 withFileLock()（锚定在 chains/.meta-lock 串行化 meta.json 事务）
│   │   └── lonewolf-hud.ts             # 新增：lonewolf -> hud 跨扩展结构化状态桥接
│   ├── hud/
│   │   └── context-meter.ts            # 集成 lonewolf-hud 快照（对 pi.events/sessionManager 防御式可选访问），上边框渲染 LONEWOLF
│   └── lonewolf/
│       ├── register.ts                 # 生命周期钩子、write_handoff 工具、/lonewolf 命令路由/补全与跨会话接力
│       ├── state.ts                    # Phase / LonewolfConfig / LonewolfState、阈值判定、增量工具裁剪与持久化
│       ├── enhancement.ts              # 首任务预留、请求隔离、原生双提交与确认
│       ├── settings.ts                 # 读取 tachikoma.lonewolf（全 12 项）与 PI_TACHIKOMA_LONEWOLF_* 环境变量（6 项）
│       ├── lock.ts                     # chainId 归一化与校验、O_EXCL active.lock、PID 存活检测与链扫描
│       ├── handoff.ts                  # 精确防误杀脱敏、异步 Git 快照（含截断）、Write-Before-Archive、overflow 应急交接与四层清理
│       └── messages.ts                 # 集中维护全英文文案、Prompt、拦截原因与 Markdown 模板
└── tests/
    ├── architecture.test.mts           # LAYER_RULES 新增 LONEWOLF；锁定 lonewolf.ts 排在 agents.ts 之后
    ├── transcript/
    │   ├── package-integration.test.mts       # packageEntries 同步纳入 "lonewolf.ts"
    │   └── package-workflow-reload.test.mts   # packageEntries 同步纳入 "lonewolf.ts"
    ├── hud/
    │   └── top-border.standalone.mts   # 补充 LONEWOLF 上边框渲染、4 态宽度降级、分段着色与清理回归
    └── lonewolf/
        ├── thresholds.test.mts         # 非对称阈值、tokens===null、参数联动收敛、配置/环境变量合并单测
        ├── lock.test.mts               # chainId 归一化/防路径穿越、O_EXCL 原子锁、陈旧锁接管、跨重启清理单测
        ├── handoff.test.mts            # 脱敏与防误杀、Write-Before-Archive、四层清理、Git/Prompt 截断、overflow 应急交接单测
        └── lifecycle.test.mts          # Hook 拦截、session_tree/fork、turn_end outcome、增量工具恢复、跨会话接力与子会话隔离单测
```

### 2.1 层级依赖规则与编译约束

* **`tests/architecture.test.mts` 新增层级与加载顺序门禁**：
  ```ts
  const LONEWOLF = /^src\/lonewolf\//;
  // 加入 LAYER_RULES：
  { layer: "lonewolf", matches: LONEWOLF, mayImport: [LONEWOLF, SHARED] },
  ```
  `hud` 层已有规则 `{ layer: "hud", matches: /^src\/hud\//, mayImport: [/^src\/hud\//, SHARED] }`，双方仅通过 `src/shared/lonewolf-hud.ts` 通信，**零直接耦合**；单独启用或排除任一扩展均不会报错。
  同时在 `package.json` 的 `pi.extensions` 中，`./extensions/lonewolf.ts` **必须排在 `./extensions/agents.ts` 之后**（并在测试中显式断言该顺序），确保 Pi 按加载顺序执行 `before_agent_start` 时，`lonewolf` 能可靠移除 `agents.ts` 写入的 `pi_tachikoma_agents` / `pi_tachikoma_workflow` 系统提示词段落，而无需侵入修改 `src/agents/`。
* **薄入口壳 `extensions/lonewolf.ts`**：
  ```ts
  /** Pi entry: single-session lonewolf mode with automated handoff. */
  import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
  import { isChildSessionContext } from "../src/shared/child-session-context.ts";
  import { registerLonewolf } from "../src/lonewolf/register.ts";

  export default function lonewolfExtension(extensionApi: ExtensionAPI): void {
  	// In-process subagent sessions never run root lonewolf orchestration.
  	if (isChildSessionContext()) return;
  	registerLonewolf(extensionApi);
  }
  ```
* **TypeScript 约束**：遵循 [tsconfig.json](file:///root/workspace/pi-tachikoma/tsconfig.json) 的 `NodeNext`、`strict: true`、`allowImportingTsExtensions: true`、`erasableSyntaxOnly: true`（所有相对导入带 `.ts` 后缀；不使用 TS `enum` 或参数属性）。

### 2.2 模块职责明细

| 模块 | 核心职责与对外接口 |
| :--- | :--- |
| **`extensions/lonewolf.ts`** | Pi 包入口；通过 `isChildSessionContext()` 拦截子会话加载，委托给 `registerLonewolf(pi)`。 |
| **`src/shared/lonewolf-hud.ts`** | 导出 `LONEWOLF_HUD_EVENT`、`LonewolfHudSnapshot`、`setLonewolfHudState()`、`clearLonewolfHudState()`、`getLonewolfHudState()`；基于 `globalThis[Symbol.for("pi-tachikoma:lonewolf-hud")]` + `pi.events` 桥接。 |
| **`src/lonewolf/register.ts`** | 注册 Pi 生命周期 Hook（含 `session_tree`）、`write_handoff` 工具（`exposure: "model-only", defaultActive: false`）、`/lonewolf` 命令路由与 `getArgumentCompletions` 补全、跨会话 `pending` 交接认领与 `switchToHandoffSession()`。 |
| **`src/lonewolf/state.ts`** | 定义 `Phase`、`LonewolfConfig`、`LonewolfState`（含 `handoffRoot`、`withdrawnTools`）、`ThresholdOutcome`；封装 `evaluateThresholds()`、`persistState()`（`pi-tachikoma:lonewolf-state`）、`restoreState()`（基于 `getBranch()`）与 `syncHudAndStatus()`。 |
| **`src/lonewolf/settings.ts`** | 读取 `PI_TACHIKOMA_LONEWOLF_*` 环境变量（6 项）与 `pi.getSettings().tachikoma?.lonewolf`（全 12 项），合并 `DEFAULT_CONFIG`（`blockedSubagentTools` 追加去重）。 |
| **`src/lonewolf/lock.ts`** | 封装 `getHandoffRoot(cwd)`、`generateChainId(name?)`、`validateChainId(id)`、`acquireChainLock()`、`releaseChainLock()`、`listOtherActiveLocks()`、`isPidAlive()`、`readChainMeta()` / `writeChainMeta()`（内部复用锚定在 `chains/.meta-lock` 的 `withFileLock` + `writeFileAtomic`）。 |
| **`src/lonewolf/handoff.ts`** | 封装 `redactSecrets()`、`collectGitSnapshot(pi, cwd, signal?)`（异步 `pi.exec` + 行数/字节截断）、`commitHandoff()`（Write-Before-Archive，复用 `writeFileAtomic`）、`buildEmergencyOverflowHandoff()`、`cleanupArchive()`、`cleanupExpiredChains()` 与 `cleanupAllUnlockedChains()`。 |
| **`src/lonewolf/messages.ts`** | 集中导出 `COMMAND_TEXT`、`LIFECYCLE_TEXT`、`GUARD_TEXT`、`HANDOFF_TOOL_TEXT`、`HANDOFF_RETRY_PROMPT`、`buildHandoffUserPrompt()`、`renderHandoffMarkdown()` 与 `buildKickoffPrompt()`。 |

---

## 3. 存储架构与跨会话防冲突

### 3.1 运行时存储目录（OS 临时目录）

使用 `os.tmpdir()` 按项目规范绝对路径（`realpathSync` 兜底 `resolve`）的 SHA-1 前 10 位隔离仓库，再按 `chainId` 隔离并发任务链，避免污染项目工作区与 `git status`：

```text
$TMPDIR/pi-lonewolf/<repoHash>/
└── chains/
    ├── .tachikoma-lock.sqlite          # withFileLock() 仓库级短事务锁（锚定 chains/.meta-lock，不进入单链子目录）
    ├── fix-auth-a1b2/                  # 任务链 A（独立 chainId）
    │   ├── meta.json                   # { status, activeSessionId?, handoffPath, chainIndex, nextSessionFocus, config, updatedAt }
    │   ├── active.lock                 # 原子占用锁（flag: "wx"），记录 { pid, chainId, sessionId, acquiredAt }
    │   ├── handoff-003.md              # 根目录仅保留当前唯一活跃交接单
    │   └── archive/                    # 历史归档（滚动清理仅扫描此目录）
    │       ├── handoff-001.md
    │       └── handoff-002.md
    └── refactor-sql-c3d4/              # 任务链 B（与 A 隔离）
        ├── meta.json
        └── handoff-001.md
```

`meta.json` 中的 `status` 取值为 `"active"`、`"pending"` 或 `"completed"`。任务链开启时，会将当前计算出的 `handoffRoot`（`$TMPDIR/pi-lonewolf/<repoHash>`）持久化到 `LonewolfState.handoffRoot`；后续该链的元数据读写、交接单写入与锁校验/释放一律优先使用 `state.handoffRoot`，避免中途执行 `/enter-worktree` 切换 `cwd` 导致 `repoHash` 漂移而与原任务链失联。

### 3.2 并发冲突防护矩阵

| 冲突场景 | 防护机制 |
| :--- | :--- |
| **多终端覆盖全局指针** | 不使用全局 `LATEST.json`；`/lonewolf on` 生成唯一 `chainId`（如 `fix-auth-a1b2`）并持久化到 Session Entry，每条会话仅读写自身 `chains/<chainId>/meta.json`。 |
| **双开重复认领同一任务链** | 启动或恢复前通过 `fs.writeFileSync(lockPath, payload, { flag: "wx", mode: 0o600 })` 原子建锁；遇到 `EEXIST` 时解析 `pid` 并调用 `process.kill(pid, 0)` 检测（`EPERM` 仍视为存活）：存活则拒绝认领并提示占用 PID；进程已退出或锁文件损坏则按陈旧锁删除后重新 `wx` 争抢（防止双进程同时接管同一陈旧锁）。 |
| **元数据半写损坏与目录清理锁冲突** | 复用 [src/shared/atomic-file.ts](file:///root/workspace/pi-tachikoma/src/shared/atomic-file.ts) 的 `writeFileAtomic()` 写入 `handoff-NNN.md` 与 `meta.json`；对 `meta.json` 的读改写使用 [src/shared/file-lock.ts](file:///root/workspace/pi-tachikoma/src/shared/file-lock.ts) 的 `withFileLock()` 串行化，且锁路径统一锚定在 **`join(handoffRoot, "chains", ".meta-lock")`**（使 `.tachikoma-lock.sqlite` 位于 `chains/` 一处而非 `<chainId>/` 内，避免删除单个链目录时在 Windows 触发 `EBUSY`/`EPERM` 或 POSIX inode 竞态）。所有链目录扫描仅处理子目录条目，目录清理对 `rmSync` 做 best-effort 异常捕获。 |
| **多条 `pending` 链恢复歧义** | `/lonewolf resume` 无参扫描到多条未加锁 `pending` 链时：TUI 模式调用 `ctx.ui.select()` 展示 `chainId`、`chainIndex` 与 `nextSessionFocus` 供选择；非 TUI 模式（`rpc`/`print`/`json`）列出候选 `chainId` 并提示显式传参 `/lonewolf resume <chainId>`。 |
| **同目录并行改代码与中途切 Worktree** | `/lonewolf on` 时扫描 `chains/` 下其他存活 PID 持有的 `active.lock`；若存在则发出 `COMMAND_TEXT.worktreeWarning`，建议使用 `/enter-worktree` 或 `git worktree` 隔离工作区。若开启后中途执行 `/enter-worktree` 切换 `cwd`，依赖 `LonewolfState.handoffRoot` 仍能准确定位原链目录与锁文件。 |
| **会话切换 / Reload / Fork 误删或共享锁** | `session_shutdown` 必须检查 `event.reason` 与“正在接力中的 `chainId`”标记：仅在 `event.reason === "quit"` 或切换到了**非本链**会话时释放 `active.lock`；`reason === "reload"` 或本链 `newSession()` 接力切换时**保留锁归属当前进程 PID**。对 `/fork` 产生的新会话（`session_start` 且 `reason === "fork"`），自动关闭独狼回到 `idle`，防止新旧分支共用同一 `chainId`。 |

---

## 4. 非对称阈值策略与四态状态机

### 4.1 非对称阈值判定矩阵（`evaluateThresholds`）

默认参数：`maxTokens = 170_000`（硬控上限）、`softWarnRatio = 0.9`（约 `153,000` 软预警）、`maxTurns = 70`（轮次软阈值）、`minHandoffTokens = 140_000`（最小交接上下文门槛）。

判定按以下优先级自上而下执行：

| 优先级 | 轮次条件 | 上下文 Token 条件 | 判定动作 (`ThresholdOutcome`) | 系统行为 |
| :---: | :--- | :--- | :--- | :--- |
| **1** | 任意 | `tokens !== null && tokens >= maxTokens`（`170k`） | `handoff`（硬控） | 立即切入 `handoff_required`，锁定写与命令工具，激活 `write_handoff`，确保下一次模型请求收到交接指令。 |
| **1b** | `turnCount >= 85` | 任意（包括 `null`） | `handoff`（轮次硬控） | 每个链段最多 85 个执行轮次，不受软阈值 `maxTurns` 影响。 |
| **2** | `turnCount >= maxTurns`（`70`） | `tokens !== null && tokens >= minHandoffTokens`（`140k`）且 `< maxTokens` | `handoff`（组合触发） | 切入 `handoff_required`，强制编写交接文档。 |
| **3** | `turnCount >= maxTurns`（`70`） | `tokens === null` 或 `tokens < minHandoffTokens`（`140k`） | `soft_turn_warn` | **不锁工具、不交接**；仅在 `turnWarned === false` 时通知一次并置 `turnWarned = true`，不向模型注入多余消息；HUD 显示 `wait 140k`；继续运行直至达到 `140k` 或第 `85` 轮。 |
| **4** | `turnCount < maxTurns`（`70`） | `tokens !== null && tokens >= maxTokens * softWarnRatio`（`153k`）且 `< maxTokens` | `soft_token_warn` | 仅在 `softWarned === false` 时通知一次并置 `softWarned = true`，不锁工具。 |
| **5** | 其他情况 | 低于软预警线或为 `null` | `none` | 正常递增轮次并刷新 HUD。 |

> **关键边界**：若 `turnCount` 已超过 `70` 轮，某轮上下文从 `100k` 增长至 `142k`，会在该轮 `turn_end` 直接命中优先级 2 触发交接，无需等待 `153k` 或 `170k`。

### 4.2 四态有限状态机

| 状态 (`Phase`) | 进入条件 | 行为约束 | 退出条件 |
| :--- | :--- | :--- | :--- |
| **`idle`** | 初始态；`/lonewolf off`；`isTaskComplete: true`；达到 `maxChains` 熔断上限 | 插件不拦截工具；`write_handoff` 未激活；清除 HUD 状态与 `setStatus`。 | `/lonewolf on` 进入 `running`；`/lonewolf handoff` 进入 `handoff_required`；`/lonewolf resume` 切新会话后进入 `running`。 |
| **`running`** | `/lonewolf on`；新会话接力启动（`chainIndex + 1`） | 撤回并拦截 Subagent/Workflow 工具；`write_handoff` 保持未激活；`turn_end` 递增计数并判定阈值；拦截 `threshold` 自动压缩。 | 命中 `handoff`、拦截自动压缩或执行 `/lonewolf handoff` 时进入 `handoff_required`；`overflow` 应急交接直接进入 `handoff_ready`。 |
| **`handoff_required`** | 触发硬控/组合交接、拦截 `threshold` 压缩或手动交接 | 激活 `write_handoff`；`tool_call` 仅放行 `write_handoff` 与内置只读工具（`read`/`grep`/`find`/`ls`），显式拦截 `codemode`、写与命令工具；`turn_end` 不再计数。 | `overflow` 直接生成应急交接单进入 `handoff_ready`；`write_handoff` 落盘后：若 `isTaskComplete === true` 则置 `completed`、释放锁并回到 `idle`；否则进入 `handoff_ready`。 |
| **`handoff_ready`** | `write_handoff` 落盘且未完成，或 `overflow` 应急交接单生成完成 | `tool_call` 拦截全部工具；等待 `agent_settled` 触发接力。 | `/lonewolf next` 创建新会话后由新实例重置为 `running`；达到 `maxChains` 则提示并回到 `idle`。 |

---

## 5. Pi 生命周期 Hook、工具控制与跨会话接力

### 可选的首任务增强

新链默认开启首任务增强与交接行动规划，每个链段从 `running.awaiting_task` 开始。在 `settings.json` 中设置 `tachikoma.lonewolf.promptEnhancement` 为 `false` 可关闭。启用时的 `/clear` 继承配置并重置机会，原地更新阈值不重置。命令、Skill、纯图片、普通扩展输入、流式追加和追问不触发增强；`Chain #1` 对首个普通用户输入执行提示词增强，`Chain #2+` 对交接启动文档（`kickoffPrompt`）执行交接行动规划（输出核验清单、范围与验收标准、避坑约束、3~7 步执行计划及应急溢出恢复策略），不改写或截断原交接单。

1. `enhancing`：在当前分支确认原生用户消息 U1。保留正常工具声明与请求限制，仅向本次模型请求投影阶段专属单工具（`Chain #1` 为 `enhance_prompt({ prompt })`，`Chain #2+` 为结构化行动规划工具 `plan_continuation({ taskChecklist, verificationFirst, scopeAndDoneCriteria, guardrails, executionSteps, emergencyRecovery? })`）并在模型请求副本中加入对应指令，拦截其他工具调用；工具执行返回 `terminate: true` 提前结束本轮，避免无意义续轮，并兼容无工具调用的合规纯文本回退。`write_handoff` 与 `plan_continuation` 之间通过里程碑级 `taskChecklist`（3–12 项，`[x]`/`[~]`/`[ ]`/`[!]`）持续传递全局进度。模型返回的 A1 不计入执行轮次，但计入上下文、费用及耗时。硬阈值、压缩保护和手动交接优先。
2. `submitting`：增强轮末撤下临时工具，持久化提交检查点后调用一次 `pi.sendUserMessage`，禁用命令与模板展开。结果限 8 KiB（UTF-8）；无效结果在安全时降级（`Chain #1` 降级为原文 U1，`Chain #2+` 降级为精简续接执行指令，避免重复提交 24KB 交接单）；取消不降级。即使内容与 U1 相同也新增原生 U2，不重复挂载附件。
3. `executing`：核对分支 ID、顺序、模型可见的 U1/U2 及归属后，注入执行护栏（`EXECUTION_GUARD` / `CONTINUATION_EXECUTION_GUARD`）并恢复正常工具策略。自动提交不是新授权，执行及其工具续轮以原始限制与磁盘/Git 实态为准。首次执行响应才计为第 1 轮。完成信号和用量约定见 [ACP 指南](acp.md#lonewolf-prompt-enhancement)。

30 秒内未确认 U2 则进入 `submission_unconfirmed`。取消或恢复未完成尝试时不自动重发；已确认 U2 但无执行回复时结果未知。查看 `/lonewolf status` 与历史后可主动发送新指令。检查点不复制正文或附件。空会话只有自定义检查点时不保证已创建会话文件，内存会话不能跨进程恢复。

**兼容性限制**：SDK 没有持久化的输入来源或发送事务 ID。其他扩展并发发送同文、替换输入标记或修改最终请求时，不能保证唯一归属；原生 RPC 的空闲期取消也不等于撤回待发消息。使用存在上述冲突的扩展或未适配双提交的 RPC 客户端时，建议关闭增强。

### 5.1 生命周期 Hook 编排表（基于 Pi 1.6+ SDK 实测行为）

| Pi 钩子 | 执行职责 |
| :--- | :--- |
| **`session_start`** | 1. 若 `event.reason === "new"` 且本会话管理器绑定了待认领接力快照：消费快照，若原会话自定义过 `model` / `thinkingLevel` 则恢复（参考 [src/commands/aliases.ts](../src/commands/aliases.ts)），初始化新链 `state`（`enabled: true, phase: "running", chainId, handoffRoot, turnCount: 0, chainIndex: nextChain, softWarned: false, turnWarned: false, handoffRetryCount: 0, withdrawnTools: []`），通过**当前新实例的 `pi.appendEntry("pi-tachikoma:lonewolf-state", state)`** 持久化，并同步工具集与 HUD。<br>2. 若为 `/clear` 且快照中有独狼配置，则以该配置开启独立新链；否则从 **`ctx.sessionManager.getBranch()`**（而非 `getEntries()`，避免跨分支污染）倒序恢复当前分支最新 `pi-tachikoma:lonewolf-state`：<br>   - 若 **`event.reason === "fork"`** 且继承了 `enabled === true` 的独狼状态：不复用原 `chainId` 锁，自动向新 fork 会话追加一条 `{ enabled: false, phase: "idle" }` entry，恢复 `withdrawnTools`（如有），并通知 `LIFECYCLE_TEXT.forkDisabled` 引导如需继续可运行 `/lonewolf on` 开启新链；<br>   - 其他原因且处于活跃状态时，基于 `state.handoffRoot ?? getHandoffRoot(ctx.cwd)` 校验/续认领 `active.lock`（若已被其他存活进程占用则回落 `idle` 并提示）。<br>3. 静默执行过期 TTL 清理。<br>4. 若当前未启用独狼模式且检测到未加锁的 `pending` 链，提示 `LIFECYCLE_TEXT.pendingFound`（引导运行 `/lonewolf resume`）。<br>5. 增量同步工具可见性（`syncToolPolicy()`）并刷新 HUD 与 `setStatus`。 |
| **`session_tree`** | 当用户通过 `/tree` 导航切换会话分支节点时，重新从 **`ctx.sessionManager.getBranch()`** 倒序恢复新分支的 `pi-tachikoma:lonewolf-state`：<br>1. 若旧状态持有活跃锁且新分支切回 `idle` 或指向不同 `chainId`，先释放旧锁并按旧 `withdrawnTools` 恢复工具；<br>2. 若新分支处于活跃独狼态，校验/续占其 `active.lock`（若已被其他存活 PID 占用则回落 `idle` 并通知）；<br>3. 重新执行 `syncToolPolicy()` 与 `syncHudAndStatus()`，确保内存状态、锁、工具边界与新分支完全一致。 |
| **`before_agent_start`** | （依赖 `package.json` 中 `./extensions/lonewolf.ts` 排在 `./extensions/agents.ts` 之后加载）<br>1. 当 `enabled && disallowSubagents` 时：<br>   - 写入 `event.systemPromptOptions.sections.pi_tachikoma_lonewolf = GUARD_TEXT.systemPromptConstraint`（**不修改**只读 `event.systemPrompt`，也不返回覆盖型 `{ systemPrompt }`）；<br>   - 从 `event.systemPromptOptions.selectedTools` 中同步剔除被禁用的多 Agent 工具（`Agent`、`Workflow`、`SendMessage`、`TaskStop`、`ListAgents`、`TaskCreate`、`TaskUpdate`、`TaskGet`、`TaskList` 及配置名单），并删除 `event.systemPromptOptions.sections.pi_tachikoma_agents` / `pi_tachikoma_workflow` 避免提示词自相矛盾。<br>2. 当 `phase === "handoff_required"` 时，确保 `write_handoff` 位于 `selectedTools` 中；其他阶段确保 `write_handoff` 不在 `selectedTools` 中。 |
| **`turn_start`** | 锁冲突后首次普通聊天时写入暂停标记。启用时执行增量式 `syncToolPolicy()`：仅基于当前 `pi.getActiveTools()` 剔除被禁用的多 Agent 工具（将新剔除项并入 `state.withdrawnTools`）并按阶段增删 `write_handoff`，**绝不覆盖** `--tools`、`settings.json` 或 `--agent`（`session-agent-suite.ts`）对其他工具的裁剪。 |
| **`tool_call`** | 按 3 级优先级判定（拦截返回 `{ block: true, reason }`，文案取自 `GUARD_TEXT`）：<br>1. **Subagent / 多 Agent 拦截**（所有启用态生效，兜底含 `codemode` 嵌套调用）：<br>   - 拦截 `pi-tachikoma` 内置多 Agent 工具名（大小写不敏感匹配）：`Agent`、`Workflow`、`SendMessage`、`TaskStop`、`ListAgents`、`TaskCreate`、`TaskUpdate`、`TaskGet`、`TaskList`；<br>   - 拦截 `blockedSubagentTools` 配置名单与 `SUBAGENT_TOOL_REGEX`（`/(sub[-_]?agent\|spawn[-_]?agent\|delegate\|parallel[-_]?agent)/i`）；<br>   - 若为 `bash` 或 `powershell`（兼容 Windows），拦截匹配 `(^\|[;&\|]\s*)pi(?:\.exe\|\.cmd)?\s+(-p\|--print\|--headless\|run)\b` 的递归子进程命令。<br>2. **`handoff_required` 拦截**：仅放行 `write_handoff` 与 4 个内置只读工具白名单（`read`、`grep`、`find`、`ls`），显式拦截 `codemode`、写工具、shell 工具及其他自定义/MCP 工具。<br>3. **`handoff_ready` 拦截**：拦截全部工具，避免旧会话继续变更状态。 |
| **`turn_end`** | 仅在 `enabled && phase === "running" && event.outcome === "completed"` 时，对执行轮按 `messageEntryId` 去重、计数，增强轮不计数，两者均调用 `evaluateThresholds()`。达到交接阈值后进入 `handoff_required`。若有工具结果或排队消息，返回 `BoundaryResult.entries` 中的 `custom_message` 和 `continue: true`，由 Pi 在下一次请求前提交；否则保留交接指令，等待下一次请求或 `agent_settled`。 |
| **`session_before_compact`** | 未启用或用户手动 `/compact` 时放行。其他情况按阶段处理：<br>1. `running`：拦截 `threshold`，进入 `handoff_required` 并保留交接指令。<br>2. `handoff_required`：继续拦截 `threshold`，不重复触发。<br>3. 上述两个阶段发生 `overflow` 时，统一调用 `buildEmergencyOverflowHandoff()`（详见 §10.4），直接写入应急交接单并进入 `handoff_ready`，清除待投递指令，更新工具、快照和 HUD 并通知用户。<br>4. `handoff_ready`：拦截所有自动压缩，保留现有交接单。 |
| **`context`** | 若处于 `handoff_required` 且有待投递指令，将其作为用户消息追加到本次模型请求并清空待投递指令。此时 Pi 可能已经取出排队消息，无需等待异步 `input` 钩子。 |
| **`agent_settled`** | 取代原设计的 `agent_end` + `setTimeout`（Pi 1.6+ 在所有自动重试/压缩/队列检查彻底结束后才触发 `agent_settled`，彻底消除队列竞态）：<br>1. 若 `event.aborted === true`（用户按 `Esc` 中断）：**不自动重试也不自动切会话**；若处于 `handoff_required` 或 `handoff_ready`，弹出英文提示按阶段引导用户运行 `/lonewolf handoff` 或 `/lonewolf next`，也可 `/lonewolf off`。<br>2. 若 `phase === "handoff_required"`：<br>   - 若仍有待投递的 `pendingHandoffPrompt`，清除后用 `pi.sendUserMessage()` 发送；<br>   - 否则模型未调用 `write_handoff` 即自然结束：若 `handoffRetryCount < config.maxHandoffRetries`（默认 `2`），递增 `handoffRetryCount` 并发送 `HANDOFF_RETRY_PROMPT`；若已达上限则停止自动重试并通知用户手动干预（防止网络/配额异常导致死循环）。<br>3. 若 `phase === "handoff_ready"`：<br>   - 检查 `chainIndex >= config.maxChains` 熔断：超限则通知并回到 `idle`（恢复 `withdrawnTools`，`meta.json` 保持 `pending` 以便后续手动 `/lonewolf resume`）；<br>   - 未超限且 `config.autoSwitch === true`：直接调用 `pi.sendUserMessage("/lonewolf next", { expandPromptTemplates: true })`；<br>   - `config.autoSwitch === false`：TUI 模式调用 `ctx.ui.setEditorText("/lonewolf next")` 并通知按回车确认，非 TUI 模式仅通知运行 `/lonewolf next`。 |
| **`session_shutdown`** | 清理当前会话的 HUD 快照与 `setStatus`；**仅在 `event.reason === "quit"`，或非本链交接切换（`switchingChainId !== state.chainId` 且 `event.reason !== "reload"`）时**调用 `releaseChainLock()` 释放 `active.lock`。 |

**`/clear` 与 `/new`**：`/clear` 的快照按会话管理器绑定。源会话在 `session_shutdown (new)` 时仅复制内存中仍启用的独狼配置；`newSession.setup` 将快照移交给指定目标的管理器。新实例恢复模型和思考级别，按当前工作目录创建独立的 `running` 链（`#1`、0 轮），不继承交接文件、告警或重试次数。旧链释放锁但不标记完成，仍可通过 Pi 的 `/resume` 恢复已保存的会话。命令在 `finally` 中清理快照；取消不影响原链。同进程其他 `/new` 即使同时切换或使用 `--no-session` 也不会继承快照。

**快照与轮次恢复**：启动、`/reload`、Pi 原生 `/resume` 和 `/tree` 均使用当前分支最新快照的配置和阶段。仅计数缺失或无效时，向前寻找同一 `chainId`、`chainIndex` 和连续启用区间内的有效计数（包括 0）。从最后已计数的 `lastCountedEntryId` 之后补算运行阶段的 `stop`、`length`、`toolUse` 助手消息；旧版快照以快照位置为界。交接阶段及中断、报错和未完成消息不计入。遇到 `pi-tachikoma:lonewolf-pause` 标记停止补算，直到恢复成功后写入的下一条运行快照；正常恢复不追加快照。

**恢复激活条件**：锁冲突时保留原检查点，只在内存中停用，首次普通聊天才追加暂停标记。锁释放后可通过 `/reload` 重试。元数据缺失、已完成、已被新链段接替或归属其他会话的快照不自动激活，需要时用 `/lonewolf on` 开启新链。旧版 `active` 元数据若缺少 `activeSessionId` 且有 `handoffPath`，仅当分支的 `lastHandoffPath` 与之相同且链段编号恰好比元数据大 1 时，才补写归属和链段。`handoff_ready` 要求元数据为 `pending`、链段和交接路径一致且文件存在。

### 5.2 跨会话接力流（`switchToHandoffSession`）

鉴于 `@earendil-works/pi-coding-agent` 在 `ctx.newSession()` 中会先销毁旧会话（使旧 `pi` / `ctx` 失效）并加载新扩展实例，再依次运行新实例的 `session_start` 与 `withSession(replacementCtx)`，接力流严格按以下 4 步闭环执行：

1. **校验与准备**：读取目标 `handoff-NNN.md` 原文、记录 `parentSession = ctx.sessionManager.getSessionFile()`（`--no-session` 内存会话时为 `undefined`）及当前 `model` / `thinkingLevel`；在目标锁保护下复核 `pending` 和交接文件，保留原链锁直到原会话实际关闭。
2. **保护本次会话替换（`try / finally`）**：
   - 同链接力时设置 `switchingChainId = chainId`，阻止旧会话 `session_shutdown (reason: "new")` 释放 `active.lock`；
   - 准备 `{ chainId, handoffRoot, nextChainIndex, handoffPath, config, model, thinkingLevel }` 快照，供本次 `newSession.setup` 绑定；
   - 外层 `finally` 在成功、取消或抛错时均复位 `switchingChainId`，并清除本次替换的快照。
3. **调用 `ctx.newSession({ parentSession, setup, withSession })`**：
   - Pi 销毁旧会话、加载新扩展实例后，在 `setup` 中以目标 `sessionManager` 为 `WeakMap` 的键绑定快照，再触发 `session_start (new)`；
   - **新扩展实例**在 `session_start` 中只消费自己管理器对应的快照，恢复 `model`/`thinkingLevel`，初始化新 `state`（保留 `handoffRoot`），确认锁归属，使用**新实例自己的 `pi.appendEntry`** 写入从第 0 轮开始的 `pi-tachikoma:lonewolf-state`，原子更新 `meta.json` 的 `status: "active"`、`chainIndex` 和 `activeSessionId`，同步工具集并刷新 HUD。
4. **在 `withSession(replacementCtx)` 启动新会话循环（含失败兜底）**：
   - 仅使用传入的 **`replacementCtx`**（绝不调用旧闭包的 `pi` 或旧 `ctx`）；
   - 通过 `buildKickoffPrompt(chainId, nextChainIndex, handoffPath, content)` 组装续接 Prompt（内联正文上限 **24KB**，超出时截断正文并提示使用 `read` 查看磁盘上的 `handoffPath`）；
   - `await replacementCtx.sendUserMessage(kickoffPrompt)` 返回后，检查目标当前分支新增的用户消息是否包含启动指令。若 `input` 钩子拦截、指令未写入或发送抛错，则回滚至原 `pending` 元数据、释放目标锁并停用新链段，提示修复后运行 `/lonewolf resume`。
   - 若 `newSession` 返回 `{ cancelled: true }`，保留原会话的锁和目标 `pending` 状态，仅释放本次切换新获取的锁并通知用户取消（`switchingChainId` 与快照由 `finally` 统一清理）。

---

## 6. 统一命令集（`/lonewolf`）与 HUD 集成规范（方案 A）

### 6.1 子命令路由表、参数校验与补全

插件仅注册单一顶层命令 `/lonewolf`，按首个空格拆分 `sub` 与 `rest`（无子命令时默认执行 `status`；未知子命令或非法参数值输出简明英文用法错误并中止，不修改状态）：

| 命令 | 参数 | 核心行为 |
| :--- | :--- | :--- |
| **`/lonewolf on`** | `[name] [--max-tokens N] [--max-turns N] [--min-handoff-tokens N] [--auto-switch on\|off]` | 开启独狼模式（同时向后兼容纯位置写法 `[name] [maxTokens] [maxTurns] [minHandoffTokens]`，若首参为纯数字自动识别为 `maxTokens` 避免歧义）：<br>• **重复调用语义**：若当前已处于 `running` 态且传入了新阈值/开关参数，则**原地更新当前链的 `config`**（保持 `chainId`/`chainIndex`/`turnCount`/锁不变），持久化并立即重评阈值与刷新 HUD；若无参更新或已处于 `handoff_required`/`handoff_ready`，则提示当前状态并拒绝覆盖。<br>• **后台任务预警**：调用 [src/shared/background-activity.ts](file:///root/workspace/pi-tachikoma/src/shared/background-activity.ts) 的 `activeBackgroundWorkCount(sessionId)`，若 `> 0` 则发出英文 `warning` 通知（允许开启并禁止新派发，但不强杀已有后台任务）。<br>• **常规开启**：检查同目录其他存活锁并预警；归一化 `name` 生成 `chainId`、记录 `handoffRoot` 并原子加锁；计算联动阈值、增量撤回多 Agent 工具（记录 `withdrawnTools`）、写入 `active` 元数据并刷新 HUD。 |
| **`/lonewolf off`** | 无 | 关闭独狼模式；将当前链 `meta.json` 置为 `completed`（若存在）；释放 `active.lock`；移除 `write_handoff` 并**仅恢复 `state.withdrawnTools` 中仍在 `getAllTools()` 内的工具**；重置为 `idle` 并清除 HUD 与 `setStatus`。 |
| **`/lonewolf status`** | 无 | 输出英文状态摘要（阶段、`chainId`、`Chain #`、`turnCount/maxTurns`、`minHandoffTokens`、`tokens/maxTokens`、`autoSwitch`、`lastHandoffPath`）。 |
| **`/lonewolf handoff`** | `[focus]` | 进入 `handoff_required` 并按原样传入可选 `focus`。未启用时复用 `startFreshChain()`，初始化失败则释放锁、还原工具和原状态。空闲时直接发送，运行中在下一次请求或 `agent_settled` 投递。已处于 `handoff_ready` 时拒绝重写，引导运行 `/lonewolf next` 或 `/lonewolf off`。 |
| **`/lonewolf next`** | 无 | 若 `!ctx.isIdle()` 先 `await ctx.waitForIdle()` 等待当前流自然结束（参照 [src/agents/tools/worktree.ts](file:///root/workspace/pi-tachikoma/src/agents/tools/worktree.ts#L100)）；仅在 `handoff_ready` 且当前链最新交接单仍为 `pending` 时，调用 `switchToHandoffSession()` 创建关联 `parentSession` 的新会话并继续任务。 |
| **`/lonewolf resume`** | `[chainId]` | 若 `!ctx.isIdle()` 先 `await ctx.waitForIdle()`；显式传参时严格校验 `chainId` 格式防路径穿越；无参则扫描当前仓库未加锁的 `pending` 链，多条时在 TUI 中通过 `ctx.ui.select()` 弹窗选择（非 TUI 则列出 `chainId` 提示显式传参）；原子加锁后切入新会话接力。 |
| **`/lonewolf clean`** | `[--all]` | 默认清理所有非 `pending`、无存活锁的历史 `archive/` 文件；加 `--all` 时额外清空所有未加锁的任务链目录（保留存活进程加锁的链，跳过 `.tachikoma-lock.sqlite`）。 |

* **输入安全校验**：
  * `name` 归一化规则：转为小写 ASCII，将非 `[a-z0-9]` 连续字符折为单个 `-`，去首尾 `-` 并截断至最多 **32 字符**（结果为空时回退 `"task"`），再拼接 `-<4 位随机 hex>` 构成 `chainId`。
  * `/lonewolf resume <chainId>` 必须严格匹配 `/^[a-z0-9][a-z0-9-]{0,63}$/`，拒绝 `../`、路径分隔符及非法字符，防止路径穿越。
  * 数值参数（`maxTokens`、`maxTurns`、`minHandoffTokens`）必须为正整数；`--auto-switch` 仅接受 `on|off|true|false`；非法值直接通知英文用法错误并中止。
* **命令自动补全（`getArgumentCompletions`）**：
  * 首参数补全 7 个子命令（`on`、`off`、`status`、`handoff`、`next`、`resume`、`clean`）；
  * `on ` 后补全常用标志（`--max-tokens`、`--max-turns`、`--min-handoff-tokens`、`--auto-switch`）；`clean ` 后补全 `--all`；
  * `resume ` 后动态扫描当前仓库未加锁的 `pending` 链并补全候选 `chainId`（描述附 `Chain #<n> · <focus>`）。

### 6.2 HUD 集成规范（方案 A：上边框 HUD + 全称 `LONEWOLF`）

`pi-tachikoma` 的 [src/hud/footer.ts](file:///root/workspace/pi-tachikoma/src/hud/footer.ts) 替换了内置 Footer 且在 Herdr 终端自动隐藏，而 [src/hud/context-meter.ts](file:///root/workspace/pi-tachikoma/src/hud/context-meter.ts) 渲染在**输入框上边框右侧**，在标准 TUI 与 Herdr 终端均始终可见。因此采用 **方案 A**：

1. **共享桥接模块 `src/shared/lonewolf-hud.ts`**：
   ```ts
   export const LONEWOLF_HUD_EVENT = "pi-tachikoma:lonewolf-hud";

   export interface LonewolfHudSnapshot {
   	readonly phase: "running" | "handoff_required" | "handoff_ready";
   	readonly chainId: string;
   	readonly chainIndex: number;
   	readonly turnCount: number;
   	readonly maxTurns: number;
   	readonly minHandoffTokens: number;
   	readonly maxTokens: number;
   	readonly waitingForMinTokens: boolean; // turnCount >= maxTurns && (tokens === null || tokens < minHandoffTokens)
   }
   ```
   - `src/lonewolf/state.ts` 在状态变化时调用 `setLonewolfHudState(sessionId, snapshot, pi.events)`（进入 `idle` 或 `session_shutdown` 时调用 `clearLonewolfHudState`）。
   - `src/hud/context-meter.ts` 在 `session_start` 通过**防御式可选调用**（`pi.events?.on?.(LONEWOLF_HUD_EVENT, ...)`、`ctx.sessionManager?.getSessionId?.()`，确保 [tests/hud/top-border.standalone.mts](file:///root/workspace/pi-tachikoma/tests/hud/top-border.standalone.mts) 等精简 mock 不报错）订阅事件，在 `refreshUsage()` / `stateKey()` 中读取并缓存 `cachedLonewolf`，在 `clearMeter()` / `session_shutdown` 中取消订阅并清空 `cachedLonewolf`。`lonewolf` 未开启时快照为 `undefined`，现有上边框渲染行为零变更。

2. **上边框展示格式与分段着色（全称 `LONEWOLF`，禁止 `LW` 简写）**：
   采用**分段着色**：仅给左侧 `LONEWOLF ...` 状态前缀着独狼主题色，右侧 `model` 保持 `dim`、`usage` 保持原有 `meterColor()`（绿/黄/红），两者以 `dim` 色 `•` 分隔。

   | 运行状态 | 宽终端上边框示例（`context-meter.ts` 右侧） | `LONEWOLF` 前缀色 |
   | :--- | :--- | :--- |
   | `idle` / 未开启 | `deepseek-v4-pro (high) • 112k (59%)`（保持原样） | 原样 |
   | `running`（正常） | `LONEWOLF [fix-auth-a1b2] #2 42/70t • deepseek-v4-pro (high) • 112k (59%)` | `accent` |
   | `running`（满 70 轮等待 140k） | `LONEWOLF [fix-auth-a1b2] #2 74/70t (wait 140k) • deepseek-v4-pro (high) • 96k (48%)` | `warning` |
   | `handoff_required` | `LONEWOLF HANDOFF #2 74/70t • deepseek-v4-pro (high) • 128k (64%)` | `warning` |
   | `handoff_ready` | `LONEWOLF READY #2 switching... • deepseek-v4-pro (high) • 130k (65%)` | `success` |

3. **全状态窄终端宽度自适应降级阶梯（接入 `buildMeterCandidates()`）**：
   从宽到窄依次选取第一个满足 `width - (visibleWidth(candidate) + 4) >= MIN_PREFIX_WIDTH` 的候选项：

   | 级别 | `running`（正常） | `running`（等待门槛） | `handoff_required` | `handoff_ready` |
   | :---: | :--- | :--- | :--- | :--- |
   | **1** | `LONEWOLF [id] #2 42/70t • model • usage` | `LONEWOLF [id] #2 74/70t (wait 140k) • model • usage` | `LONEWOLF HANDOFF #2 74/70t • model • usage` | `LONEWOLF READY #2 switching... • model • usage` |
   | **2** | `LONEWOLF #2 42/70t • model • usage` | `LONEWOLF #2 74/70t (wait 140k) • model • usage` | `LONEWOLF HANDOFF #2 • model • usage` | `LONEWOLF READY #2 • model • usage` |
   | **3** | `LONEWOLF #2 42/70t • usage` | `LONEWOLF #2 (wait 140k) • usage` | `LONEWOLF HANDOFF #2 • usage` | `LONEWOLF READY #2 • usage` |
   | **4** | `LONEWOLF #2 • usage` | `LONEWOLF #2 • usage` | `LONEWOLF HANDOFF • usage` | `LONEWOLF READY • usage` |
   | **5** | `usage`（原样兜底） | `usage`（原样兜底） | `usage`（原样兜底） | `usage`（原样兜底） |

   *(当 `usage` 为空/未知时，省略 `• usage` 部分，最后逐级回退至状态短标签 → `LONEWOLF #2` → `LONEWOLF`；当 `model` 为空时自动跳过仅含 `model` 的冗余级。)*

4. **原生 Footer 兼容兜底**：
   `syncHudAndStatus()` 在更新 `lonewolf-hud.ts` 的同时，仍调用 `ctx.ui.setStatus("lonewolf", text)`（同样使用全称 `LONEWOLF`，如 `LONEWOLF [fix-auth-a1b2] #2 | 42/70t | 112k/170k`，`idle` 时传 `undefined` 清除）。若用户在设置中排除了 `extensions/context-meter.ts` 与 `extensions/footer.ts`，Pi 原生 Footer 仍可展示该状态。

---

## 7. 英文消息目录规范（`src/lonewolf/messages.ts`）

所有面向用户、终端 UI、模型及交接产物的输出文案统一收敛于 `src/lonewolf/messages.ts`：

| 导出对象 / 函数 | 覆盖范围 |
| :--- | :--- |
| **`COMMAND_TEXT`** | `/lonewolf` 命令描述、用法与非法参数提示、启停/原地更新通知、状态摘要、多链选择提示、非 TUI 提示、锁冲突提示、worktree 预警、已有后台任务预警、清理结果汇总。 |
| **`LIFECYCLE_TEXT`** | 未续接链启动提醒、`/fork` 自动关闭提示、`withSession` 续接失败回退提示、170k 或 85 轮硬上限与 70 轮/140k 组合触发原因、`threshold` 压缩拦截原因、`overflow` 应急交接提示、轮次与上下文软提醒、用户 `Esc` 中断提示、重试上限熔断、`maxChains` 熔断、任务完成、半自动按回车提示。 |
| **`GUARD_TEXT`** | `before_agent_start` 系统约束、多 Agent 工具拦截原因、`bash`/`powershell` 嵌套 `pi` 拦截原因、`handoff_required` 与 `handoff_ready` 拦截原因。 |
| **`HANDOFF_TOOL_TEXT`** | `write_handoff` 工具的 `label`、`description`、各参数 `description` 及写入完成后的返回文本。 |
| **`buildHandoffUserPrompt()`** | 模拟用户发起的英文交接指令（含原因、可选 `focus` 与 5 条编写铁律）。 |
| **`HANDOFF_RETRY_PROMPT`** | `agent_settled` 检测到模型未调用 `write_handoff` 时的英文催促指令。 |
| **`renderHandoffMarkdown()`** | 交接文档 Markdown 渲染（冷启动声明、元数据、6 个核心章节、可选 Git 快照附录，及应急 overflow 头部标注）。 |
| **`buildKickoffPrompt()`** | 新会话续接时的内联英文启动 Prompt。 |

`redactSecrets()` 脱敏规则与防误杀边界（占位符统一使用英文）：
* **前缀型密钥**：带非字母数字前驱边界与最小长度约束——`/(?<![A-Za-z0-9_-])(?:sk-(?:proj-|ant-)?|ghp_|github_pat_|AIza|xox[baprs]-|AKIA)[A-Za-z0-9_-]{16,}/g` 替换为 `[REDACTED_KEY]`（避免误伤 `task-123` 等普通标识符）。
* **`Bearer` 令牌**：要求令牌长度 `>= 12` 且非已有脱敏占位符，替换为 `Bearer [REDACTED_TOKEN]`。
* **键值对凭证**：仅匹配明确凭证键名（`password`、`passwd`、`secret`、`api[_-]?key`、`access[_-]?token`、`authorization`、`private[_-]?key`——**显式排除单独裸词 `token`**，防止误杀交接单中正常的 `token: 150000` 或 `max_tokens` 描述），且值需符合非平凡凭证特征（排除短纯数字、`true`/`false`/`null`/`undefined` 及已有 `[REDACTED]` 占位符），替换为 `[REDACTED]`。

---

## 8. `write_handoff` 工具规范与 Markdown 模板

### 8.1 注册选项与 6 条编写要点

注册时采用 `exposure: "model-only"`、`defaultActive: false`、`executionMode: "sequential"`，仅在进入 `handoff_required` 时通过 `setActiveTools` 激活，平时不占用上下文 Schema Token，且不会被 `codemode` 脚本误调。

编写要点：
1. **写入 OS 临时目录**：存放在 `$TMPDIR/pi-lonewolf/<repoHash>/chains/<chainId>/`，不污染项目目录。
2. **只引用，不复制**：代码、Spec、Plan、ADR、Issue 或 Diff 仅写路径、行号范围、commit hash 或 URL。
3. **三层脱敏**：工具描述、交接指令与落盘前正则过滤三层配合。
4. **建议 Skills 与工具**：显式列出下一棒冷启动应使用的 Skill、斜杠命令或验证脚本。
5. **区分事实、假设与已否决方案**：避免新会话把猜测当事实，或重复踩已失败的坑。
6. **围绕下一棒焦点裁剪**：优先保留服务于 `nextSessionFocus` 的信息。

### 8.2 工具参数 Schema（TypeBox）

| 字段 | 类型 | 必填 | 约束说明（英文 Schema 摘要） |
| :--- | :--- | :---: | :--- |
| **`nextSessionFocus`** | `string` | 是 | 下一棒核心聚焦目标（一句话）。 |
| **`verifiedState`** | `string[]` | 是 | 已通过读文件或跑命令确认的客观状态（不含猜测）。 |
| **`uncertaintiesAndBlockers`** | `string[]` | 是 | 未验证假设、开放问题或阻塞项，动手前需先核实。 |
| **`rejectedAlternatives`** | `string[]` | 是 | 已尝试或讨论并否决的方案及简短原因。 |
| **`artifactRefs`** | `string[]` | 是 | 关键文件、Spec、Plan、Issue 或 Commit 的路径/URL（仅引用）。 |
| **`nextActions`** | `string[]` | 是 | 有序且可立即执行的步骤（第一步需精确到具体文件或命令）。 |
| **`suggestedSkills`** | `string[]` | 否 | 建议下一棒调用的 Skill、斜杠命令或验证脚本。 |
| **`isTaskComplete`** | `boolean` | 否 | 若整个任务已完成并通过验证，置 `true` 以终止后续接力。 |

### 8.3 生成的英文 Markdown 模板结构

````markdown
# Lonewolf Handoff Document (Chain #<n>)

> **Cold-Start Note:** You have no chat history from the previous session. If anything below conflicts with the repository on disk or Git state, trust the disk and Git state. Verify every item under Unverified Assumptions before editing.

- **Chain ID:** `<chainId>`
- **Created At:** <ISO timestamp>
- **Trigger Reason:** <English trigger reason>
- **Source Session:** `<session file>`
- **Next Session Focus:** <focus>

## 1. Verified Current State
- [Verified] ...

## 2. Unverified Assumptions & Blockers
- [To Verify] ...

## 3. Rejected Alternatives (Do Not Retry)
- ...

## 4. Key Artifact References (Paths / URLs Only)
- `...`

## 5. Next Actions
1. ...

## 6. Suggested Skills & Tools
- ...

## 7. Git State Snapshot
```text
<optional: branch, short HEAD, git status --short, git diff --stat>
```
````

*(Git 快照通过异步 `pi.exec("git", [...], { timeout, signal })` 采集——常规交接超时 `3000ms`、`overflow` 应急交接透传 `event.signal` 且超时 `2000ms`——避免同步阻塞主线程或 Windows shell 注入风险；`git status --short` 与 `git diff --stat` 各截断至最多 **40 行 / 3KB** 并附加 `... (truncated N more lines)`；若当前目录不是 Git 仓库或命令中止/超时/失败，则静默省略第 7 节。对于 `--no-session` 内存会话，`Source Session` 记为 `(in-memory)`。)*

---

## 9. Write-Before-Archive 原子流与四层清理策略

### 9.1 Write-Before-Archive 执行顺序

归档逻辑内聚在 `commitHandoff()`（由 `write_handoff.execute()` 与应急 overflow 降级共同调用），按 4 步顺序执行：

1. **原子写新单**：经 `redactSecrets()` 脱敏后，复用 `writeFileAtomic()` 写入 `handoff-NNN.md`（三位补零序号）。
2. **归档旧单**：扫描当前链根目录，将其他 `handoff-*.md` 全部 `renameSync` 移入 `archive/`，使根目录始终仅保留最新一份活跃交接单。
3. **原子更新元数据**：在 `withFileLock(join(handoffRoot, "chains", ".meta-lock"), ...)` 内通过 `writeFileAtomic()` 更新 `meta.json` 指向新文件；若 `isTaskComplete === true`，将 `status` 设为 `"completed"` 并释放 `active.lock`，否则设为 `"pending"`。
4. **滚动清理归档**：仅清理当前链 `archive/`，不触碰活跃交接单或其他任务链。

### 9.2 四层清理时机矩阵

| 清理层 | 触发时机 | 作用范围 | 保护条件 |
| :--- | :--- | :--- | :--- |
| **1. 滚动清理** | 每次 `commitHandoff()` 完成步骤 3 后 | 当前链 `archive/` | 按修改时间倒序保留最近 `keepLast` 份（默认 `5`），不碰根目录活跃文档。 |
| **2. TTL 过期清理** | `session_start` 启动时静默执行 | 当前仓库 `chains/` 下全部链 | 跳过 `status === "pending"` 与存在存活 `active.lock` 的链；删除超过 `retentionDays`（默认 `7` 天）的归档文件或已完成链目录。 |
| **3. 结束清理** | `/lonewolf off` 或 `isTaskComplete: true` | 当前链 `meta.json` 与 `active.lock` | 标记为 `completed` 并释放锁，避免下次启动误报未续接。 |
| **4. 手动清理** | `/lonewolf clean [--all]` | 当前仓库 `chains/` | 默认跳过 `pending` 与加锁链；`--all` 额外删除所有未加锁的任务链目录，仍保留其他存活进程加锁的链。 |

---

## 10. 默认配置、设置集成与边界容错

### 10.1 配置与状态类型（`src/lonewolf/state.ts`）

```ts
export type Phase = "idle" | "running" | "handoff_required" | "handoff_ready";

export interface LonewolfConfig {
	promptEnhancement: boolean;     // 新链首条任务增强，实验性，默认 true
	maxTokens: number;              // 上下文硬控上限，默认 170_000
	softWarnRatio: number;          // 上下文软预警比例，默认 0.9（即 153k）
	maxTurns: number;               // 对话轮次软阈值，默认 70
	minHandoffTokens: number;       // 轮次触发交接的最小上下文门槛，默认 140_000
	maxChains: number;              // 最大连续接力次数熔断上限，默认 8
	maxHandoffRetries: number;      // 模型未调用 write_handoff 时的最大自动催促次数，默认 2
	autoSwitch: boolean;            // true: agent_settled 自动触发 /lonewolf next；false: 半自动
	keepLast: number;               // archive/ 滚动保留份数，默认 5
	retentionDays: number;          // 过期清理天数，默认 7
	disallowSubagents: boolean;     // 禁止派发 Subagent / Workflow，默认 true
	blockedSubagentTools: string[]; // 显式拦截的额外多 Agent 工具名列表（大小写不敏感）
}

export const DEFAULT_CONFIG: LonewolfConfig = {
	promptEnhancement: true,
	maxTokens: 170_000,
	softWarnRatio: 0.9,
	maxTurns: 70,
	minHandoffTokens: 140_000,
	maxChains: 8,
	maxHandoffRetries: 2,
	autoSwitch: true,
	keepLast: 5,
	retentionDays: 7,
	disallowSubagents: true,
	blockedSubagentTools: [
		"Agent",
		"Workflow",
		"SendMessage",
		"TaskStop",
		"ListAgents",
		"TaskCreate",
		"TaskUpdate",
		"TaskGet",
		"TaskList",
		"subagent",
		"task",
		"delegate",
		"spawn_agent",
		"run_subagent",
	],
};

export interface LonewolfState {
	enhancement?: Enhancement;     // 增强子状态、消息锚点、投递类型和原因
	enabled: boolean;
	phase: Phase;
	chainId?: string;
	handoffRoot?: string;           // 链创建时锁定的仓库根路径（$TMPDIR/pi-lonewolf/<repoHash>），免疫中途 /enter-worktree 切换 cwd
	withdrawnTools?: string[];      // 仅记录被独狼模式从 activeTools 实际撤回的工具名，关闭时精确还原
	turnCount: number;
	lastCountedEntryId?: string;   // 本链段最后已计数的 assistant 消息 ID
	chainIndex: number;
	softWarned: boolean;            // 当前链是否已发过上下文软预警
	turnWarned: boolean;            // 当前链是否已发过轮次软提醒（未满 140k）
	handoffRetryCount: number;      // 当前交接阶段已发送催促重试次数
	lastHandoffPath?: string;
	triggerReason?: string;
	config: LonewolfConfig;
}
```

### 10.2 `settings.json` 与环境变量支持（`src/lonewolf/settings.ts`）

遵循 [src/agents/settings.ts](file:///root/workspace/pi-tachikoma/src/agents/settings.ts) 的优先级：**命令行参数 > 环境变量 > `settings.json` 中 `tachikoma.lonewolf` > `DEFAULT_CONFIG`**。

* **`settings.json`（`tachikoma.lonewolf`）**：开放上述全部 **12 个** `LonewolfConfig` 字段。其中 `blockedSubagentTools` 采用**追加合并**到 `DEFAULT_CONFIG.blockedSubagentTools`（大小写不敏感去重），避免用户只填自定义工具名时意外放开内置 `Agent`/`Workflow`。
* **环境变量（高频运营 6 项）**：
  * `PI_TACHIKOMA_LONEWOLF_MAX_TOKENS`（正整数）
  * `PI_TACHIKOMA_LONEWOLF_MAX_TURNS`（正整数）
  * `PI_TACHIKOMA_LONEWOLF_MIN_HANDOFF_TOKENS`（正整数）
  * `PI_TACHIKOMA_LONEWOLF_MAX_CHAINS`（正整数）
  * `PI_TACHIKOMA_LONEWOLF_AUTO_SWITCH`（布尔）
  * `PI_TACHIKOMA_LONEWOLF_DISALLOW_SUBAGENTS`（布尔）
* **布尔环境变量解析规则**：大小写不敏感接受 `"1" | "true" | "on"` 为 `true`、`"0" | "false" | "off"` 为 `false`；非法值忽略并回退到下一优先级配置。

### 10.3 `/lonewolf on` 参数联动防呆

默认值为 `140k` / `170k`。若用户将 `maxTokens` 调低到 `170k` 以下（例如 `100000`）但未显式指定 `minHandoffTokens`，自动按 `80%` 比例收敛（在 `150k` 下恰好为 `120k`），并确保不超过 `maxTokens`：

```ts
const minHandoffTokens = Math.min(
	explicitMinHandoff !== undefined && explicitMinHandoff > 0
		? explicitMinHandoff
		: maxTokens < DEFAULT_CONFIG.maxTokens
			? Math.min(baseConfig.minHandoffTokens, Math.round(maxTokens * 0.8))
			: baseConfig.minHandoffTokens,
	maxTokens,
);
```

### 10.4 关键边界与容错

* **`tokens === null` 容错**：新会话或刚切换后 `ctx.getContextUsage()?.tokens` 可能为 `null`；跳过硬控 Token 判定，若轮次已达 `85` 则强制交接，否则达到 `maxTurns` 则仅触发一次 `soft_turn_warn` 避免误交接，HUD 显示当前轮次与 `wait <minHandoffTokens>`。
* **避免交接指令与异常轮次误计数**：进入 `handoff_required` 后 `turn_end` 直接早退；在 `running` 态也仅在 `event.outcome === "completed"` 时评估阈值，非增强轮才计数，排除 `aborted` / `error` 轮次干扰。
* **`overflow` 应急交接防死锁规范**：在 `running` 或 `handoff_required` 阶段，若 `session_before_compact` 的 `event.reason === "overflow"`，不尝试再次请求已超窗的模型，而是由插件直接落盘带 `[EMERGENCY OVERFLOW FALLBACK]` 声明的应急交接单并切入 `handoff_ready`：
  * 从 `event.branchEntries`（已按当前分支裁剪）倒序提取最近 **6 条** `message` 条目：保留 `user` 与 `assistant` 文本块（跳过 `thinking` 块与冗长 `toolResult` 正文；`toolResult` 仅保留工具名与出错时的简短错误摘要）；单条文本截断至 **500 字符**，摘要总计上限 **4,000 字符**，全部经 `redactSecrets()` 脱敏；
  * 异步 `collectGitSnapshot(pi, cwd, event.signal)` 透传 `event.signal` 且超时收敛至 **`2000ms`**，若中止或超时则静默省略 Git 节。
* **交接正文与 Git 快照体积上限**：`git status --short` 与 `git diff --stat` 各截断至 **40 行 / 3KB**；`buildKickoffPrompt()` 内联交接单上限 **24KB**（超出截断并提示用 `read` 读取完整 `handoffPath`），防止超长交接单刚开新会话即占满上下文。
* **无持久化内存会话（`--no-session`）**：当 `ctx.sessionManager.getSessionFile()` 返回 `undefined` 时，`Source Session` 记为 `(in-memory)`，`ctx.newSession({ parentSession: undefined })` 照常接力。
* **分支切换、分叉、Worktree 与 `--agent` 协作**：`session_start` / `session_tree` 统一读 `getBranch()`；`/fork` 自动退出独狼回 `idle` 避免共享 `chainId`；`state.handoffRoot` 免疫中途 `/enter-worktree` 切换 `cwd`；增量 `syncToolPolicy()` + `withdrawnTools` 兼容 `--tools` 与 `--agent` 工具裁剪。
* **Esc 主动中止与重试熔断**：在 `agent_settled` 中检查 `event.aborted`（用户中止则停下，不强行拉起）与 `handoffRetryCount >= config.maxHandoffRetries`（防止接口故障导致死循环）。
* **多模式降级**：在 `ctx.mode !== "tui"`（`rpc` / `print` / `json`）下，跳过 `setWidget` / `setEditorText` / `ctx.ui.select()` 交互调用，改为通知或显式参数提示。

---

## 11. 验收检查清单

| 验收维度 | 预期行为 |
| :--- | :--- |
| **仓库架构门禁与集成测试** | `npm test`（含 `tests/architecture.test.mts`、`tests/transcript/package-integration.test.mts`、`tests/transcript/package-workflow-reload.test.mts`）与 `npm run typecheck` 全部通过；`package.json` 中 `./extensions/lonewolf.ts` 排在 `./extensions/agents.ts` 之后；无 `index.ts`、无 `lone-wolf` 命名残留；子会话（`isChildSessionContext() === true`）完全跳过注册。 |
| **HUD 集成（方案 A）** | 开启独狼后，`context-meter` 上边框显示全称 `LONEWOLF`（绝无 `LW` 简写），分段着色（仅独狼前缀着状态色，右侧 `usage` 保持原绿/黄/红），4 种状态在标准 TUI 与 Herdr 终端宽度 1–160 自动逐级降级无溢出；兼容无 `pi.events`/`sessionManager` 的精简 mock；关闭后恢复原有 meter；排除 `context-meter` 时原生 Footer 通过 `setStatus` 仍可见。 |
| **硬控上下文上限** | 如 `maxTokens=8000, maxTurns=70` 且 `turnCount=1` 时，达到 `8000` tokens 即直接切入 `handoff_required`，激活 `write_handoff`；`aborted`/`error` 轮次不误计数、不误触发；即使 `input` 钩子较慢且已有排队消息，下一次模型请求仍包含交接指令。 |
| **轮次软控 + 最小门槛** | 如 `maxTurns=3, minHandoffTokens=20000, maxTokens=40000`：第 3 轮时上下文为 `10k`，仅弹一次英文软提醒且不锁工具、HUD 显示 `wait 20k`；待上下文升至 `20k` 以上后立即触发组合交接。 |
| **`tokens === null` 保护** | 无法读取上下文 token 数时，满 `maxTurns` 仅提醒一次，第 `85` 轮强制交接。 |
| **硬锁定与防压缩** | `handoff_required` 态仅放行 `write_handoff` 与 `read`/`grep`/`find`/`ls`，拦截 `edit`/`write`/`bash`/`powershell`/`codemode`；`threshold` 自动压缩返回 `{ cancel: true }` 并转入交接；`manual` `/compact` 放行；`overflow` 落盘应急交接单（遵守 6 条/500 字/4000 字/2s 信号超时约束）不死锁。 |
| **禁 Subagent / Workflow 与精确还原** | `running` 态从 active tools 和 system prompt 中增量撤回 `Agent`/`Workflow`/`SendMessage` 等工具并移除 `pi_tachikoma_agents`/`pi_tachikoma_workflow`，`tool_call` 硬拦这些工具以及 `bash`/`powershell` 中的 `pi -p ...`；`/lonewolf off` 或完成后仅还原 `withdrawnTools`，不破坏 `--tools`/`--agent` 限制；开启时若已有后台任务则弹出 warning。 |
| **分支、分叉、Worktree 与安全接力** | `session_start` 与 `session_tree` 基于 `getBranch()` 恢复并同步锁/工具/HUD；`/fork` 自动退出独狼避免双分支共享 `chainId`；中途 `/enter-worktree` 仍按 `handoffRoot` 找到原链；`/lonewolf next`/`resume` 在流式态先 `waitForIdle()`，切换时保留 `active.lock`、`finally` 清 `switchingChainId`，`withSession` 失败回退 `meta.json` 为 `pending` 并提示路径；兼容 `--no-session` 内存会话。 |
| **命令校验、补全与中止熔断** | `/lonewolf on` 支持运行中带参原地更新阈值、`name` 归一化；`/lonewolf resume <chainId>` 拒绝路径穿越；支持 `getArgumentCompletions`；`handoff_required` 时按 `Esc` 不无限重启；连续未调用 `write_handoff` 超过 `maxHandoffRetries` 熔断停止。 |
| **脱敏、截断、归档与并发安全** | 项目 `git status` 干净；交接单落在 `$TMPDIR/pi-lonewolf/...`，`.tachikoma-lock.sqlite` 位于 `chains/` 根；测试密钥被脱敏且不误杀 `task-123`/`token: 150000`；Git 快照（40 行/3KB）与 kickoff 内联（24KB）按上限截断；连续写 2 份交接单后旧单移入 `archive/`；双终端不同链互不覆盖，重复认领被存活 PID 锁拒绝，进程终止后陈旧锁可被安全接管。 |
| **用户文档同步** | [docs/command-reference.md](file:///root/workspace/pi-tachikoma/docs/command-reference.md) 与 [README.md](file:///root/workspace/pi-tachikoma/README.md) 同步更新 `/lonewolf` 子命令表与 `tachikoma.lonewolf` 配置说明。 |
