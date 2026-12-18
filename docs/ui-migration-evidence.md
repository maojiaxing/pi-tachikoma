# UI 迁移源码核验记录

本文支撑[迁移设计](ui-migration-design.md)与[实施计划](ui-migration-plan.md)。下文的上游与 Tachikoma 对照以迁移前的源码为基线，不是开发分支的运行结果。迁移后的证据分别见[终端组件与全量回归](ui-migration-terminal-verification.md)、[Workflow](ui-migration-workflow-verification.md)和[真实 CLI/PTY](ui-migration-pty.md)。

## 1. 固定来源与命名边界

| 简写 | 核验来源（不作为运行时路径） | 固定版本 |
| --- | --- | --- |
| CC | `pi-cc-tools` 源码 checkout | `pi-claude-code-ui@1.0.114`，`c3062946d10a36a090be4c9afbd574dd8090a285` |
| SA | `pi-subagents` 源码 checkout | `@tintinweb/pi-subagents@0.26.3`，`1d35501a1c8ec0c8a3cd38886f7edbfadd3f1388` |
| Tachikoma | 本开发仓库的迁移前基线 | `abab09a`，`feature/unified-subagents` |
| Pi | `PI_PKG_ROOT` 选定的 `@earendil-works/pi-coding-agent` | 初始源码核验 `1.6.1`；实施后兼容性复验另含 `1.7.0` |

GitHub 直连曾失败；本次依据本地 checkout。已安装 `pi-claude-code-ui` 包也是 1.0.114，但其 Shiki 依赖版本与源库 lock 不同，不混为一个环境。

以下引用描述**迁移前源码**（Tachikoma `abab09a`）。当时存在的 `src/agents/domain/` 在开发分支已更名为 `src/agents/core/`；链接使用现路径。`extensions/transcript.ts` 与 `src/transcript/` 已在开发分支落地。SA 中的 `workflow/`、CC 包名及旧符号名仅用于定位上游。

## 2. 对话 UI 与配置

| 源码位置 | 核验结果 | 设计影响 |
| --- | --- | --- |
| CC `extensions/index.ts`，默认导出从 8342 行开始 | 初始化补丁、快捷键、三个配置命令、生命周期和工具包装集中在一个入口 | 按所有权与能力拆分，入口仅装配 |
| CC `extensions/index.ts:152` | `SettingsFile` 有 26 个可选配置键 | 设计第 9 节列出全部键，已逐项核对无遗漏 |
| CC `extensions/index.ts:227` | tools 配置先读项目，再读用户配置；用户值覆盖项目值，缓存 TTL 为 5 秒 | 保持真实优先级，不根据一般习惯反转 |
| CC `extensions/settings-path.ts` | 用户设置路径来自 `getAgentDir()` | 不硬编码用户主目录，默认路径仅作说明 |
| CC `extensions/spinner.ts:35` | spinner 独立读配置，TTL 为 1 秒；任一层 `themeAdaptive:false` 均关闭自适应 | 不用一个普通浅合并代替两套兼容规则 |
| CC `extensions/index.ts:8402`、`:8608`、`:8712` | 分别注册 `cc-tools`、`cc-theme`、`cc-spinner` | 按用户要求不迁入注册、补全和命令界面；配置能力保留 |
| CC `extensions/index.ts:8363`、`:1822` | Ctrl+Shift+O 是独立展开快捷键，修改 `extraToolOutputExpanded` 并持久化 | 移除三个命令时保留该交互与必要写回 |
| CC `extensions/index.ts:5290`、`:5324` | system 主题启用会记住上一主题，恢复函数原来由命令触发 | 配置变更/reload 时显式协调恢复，避免删命令后能力悬空 |
| CC `extensions/index.ts:8814` 附近及 `applyTerminalTheme` | 启动/错误提示包含 `/cc-tools` 或 `/cc-theme` 操作建议 | 迁移时提示改为配置项与生效方式 |

`bashIntent` 的实际默认模式是 `model`，与源码旧文案、`config/config.example.json` 的 off 描述不一致；以运行逻辑与基准为准。改变其值会影响 bash 工具 schema/提示，设计明确要求 reload 后应用。

命令不迁移是用户确定的范围变化，不能将它们写入“必须等价保留”的清单。Workflow/Worktree 的业务命令及 Workflow 保存功能不属于这三个配置命令。

## 3. Pi 公开接口与私有适配

| Pi 1.6.1 位置 | 核验结果 | 设计影响 |
| --- | --- | --- |
| `dist/core/extensions/types.d.ts:1309` | 有 `registerToolRenderer` resolver 链，可委托 `next()` | 专用卡片与通用工具样式明确分配所有权 |
| 同文件 `:1337` | `getAllTools()` 返回 `ToolInfo[]` 元数据 | 不能从它重造一个不存在的原始 execute |
| 同文件 `:102`、`:113` | 有 `setWorkingMessage()`、`setWorkingIndicator()` | 先尝试公开接线，动画/布局是否等价仍须宿主验收 |
| `dist/core/extensions/loader.js:504` | 配置 `moduleCache: false` | reload 和跨入口不能依赖普通模块单例；补丁使用可更新委托 |
| CC `ToolGroupComponent` 及 chat/mouse/selection 补丁 | 分组重排、点击与复制涉及私有组件状态 | 官方 renderer 不能单独覆盖所有源行为 |

此前源码类型检查发现 `ToolGroupComponent.handleMouse` 返回类型和两处 Markdown 的 `readonly string[]` 接口与 Pi 1.6.1 不匹配。实施时以窄兼容修正处理，不关闭 strict。仅代码检查不足以证明原型包装顺序、旧实例、异步缓存及终端复制均正确，相关场景须实际验证。

