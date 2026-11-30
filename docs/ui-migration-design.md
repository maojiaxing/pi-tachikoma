# pi-cockpit 对话 UI、Spinner、Worktree 与 Workflow UI 迁移设计

状态：**开发分支已实施，自动回归与双版本 CLI/PTY 已通过，未改线上安装。** 本文描述目标行为、模块接口和兼容取舍；实际进度见[迁移计划](ui-migration-plan.md)，来源见[源码证据](ui-migration-evidence.md)，运行结果及未验收的平台见[终端](ui-migration-terminal-verification.md)、[Workflow](ui-migration-workflow-verification.md)与[真实 CLI/PTY](ui-migration-pty.md)记录。

本次范围包含用户连续补充的四项：`pi-claude-code-ui`、它的 `spinner.ts`、`pi-subagents` 的 worktree 展示、Workflow UI。以保留功能、合理重构为目标。后两项以本地已有的 `@tintinweb/pi-subagents` 为源；不是 npm 上另一个同名的 `pi-subagents`。

按最新范围调整：对话与终端界面入口命名为 `extensions/terminal-ui.ts`，实现放在 `src/terminal-ui/`；目标核心目录统一用 `core/`。`/cc-tools`、`/cc-theme`、`/cc-spinner` 及其子命令不迁移，只保留对应配置项。下文的功能保留与验收均以这三项约束为准。

## 1. 基线与迁移策略

| 对象 | 固定基线 | 用途 |
| --- | --- | --- |
| FammasMaz/pi-cc-tools | `pi-claude-code-ui@1.0.114`，提交 `c3062946d10a36a090be4c9afbd574dd8090a285` | 对话、工具、diff、thinking、鼠标、主题、spinner |
| tintinweb/pi-subagents | `@tintinweb/pi-subagents@0.26.3`，提交 `1d35501a1c8ec0c8a3cd38886f7edbfadd3f1388` | Workflow 卡片/检查器、agent 对话详情、worktree 展示 |
| 本项目 | `abab09a`，开发 worktree `feature/unified-subagents` | Agent/Workflow 执行、journal、worktree、HUD、Herdr |
| 宿主 | Pi / pi-tui `1.6.1`，Node `24.16.0` | 首轮兼容与验收基线 |

上游实际入口是 TypeScript：`extensions/index.ts` 9,638 行、`spinner.ts` 1,259 行，加六个辅助文件共约 12,102 行。静态分析识别出 `index.ts` 的 60 个模块级 `let`、大量可变集合，以及 1,289 行的入口装配函数。**拆分依据是功能和状态所有权，行数只是检查信号。**

采用“固定基线 → 行为基准 → 结构提取 → 宿主适配 → 现有业务接入 → 整体切换”。先建立可比较的原实现，再逐块替换；最终运行时不保留第二套大文件实现。

`pi-subagents` 只迁入这些展示能力及必要的展示数据，不引入它的 AgentManager、调度器、workflow worker、权限体系或 worktree 自动提交策略。本项目现有执行器和持久记录继续作为事实来源。旧 Agent 方案中“完全不引用 tintinweb 代码”的约束，针对这次明确要求迁移的 UI 范围由本方案更新；执行核心仍不复制。

Pi 1.6.1 是已核验基线，不等同于已经验证所有 `peerDependencies: "*"` 版本。最终支持范围在实施期根据接口测试明确。

## 2. 功能保留清单

