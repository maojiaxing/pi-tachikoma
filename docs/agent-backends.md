# Agent 执行与展示

pi-tachikoma 自带 agent 运行时。所有环境使用 `Agent`、`SendMessage`、`TaskStop`、`ListAgents`；不依赖 `@tintinweb/pi-subagents`，也不需要临时功能开关。

## 两个后端

| 环境 | 默认执行器 | 展示方式 |
| --- | --- | --- |
| Windows，具有 `HC_TERMINAL_ID` 及 `HC_TERMINAL_SOCKET` 或 `HC_SOCKET` | Herdr：通过 `hc` 启动独立 Pi 进程 | Herdr Agents 树和现有终端面板 |
| 其他环境 | 进程内：父进程里的独立 Pi SDK 会话 | 输入框下方的 agent 列表、转录查看器 |

功能和展示分别由 `AgentExecutor`、`AgentPresenter` 实现。工具和命令调用共用的 suite，视图通过 `SuiteActions` 操作 agent。`/tasks` 汇总两种后端的记录，打开具体 agent 时交给它所属的展示器。

设置 `PI_COCKPIT_AGENT_BACKEND=in-process` 可以在 Herdr 内使用进程内执行器。`herdr` 显式选择要求完整的 Windows Core 绑定；缺少绑定时报错，不自动换后端。`auto` 是默认值。也可在 Pi 设置的 `cockpit.agents.backend` 中配置。改变实际 Core 绑定后需重启 Pi；普通代码更新用 `/reload`。

在 Herdr 交互会话中，`PI_COCKPIT_AGENT_TEAMS=1` 或 `cockpit.agents.teams: true` 启用 Teams。通过 `Agent` 的 `name` 创建的 teammate 在主会话右侧等高排列，新增或退出成员后自动均分右列。进程内会话通过 `/tasks` 查看成员。

## 工具与命令

| 入口 | 行为 |
| --- | --- |
| `Agent` | 启动独立上下文的 agent。支持类型、模型、推理强度、名称和后台执行 |
| `SendMessage` | 按 ID 或名称发消息；运行中转向，结束后恢复原会话 |
| `TaskStop` | 停止 agent，通过工具结果报告停止情况；保留会话供之后恢复 |
| `ListAgents` | 显式查看本会话的 agent |
| `/agents` | 查看内置、用户和项目 agent 类型及来源 |
| `/tasks` | 打开后台任务列表；RPC 主机接收文本通知，print 模式的 `ui.notify()` 是空操作 |
| `/list-agents`、`/peers` | 查看 agent 状态 |
| `/agent-backend` | 查看执行后端及工具可用性 |
| `/batch <说明>` | 加载内置 batch skill：调研、拆成 5–30 个互不依赖的单元、给出计划，用户同意后每个单元由一个 `isolation: "worktree"` 的 agent 完成 |
| `--agents '<json>'` | 仅本次会话有效的 agent 类型 |
| `--agent <name>` | 主会话以该定义运行 |

后台结果自动唤醒父会话，每次运行仅送达一次。Pi 在一次运行结束前最后查看一次消息队列，之后入队的消息要到用户下一次输入才会被处理；因此从运行的最后一轮到运行结算（或继续）之间到达的结果、teammate 通知和 workflow 结果先由 `domain/parent-wake.ts` 暂存，结算后立刻送出。无 UI 的 print 会话默认等待结果；定义明确要求后台时仍遵守定义。`run_in_background: false` 可显式等待。结果正文最多 16 KB，完整输出另存文件。用户在界面里停止的 agent 不会被模型发消息自动恢复；用户本人可以继续它。

内置类型为 `general-purpose`、`Explore`、`Plan`。定义来自 `~/.pi/agent/agents/*.md`、Pi 判定受信任项目的 `.pi/agents/*.md` 和本次会话的 `--agents`；同名时 `--agents` 覆盖项目，项目覆盖用户，用户覆盖内置。定义支持 `tools`、`disallowedTools`、`model`、`effort`、`maxTurns`、`background`、`color`、`initialPrompt` 等字段。`disable-model-invocation: true` 的定义不提供给模型。

工具名匹配大小写不敏感，并接受常见 Claude Code 工具名到 Pi 工具名的对应。模型使用 `inherit`、精确 `provider/model-id` 或 `cockpit.agents.modelAliases`。没有自动换模型或失败重试。

## 对话流里的展示

按 Claude Code 的样式：调用占一行，结果在下一行的 `⎿` 分支上，全文只在展开该行时显示。实现在 `backends/in-process/conversation-cards.ts`，两个后端的结果都由它绘制。