基线 `abab09a` 的 `src/agents/backends/in-process/own-tool-cards.ts` 通过旧桥保护自有卡片。开发分支已删除这份桥：[conversation-cards.ts](../src/agents/backends/in-process/conversation-cards.ts) 通过原生 resolver 提供专属卡片，[包级回归](../tests/transcript/package-integration.test.mts)覆盖两种加载顺序。

## 4. Worktree 的真实展示与生命周期

| 来源 | 位置 | 事实 |
| --- | --- | --- |
| SA | `src/ui/agent-widget.ts:217` | agent 上有 worktree 标签 |
| SA | `src/ui/workflow-dialog.ts:487`、`src/ui/agents-menu.ts:449` | 显示 isolation 与 authoring 选项 |
| SA | `src/worktree.ts:125` 起、`src/agent-manager.ts:1009` 附近 | 完成时提交改动、保留分支、移除工作目录，并生成结果说明 |
| Tachikoma | [core/worktree.ts](../src/agents/core/worktree.ts) 的 `finishWorktree()`（37 行） | dirty 或 HEAD 不等于 base 时 retained；仅无改动工作区自动清理；异常也保留 |
| Tachikoma | [tools/worktree.ts](../src/agents/tools/worktree.ts) 的命令注册（69 行起） | 已有 `/enter-worktree` 与 `/exit-worktree`，通过原生会话接口切换 |
| Tachikoma | [contracts.ts](../src/agents/contracts.ts) 的 AgentRecord/AgentView、[view-model.ts](../src/agents/core/view-model.ts) | 基线的 record 有 worktree，AgentView 与 buildSnapshot 未透出；开发分支已补充视图字段 |

未找到 SA 独立 worktree inspector。设计里的 Workspace 详情区域是结合现有能力补全的展示方案。迁移不能复制上游自动提交/删除策略，也不能把 retained 且有未提交改动的目录描述为“只剩可 merge 的分支”。

## 5. Workflow 的显示、动作与数据差异

| 能力 | SA 已有实现 | Tachikoma 现状与目标 |
| --- | --- | --- |
| 行内卡片 | `src/ui/workflow-card.ts`、`src/workflow/progress.ts`：阶段树、计数、model/replay、日志和规模投影 | 现有 launch 卡片与独立 widget 较简化；接入现有 run record |
| 检查器 | `src/ui/workflow-dialog.ts`：固定高度双栏、窗口化列表、详情焦点与分页、ASCII | 基线的 `ui/workflow-view.ts` 为四层顺序页面；开发分支改用[双栏检查器](../src/agents/presentation/workflow/dialog.ts)及[窄屏布局](../src/agents/presentation/workflow/dialog-layout.ts) |
| 过滤 | `workflow-dialog.ts:300`：all/running/queued/done/failed/blocked/skipped/interrupted | 现有四个过滤项；状态原因缺失时不得伪造 |
| 控制接口 | `workflow-dialog.ts:393` 起：kill/pause/resume/skip/retry/open | 现有引擎提供多数控制；必须映射稳定 index 和能力可用性 |
| 完整对话 | `src/ui/workflow-menu.ts`、`src/workflow/agent-detail.ts` | `c` 打开后可返回检查器；Tachikoma 需接已有转录查看器 |
| Activity | `src/workflow/agent-detail.ts:62` 起、`workflow-dialog.ts:738` 起 | SA 配对 tool call/result、清理终端控制序列并限制展开；Tachikoma 基线只枚举 tool call |
| 刷新 | `src/ui/workflow-card-redraw.ts` | 运行中仅 fullscreen 节流更新，完成时刷新；regular 模式不能持续重画屏外历史 |

按键不是字面兼容：SA 的 `x` 停整条 workflow、`s` 跳过所选 agent；Tachikoma 基线的 `x` 依层级停 run 或 child，`s` 保存。开发分支检查器采用 `x` 停 workflow、`s` 跳过所选 agent、`r` 重试、`S` 保存、`c` 打开对话。

[WorkflowSuite](../src/agents/workflow-suite.ts) 的 `onChange()`（62 行）只保存一个监听者；增加卡片与弹窗前需改为可退订的多订阅。现有 workflow 详情读取 JSONL 使用同步文件 I/O，打开视图时还会周期性重绘，不能直接叠加更多计时器。

[Workflow engine](../src/agents/core/workflow/engine.ts) 以 queued/running/completed/failed/stopped/replayed 等已有记录为事实来源，progress 桥主要传播 agentId、transcriptFile、toolCount、tokenCount。实际模型、操作原因、暂停计时及 workspace 等补充属于**设计中的可选元数据**，并非已经存在的完整字段。五次重试上限与现有脚本控制流保持。

## 6. 包、许可证与验证边界

CC 的 lock 固定 `diff@9.0.0`、`@shikijs/cli@4.0.2`、`shiki@4.0.2`；已安装依赖中的 Shiki 为 4.5.0，实施计划分别对待。SA 的 Vitest 测试可作为行为用例来源，迁移不意味着引入其全部执行依赖和测试框架。

SA 包有 MIT LICENSE（Copyright 2026 tintinweb）。CC package.json 声明 MIT，但固定 checkout 未发现独立 LICENSE；这是后续来源核查项，文档不补造版权声明。

在本次**迁移前**的源码核查阶段只检查了配置键、目标路径、命令排除范围和链接，没有据此宣称运行验证。开发包现在锁定上述 `diff`/Shiki 版本；实现、完整回归及真实 CLI 的后续结果见本文开头的独立记录。用户的 HTML 草稿未改动也不进入 npm 包；线上安装未切换。
