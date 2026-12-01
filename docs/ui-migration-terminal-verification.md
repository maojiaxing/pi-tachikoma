# 终端 UI 迁移：开发分支验证记录

本文记录开发分支的结果：[真实 CLI/PTY](ui-migration-pty.md) 单列进程、键盘及屏幕证据；以下区分上游观测、组件/SDK 和全量回归。均不代表已执行[线上切换](ui-migration-cutover.md)。下文的路径与入口名称按当前 checkout 书写；历史测量值不因改名而更新。

## `transcript` 入口改名后复验

- 根会话环境的完整 `npm test`：**837/837 通过，0 失败、0 跳过、0 取消，退出码 0**；两个 HUD standalone 均通过。完成回执确认测试工作区为改名后的开发 checkout，且未携带子进程启动标记；总用时约 28 分 23 秒。
- `npm run typecheck`：分别使用 Pi 1.6.1 和 1.7.0 SDK，均通过。
- `npm pack --dry-run`：包内六个扩展文件与 `pi.extensions` 一致，包含 `extensions/transcript.ts`，无旧入口或转发文件。
- Pi 1.7.0 SDK：显式文件路径在冷启动和 reload 时都只加载 `transcript.ts`。Pi 1.6.1、1.7.0 的包过滤行为一致：只包含新路径时加载一个入口，只排除新路径时加载其余五个；只排除旧路径会加载全部六个。
- Pi 1.6.1 和 1.7.0 均以改名后的包运行 `scripts/check-ui-migration.mts --run`：print、RPC、普通/全屏 PTY、工具分组与 Workflow `/reload` 均通过。

**全量测试应从根会话运行。** 如果测试进程继承了 `PI_CONTEXT_METER_CORE_CHILD`，Agent 扩展会按设计跳过注册：`/agents` 输出为空，依赖 `Agent`、`Workflow` 的包测试也会失败。Pi 1.7.0 对照复验中，保留该标记时上述四项均失败，仅从测试进程环境移除它后四项均通过。无需修改已运行的会话、生产设置或子进程保护。

## 离线基准、原生工具与专属卡片

| 检查 | 结果与边界 |
| --- | --- |
| 原生卡片与完整包加载 | Pi **1.6.1、1.7.0 各 17/17**：`tests/agents/in-process/conversation-cards.test.mts` 的 13 项与 `tests/transcript/package-integration.test.mts` 的 4 项。实际调用 `InteractiveMode.getRegisteredToolDefinition()`，分别以 `agents`、`transcript` 先加载。覆盖没有 render 方法的 truthy 定义、委托 renderer、历史通知、print 自定义执行器与 `read`/`bash` 许可。不是图形终端目测。 |
| 原生执行 | `tests/transcript/tool-execution.test.mts` **11/11**，本机两个 Pi 都可发现。覆盖运行时中文/空格 cwd、Bash 信号/进度/第五个参数、可选 `displaySummary`、原生元数据和文件历史快照；不扩大 active tools。 |
| 固定上游 `parseDiff` | `tests/transcript/migration-oracle.test.mts` **3/3**。默认只读取签入的 JSON，清空 `PATH` 仍能运行；显式重放核对上游提交、函数源码哈希和 `diff` 版本。固定的两处改动输出 **9 行，+2/−2**。没有将这个单一输入用作所有 diff 行为等价的证明。 |
| 耗时文案与点击容差 | `tests/transcript/display-oracle.test.mts` **3/3**。`125000ms` 显示为 `2m 5s`；在按下点一格内移动不触发拖选，释放映射回按下坐标，超出一格则保留原生拖动。两份离线基准合跑 **6/6**，并分别在固定上游重放。 |

```sh
node --experimental-strip-types --test tests/agents/in-process/conversation-cards.test.mts tests/transcript/package-integration.test.mts
node --experimental-strip-types --test tests/transcript/tool-execution.test.mts tests/transcript/migration-oracle.test.mts
node --experimental-strip-types scripts/ui-migration-oracle.mts --verify
node --experimental-strip-types scripts/ui-migration-display-oracle.mts --verify
# 仅在需要重新执行固定上游时，传入其实际 checkout：
node --experimental-strip-types scripts/ui-migration-oracle.mts --verify --upstream /path/to/pi-cc-tools
node --experimental-strip-types scripts/ui-migration-display-oracle.mts --upstream /path/to/pi-cc-tools
```

