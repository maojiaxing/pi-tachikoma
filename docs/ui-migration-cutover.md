# UI 迁移切换清单（未执行）

这是一份供审阅的变更与回退清单，不是安装脚本。开发包可以在临时 `agentDir` 验证；不要把开发 checkout 作为第二份扩展加载到日常 Pi 中。**本轮没有修改线上扩展、用户设置或项目设置。**

## 放行前

- 审阅[迁移计划](ui-migration-plan.md)、[终端回归](ui-migration-terminal-verification.md)、[Workflow](ui-migration-workflow-verification.md) 和[双版本 CLI/PTY](ui-migration-pty.md) 记录。对将部署的版本分别核对完整 `npm test`、严格类型检查、`npm pack --dry-run` 和隔离交互冒烟。Kitty/iTerm2、剪贴板、macOS 本地 intent 和 Herdr GUI 没有在这些检查中得到人工验收；需要这些环境时先补验。
- 记录当前 Pi 版本、`pi-tachikoma`（旧名 `pi-cockpit`）的来源/版本及有效的旧 UI 来源。核对用户目录和各受影响项目的 `.pi/settings.json`、扩展自动发现目录、显式扩展路径、启动器的扩展参数。相同包可由项目覆盖用户设置；`autoload: false` 的项目覆盖只施加过滤，不代表用户层禁用。
- 在操作员控制的安全位置备份**实际要改动**的设置文件与旧安装（含依赖版本），保留文件权限。不要把设置、凭据或备份加入仓库。仅记录和核对清单，不自动删除、提交或合并任何 worktree。

## 审阅差异

开发包 manifest 保留原四项、追加两项，顺序如下：

```diff
 ./extensions/context-meter.ts
 ./extensions/footer.ts
 ./extensions/agents.ts
 ./extensions/command-aliases.ts
+./extensions/transcript.ts
+./extensions/spinner.ts
```

旧包 `pi-claude-code-ui@1.0.114` 的 manifest 只声明 `./extensions/index.ts` 和 `./extensions/spinner.ts`。具体配置按**发现的来源**处理，不做全局文本替换：

| 发现的来源 | 放行时拟改动 |
| --- | --- |
| `packages` 的字符串仅用于旧 UI，例如 `"npm:pi-claude-code-ui"` | 移除该项。若仍引用 `pi-cockpit`，将旧引用替换为已核验的 `pi-tachikoma` 来源，保留其他包，不并排加载新旧两份。 |
| 包对象的 `source` 指向旧包（包括带版本 npm、Git 或本地路径），其他字段仍需保留 | 在该对象将 `extensions` 设为 `[]`，表示**不加载该包的任何扩展**；保留其他资源配置及作用域，不清空整个 `packages`。 |
| 用户/项目 `extensions` 或启动参数指向旧包的两个入口 | 仅移除对应的路径/选项。若为手工放入自动发现目录的旧副本，备份后移到该目录以外；仅改 `packages` 不能禁用它。 |
| `pi-tachikoma` 自身有显式扩展白名单 | 若要启用对话展示或 spinner，在原白名单中使用 `extensions/transcript.ts` 或 `extensions/spinner.ts`；保留 HUD/Agent/aliases 的原有选择。无限制的包不需要补白名单。 |

**从本包旧开发版本升级：** `extensions/terminal-ui.ts` 已移除，没有转发入口。若用户或项目配置、CLI 启动参数、包内包含或排除规则写了这个路径，请原位替换为 `extensions/transcript.ts`，保留原有的包含或排除语义。特别是原先禁用对话展示的配置：只排除旧文件不会排除新入口。按包清单默认加载且没有路径过滤的配置无需调整。

用户已有的 `bashIntent`、主题、spinner、图片等设置不需要重命名。不要引入三个旧 `/cc-*` 命令或别名。需要更新安装内容时，使用经过检查的**单个**开发产物及其锁定依赖；不替换用户设置或复用旧包的 `node_modules`。

## 仍需人工验收的平台（未执行）

需要其中某个平台时，在**独立配置和临时工作区**验证并记录终端、操作系统、Pi 版本及结果，再决定是否切换。不要用现有用户会话或重要文件做试验。

| 环境 | 人工可判定的结果 |
| --- | --- |
| 图形终端与系统剪贴板 | 在 fullscreen 对含中文和 emoji 的两行文本单击、拖选，粘贴到临时纯文本编辑器：保留原文，不带行首装饰。展开高行并连续调整窗口，检查标题、选区和焦点；这不是 SDK 的选区字符串断言。 |
| Kitty / iTerm2 | 用临时 PNG 验证原生 `read` 行与工具组的收展、宽度变化和清除；其他图片不应一起消失。支持哪个协议只记录哪个。 |
| macOS 本地 intent | 在支持 FoundationModels 的设备上，用临时配置选 `bashIntent: "local"`，验证标签出现与原命令照常执行；模型不可用时验证降级。不要把 Windows 的 helper 桩当作设备结果。 |
| 外部 Herdr 桌面插件 | 需要桌面集成时，在装有独立插件的临时终端核对状态交付及打开 agent 的请求。侧栏、面板返回和布局由外部插件验收；本包的私有 Core CLI/PTY 不代替桌面检查。 |

## 切换后和回退

1. 取得操作员授权后再动线上文件。在安全停机点退出所有加载旧 UI 的 Pi 进程；完成已审阅的设置/安装变更后，**完整重启**。`/reload` 不能卸下旧实现曾安装的原型补丁。
2. 冷启动确认只发现一套工具显示和活动状态，`Ctrl+Shift+O` 只切换一次。检查输入、read/Bash/历史 diff、footer、Workflow `c` 进入/返回和只读历史；未授权工具不应因 UI 更新而出现。手工试验使用临时目录，不在现有 worktree 执行清理。
3. 若出现重复状态、缺失专属卡片、工具权限变化或无法正常返回，停止扩展切换；恢复备份的设置及**对应版本**的安装与依赖，再完整重启。恢复配置不会、也不应删除 Workflow journal、会话或用户工作树。