| 能力 | 必须保留的行为 | 目标模块 |
| --- | --- | --- |
| 工具行 | 七个内置工具、MCP/OpenAI 风格和普通自定义工具；pending/partial/success/error；稳定参数摘要、耗时与行数 | `terminal-ui/tools` |
| 工具分组 | 连续调用一句话摘要、运行中调用、失败计数、展开、thinking 消失后的重新合组；edit/write/apply_patch 的分组例外 | `terminal-ui/groups` |
| Diff | edit/write/apply_patch、多个 edits、词级高亮、统一/并排布局、ANSI/宽字符折行、窄屏退化、历史会话重放 | `terminal-ui/diff` |
| Bash | 命令摘要、输出模式、model/local/off 标签、RTK 标记、实际文件修改的前后快照和 diff | `terminal-ui/tools`、`terminal-ui/bash` |
| 消息 | `❯` 用户提示、assistant/thinking 样式、代码框、数学 Unicode、图片展开、Magic Context 显示清理 | `terminal-ui/messages` |
| Thinking | live/full/latest、计时、早停、历史恢复；显示变化不删模型上下文 | `terminal-ui/thinking` |
| 鼠标/复制 | fullscreen 点击展开、hover、点击后位置稳定、拖拽选择、复制排除装饰与额外缩进 | `terminal-ui/interaction` |
| 主题 | 三种工具背景、终端 system 主题、焦点回归重新取色、恢复前一主题、显式 diff 覆盖 | `terminal-ui/theme` |
| Spinner | 动画帧、动词、实际工具/agent 活动、thinking 状态、平滑 token 估计、最终 usage、耗时与完成提示 | `activity` |
| Herdr 状态 | 原 spinner 的 session/working/idle 报告；官方集成存在时不重复报告；以 `agent_settled` 判定真正空闲 | `activity/herdr-state` |
| 配置 | 保留原配置键、取值、默认值及读取优先级，通过 settings 文件配置；不注册三个 `/cc-*` 命令 | `terminal-ui/preferences`、`activity` |
| 展开快捷键 | Ctrl+O 与 Ctrl+Shift+O 的工具输出展开交互 | Pi 原生快捷键与 UI 注册函数 |
| Agent | 本项目 Agent 和上游历史 Agent 结果展示，后台启动、完成、失败、停止、达到轮次限制、使用统计 | `agents/presentation` |
| Worktree | isolation 标签、所在工作区/分支、保留/删除结果、完成后访问工作的提示 | `agents/presentation/worktree` |
| Workflow | 行内阶段树、计数和日志、运行列表、双栏检查器、过滤、详情展开/滚动、暂停/继续/停止、跳过/重试、完整对话入口 | `agents/presentation/workflow` |

保留设置键、工具参数和已写入会话的字段。三个 `/cc-*` 命令的注册、参数补全、status/preview/reset 命令界面及命令专用帮助不迁入，也不另设同义命令。保留展开快捷键、本项目的 Workflow/Worktree 命令和 Workflow Save 功能。界面文案延续本项目最近版本的英文风格；设计和迁移说明用中文。

## 3. 模块与依赖方向

新增 `terminal-ui.ts` 与 `spinner.ts` 两个可独立启停的薄入口，保留本项目现有四个入口。`terminal-ui` 表达消息、工具、主题与鼠标交互的整体职责；第三方包名仅用于来源记录。实施时将两个入口加入 `package.json` 的 `pi.extensions`：

```text
extensions/
  terminal-ui.ts            消息、工具、diff、主题与终端交互
  spinner.ts                活动状态；允许独立加载
src/
  presentation.ts           装配对话 UI 与 cockpit 工具展示策略
  terminal-ui/
    register.ts             注册工具、展开快捷键、生命周期
    session.ts              当前 TUI 会话的状态和资源所有权
    preferences.ts          配置解析、有效快照、缓存失效及必要状态写回
    pi/                     私有宿主能力检测、补丁安装/更新/停用
    render/                 ANSI/宽度、复制标记、ToolText、树枝与状态符号
    groups/                 分组模型、ToolGroupComponent、chat 结构接线
    tools/                  read、bash、search、write、edit、apply-patch、generic
    bash/                   命令解析、文件修改识别、local intent、RTK
    diff/                   数据模型、解析、词级变化、高亮、布局、编辑定位
    messages/               user/assistant/custom、代码框、math、图片
    thinking/               状态归并、时长、live/full/latest 展示
    interaction/            点击、hover、选择复制、滚动定位
    theme/                  调色板、终端主题、缓存版本
  activity/
    register.ts             spinner 事件注册
    state.ts                请求、turn、thinking、运行工具的归并
    tokens.ts               分块计数、估计、最终 usage、平滑动画
    presentation.ts         动词、活动描述、主题化工作提示
    indicator.ts            Pi 工作提示接线和必要的 Loader 适配
    herdr-state.ts          上游 Herdr 报告协议与生命周期
  agents/
    presentation/
      conversation-cards.ts 本项目工具/通知的语义展示
      worktree/
        view.ts             WorktreeView 与纯展示
        details.ts          各界面共用的工作区摘要
      workflow/
        view-model.ts       WorkflowRecord → 只读展示数据
        card.ts             阶段树与统计的纯布局
        card-updates.ts     行内卡片刷新策略
        dialog-state.ts     选择、焦点、过滤、滚动、展开状态
        dialog-layout.ts    双栏布局与窄屏退化
        dialog-keys.ts      按键 → 状态变化/动作
        dialog.ts           Pi Component 外壳
        conversation.ts     子 agent 对话入口与返回
        transcript-source.ts 转录加载、缓存及更新
    workflow-suite.ts       执行控制与可取消订阅；不负责布局
    core/                   现有 domain 目录整体改名，业务职责保持
      workflow/             既有引擎、worker、journal
      worktree.ts           既有 Git 创建与保留/清理规则
      …                     其余既有核心模块随目录迁移
  shared/                   跨入口的小型协议、已有 child-session 标记等
```