| 位置 | 折叠时 | 展开后 |
| --- | --- | --- |
| `Agent` 调用 | `Explore(Inspect notes) @name`：类型（未指定时为 `Agent`）、描述、名字 | 加上提示词 |
| 等待中的 `Agent` | `⎿  read src/a.ts`，下一行是 `3 tool uses · 4.2k tokens` | 同左 |
| 等待结束的 `Agent` | `⎿  Done (12 tool uses · 18.4k tokens · 42s)`；失败时再加一行原因 | 加上结果全文 |
| 后台 `Agent` | `⎿  Running in the background (↓ to manage)`；Herdr 后端是 `Running in a Herdr terminal (/tasks to manage)` | 同左 |
| 后台结果通知 | `✔ Agent "name" completed (12 tool uses · 18.4k tokens · 42s)` | 加上结果全文和输出文件路径 |
| `Workflow` 调用 | `Workflow(audit)`，`⎿  Running in the background (/workflows to view)`，再一行阶段列表 | 同左 |
| workflow 结果通知 | `✔ Workflow "audit" completed (40 agents · 3m12s)` | 加上结果 |
| 其他 agent 的消息 | 暗色一行 `› From @researcher: 摘要或首行`，不含写给模型的包装语 | 加上全文 |
| teammate 空闲 | `◌ researcher is idle.` | 加上它的最后回答 |

装了 `pi-claude-code-ui` 时，`Agent` 这一行交给它绘制，样式与其他工具行一致：`● Agent 描述 (类型)`，下一行是 `└ Running in background (id)`、`└ Done · 3 tool uses · 4.2k tokens · 9s`、`└ Error: 原因` 等。该包按 pi-subagents 的字段名读结果，所以 `conversation-cards.ts` 的 `restyledAgentResult` 在绘制前把结果换成它的名字（`async_launched` → `background`，到达轮数上限 → `steered`，`totalToolUseCount` → `toolUses`，`totalDurationMs` → `durationMs`，失败原因放进 `error`）；工具返回的 `details` 本身不变。`Workflow` 行该包没有对应绘制，仍用上表的卡片。两者的分工在 `backends/in-process/own-tool-cards.ts`，靠该包在行组件上留下的标记识别它是否已加载；该包改了字段名或标记时，这里要跟着改。

状态一律用状态值本身的英文（`running`、`completed`、`failed`、`stopped`、`queued` 等），用量统一写作 `N tool uses · X tokens · 时长`。交互视图（编辑器下方的 agent 列表、`/tasks`、转录查看器、`/workflows`）里的标题、分组、空状态和按键提示也都是英文，按键提示写作 `↑↓ select · ⏎ open · x stop · esc back` 这种“键 + 动词”的紧凑形式，80 列内不被截断。斜杠命令的说明、命令的文本输出、通知和对话框也是英文，措辞和排版取自 Claude Code 的同名命令（没有同名命令的 `/agent-backend` 参照 `/effort` 不带参数时的 `Current effort level: …`）：列表写作 `Agents (1):`，下面每行 `  [running]  ·  name (id)  ·  type  ·  in-process  ·  description`；`/subtask` 输出 `⑂ forked name (id)`；`/effort high` 输出 `Set effort level to high`；`/agent-backend` 首行是 `Current agent backend: auto (Herdr backend unavailable: not a Windows Herdr Core terminal)`。命令输出走 `ui.notify()`，在对话流里显示为一行暗色文字，不进入模型上下文。

`Agent`、`SendMessage`、`TaskStop`、`Workflow` 注册为 `exposure: "model-only"`：只能由模型直接调用，其他工具（例如 codemode 脚本里的 `tools.Agent()`）调用不到。否则启动会藏在脚本那一行里，没有自己的卡片，结果也不按上表展示。`ListAgents`、任务板和 worktree 工具不受影响。

`/workflows` 的布局见 [workflows.md](workflows.md) 与设计稿 5.5 节：运行（进度行、最近 5 条 `log()`、阶段表）→ 阶段（agent 行，`f` 过滤）→ agent 详情（提示词、最近 5 次工具调用、结果，Enter 展开）。视图只在有未结束的运行时按时钟重绘。

## 主会话以定义运行

`--agents` 的值是以 agent 名为键的 JSON 对象，每一项使用定义文件的 frontmatter 字段，正文写在 `prompt`。它只在本进程有效，`/reload` 后仍在；Herdr 子进程通过启动 artifact 的 `sessionDefinitions` 得到同一份 JSON，嵌套的 `Agent` 调用因此能解析这些类型。子进程不读取父会话的这两个参数。

