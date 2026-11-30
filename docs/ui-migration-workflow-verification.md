# M6 Workflow 验证记录

对照[迁移计划](ui-migration-plan.md)第 8 节和第 10 节 WF-01～WF-09，分别列出模型、组件、SDK 和实际交互终端能证明什么。以下结论仅适用于开发分支；线上安装未切换。

## 证据边界

- **纯函数测试**：验证视图数据、按键状态转换、布局输出和列宽约束。
- **组件/适配器测试**：使用真实 Pi 组件及缓存数据源，宿主 UI、overlay、运行器等由测试桩提供；验证订阅、控制调用、状态恢复和销毁。
- **引擎/SDK 测试**：`workflow-view-model.test.mts` 部分用真实 WorkflowEngine/WorkflowSuite；`workflow-suite.test.mts` 用真实 SDK 和本地脚本化 provider。它们仍不等于交互式真机验收。
- **真实 CLI/PTY**：两版均已通过[整包终端检查](ui-migration-pty.md)。使用实际键盘输入、当前可见帧和 loopback 请求计数；涵盖同进程模式切换、双栏检查器、运行中 `/reload`、第二名 agent 的只读会话往返。它不是物理窗口、鼠标、持续 resize 或系统级资源观测。

先前留存的 M6 隔离运行是 **127/127**；以下专项是独立复验，不合并计数。

## 当前复现环境与命令

在仓库根目录运行。实测 Node **v24.16.0**、Pi **1.6.1** 和 **1.7.0**。将 `PI_PKG_ROOT` 指向已安装的目标 SDK；不会安装包或改动该目录。

```powershell
$nodeDir = Split-Path (Get-Command node.exe).Source
$env:Path = "$env:SystemRoot\System32;$nodeDir;" + $env:Path
$env:PI_PKG_ROOT = Join-Path $HOME '.pi/agent/install/releases/1.6.1/node_modules/@earendil-works/pi-coding-agent'
# 仅在用于模拟父会话的测试子进程中移除继承的子代理标记；不修改当前代理或线上配置。
Remove-Item Env:PI_CONTEXT_METER_CORE_CHILD -ErrorAction SilentlyContinue
node --version
node --experimental-strip-types --test --test-concurrency=1 --test-reporter=tap `
  tests/agents/presentation/workflow-card.test.mts `
  tests/agents/presentation/workflow-card-bindings.test.mts `
  tests/agents/presentation/workflow-dialog.test.mts `
  tests/agents/presentation/workflow-navigation.test.mts `
  tests/agents/presentation/workflow-navigation-regression.test.mts `
  tests/agents/presentation/workflow-view-model.test.mts `
  tests/agents/in-process/workflow-view.test.mts