下图和实施计划使用开发分支的实际路径。`src/agents/domain/` 已整体更名为 `src/agents/core/`，测试目录、相对导入和架构规则同步更新；没有保留第二套核心实现。

这是一张职责图，不要求每个目录强行拆成同样数量的文件。每个文件围绕一个主题，通常 150–400 行；复杂解析器允许更长。禁止为了“短文件”导出原文件所有函数，或生成新的 `shared-state.ts` 装下所有全局变量。原 helper 文件有清晰职责的直接保留，只有出现两种职责才继续拆。

```mermaid
flowchart TB
  Entry[extensions 薄入口] --> Root[装配与展示策略]
  Root --> TerminalUI[终端界面]
  Root --> Activity[Spinner]
  Root --> AgentViews[Agent / Worktree / Workflow 展示]
  AgentViews --> Views[只读 View 与控制接口]
  Views --> Suite[现有 AgentSuite / WorkflowSuite]
  Suite --> Core[执行器 / Git 生命周期 / Journal]
  TerminalUI --> Host[Pi 官方接口 / 隔离的私有适配]
  Activity --> Host
  AgentViews --> Host
```

依赖约束：

- 对话渲染层不依赖 agent 的执行器、registry 或 workflow worker；工具特殊展示策略由装配层注入。
- Workflow/Worktree 视图通过只读数据和动作回调使用业务能力，不直接调用 Git、不修改 journal、不启动 agent。
- `render`/布局函数接收时间、宽度、palette 和 snapshot，返回显示数据；不做文件 I/O、启动计时器或触发模型请求。
- 执行核心不导入 Pi TUI。现有 `tests/architecture.test.mts` 将核心层路径规则由 `src/agents/domain/` 更新为 `src/agents/core/`，同步更新对应测试扫描路径，再增加新展示层的规则；不放宽已有依赖限制。
- `WorkflowView` 迁出 `backends/in-process/ui`：它展示的是 workflow，主会话在 Herdr 中也使用，目录不再暗示只属于某一执行后端。

## 4. 重构重点：状态与生命周期

### 4.1 状态要跟拥有者一起移动

| 状态 | 拥有者 | 清理/重建时机 |
| --- | --- | --- |
| 原型补丁、原始方法、最新实现引用 | 进程级补丁注册表 | 安装幂等；reload 更新委托；停用仅撤销自己的层 |
| 主题快照、group/chat 索引、thinking 计时、活动工具表 | 当前根 TUI 的 session | new/resume/fork/reload 重新绑定；shutdown 释放 |
| 参数摘要、diff promise、结果状态、图片、折叠布局 | 工具行/消息实例 | 参数/结果/展开/宽度/主题变化时失效 |
| Shiki 加载与有界高亮缓存 | 高亮模块 | key 含内容/语言/主题；失败 promise 可重试 |
| 动画和耗时刷新 | 各模块持有的计时器集合 | 没有活动对象即停止，dispose 清空 |
| Workflow 卡片订阅与弹窗状态 | 显示中的卡片/弹窗 | 关闭、组件重建、session replacement 时退订 |
| 执行状态和恢复记录 | 现有 suite/journal | 按既有执行生命周期处理，UI 不清除 |

Pi 的加载器会使两个入口得到不同模块实例。实测同一模块在一个入口内共享，在另一个入口或 reload 后重新求值。因此不能假定 `import { settings }` 就让 `spinner.ts` 和对话入口共享单例。

跨入口只保留小型、版本化的协议，例如配置快照 revision；当配置源变化或 reload 时失效，不依赖已移除命令的手动 bust 信号。必要的跨 reload 补丁通过固定注册表委托到当前实现，**不把整个会话状态挂在 globalThis 上长期存活**。