上述卡片与工具回归完成后，两版全树严格类型检查均通过。类型检查不证明终端鼠标事件、系统剪贴板或平台集成。

## 其余终端行为的复验入口

| 计划项 | 可复核的测试与边界 |
| --- | --- |
| CC-02、CC-11：非内置工具与缓存 | [工具 renderer](../tests/transcript/tool-renderers.test.mts) 和[工具组](../tests/transcript/tool-group.test.mts)检查普通/自定义行、partial→final 和尺寸/状态失效，不把测试数据当作真实远端 MCP 服务。 |
| CC-04、CC-08：思考、消息与 Markdown | [Thinking](../tests/transcript/thinking.test.mts)、[消息](../tests/transcript/messages.test.mts)、[数学标记](../tests/transcript/math.test.mts)验证显示模式、早停、代码围栏与只改显示不改模型历史。图片协议另有下文的设备限制。 |
| CC-05～07：diff、Shell 与 intent | [diff 数据](../tests/transcript/diff-model.test.mts)和[布局](../tests/transcript/diff-layout.test.mts)验证历史内容与横竖布局；[Shell 文件操作识别](../tests/transcript/bash-file-edit.test.mts)、[本地 intent](../tests/transcript/bash-intent.test.mts)和[会话输入](../tests/transcript/session-inputs.test.mts)验证保守识别、降级及 RTK 关联。没有在 Windows 上冒充 Apple 模型执行。 |
| CC-10、CC-13：主题、配置与入口 | [调色板](../tests/transcript/palette.test.mts)、[终端焦点](../tests/transcript/terminal-theme.test.mts)与[配置](../tests/transcript/preferences.test.mts)验证优先级、托管和恢复；[真实包注册](../tests/transcript/package-integration.test.mts)检查六入口和单一快捷键。配置实际触发主题切换见 [PTY 记录](ui-migration-pty.md)。 |

## 全屏鼠标、复制与行生命周期（CC-03/04/09/11）

- 在两版 SDK 上，`host-chat.test.mts` 与 `tool-group.test.mts` 的行级检查各 **37/37**。原生工具单击展开时传出的是工具行坐标，而非嵌套 `MouseRegion` 坐标；已处理的子动作和键盘展开不触发滚动定位。思考和工具组分别传出所属行。实际复现过指向第二个展开成员却高亮组标题的问题；修复后只提亮命中的成员，移开时恢复。
- 随后新增真正接线的根会话用例 `the mounted fullscreen root routes raw moves and a one-cell jitter click through the real layout`，Pi **1.6.1、1.7.0 各 1/1**。在实际 `TuiAltScreen`、`ScrollView`、`renderLayoutFrame` 和原生命中分发中，移动一格仍是单击；展开 34 行结果后标题仍在视口，移向空白时旧 hover 清除。输入是程序提供的原始鼠标事件，测试终端禁止写入。
- `fullscreen-pointer.test.mts` 与 `fullscreen-selection.test.mts` 最终合跑，Pi 1.6.1、1.7.0 各 **8/8**。前者验证按下/抖动/释放、拖选、跟随恢复、自然测量后的展开定位及资源归还；后者调用 Pi 实例的原生选区方法，只剔除装饰、保留双宽字符和 emoji。**没有读写操作系统剪贴板。**
- `session-inputs.test.mts` 通过真实临时目录验证延迟创建 `.pi`、原子替换、无关文件和销毁后的 debounce；RTK 消息只关联本会话的命令，重载后保留其他通知处理器。Pi 1.7.0，与新增全屏根用例所在的 `host-chat.test.mts` 合跑 **12/12**。

```sh
node --experimental-strip-types --test tests/transcript/host-chat.test.mts tests/transcript/tool-group.test.mts
node --experimental-strip-types --test tests/transcript/fullscreen-selection.test.mts tests/transcript/session-inputs.test.mts
```

## 工具预览、工作状态和工作区

