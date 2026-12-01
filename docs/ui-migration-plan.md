# UI 迁移实施计划

状态：**开发分支已接入，自动回归与双版本 CLI/PTY 已通过；线上未切换。** 本文保留阶段目标与验收门槛；[设计](ui-migration-design.md)说明取舍，[源码证据](ui-migration-evidence.md)记录固定上游，[终端验证](ui-migration-terminal-verification.md)、[Workflow 验证](ui-migration-workflow-verification.md)和[实际 CLI/PTY](ui-migration-pty.md)分别记录组件、SDK、进程与屏幕层的结果。

| 范围 | 当前可复核的结果 |
| --- | --- |
| M0–M2 | `diff@9.0.0`、Shiki `4.0.2` 与第三方来源已固定。配置/意图/主题/文本基础 84 项、diff/消息/分组基础 185 项在对应提交通过。`parseDiff` 有离线固定观测与可选上游重放，不代表全部 UI 已完成逐项比对。 |
| M2c–M3 | 七个原生工具使用 SDK 执行定义及运行时 `ctx.cwd`；展示快照用于历史 diff。根会话的消息、分组、编辑器和图片使用实例级适配。专属卡片改用 resolver，两种入口顺序均已验证；全屏交互与组合验证另记。 |
| M4 | Spinner、HUD、Herdr 状态适配已接入；Pi 1.6.1 的相关 98 项回归通过。Pi 1.7.0 独立 HUD 检查通过。未据此确认真实 Herdr GUI。 |
| M5–M6 | Worktree 信息、Workflow 稳定索引操作、版本 1 journal、卡片、检查器与会话导航已接入。两版各 **2/2** 的[工作树 SDK 专项](ui-migration-terminal-verification.md)验证隔离 Agent 实际写入并恢复到同一树，以及 Workflow 真正读写后返回不含展示元数据的 schema 值。 |
| M7 | 六入口开发包在 Pi 1.7.0 的完整 `npm test` 为 **849/849，0 跳过**，两个 HUD 独立脚本也通过。Pi 1.6.1、1.7.0 分别通过严格类型检查和真实 CLI/PTY（含同进程切换、运行中 `/reload`、完整对话往返）。两版专项不相加，不将 Core PTY 当作桌面 GUI。 |
| M8 | [切换与回退清单](ui-migration-cutover.md)已备审，**未执行**。系统剪贴板、真实图片协议、macOS 本地 intent、图形终端与 Herdr GUI 单列，不以自动回归代替。线上安装、设置、已有会话与工作树未切换。 |

## 1. 工作方式与阶段依赖

开发只在 `pi-cockpit-dev` 的 `feature/unified-subagents` 分支进行，不直接改正在加载的 `~/.pi/agent/extensions/pi-cockpit`。不覆盖已有未跟踪的 `docs/eli5-pi-subagents-cc-ui.html`。

入口与目录按新命名实施：`extensions/terminal-ui.ts` → `src/terminal-ui/`，`extensions/spinner.ts` → `src/activity/`；当前 `src/agents/domain/` 整体迁为 `src/agents/core/`，下文核心文件均使用目标路径。`/cc-tools`、`/cc-theme`、`/cc-spinner` 及其子命令不迁入，只保留配置项；不增加同义命令。

下列阶段保留原先约定的工作与通过条件，不表示每个条目均已通过。并行任务最多同时三个，模型使用 `aether-codex/gpt-6.1-sol`；装配、共享类型和补丁顺序由同一负责人协调。

阶段顺序：

```text
M0 基线与行为证据
 ├─ M1 基础模块 → M2 工具/消息/diff → M3 宿主接线与生命周期
 └─ M5 core 目录改名与展示数据接口 → M6 Worktree / Workflow UI
M1 → M4 Spinner / HUD / Herdr
M3 + M4 + M6 → M7 组合验收 → M8 切换
```

可并行的是独立纯模块和 fixture 整理。共享状态、存储格式、renderer 归属、prototype 包装链的修改必须顺序集成。拆分、宿主修正、交互变更分别提交，不把整文件格式重排混进迁移。

## 2. M0：固定基线并建立行为基准