### 4.2 补丁必须能更新，而不只是“只打一次”

原实现许多 `Symbol.for(...)=true` 阻止重复安装，却会留下第一份模块的闭包；reload 后的新模块读取了新配置，旧补丁仍可能读旧状态。新实现采用保存原始方法和可更新处理器的记录，安装的包装层不捕获某次加载的 session。

补丁清理只在当前方法仍是本模块安装的包装时恢复，避免覆盖后来加载的其他扩展。新对象与旧对象跨 reload 共存时，使用稳定 symbol/结构判断，而非依赖重载后改变的 `instanceof` 或类名字符串。

异步 diff/highlight、延迟主题重绑定和 token 动画都带 session/row generation。旧 promise 可以结束，但不得向新会话提交结果。计时器结束要同时取消回调和释放组件引用，不能仅 `unref()`。

### 4.3 根 TUI 与子会话分开

- 模块 import 阶段没有原型修改、OSC 写入或计时器启动。上游 spinner 的顶层 Loader 替换必须移到受控激活中。
- 进程内子会话通过现有 `isChildSessionContext()` 识别，不获得父 TUI 的补丁/主题/活动状态所有权，退出时不清父会话状态。
- 工具参数与结果元数据的包装按 session 注册；headless/子会话需要的模型标签和结果数据仍可工作，不能为禁用 UI 一并删掉执行语义。
- 终端行为额外要求 `context.hasUI && context.mode === "tui"`。RPC/print 不发终端控制串。
- Herdr 子进程如拥有真实 TUI，可使用自己的展示；它与父进程的内存独立，不能简单按“是 child”全部关闭。

## 5. Pi 接口与工具展示归属

### 5.1 能迁到官方接口的部分

Pi 1.6.1 已有 `registerToolRenderer`，可以按工具名选择 renderer，且包含尚未连接的 MCP 工具。优先用它替代 `getCallRenderer/getResultRenderer/hasRendererDefinition` 的直接替换。

`getAllTools()` 在该版只提供元数据，没有 `execute`。上游两组“查找第三方工具再注册”的循环会跳过候选；实际统一样式来自原型补丁。迁移时不能只搬这些循环，也不能用元数据拼出一个缺少原始执行器的新工具。

保留确实影响执行的包装：bash 的可选 `displaySummary` 和文件快照、write 的前后内容、edit 的定位与持久 preview。第一步保留七个现有包装，后续才把纯展示包装改为 renderer。执行器、signal、更新回调、第五个 context 参数、`prepareArguments`、exposure、prompt 信息均需完整保留。

`registerMessageRenderer` 用于本项目 custom 通知；`registerMarkdownTransformer` 可承接纯文本显示预处理，但不能直接代替 thinking 状态、代码框布局或选择复制。是否替换按特性逐项对拍。

### 5.2 必须明确的展示优先级

| 工具 | 显示所有者 | 协作规则 |
| --- | --- | --- |
| `Agent` | cockpit 的 Agent 语义适配，使用统一工具行风格 | 直接理解本项目状态/统计，兼容上游历史形状 |
| `Workflow` | workflow 卡片 | 通用工具渲染器委托，不当成普通结果文本、不并入普通工具组 |
| Enter/ExitWorktree | worktree 结果展示 | 显示实际工作区与会话切换结果 |
| 其余 cockpit 控制工具 | 通用工具样式或明确注册的卡片 | 遵循显式的展示策略 |
| 普通自定义/MCP/OpenAI 风格工具 | 迁入的通用样式 | 保留上游接管范围与摘要行为 |

渲染 resolver 是按扩展加载顺序组成的链。设计必须让每个工具只有一个明确的语义所有者：通用层对专用工具调用 `next()`；Agent 默认卡片可以委托到已注册的统一展示，否则提供 fallback。两种入口加载顺序都要验证。

现有 `own-tool-cards.ts` 和 `restyledAgentResult()` 属于与外部包协作的桥。待原生接入验证通过后，删除多层 prototype 包装；旧字段转换只作为历史数据适配保留，不能改写已保存的 Agent `details` 来讨好显示。

### 5.3 仍需要私有适配的部分

分组需要重排 chat children；click/hover/reveal、fullscreen 复制选择、用户/assistant 容器、图片折叠等也涉及宿主内部。将这些集中到 `terminal-ui/pi`：按目标类检查能力、记录补丁顺序、暴露小型安装/绑定/释放接口。