| 验收项 | 已观察到什么 | 证据 |
| --- | --- | --- |
| CC-01/08/12 | `read` 与 `grep` 遵守会话预览行数；`ls` 的末尾树枝或剩余项提示落在正确位置。复制文件名不带树枝和图标。SDK 的无结果消息不被数成一个匹配；无文本块与合法的空文本块分别显示。显示层不改原始结果。 | `tests/transcript/tool-renderers.test.mts` 在 Pi 1.6.1、1.7.0 各 **13/13**；该文件还覆盖历史 diff、重绘失效和专属卡片委托。 |
| SP-01～04 | 增量 token 与最终 usage 对齐；过期计时器不影响新会话；动态指示器可与既有 HUD 共存，独立状态报告避让官方 Herdr 集成。 | `tests/activity/*.test.mts`、`tests/hud/*.test.mts` 和两个 HUD standalone。状态适配与屏幕绘制各有独立证据；不据此推断实际 Herdr GUI。 |
| WT-01～05 | 面板、历史卡片与对话共用 workspace 信息；实际临时 Git 仓库区分干净、有改动和新增提交。取消切换不改活动工作区，含中文及空格的目录可保留。Workflow 的展示标签与模型返回值各自独立。 | `tests/agents/core/worktree.test.mts`，`tests/agents/presentation/worktree-{view,ui,agent-surfaces}.test.mts`，另见 [Workflow 验证记录](ui-migration-workflow-verification.md)。不自动提交、合并、推送或强制删除。 |

Pi 1.7.0 上将上述 **4 个 Activity 文件、2 个 HUD `.test.mts` 文件、4 个 Worktree 文件**合跑，**123/123 通过，0 跳过**。两个 HUD standalone 不包含在这 123 项内。

## 隔离子工作树：执行与显示分开验证

[check-worktree-isolation.mts](../scripts/check-worktree-isolation.mts) 用临时 Git 仓库、实际 Pi SDK、in-process 后端和确定性模型驱动两个场景：Pi **1.6.1、1.7.0 各 2/2，退出 0**。每版观测到 11 次子模型请求、7 次原生读写、1 次 `StructuredOutput`；不计入默认 849 项，不使用 Core 或 PTY。

- **Agent**：原生 `write/read` 确实在隔离树中执行。结束后保留工作树；按同一个 ID `SendMessage` 恢复到同一分支、cwd 和会话文件，读到之前的文件，再写入第二个文件。主树中均不存在，fixture 初始提交之外没有提交业务改动。
- **Workflow**：隔离 agent 写、读并返回结构化值。journal 和 view-model 含实际 worktree 路径与 retained 状态；执行结果和父会话收到的结果正文均精确为 `{"answer":42,"readBack":"ISOLATED_WORKFLOW_CONTENT"}`，没有拼入展示文字。检查器的路径/状态来自真实 journal 驱动的组件，这一项不是 PTY 画面。主会话 enter/exit 的实际键盘和文件保留另见 [CLI/PTY 记录](ui-migration-pty.md)。

复验：`node --experimental-strip-types scripts/check-worktree-isolation.mts --run`。Windows 使用 **Git for Windows**；先确认 `git rev-parse --show-toplevel` 与原生 Node 指向同一目录。首轮用 MSYS Git 返回 `/tmp/…`，原生 Node 却解释为 `C:\tmp\…`，退出 1；这是迁移前已有的路径不兼容，未改生产工作树策略。脚本对不一致路径提前停止，不把换用原生 Git 的通过算作 MSYS 通过。

## 组合验收：三次运行分别记录

| Pi 1.7.0 的默认 `npm test` | 结果 |
| --- | --- |
| 首次完整运行 | **833/834，1 失败，0 跳过**；约 39 分 14 秒，退出 1。`Core agents stay in the sidebar without drawing agent rows above the editor` 单独也可复现：无 Workflow 的侧栏会话安装了空 widget。`9786521` 改为按需申请模式探针；[专项回归](ui-migration-workflow-verification.md)不替代全量结果。 |
| 第二次运行 | Windows 进程被中断（`0xC000013A`），最后报告约第 375 项，没有最终 TAP 汇总；**不计通过**。 |
| 最终完整运行 | **849/849，0 失败、取消或跳过，退出 0**，TAP 用时 21 分 23 秒。两个 HUD standalone 均先独立通过，不包含在 849 项内。84 个 `.test.mts` 文件参与；运行记录的 240 个输入 SHA-256 在结束后核对一致。 |

两版分别通过全树 `npm run typecheck`。完整 Node 回归只在 **1.7.0** 作为最终门槛；**1.6.1** 有单独的兼容性专项及通过的[真实 CLI/PTY](ui-migration-pty.md)，不是另一份 849 项全量结果。