```

将 `PI_PKG_ROOT` 中的 `1.6.1` 换为 `1.7.0` 可复现另一宿主的同一专项。使用系统原生 `cmd.exe` 解析避免此环境的 MSYS `cmd` 包装器导致 `npx`/typecheck 挂起。不运行长时间 `npm test`。

## 逐项证据

| 要求 | 实际测试及断言 | 边界 |
| --- | --- | --- |
| `x` 停整个 workflow | `workflow-dialog.test.mts` 的 `WF-04/05: x always stops the workflow...` 在 overview/agent 两层断言 `stopWorkflow` 与 run ID；`component dispatch uses stable indices...` 和 `in-process/workflow-view.test.mts` 的 migrated keys 测试验证组件发出 `stop run-1` | 控制适配器/引擎实际行为另由 `workflow-view-model.test.mts` 的 action adapters 覆盖；非真机输入 |
| `s` 跳过所选 agent | 同一纯按键测试断言 agent index `7`、`29`，overview 无 `s` 动作；component dispatch 验证 `skip run-1 7`；`workflow-view-model.test.mts` 的 action adapters / pause accounting 断言 skip 返回脚本 `null` | 不把筛选后行号传给引擎；不声称真机已跳过 |
| `r` 只重试 running agent | 同一纯按键测试断言 running 可重试、queued 不可、attempts=6 不可；`workflow-view-model.test.mts` 的 manual retry 断言最多五次重启和 completed 不可重试 | UI gating 与引擎上限分别测试 |
| `S` Save，运行列表的 `s/S` Save | `workflow-dialog.test.mts` 的 x/s/r/S 测试与 run list preserves selection 测试；`workflow-navigation.test.mts` 的 Save chooses Project/User 验证项目/用户选择和取消 | mock UI 选择器；真实写入由 view-model 的 finished-record Save 测试覆盖 |
| `c` 只对可读 transcript 提供动作 | historical runs... 测试断言无可读源时无 hint/动作；historical component... 验证缺失提示；conversation 测试验证 source 缺失或 status=missing 时不隐藏 inspector；新增 `workflow-navigation-regression.test.mts` 由真实 `WorkflowDialog.handleInput("c")` 经 navigation callback 打开默认 viewer，读取真实 JSONL，覆盖成功和 mount error | 默认 viewer 组件与真实文件，宿主 `ui.custom`/overlay 为桩；不是实际终端 |
| conversation 正常返回/异常恢复 | `workflow-dialog.test.mts` 的 `c opens the full conversation...` 验证 `hidden → viewer → state restored → shown`，保持 phase ID、agent index、focus、expanded、detailScroll=55、agentScroll=3；抛错后也恢复 | 注入 `launch`/overlay 回调；未测试真机 overlay 焦点及视觉 |
| 完整内容及 tool call/result | 同一 conversation 测试断言 20,000 字符完整消息、prompt 和 tool result，忽略半行；`dialog Activity pairs...` 验证摘要 call/result 展示及 Workspace 与结构化 Outcome 分离 | 完整会话由只读 viewer/session loader 显示；未证明超大文件加载性能 |
| 八种过滤 | `workflow-dialog.test.mts` 的 eight truthful filters... 逐一验证 `all/running/queued/done/failed/blocked/skipped/interrupted` 的 agent indices；`workflow-view-model.test.mts` 的 phase trees.../missing skip reasons... 防止伪造 skipped/blocked | 过滤语义由业务事实决定；过滤后可见 selection 回退，不保证保留被过滤掉的 agent 身份 |
| 120/80/40 列 | `workflow-dialog.test.mts` 的 narrow fallback... 遍历 **1～120**，包含 120/80/40；断言 `<64` 单栏、其余双栏、每行 visibleWidth 不越界，布局不改变 state；`fixed-height panes...` 验证窗口化 | 覆盖纯布局 resize；新增 navigation regression 在 **120/80/40** 分别由 `c` 打开默认 viewer 并恢复同一 state；不是实际终端 resize |
| 焦点、展开、滚动和关闭 | focus, scrolling... 测试 ↑↓、←→、Enter/e、PageUp/PageDown、Home/End、Esc 逐级返回；Ctrl+C 只有 close 动作，不调用 stop | 解析键序列/函数行为；非真实终端键盘 |
| 历史 journal 只读、实际值未知不伪造 | view-model 的 old version-1 journals... 验证文件字节不变、缺字段不填充、统计不重算；historical engine-less journals... 控制 unavailable；dialog historical runs... 不提示 pause/stop/retry | 人工构造的 version-1 fixture；未采样用户真实旧 journal |
| 多订阅及异常隔离 | view-model 的 WorkflowSuite supports concurrent subscribers... 验证两个订阅、重复函数独立退订、同步/异步异常隔离；完成结果仍送达 | 真实 suite/engine，运行器是可控 fixture；未做实际多窗口并发压力 |
| reload 后运行继续 | view-model 的 reload replaces subscribers... 保留 live run，原订阅失效，新订阅和新 launcher 生效；tools/workflow-suite 的 keeps live agent / later stages / disabling during reload 用 SDK 回归 | 本轮 66 项集合在两个宿主均通过，包含真实 WorkflowSuite/Engine 的 reload 测试；完整 SDK suite 合跑触及超时，不能宣称该文件全部通过；不等于真机 `/reload` 全 UI 组合 |
| timer、退订与迟到异步结果 | dialog 的 no suite/transcript/Git I/O... 重复 render 不增加读/inspect/list 次数；dispose 双调用后清空订阅，推进 mock clock 10 秒无额外读/绘制；historical component... 无 interval，dispose 后忽略迟到结果；conversation viewer 测试 dispose 后不再 refresh | mock timers 与计数器；未观测真实进程 timer handle/heap |
| fullscreen/regular 卡片刷新 | card redraw tests 验证约 1 秒合并、延迟回调重新检查模式、新 callback 替代旧 callback、完成 flush 一次、dispose 清 timer；card-bindings 的 regular mode... 验证无关 render 不重写旧内容，完成后一次更新 | mode/clock 由测试控制；未实测终端 scrollback |
| 多入口共用卡片、后台返回与 team board | navigation 的 command launches... 验证 append custom entry、不发额外模型消息；card-bindings 的 session entries... 使用同一 layout；`worktree-ui.test.mts` 的 `/tasks still opens the team board...` 验证背景→workflow→原选择和独立 team board | command/presenter/overlay 适配器桩；未在一条真实 session 同时打开三种 UI |

## 本轮结果

| 集合 | Pi 1.6.1 | Pi 1.7.0 | 结果边界 |
| --- | --- | --- | --- |
| 上述 7 个文件的 Workflow 专项 | **66/66**，0 failed、0 skipped，83.51 秒 | **66/66**，0 failed、0 skipped，83.00 秒 | 含新增 4 项 navigation 链路、真实 suite/engine、1 项 SDK model/effort 配置测试；父会话测试子进程中移除 child launch 标记 |
| 新增 navigation regression | 上述集合中的 **4/4** | 上述集合中的 **4/4**；首次单文件也 4/4 | 120/80/40 列默认 viewer 正常返回，以及 80 列 viewer mount error；宿主为桩 |
| `npm run typecheck` | **exit 0**，无诊断 | **exit 0**，无诊断 | 固定对应 `PI_PKG_ROOT`、原生 PowerShell 与缓存 TypeScript |
| 既有 `commands/workflow-commands.test.mts` 单文件 | 未再单独完成 | **9/9**，0 failed，106.55 秒 | 保留原测试，无跳过或弱化 |
| 既有 commands + 完整 `tools/workflow-suite.test.mts` 合跑 | **270 秒超时，无完整结果** | **270 秒超时，无完整结果** | 捕获输出的外层进程在超时前未写回完整 TAP；不统计通过率、不将超时归因为 Workflow 产品逻辑 |

### 仅有侧栏时不安装 Workflow 小部件

第一轮完整 `npm test` 和随后单独运行的 `Core agents stay in the sidebar without drawing agent rows above the editor` 均复现同一故障：即使没有 Workflow，模式探针仍在 `session_start` 安装空 widget。现在只有根 TUI 出现活动 Workflow 才安装一次；最后一个 Workflow 完成后先刷新最终状态再释放。只读历史、仅有 Herdr 侧栏的会话和无界面模式不需要该资源。

修复后，Pi 1.7.0 上原 Herdr 用例 **1/1**，Workflow 卡片及绑定回归 **20/20**。再增加独立的非 Windows 专属生命周期回归后，`workflow-card-bindings.test.mts`、`workflow-navigation-regression.test.mts` 和 `workflow-registration.test.mts` 在两版上各 **11/11**。这是单独的复验，不改写首次完整测试的失败记录。

### 完整包中运行的 Workflow 与两次 reload（M7）

[package-workflow-reload.test.mts](../tests/terminal-ui/package-workflow-reload.test.mts) 使用实际 SDK 的 `session.reload()`、`InteractiveMode.getRegisteredToolDefinition()` 和原生工具行，以本地脚本化模型控制第一名 agent 的完成时机。Pi **1.6.1 与 1.7.0 各 1/1 通过**。观测顺序如下：

1. 六个包入口实际加载；第一名 agent 已开始但尚未结束。重载后 agent ID、开始时间、attempt 不变，也没有第二次启动请求。
2. 原生查找返回新的 Workflow renderer；新卡片显示实时状态，旧行不再刷新。暂停、恢复仍作用于同一条运行记录。
3. 第二名 agent 正常结束，卡片变为 `2/2 agents · done`。完成后再次重载，两名 agent 总计仍是两次模型执行请求，父会话最终结果仍只有一份。

复验：设置 `PI_PKG_ROOT` 后运行 `node --experimental-strip-types --test tests/terminal-ui/package-workflow-reload.test.mts`。这是实际的 SDK 生命周期与卡片组件测试；重绘请求由测试宿主接收，并非终端画面或系统资源的真机验收。最终再与 `package-integration.test.mts` 合跑，Pi **1.6.1 和 1.7.0 各 5/5，0 跳过**，包含两种装载顺序及 print 工具权限检查。

另有[真实隔离工作树的 SDK 检查](../scripts/check-worktree-isolation.mts)：Workflow 子 agent 真正写、读文件并完成结构化返回；工作树元数据进入 journal 与检查器，未进入模型结果。它使用 in-process 后端，不是 Herdr GUI。

### 同一条路径的真实键盘与可见帧

两版均在 [check-ui-migration.mts](../scripts/check-ui-migration.mts) 的完整包中真正键入 `/reload`：两名子 agent 在运行，检查器打开并关闭后仍有 `0/2 agents`；Pi 报告重载后放行，两次子请求完成、父会话收到一次结束交付。`/workflows` 显示双栏，选择第二名，`c` 进入含该 agent 提示与回复的完整会话，`Esc` 恢复 `Agents 2/2`，再逐级退出。计数核验与屏幕条件见 [PTY 记录](ui-migration-pty.md)。SDK 测试另行验证旧行停止刷新、稳定 ID、pause/resume 和完成后的第二次 reload。

### 私有 Herdr Core 的 Workflow 键盘检查

[check-native-session.mts](../scripts/check-native-session.mts) 的 `--run --only=herdr-workflow-keyboard` 在 Pi 1.6.1 与 1.7.0 **分别退出 0**。父会话报告 Herdr 后端，Workflow 子 agent 使用 in-process。实际完成的 journal 和子转录可读；当前帧里阶段与 agent 处于不同列。键入 `f` 遍历八个过滤器，同时检查列表数量、匹配行和空列表。展开详情并按 `End`，用 `c` 打开完整转录；`Esc` 后原详情仍展开、焦点在详情、滚动后的结果可见。最后回到相同 session ID、PID 与 cwd。数值型滚动偏移、非常窄的窗口和异常回退仍由前述组件测试覆盖；这里不采集桌面像素。

### 可复现的环境对照

首次同一 66 项集合在两个宿主均为 65 passed / 1 failed（修正新增测试自身的等待竞争之后）。唯一失败是 `workflow-view-model.test.mts` 的 `real SDK progress reports effective child model and clamped effort without rewriting the requested value`，在第 199 行断言收到 `launched.isError === true`，而期望 `false`。

这次测试的启动进程继承了 `PI_CONTEXT_METER_CORE_CHILD`。`src/agents/suite.ts` 的 `registerAgents()` 在该标记存在时直接返回；这是防止子会话再次注册委派能力的既有边界。**只在测试子进程移除这一环境变量**，不改生产/测试代码后，该最小 SDK 用例在 1.6.1 和 1.7.0 各 **1/1 通过**，随后上表 66 项各全部通过。由此可以确认本轮这一个失败受继承的子代理环境影响；没有证据把其他运行者的全量加载失败也归到同一原因。

最小对照命令（在上述 `PI_PKG_ROOT` 环境中）：

```powershell
# 在继承 child flag 的代理环境中不移除它，可复现该 SDK fixture 的注册缺失。
node --experimental-strip-types --test --test-concurrency=1 --test-reporter=tap `
  '--test-name-pattern=real SDK progress reports effective child model' `
  tests/agents/presentation/workflow-view-model.test.mts