特别保持 `updateDisplay` 的包装顺序与防重入、父容器追踪先于分组、渲染缓存清理前后时序。不能一并改名、换算法、调整顺序。某一私有能力缺失时只降级对应特性并报告一次，不能静默宣布完整兼容。

## 6. Spinner 与现有 HUD 的组合

Spinner 拆成活动状态归并、token 计数/插值、文案与主题、Pi 接线、Herdr 状态报告五个职责；动词表/动画帧为独立数据。

保留 text/thinking/toolcall 的流式分块估计、消息完成后的真实 usage 和工具活动切换。重复 end、乱序结束、多工具并行、turn/agent 结束不是同一个状态转换，需状态测试覆盖。

Pi 1.6.1 的 `setWorkingIndicator({frames, intervalMs})` 与 `setWorkingMessage()` 可承接工作提示。是否完全去掉 Loader 补丁要验证 raw ANSI、停止后的计时器、完成提示及 retry/compaction 指示器；存在差异时保留局部适配，不能用“有官方接口”推断像素和生命周期相同。

默认编辑器会把工作状态画进输入框上边框。布局仍由现有 context meter 预留右侧 `296k (59%)`，左侧长活动名按现有规则截断。`❯` 提示包装当前 editor factory，不接管 footer、不新建第二个输入框。自定义 editor 不支持内嵌状态时，接受 Pi 自己的工作行降级。

## 7. Worktree UI：展示实际留下的工作

上游没有独立 worktree 管理页。可迁入的交互是 agent 的 `worktree` 标签、结果中的保存分支说明、详情中的运行配置和工作位置。

两套实现的关键差异：上游完成时自动提交并删除工作目录；本项目 `finishWorktree()` 保留脏工作区或新提交，只清理无改动的工作区。这次 UI 迁移延续本项目策略。

### 7.1 展示落点

1. Agent 面板、后台列表和 Agent 调用行显示 worktree 标签。
2. Agent/Workflow agent 详情增加 `Workspace` 区域：repository、worktree path、branch、状态，以及确实获取到的变化信息。
3. 完成通知明确显示 `Worktree retained` 或 `Worktree removed`。保留时给可复制的真实路径；只有确有提交可合并时才给合并指引。
4. `/enter-worktree`、`/exit-worktree keep|remove` 保留现有会话切换流程，在当前会话展示实际所在工作区；UI 不能用工具 context 假装完成 cwd 切换。

`AgentRecord` 已有 `worktree`，但 `AgentView`/`buildSnapshot` 没传出它。新增只读 WorktreeView，并用于各界面。磁盘可用性与 dirty/commit 信息由展示数据源异步获取；`missing/unknown` 是视图状态，不擅自改写业务记录的 `active/retained/removed`。

同一 Workflow agent 的结构化输出和工作区提示分别显示。不得把“工作区保留”文字附加进脚本收到的 JSON 或 `result.value`。

```text
Workspace
  Branch   cockpit/refactor-7c82a210
  Path     C:\project\.pi\worktrees\refactor-7c82a210
  State    Retained · uncommitted changes
```

界面不自动 commit、merge、push 或删除目录。源包的自动提交代码不属于此次 UI 迁移。

## 8. Workflow UI：迁入完整检查与控制体验

### 8.1 三个显示面

- **行内卡片**：名称/说明、完成数/总数、耗时、阶段树、每个 agent 的状态和实际统计、最新日志；工具启动已经返回后仍跟踪 workflow。
- **运行列表**：保留 `/workflows`；后台任务列表在其“后台任务”模式下可加入 workflow 项，打开和返回后保留选择。`/tasks` 的 team task-board 模式继续保持其含义。
- **检查器**：迁入上游的双栏布局与焦点模型。保留现有 `/workflows` 入口，不为复制上游 `/agents → Workflows` 路径而改写当前 `/agents` 的 agent 定义列表。

宽屏示意：

```text
Workflow  review-changes                         3/7 agents · 1m12s
Review changed files and verify findings
╭ Phases ─────────────┬ Verify · 1 agent ───────────────────────╮
│ ✔ Review      3/3   │ ⟳ verify:auth.ts · Explore              │
│ ❯ Verify      0/1   │   4 tools · 8.2k tokens · 21s            │
│   Report      0/0   │                                        │
╰────────────────────┴────────────────────────────────────────╯
↑↓ select · enter open · f filter · p pause · x stop workflow
```