**输入**：设计中两个固定上游提交、本项目 `abab09a`、Pi 1.6.1。

工作：

1. 记录 upstream repository/version/commit、提取文件和内容摘要；保存第三方 NOTICE、许可证与原始致谢。pi-cc-tools 缺 LICENSE 文件的问题在复制发布前补齐来源核查。
2. 用独立临时 agentDir/cwd/子进程运行原始上游的基准，避免写真实 settings、改全局 theme 或污染测试进程 prototype。对外部模型、网络和 Herdr socket 使用确定性边界替身。
3. 跑本项目现有 `npm test`、`npm run typecheck`、`npm pack --dry-run`，记录真实结果，不引用旧文档中的过期测试数量。
4. 整理本计划第 10 节场景的固定消息、工具结果、宽度、主题、时钟与输出。可比的显示路径对比 ANSI/可见文本/结构；模型参数、结果与执行次数单独比较。三个 `/cc-*` 命令不进入等价迁移基准；对应的配置效果仍需比较，并增加命令未注册的验收。
5. 将三个已发现的宿主类型差异单独记录：ToolGroupComponent 鼠标返回类型，以及两处 Markdown `readonly string[]` 输入。先做窄适配后再比行为，不通过关闭 strict 掩盖。
6. 记录已知环境差异：上游 lock 的 Shiki 4.0.2，用户已安装依赖是 4.5.0。先固定 lock 基线，再检查当前用户版本。

**产出**：来源清单、可重复的 oracle runner、JSON/文本 fixtures、测试基线报告。原实现仅用于测试对照，不作为第二个正式入口。

**通过条件**：能独立重现源行为；未通过的原有测试明确标为既有失败或环境限制，不能在迁移后悄悄删掉。

## 3. M1：先提取无副作用模块

从叶子到组合层提取：

| 模块组 | 原实现内容 | 首批验证 |
| --- | --- | --- |
| 设置与兼容名 | settings-path、SettingsFile、TTL、旧符号/字段 | 旧配置键/默认值/优先级、修改文件后读取、reload、必要状态写回保留其他键、跨入口失效 |
| 文本与宽度 | ANSI、复制标记、路径/文件图标、树枝、折行 | 中文/emoji、长路径、极窄宽度、复制文本 |
| Bash 解析 | bash-command、bash-file-edit、intent 规范化 | 复杂 shell 保守回退、不改变执行命令 |
| Diff 数据 | patch/edit 解析、fuzzy match、行号、word diff | 多 edits、CRLF/BOM、重复片段、历史 preview |
| Markdown/math | 代码区保护、内联/块数学转换、标签清理 | fenced code 不被改写、结果/上下文不变 |
| Palette | theme-colors、diff preset、终端颜色转换 | 显式配置优先级、明暗主题、原地改 theme |

纯模块通过小接口导出完整能力，内部函数不因原先在单文件中就全部公开。数学测试直接调用新模块，不保留 `__mathPreprocessInternals` 作为业务接口。

相对导入使用 `.ts`；默认导出只保留在 Pi 入口；类型改动保持 strict 与 `erasableSyntaxOnly`。从 pi-subagents 迁来的 constructor parameter properties 等语法要显式转换，不能直接假定本项目的 Node strip-types 能运行。

配置示例和说明直接列出旧键、合法值及生效方式：纯展示配置按缓存策略刷新，影响工具 schema/系统提示的配置通过 `/reload` 应用。配置缓存失效不依赖三个旧命令的回调；不移植它们的命令解析、补全、status/preview/reset 界面。

**通过条件**：纯模块与原基线输出一致，依赖无循环，没有 import 时的 I/O/计时器/prototype 修改。

## 4. M2：拆分工具、diff、消息与分组

### 拆分路径