`--agent <name>` 让主会话套用一个定义，名称先精确匹配、再忽略大小写。用户亲自选择，所以 `disable-model-invocation: true` 的定义也可以用。套用的内容：

| 定义字段 | 对主会话的作用 |
| --- | --- |
| `tools`、`disallowedTools` | 从会话当前的活动工具里筛选，只会收窄。会话开始、每次运行前和每轮开始时重新收窄，范围外的工具调用被拦截。主会话启动的 agent 继承收窄后的工具 |
| `model`、`effort` | 仅在启动时应用，覆盖 `--model`；模型仍须已认证并在会话的模型范围内。之后用户可以自行切换 |
| 正文 | 非空时替换 Pi 系统提示的开头，与 `--system-prompt` 相同；上下文文件、skills 和各分区照常附加。空正文不改提示 |
| `skills` | 每次运行时把 skill 全文放进系统提示 |
| `initialPrompt` | 见下 |
| `maxTurns`、`background`、`isolation`、`color`、`cwd`、`omitClaudeMd` | 对主会话无意义，忽略 |

`initialPrompt` 只对新会话的启动生效（`/reload`、`/new`、续接已有会话都不再提交）。终端界面下命令行没有带 prompt 时，它在 Pi 完成会话绑定后作为第一轮自动提交，并按命令和 skill 展开；其他情况下它加在第一条普通 prompt 之前，以空行分隔。第一条输入如果是斜杠命令，则保持原样，`initialPrompt` 等待下一条普通 prompt。命令行是否带了 prompt 由 Pi 自己的 `parseArgs` 解析 `process.argv` 得出，因为扩展事件不提供这一信息。print、json 和 rpc 模式不自动提交。

两个参数任何一处无法满足时（JSON 无法解析或结构不对、名称不存在、`tools` 在当前活动工具里一个也选不中、模型不可用），会话不退回默认 agent：它清空活动工具、拦截所有输入和工具调用，并说明原因。终端界面里原因以通知显示，每次输入再提示一次；无界面时原因经 Pi 的扩展错误输出到 stderr，进程退出码为 1。只定义在不受信任项目里的名称等同于不存在。Pi 本身会拒绝不带值的字符串参数。

## 权限与上下文

Agent 遵循 Pi 的工具权限、项目可信状态和模型范围，不增加独立的项目审批流程。工具集为父会话可用工具与定义要求的交集，再扣除 `disallowedTools`；间接和 deferred 调用也遵循这个集合。Pi 已判定不受信任的项目不会加载项目 agent 定义。另一个工作目录不会因当前目录受信任而自动提升信任。

进程内会话重新加载正常的 Pi 资源，并通过 `AsyncLocalStorage` 防止 cockpit 在构造子会话时递归注册父级功能。会话使用独立转录文件。当前 Pi 没有公开的父模型运行时 accessor，因此优先使用 ModelRegistry 的运行时实例；无法访问时由正常的存储和环境凭据构造。这个兼容点需要随 Pi 升级复核。

两种执行器都支持 `maxTurns`：完成当前轮工具后停止，返回 `partial` 结果，后续 `SendMessage` 可以继续。中断保留会话，停止结束当前运行；这两种操作有不同的状态和结果语义。

## MCP 定义与关闭边界

`mcpServers` 为运行该定义的会话提供已有服务器引用或专属的内联服务器，包含主会话 `--agent`。内联服务器是用户确认的权限例外，普通工具仍取父会话与定义策略的交集；fork 不获得定义新增的服务器。 配置引用及 `tools` 中的 MCP 条目同样严格取父授权交集：必须由已注册公开工具的 namespace/aliases 和当前 active direct/reach 证明可调用。缺失、connecting、failed、resources-only 或身份无法证明一律报 `currently unavailable`，包括 `--agent` 初始绑定，不猜测配置、不读取 prompt。内联仅可新增 namespace；与已有注册或用户/受信项目 `mcp.json` 名称（含 `-`/`_` 同 namespace）冲突即拒绝。MCP 大小写严格区分，普通 Read/Bash 继续忽略大小写。nested caller 携带 MCP 快照和精确工具上限，长 hash 名由 namespace 标识服务器。

Pi 1.6.0 支持 stdio 和 streamable HTTP，不支持 SSE。配置错误拒绝启动；运行时连接失败由 Pi 保留诊断。项目来源要求 trust，且内联配置不接受 `auth`。`tools` 可写 `mcp__server__*`，`disallowedTools` 的服务器/工具通配符优先拒绝；资源工具要求精确 `server` 参数，只能读取该 agent 获准的服务器。`codemode`、`tool_search` 或其他工具间接发起的调用不能绕过策略。