打开 agent 后左侧变成该阶段的 agent 列表，右侧是 Prompt / Activity / Outcome / Workspace。右侧能折叠/展开、获得焦点后滚动；`c` 打开完整对话，关闭后恢复原弹窗和光标。终端过窄时退化为顺序页面，沿用相同状态和动作。

### 8.2 按键必须对应真实动作

| 按键/动作 | 目标语义 | 与现有实现的关系 |
| --- | --- | --- |
| ↑↓、Enter、←→、Esc | 选择、展开、切换焦点、逐级返回 | 迁入双栏焦点与分页；选择用稳定 ID |
| Ctrl+C | 关闭检查器 | 不停止 workflow；与转录查看器一致 |
| `f` | 过滤 agent 状态 | 保留现有能力，扩展为源包的视图过滤 |
| `p` | 暂停/继续调度 | 调现有 engine；暂停不杀正在运行的 agent |
| `x` | 停止整个 workflow | 采用源检查器语义，提示明确写 `stop workflow` |
| `s`（agent 详情） | 跳过 queued/running agent | 通过 `stopAgent(index)`；需记录操作原因以显示 Skipped |
| `r` | 重试当前 running agent | 调 `restartAgent`；已完成的调用不允许悄悄重跑 |
| `c` | 打开所选 agent 的完整对话 | 仅当确有对话数据可读时显示 |
| 保存 | 保留保存为项目/用户命令 | 运行列表可保留 `s save`；检查器用明确 Save 动作/`S`，避免与 skip 冲突 |

当前项目 `x` 在 agent 详情是停止该 agent，迁入后由 `s` 承担此功能；这是显式的交互变更，需更新按键测试和说明。快捷键提示由可用动作产生：禁止显示无实现按钮。

### 8.3 展示模型与必要元数据

以现有 `WorkflowRecord`、`WorkflowAgentRecord`、AgentRecord 与转录为输入生成 WorkflowView；不复制上游事件日志作为第二份执行状态。

需要补足的展示信息：

- 实际使用的 model/effort，和请求值不同才显示 `asked …`；未知时不能把请求值冒充实际值。
- retry/skip/stop 的原因、暂停累计时间（用于一致计时）；旧 journal 缺字段时明确降级。
- worktree 只读摘要、tool call 与 tool result 的对应关系、错误和结构化 outcome。
- `replayed` 显示 `from resume journal`，不重新估算耗时或伪造当前运行。
- queued/running/completed/failed/stopped 先忠实映射。Skipped/blocked 只有业务记录确有原因时显示，不能把所有 stopped/failed 都改成对应标签。

新增字段采用可选字段与向后兼容读取，不重写所有旧 journal。只增加 UI 所需事实的记录，不修改调度、授权或重放顺序。

### 8.4 更新和性能

现有 `WorkflowSuite.onChange()` 只有一个回调；新增卡片与弹窗后改为返回 unsubscribe 的多订阅机制。事件分发与执行解耦，一个视图异常不得阻断执行或其他视图。

行内卡片遵循源包策略：fullscreen 最多约每秒更新耗时并响应状态变化；regular 模式避免持续改写屏外旧行，只在结束等必要时刷新。每次决定都检查当前模式，组件重建时替换失效回调。

详情不在 `render()` 中读 JSONL。转录数据源在订阅/显式刷新时增量读取，缓存键包含 session/file identity 与内容版本，处理半行、压缩和文件截断；流式内容原地变化不能只以 `messages.length` 判断不变。完整对话与摘要复用同一数据源。

## 9. 设置、兼容和第三方来源

### 设置

本轮保留原来的 top-level 配置键，不新增命名空间。用户通过项目 `.pi/settings.json` 或用户 `<agentDir>/settings.json`（默认 `~/.pi/agent/settings.json`）配置；不注册 `/cc-tools`、`/cc-theme`、`/cc-spinner`。读取时遵循原解析规则：tools 按 project → user 合并，实际是 user 优先；spinner 对 `themeAdaptive:false` 保留“任一层关闭即关闭”的规则。