1. `ToolText`、状态点、预览策略、行级缓存形成工具展示接口。调用与结果共享的 row state 保持对象身份。
2. 七个内置工具逐个拆出。bash/write/edit 的执行包装与展示在同一能力模块内分清入口，保留全部 signal、onUpdate、context 与 metadata。
3. diff 分为解析/定位、语法高亮、unified/split 布局、响应式缓存；palette 通过快照传入，避免消费者读取可变色值。
4. generic/MCP/OpenAI/apply_patch 渲染归为明确工具适配；图片与错误单独覆盖。
5. thinking 的状态归并和三个模式放一起，消息布局消费状态；保留它对历史工具状态的影响。
6. 分组保留 ToolGroupComponent 与 chat 重排时序。把 hover/cache 回调通过接口传入，切断 `ToolGroupComponent → setToolHover → clearToolRenderCache → isToolGroupComponent` 的静态循环。
7. 入口只装配工具、展开快捷键和生命周期。三个 `/cc-*` 命令及专用常量、补全和帮助代码不迁入；其共享的配置解析、主题应用等能力保留在对应模块。配置变化负责触发主题启停与恢复；启动/错误提示使用配置说明，不引用已移除的命令。

### 防止功能退化

- 不把每个 `let` 换成跨模块可写 export；palette、settings、clock、row state 各有所有者。
- diff/highlight 缓存包含文本、语言、宽度、布局、palette revision、行的 generation；过期异步结果不覆盖新行。
- 旧 session 的 `preview`/`fileEdits` 能在文件已变或已删时展示原结果。
- grouping 清空、重新合并、失败调用、Bash 识别成 file edit 时退出分组都与原实现比较。
- 每块拆完仍可通过基准；移除无调用代码、修改已知缓存缺陷另列行为变更，不混在移动里。

**通过条件**：功能矩阵 CC-01 至 CC-13 全部有基准或明确的宿主集成用例；没有新的巨大共享状态文件。

## 5. M3：接入 Pi 1.6.1 并收敛补丁

工作：

- 增加 `extensions/terminal-ui.ts` 和 `src/presentation.ts` 装配，配置 Agent/Workflow/Worktree 的展示归属；实现归入 `src/terminal-ui/`。开发验证使用隔离入口，M7 前将新入口纳入待发布 package 清单。
- 用 `registerToolRenderer` 接管第三方工具的显示；验证晚出现的 MCP 工具、已恢复的历史行和两种入口加载顺序。
- 移除依赖 `getAllTools().execute` 的无效重注册；保留工具原始执行语义与工具来源信息。
- 按目标类/方法划分私有适配，记录安装顺序；补丁记录持有原始函数和最新委托，不持有过期 context。
- 把上游顶层副作用移出模块求值阶段；补丁绑定只在拥有真实根 TUI 的会话进行。
- 所有存活 timer、失效回调、focus listener、local-intent watcher 和 deferred rebind 都归入对应 dispose。
- tools 的操作路径/文件快照使用实际执行 context 的 cwd；此项与机械提取分开验证，尤其覆盖 `/enter-worktree` 后写/编辑文件。
- 本项目 `own-tool-cards.ts` 的旧桥在原生卡片合约通过后删除；此前临时兼容层必须有明确删除节点。

**通过条件**：冷启动、重复激活、连续 reload/new/resume/fork、子会话加载/关闭均不叠加包装、保留旧状态或产生重复输出；headless 不输出 OSC。

私有方法缺失的试验只禁用对应特性，不允许以“没有抛错”作为完整 UI 验收。

## 6. M4：Spinner、HUD 与 Herdr

工作：

- 增加独立薄入口 `extensions/spinner.ts`，拆出状态 reducer、token 计数、ease、动词/活动描述、主题和 Pi indicator 接线。
- 首先移植现有动画与完成计时，再对 `setWorkingIndicator` 做等价试验；raw ANSI 或生命周期不同的部分继续以局部兼容实现，不做全局 Loader 替换。
- 与 context meter、prompt editor 和 footer 组合测试，覆盖只启用 spinner、只启用 terminal-ui 和完整启用。
- 保留 Herdr session ref、序号/串行报告、官方集成检测、working/idle 归属；socket 关闭、重试与卸载清理要有边界测试。
- 保留 macOS local intent helper 的缓存/失败回退；不从每帧绘制调用模型或编译器。

**通过条件**：working label 左侧、meter 右侧没有冲突；所有计时器在结束/重载/停止的 UI 上停止；多工具、thinking-only、早停和真实 usage 对齐；Herdr 只在 settled 后报告 idle。