进程内 agent 结束后异步关闭其内建 MCP 连接，并销毁 SDK 会话；父会话退出会等待已结束 agent 的清理。Pi 的文件扩展工厂可能与父会话共享模块状态，因此不向这些扩展广播伪造的子会话 `session_shutdown(quit)`。Herdr 子进程独立运行，由 Pi 自身关闭其扩展与连接。

## Herdr 进程与生命周期

启动使用绝对路径和参数数组：

```text
hc run --json --bg --no-notify --parent <caller> --outlive-parent --cwd <directory>
  --name <resource> --label pi_context_meter_owner=<launch-id>
  --label cockpit_kind=<kind> --label cockpit_name=<name>
  -- <absolute-node> --single-threaded --experimental-strip-types <child/main.ts> <launch.json>
```

Core 父子关系维持原有 Agents 树。子进程不继承 `herdr.space` / `herdr.tab` 标签，不自动新建面板。展示器打开 [现有侧栏模块的 panel 命令](herdr-panel-navigation.md)，选择子 agent 时使用当前终端面板，返回父面板不会停止子进程。

启动文件版本 2 增加 kind、depth、轮次上限及收件文件，仍接受版本 1 以恢复旧会话。活动文件提供状态、工具调用数和 token 数。子扩展读取收件文件并向当前 Pi 会话投递消息；退出时尚未读取的消息由 suite 在原会话上继续执行。

默认子进程在最终响应完全结束后关闭。子进程内部仍提供 `core_subagent_done` 以显式结束长期会话；它不是父会话的公开工具。旧 `core_caller_ping` 不再注册，仅在恢复旧记录时过滤它。旧父级 `core_subagent*` 工具已移除。

匹配的结果文件不是退出证据。宿主还必须确认所拥有的 Core 终端已退出；成功要求退出码为 0。非零退出会覆盖成功声明。中断不发布完成结果。启动未确认时保留原有身份，不自动重试；此时的停止请求会在同一子进程出现后执行。

启动诊断保存在该次启动目录的 `startup.json`，分别记录 CLI 检测、dispatch 返回、所有权匹配、首次 heartbeat 和首次 active 的时间。3 秒候选检测与 10 秒命令预算保持不变；找不到程序、超时、取消和其他错误分别分类，不再把所有检测失败报成 PATH 缺失。诊断只保留受控错误字段，不包含参数、提示正文、环境变量或原始 stderr。获得 live terminal 但尚无有效 heartbeat 时保持 `starting`；dispatch 不确定时显示 `launch unconfirmed`，不会自动重发。

可用 `node --experimental-strip-types scripts/check-herdr-startup-timing.mjs --run --user-core-pid <PID>` 在独立 Core 上复测；fresh profile 样本不代表清空 Windows 文件缓存后的冷启动。测量使用受控 Node child，不能替代真实 Pi、MCP 或 provider 的启动耗时证据。

`${sessionFile}.core.lock` 防止同时恢复写入同一会话。恢复核对原父会话、Core 绑定、退出状态和当前工具/模型范围。父 `/reload` 保留运行、清理和送达状态；退出父进程会解除监控，不杀死普通子进程。重新打开同一父会话时从其专属目录恢复记录；仍在运行的 Herdr 子进程核对 owner、Core 绑定和会话文件后重新接入监控，不派发新进程。失去父进程的进程内会话标为 `stopped`，可发送消息继续保存的对话；绑定不符或后端不可用时明确显示 `monitor unavailable`。

调用方环境和临时 API 凭据通过一次性本地通道传给子进程。凭据不会写入 Core 启动参数、任务文件或 auth.json。已解析的请求头保留字面值及 `null` 删除语义。子进程依赖正常 Pi 资源发现模型/provider 定义，不序列化任意 SDK 内存 provider。