| 配置范围 | 保留的键 |
| --- | --- |
| 工具样式与分组 | `toolBackground`、`groupToolCalls`、`extraToolOutputExpanded` |
| 输出与预览 | `readOutputMode`、`searchOutputMode`、`mcpOutputMode`、`previewLines`、`expandedPreviewMaxLines`、`extraExpandedPreviewMaxLines`、`showTruncationHints` |
| Bash 与实时预览 | `bashOutputMode`、`bashIntent`、`bashCollapsedLines`、`bashCommandPreviewLines`、`liveToolPreview`、`liveToolPreviewLines` |
| Diff | `diffCollapsedLines`、`diffLayout`、`diffTheme`、`diffColors` |
| 主题与恢复状态 | `themeAdaptive`、`terminalTheme`、`terminalThemePrevious` |
| Spinner | `spinnerVerbColor`、`spinnerStatusColor` |
| Thinking | `thinkingMode` |

配置键的合法值、兼容别名与默认值沿用运行代码。实际 `bashIntent` 缺省为 `model`；源码旧注释与 `config/config.example.json` 仍写 off。live preview 为 false、command preview 为 0。配置说明以源码和行为基准为准。

配置读取与缓存离开纯 render 路径。纯展示配置保留原缓存刷新时效；`/reload` 或完整重启均重新读取。`bashIntent` 等影响工具 schema/系统提示的配置明确要求 `/reload` 后生效，避免在一次执行中更换工具契约。跨入口失效依据配置源版本，不能依赖三个已移除命令。

终端主题启停由 `terminalTheme` 的有效配置驱动；重新读取到 false 时，如果 UI 仍使用本模块启用的 system 主题，则按 `terminalThemePrevious` 恢复。CLI `--use-theme` 和用户后来主动选择的主题优先。Ctrl+Shift+O 的持久展开状态及主题恢复状态仍可做必要写回，采用保留无关键的合并和原子写入；这不引入配置命令。

启动通知、local intent 失败提示和主题恢复提示同步改成配置键与生效方式说明，不再引导用户执行 `/cc-*`。命令补全、颜色 preview 和 status 菜单不作为迁入能力。

### 数据与依赖

- 已写入结果的 `fileEdits`、`_type`、`preview`、`editLine` 等继续可读；历史 diff 从保存结果恢复，不能依赖文件现在仍存在。
- 已有 cockpit worktree/session custom entry、Agent/Workflow 通知类型、运行 ID、journal 路径不重命名。
- 首轮依赖按上游 lock 固定：`diff@9.0.0`、`@shikijs/cli@4.0.2`、相匹配的 Shiki 类型。当前已安装包中的 Shiki 是 4.5.0，应另作环境矩阵，不能误当上游 lock。
- `shiki` 若保留直接 type import，就显式声明相应直接依赖，避免靠 npm 提升；高亮仍按需加载并有失败降级。
- 不为 UI 导入 pi-subagents 的 `croner`、`nanoid` 或整套 devDependencies；继续使用当前 Pi、typebox 和现有测试框架。
- macOS FoundationModels 本地标签保留独立适配；Windows/Linux 保持不可用反馈与普通命令显示，允许测试注入 helper。

### 来源

新增 `third-party/pi-claude-code-ui/` 与 `third-party/pi-subagents/` 的来源记录、NOTICE、实际取得的许可证及提取映射，加入发布清单。保留 source README 对 pi-diff/pi-pretty/pi-polish/pi-tool-display 的致谢。

pi-subagents 的 MIT LICENSE 已随包保留；pi-cc-tools 固定提交只在元数据中声明 MIT，没有独立 LICENSE 文件。已在 [NOTICE](../third-party/pi-claude-code-ui/NOTICE.md) 记录核验结果、来源和致谢，没有补写作者、年份或许可证原文。

## 10. 完成与切换条件

完成标准是“保留范围内的原功能矩阵 + 本项目已有行为 + 新 UI 数据/动作”同时通过，并确认三个 `/cc-*` 命令没有注册、对应配置有效。入口使用 `terminal-ui.ts`，核心目录使用 `core/`；不以文件拆短或 TypeScript 编译通过代替行为验收。

新入口开发时不激活线上安装。全部验证后，准备删除旧 npm 扩展引用、启用新入口的精确配置差异与备份；首切换使用**完整重启**。旧包已装的 prototype patch 不会因为 `/reload` 就自动消失，两个实现共同运行也不作为支持状态。

当前仅交付设计、计划和核验记录；未修改运行时代码、用户 settings、依赖清单或线上扩展。