## 资源清理后的复验

Pi 1.6.1、1.7.0 各通过 **46/46 项定向回归**和严格类型检查。实际解开的 npm 包在两版均通过 print/RPC；六个入口及根目录第三方声明在包中，三个已移除的顶层目录不在包中。测试验证了不再注册内置研究命令，用户仍能保存并运行同名普通工作流。Pi 1.7.0 另通过 5 项 Core/Workflow 执行回归，以及不加载桌面 mod 的私有 Core 键盘检查。此次未重跑完整 `npm test`，不沿用前次完整回归的计数。

## 迁移完成时的发布包检查（未安装）

下列文件与引用计数是移除预置工作流、拆出 Herdr 桌面插件**之前**的记录，不是当前归档的文件计数。现在的包不含这两套资源；仍发布代码的归属与许可证见[根目录声明](../THIRD-PARTY-NOTICES.md)。

在临时目录运行离线 `npm pack`，实际 tar 的文件清单与 `npm pack --dry-run --json` 一致。用 TypeScript 5.9.3 的语法树从六个 manifest 入口遍历，**143 个静态可达文件、427 个相对 import、6 个字面量 `import.meta.url` 资源引用**，无缺失。目录型资源（例如 `skills/workflow-authoring`）按目录内容验证，而非当作 TS 导入。

另有两处非字面量引用，不计入上面的静态数字：内置 `batch` 的资源目录对应包内 `skills/batch/SKILL.md`；Herdr 子进程加载 `launch.cliPath`，来自选定的外部 Pi SDK，不应复制进包。Swift helper 源码随 Bash intent 模块内嵌。两份固定上游观测、第三方声明与 SA 的 MIT LICENSE 均入包。

用户 HTML 草稿、旧 renderer 桥、`src/agents/domain/` 和 `node_modules` 均不在包中。`diff@9.0.0`、`shiki@4.0.2`、`@shikijs/cli@4.0.2` 的 manifest 与 lock 一致。另在临时目录解开真实 tar，**仅链接预先安装的依赖**，从解包后的文件运行 `check-ui-migration.mts --run --headless-only`；Pi 1.6.1、1.7.0 的实际 print/RPC 均退出 0。这不是联网安装、依赖安装器验证或交互 GUI 验收。临时 tar、依赖链接和解包目录均已移除；未修改用户安装。

## 根会话中的 `read` 图片（CC-08）

- 通过 `bindTerminalHost` 挂载真实 Pi 消息行和工具行：历史图片和迟到的结果在折叠时不占图片行；展开后使用 Pi 的图片实例和缓存。分组、移除、清空和重新挂载不会遗留旧的显示策略，聊天容器之外的行不受影响。
- 用 Pi 的 `SettingsSelectorComponent` 选择图片显示和宽度。宿主原有回调仍处理设置和直接子行，适配仅向组内工具行转发。已关闭的菜单或已释放的会话不能再修改组内行。
- 验证中实际复现了两种区别于单行的失败：成员关闭图片后，展开的工具组仍重放文字缓存中的旧图片；`/settings` 只更新聊天容器的直接子行，漏掉组内成员。均有先失败、修复后通过的宿主回归。

| 检查 | Pi 1.6.1 | Pi 1.7.0 |
| --- | --- | --- |
| 图片行、聊天挂载、工具分组、根编辑器（下列四个测试文件） | 47/47 | 47/47 |
| 全项目 `npm run typecheck` | 通过 | 通过 |

复验时先将 `PI_PKG_ROOT` 指向待测版本的 `@earendil-works/pi-coding-agent` 安装目录，再在开发 checkout 运行：

```sh
node --experimental-strip-types --test --test-reporter=tap --test-concurrency=2 \
  tests/transcript/host-chat.test.mts tests/transcript/host-read-images.test.mts \
  tests/transcript/tool-group.test.mts tests/transcript/host-editor.test.mts
npm run typecheck
```

宿主测试使用隔离包副本和注入的图像能力，检查的是 SDK 返回的渲染数据，不向终端发送图片、不调用模型，也不写用户设置。Kitty/iTerm2 真机上的显示、缩放和清除仍待人工验收。以上不是全量测试结果，未修改线上安装。