Node 24.16.0 / Windows 的 fetch 退出路径曾触发原生关闭竞态；子进程使用 `--single-threaded` 避免该 V8 后台任务路径。异步 I/O 和多个子进程仍并发。相关依据见 [Node #61999](https://github.com/nodejs/node/pull/61999)；这不是对全局 Node 的修改。

## 外部包迁移

卸载旧 agent 包：

```bash
pi remove npm:@tintinweb/pi-subagents
pi remove npm:pi-herdr-agents
```

两个包在本机都已卸载，各自备份了设置和 npm 清单：`~/.pi/agent/backups/remove-tintinweb-2026-11-24T01-48-50-152Z/` 和 `~/.pi/agent/backups/remove-pi-herdr-agents-2026-11-24T23-41-52-049Z/`。卸载后验证了配置项、依赖项和安装目录均已移除。已有 Pi 会话需 `/reload` 或重新启动才会更换已加载的工具和 skill。

`pi-herdr-agents` 的退役（2026-11-25）：它的原始扩展在 Windows Core 内会抛错，所以此前以 `{ "source": "npm:pi-herdr-agents", "extensions": [] }` 安装，只剩一个指向已停用后端的 skill；本包的 `compat/herdr` 条目在 Windows Core 内直接返回，在其他环境加载它的原始 factory，而 factory 注册的委派工具又被 suite 撤下。两者在任何环境都不再承担委派，因此一起移除：先从设置的 `extensions` 去掉 `.../pi-cockpit/compat/herdr`，再 `pi remove npm:pi-herdr-agents`，然后删除本包的 `compat/herdr/`、它的测试和共存检查脚本。顺序不能反：设置里还列着兼容条目时删掉目录，Pi 会因扩展加载失败而无法启动。

仍安装外部委派包的机器上，cockpit 照旧按包来源撤下它们的同类工具并拦截间接调用，旧版本兼容条目的包名也仍被识别（`shared/legacy-names.ts`）。同名工具可能因扩展加载顺序冲突，应移除旧委派扩展；普通工具不会因名称相似而受影响。

## Workflow 边界

Workflow 固定在发起 Pi 进程内编排，即使普通 agents 选择 Herdr，也不会为 workflow 的每个 agent 建 Core 终端或右侧 pane。`workflow-suite.ts` 组合共享 suite 与 domain worker/engine/journal；结构化输出使用同一进程内 session factory。`/workflows` 的三层视图和汇总 widget 都在发起终端内。

worker 以 `node:vm` 隐藏 Node 能力、禁止动态代码生成与不确定性；这不是安全沙箱。运行与 scriptPath 读取沿用 Pi 的工具白名单、项目信任和模型范围，不另建 cockpit 审批。最新 API 依据及未公开选项边界见 [workflow-api-evidence.md](workflow-api-evidence.md)。

## 验证

```bash
npm test
npm run typecheck
npm pack --dry-run
node --experimental-strip-types scripts/check-core-lifecycle.mts --run
node --experimental-strip-types scripts/check-core-gui.mts --run
node --experimental-strip-types scripts/check-session-agent.mts --run
node --experimental-strip-types scripts/check-agent-display.mts --run
node --experimental-strip-types scripts/check-agent-panel.mts --run
```

默认测试使用真实 Pi SDK、确定性的本地 provider 和替代的 hc 边界，覆盖两个执行器的启动、工具策略、消息、停止、恢复、仅送达一次、退出确认、reload 和 UI 视图。测试不会调用付费模型。

真实生命周期检查创建隔离 Core，使用统一工具和真实 Pi CLI，覆盖并行、唤醒、消息、中断、停止、恢复、错误、凭据和中文路径，最后核对原 Core PID 未变。GUI 检查使用当前 Herdr App，验证原生 Agents 树、侧栏面板切换、返回、reload、恢复和停止，只清理自己拥有的测试子进程。

`check-agent-display.mts` 在隔离 Core 的伪终端里启动真实的终端界面，用回环模型依次触发等待中的 agent、后台 agent、codemode 脚本里的 `tools.Agent()` 和一个 workflow，核对屏幕上的卡片、结果通知和 `/workflows` 三层视图。`hc read` 要等屏幕静止才返回，所以 `/workflows` 是在运行结束后读取的；运行中的画面见实施计划记录的证据。

`check-agent-panel.mts` 在同样的伪终端里对进程内 agent 列表按真实按键：↓ 选中、Enter 打开转录并输入一行让运行中的 agent 转向、ctrl+c 中断当前轮、`x` 停止、再按 `x` 移除该行，并确认用户停止的 agent 不会唤醒模型。转录视图打开时屏幕按时钟重绘，读不到画面，这几步是从模型端收到的请求确认的。

`check-session-agent.mts` 用真实 Pi CLI 和回环模型检查 `--agents`、`--agent`、`initialPrompt` 与 `/batch`：print 和 rpc 模式在任何平台运行；在装有 `hc` 的 Windows 上另起一个隔离 Core 提供伪终端，检查终端界面里的自动提交、命令行 prompt 和被拒绝的 `--agent`，结束后核对原 Core PID 未变。

准确的已运行检查与阶段进度记录在 [实施计划](agent-suite-implementation-plan.md)。非 Windows 的 Herdr 进程后端尚未实现；任意第三方 provider 和父进程重启后的监控恢复尚未完成系统验证。