## 7. M5：Worktree / Workflow 的展示数据与动作接口

先完成 `core/` 的纯目录改名，再扩展数据并挂界面。`src/agents/domain/` 与对应的 `tests/agents/domain/` 整体迁至 `core/`，同步改相对导入、架构规则、扫描路径和仍描述当前结构的文档；旧方案/源码证据中的历史路径保留并标注。该步骤单独提交并运行现有测试与 strict typecheck，不能与执行行为变更混合。M5 开始改名时协调其他分支的核心层引用，不保留旧目录转发层。

以下为改名后的目标路径：

| 改动位置 | 内容 | 兼容要求 |
| --- | --- | --- |
| `agents/contracts.ts`、`core/view-model.ts` | AgentView 增加 worktree 摘要；只读映射 | AgentRecord 已有 worktree，不重造所有权 |
| `agents/presentation/worktree` | 实际路径/分支/状态；外部可用性读取 | unknown 不显示成 clean；render 不执行 Git |
| `core/workflow/run-record.ts`、进度桥 | 可选的实际 model/effort、attempt/stop 原因、暂停计时、worktree snapshot | 旧 version 1 journal 可读，缺信息不伪造 |
| `workflow-suite.ts` | `subscribe(listener) → unsubscribe`，监听者异常隔离 | 运行控制与 reload 恢复保持 |
| `presentation/workflow/view-model.ts` | 统计、阶段分组、状态、规模提醒、能力可用性 | 从现有记录推导，不复制 upstream runtime |
| `presentation/workflow/transcript-source.ts` | 增量转录、call/result 关联、输出清理、结构化 outcome | 截断/半行/压缩/失效源可恢复 |
| 展示动作适配 | pause/resume/stop/skip/retry/open/save | 对已结束 run、记录丢失、不可重试 agent 返回明确状态 |

`stopAgent()` 当前的返回给脚本语义与上游 skip 一并验证；只记录 `skipped` 展示原因不应额外改变脚本控制流。五次重试上限保留。旧 journal 不会因 UI 升级强制重算所有历史统计。

数据源返回快照；动作使用 run ID + 稳定 agent index，不能把过滤/排序后的位置传给执行器。

**通过条件**：至少两个监听者可同时更新/分别退出，关闭 UI 不影响运行；无实际 engine 的历史记录仍可阅读；没有把 worktree 提示混入 schema 输出。

## 8. M6：迁入 Worktree 与 Workflow UI

### Worktree

- agent 标签、后台列表、Agent/Workflow agent 详情共用 WorktreeView。
- 完成通知展示 retained/removed 的真实状态；未提交改动不声称可直接 merge。
- enter/exit 保留现有 command context 会话切换，处理取消、原会话丢失、工作区丢失、中文/空格路径。
- 无变更工作区才自动清理；测试检查没有新增 commit、merge、push、`--force` 删除。

### Workflow

按“纯布局 → 按键状态 → Pi 弹窗 → 数据/动作装配”的顺序迁入：

1. `workflow-card.ts`/`progress.ts` 的展示部分：阶段树、统计、模型差异披露、replayed、日志、规模与 projected-token 提示；保留 inline 和 dialog 的不同 glyph 语义。
2. `workflow-dialog.ts` 按职责拆成 state、keys、layout、component，不把 1,378 行直接换一个路径。
3. 固定高度双栏、窗口化列表、八类过滤、Enter/e 展开、方向键焦点、PageUp/PageDown/Home/End、Ctrl+C 退出、ASCII 字符集和极窄屏回退。
4. `c` 打开完整 conversation：先隐藏检查器，关闭/异常后恢复原位置；无记录时显示可理解的不可用反馈。
5. 接入 `/workflows`，多 run 选择、单 run 直开；后台列表加 workflow 类型项，不覆盖 team task board。
6. 行内卡片注册到 Workflow 的 result renderer；CLI/命令启动没有 tool call 时用本项目的 entry renderer 创建同一张卡片，不为了 UI 给模型增加一条执行指令。
7. 迁入 `workflow-card-redraw.ts` 的模式感知策略；调整刷新回调归属与资源释放。
8. 保留项目/用户 Save 能力，按设计处理 `s`/`x` 语义变化，更新界面提示和原按键测试。