# 仅对模拟父会话的测试进程移除标记后，两个宿主各通过 1/1。
Remove-Item Env:PI_CONTEXT_METER_CORE_CHILD -ErrorAction SilentlyContinue
# 重跑上面的同一条 node 命令。
```

新增链路测试最初使用固定 5ms 等待 transcript refresh，双宿主并行验证时各发生一次 readiness race；改为等待检查器实际出现 `c conversation` capability 后，才发送 `c`。该修正只改变新增测试的同步方式，不弱化行为断言；之后两个版本四项均通过。

### 本轮日志

日志保存在执行验证时的临时目录（`%TEMP%`），不是发布产物；在其他机器上可用上面的命令重新生成：

- `pi-cockpit-m6-workflow-evidence-clean-1.6.1.tap`、`pi-cockpit-m6-workflow-evidence-clean-1.7.0.tap`：最终 66/66。
- `pi-cockpit-m6-workflow-evidence-final-1.6.1.tap`、`pi-cockpit-m6-workflow-evidence-final-1.7.0.tap`：保留 child launch 标记时各 65/66。
- `pi-cockpit-m6-sdk-config-clean-1.6.1.tap`、`pi-cockpit-m6-sdk-config-clean-1.7.0.tap`：同一 SDK 最小用例清理标记后各 1/1。
- `pi-cockpit-m6-workflow-commands-only-1.7.0.tap`：既有命令测试 9/9。

Typecheck 使用同一父会话测试环境运行：

```powershell
$env:npm_config_offline = "true"
& (Join-Path $nodeDir 'npm.cmd') run typecheck
# 两个 PI_PKG_ROOT 版本均打印 Typecheck exit: 0。
```

## 源码与测试索引

验收编号以 [迁移计划第 8、10 节](ui-migration-plan.md) 为准；设计语义和上游差异见 [设计第 8 节](ui-migration-design.md) 与 [源码核验第 5 节](ui-migration-evidence.md)。部分既有测试标题中的 `WF-xx` 标签与最终验收矩阵不同，本记录按行为映射，不凭标签推定通过。

- 纯状态/按键：[dialog-state.ts](../src/agents/presentation/workflow/dialog-state.ts)、[dialog-keys.ts](../src/agents/presentation/workflow/dialog-keys.ts)；布局：[dialog-layout.ts](../src/agents/presentation/workflow/dialog-layout.ts)。
- 组件/导航/会话：[dialog.ts](../src/agents/presentation/workflow/dialog.ts)、[navigation.ts](../src/agents/presentation/workflow/navigation.ts)、[conversation.ts](../src/agents/presentation/workflow/conversation.ts)。
- 主专项：[workflow-card](../tests/agents/presentation/workflow-card.test.mts)、[card-bindings](../tests/agents/presentation/workflow-card-bindings.test.mts)、[dialog](../tests/agents/presentation/workflow-dialog.test.mts)、[navigation](../tests/agents/presentation/workflow-navigation.test.mts)、[新增 navigation regression](../tests/agents/presentation/workflow-navigation-regression.test.mts)、[view-model](../tests/agents/presentation/workflow-view-model.test.mts)、[迁移后的 in-process view](../tests/agents/in-process/workflow-view.test.mts)。
- 外部回归：[既有命令](../tests/agents/commands/workflow-commands.test.mts)、[既有 SDK suite](../tests/agents/tools/workflow-suite.test.mts)、[后台列表与 team board](../tests/agents/presentation/worktree-ui.test.mts)。

## 仍需真机核验

1. 图形终端实际连续 resize（120/80/40 列）、长列表焦点和详情滚动；覆盖固定宽度的组件测试不是频繁拖动窗口测试。
2. 两版 PTY 已验证 `c` / `Esc` 回到同一名 agent，并保留滚动后的可见结果与详情焦点。查看器挂载失败、精确滚动偏移和 Ctrl+C 仅关闭检查器仍是组件/SDK 证据，未在物理窗口逐项复验。
3. 屏外行、终端原生 scrollback 及卡片/后台列表/检查器三个入口同时可见时的图形表现。
4. 真正键入 `/reload` 的运行延续与单次交付已通过；会话切换或退出后的系统级 timer/句柄计数及极大转录的系统资源上限仍未测量。