**通过条件**：WF-01 至 WF-09、WT-01 至 WT-05 通过；本项目现有 Workflow 回归通过；运行列表、卡片、检查器同时打开时数据一致。

## 9. M7–M8：组合验收与切换

### M7 发布前验证

```bash
npm test
npm run typecheck
npm pack --dry-run
```

增加独立的真实终端检查脚本，复用已有 deterministic loopback provider 和测试支持：

- 对话工具组、theme、mouse/copy、spinner/HUD，以及 Workflow 卡片/双栏检查器/完整对话往返。
- Pi regular/fullscreen、原生终端与 Herdr；Windows 路径；RPC/print 无终端副作用。
- Agent 在 worktree 完成、retain、resume；Workflow 子调用使用 worktree；主会话 enter/exit 后工具操作正确目录。
- 在进行中的 workflow 上 reload 后，卡片重绑定、控制继续有效、结果只交付一次；关闭检查器不停止后台运行。

默认测试只使用临时目录和确定性本地数据，不需要账户付费模型。macOS Apple Intelligence、终端实际 clipboard/图片协议、真实 Herdr GUI 单列环境验收；未运行就写未验证，不用 mock 通过替代。

包内容检查包括新增依赖、所有 `.ts` 动态导入、local helper 资源、[第三方声明](../THIRD-PARTY-NOTICES.md)；确保导入路径不指向临时 checkout 或本机 `~/.pi/agent/npm/node_modules`。`package.json` 的 `pi.extensions` 纳入 `./extensions/terminal-ui.ts` 和 `./extensions/spinner.ts`，保留原四个入口；核心模块与测试均指向 `core/`。命令注册表、自动补全和通知不得残留三个旧命令入口或操作建议。

### M8 切换步骤

给操作员的[切换与回退清单](ui-migration-cutover.md)列出实际包来源、过滤方式、保留项与停止条件。它不是已经执行的安装变更。

1. 在工作副本中完成所有文件、文档和验收报告，准备可审阅的配置差异。
2. 备份实际设置；识别旧扩展可能来自 `packages` 字符串/对象过滤、显式路径及手工 extensions，不只匹配一个 npm 字符串。
3. 更新安装副本与依赖，去掉旧 `pi-claude-code-ui` 两个入口来源，启用 `terminal-ui.ts` 与 `spinner.ts`。保留用户原配置键和其他包；使用文档说明文件配置与生效方式，不保留三个 `/cc-*` 命令。
4. 完整退出并重启 Pi，确认只有一套渲染器/指示器。旧 prototype 已驻留的会话不以 `/reload` 作为首切换方式。
5. 核对基本工作流，保留回退操作：恢复原包配置/安装版本并再次重启。这里描述的是放行后的操作，不是已经执行的变更。

## 10. 验收矩阵

| ID | 行为 | 关键断言 |
| --- | --- | --- |
| CC-01 | 七个内置工具 | 参数、执行次数、signal/context 与模型结果保持；每种终态可见 |
| CC-02 | MCP/自定义工具 | 晚注册/历史记录/未知字段可读；执行器不被空壳覆盖 |
| CC-03 | 普通分组 | pending/部分完成/失败/取消、长组、展开、单调用退出组 |
| CC-04 | Thinking | live/full/latest、早停、恢复、耗时、重新合组；模型历史不变 |
| CC-05 | Diff | new/write/edit/multi-edit/apply_patch，before/after/historical，横竖布局 |
| CC-06 | Shell edit | sed/perl/heredoc/tee/echo；管道/变量等歧义保持 bash |
| CC-07 | Bash labels/RTK | off/model/local、helper 失败、恢复缓存、原命令/重写命令标签 |
| CC-08 | 图片/Markdown/math | 图片收展、代码框、复制、code fence 内不改数学、Magic tag 仅清显示 |
| CC-09 | 点击和选择 | press/move/release、click slop、scroll-to-end、展开定位、选择复制无装饰 |
| CC-10 | 主题/设置 | 深浅色、同类主题切换、焦点重取、CLI 覆盖；配置启停触发 previous 恢复且不覆盖用户主动选择；旧设置优先级 |
| CC-11 | 缓存 | 同一 row state、新结果对象、流式内容原地变化、resize、palette、reload 失效 |
| CC-12 | 上下文透传 | 七包装完整透传 execute context；worktree cwd、参数准备、exposure 不丢失 |
| CC-13 | 仅配置、不迁移命令 | 三个 `/cc-*` 命令未注册，无对应补全/通知引导；旧键及默认值有效；配置文件修改/reload 生效；展开快捷键、Workflow/Worktree 命令保持 |
| SP-01 | 状态与 token | text/thinking/toolcall delta、final usage、不倒退/重复累计、并行工具 |
| SP-02 | 生命周期 | completion 保留、stale ctx、无活动时零计时器、root/child 隔离 |
| SP-03 | HUD 与独立加载 | 左状态/右 meter、长中文、宽度 1–160、只启用 spinner/只启用 terminal-ui |
| SP-04 | Herdr | 官方集成避让、正确 session ref、序号、断连、settled 后 idle |
| WT-01 | 信息一致 | 标签、详情、通知来自同一 worktree 记录 |
| WT-02 | 保留/清理 | dirty/新提交 retained；干净可清理；不自动提交 |
| WT-03 | 丢失/历史 | path 不在、旧结果缺字段、只剩分支；不显示虚假可用操作 |
| WT-04 | 会话切换 | enter/exit/cancel、返回路径、新 context、中文/空格路径 |
| WT-05 | Workflow 隔离 | 子 agent 工作区可见；schema value 不被展示文字污染 |
| WF-01 | 行内卡片 | 动态阶段树、统计、日志、replayed、模型请求/实际差异、规模提醒 |
| WF-02 | 双栏布局 | 固定高度、空阶段、长列表、resize、窄屏、ANSI/Unicode/ASCII |
| WF-03 | 导航 | 八类过滤、稳定选择、方向焦点、折叠/展开、分页/Home/End/退出 |
| WF-04 | 控制 | pause 不杀正在跑的 agent；skip/r 重试/x stop 目标正确；Save 保留 |
| WF-05 | 完整对话 | call/result 配对、文本清理、展开上限、c 打开/返回、记录缺失 |
| WF-06 | 事件与刷新 | 多订阅、退订、fullscreen 节流、regular 不持续回放屏外行 |
| WF-07 | 历史与 reload | 无 live engine 的历史只读；活动 run 可继续；旧 journal 兼容 |
| WF-08 | 多入口 | tool/command 启动共用卡片；背景列表返回保留选中；不覆盖 team board |
| WF-09 | 性能 | render 零文件/Git I/O；长转录/大量 agent 有界绘制；结束后无残留 timer |

上游已有测试提供起点，但不机械复制测试实现：CC 包以 Node test 为主；pi-subagents 使用 Vitest。把 UI 行为用例移植到本项目 Node test/harness，不为少量界面用例再引入整个测试栈。按源文件名的字符串断言改为对模块接口的行为断言，保存原断言意图。

## 11. 每个增量完成的定义

- 对应矩阵项可追溯到源行为、fixture 和本项目测试；变更后的语义在设计里有明确说明。
- 命名/依赖结构检查、相应回归与 strict typecheck 通过。
- 没有 `.ts` 外链到临时源库、未声明的运行时依赖、无限缓存或 render 内 I/O。
- 只对修改关联的场景补测；无关业务模块不顺手重写。
- 组合切换之前运行完整回归和真实终端检查；保留明确的未验证环境记录。
- 最终入口 `terminal-ui.ts` / `spinner.ts` 是薄装配，核心源码与测试位于 `core/`；`index.ts` 的大闭包、spinner 顶层副作用、旧双包 renderer 桥均已退出运行路径。
- 三个 `/cc-*` 命令、补全与引导已去除，对应配置项保持可用；所有文档、示例、包清单和验收条目使用一致的目标命名。
