# Herdr Agents 树与全屏 panel 切换

## 普通子代理的侧栏导航

- `Agent` 和 `SendMessage` 恢复的普通子代理使用后台 Core 子终端。保存真实 `parent`，不复制父终端的 `herdr.space`、`herdr.tab` 标签，因此不自动新建 panel、分屏或标签页。
- Herdr 的 Agents 侧栏沿 Core `parent` 展示子代理树。展开状态、优先级、分组、置顶和状态显示沿用 Herdr 自带模块。提示栏上方不再显示重复的子代理列表；`/reload` 会清除旧版本遗留的列表。
- 点击侧栏子代理时，优先临时替换**当前聚焦的终端 panel**，即使子代理已有独立 panel 也不会跳走。没有聚焦终端 panel 时才回退到子代理已有的 panel 或最近祖先的 panel。顶层代理仍聚焦自己的 panel。使用公开 `terminal.show`，不执行 `terminal.peek`、`terminal.keep`，不打开悬浮终端窗。子代理点击会阻止事件冒泡，避免触发父行跳转。
- 每次选择都填满终端工作区。多 panel 标签页仅放大目标 panel；单 panel 本身已满尺寸。已经放大的 panel 不会因再次选择而取消放大。这里不是 Windows 窗口全屏，Agents 侧栏仍可用于切换。
- 查看子代理时标题栏显示 **返回原面板**，恢复被替换的原终端（通常是父代理）。点击父代理行也会清除该 panel 的子代理替换。不会 kill 子代理，也不会关闭父 panel。子代理完成或取消后仍遵循原来的退出确认、结果回传和 Core 清理契约。标题栏点击始终只操作它自己的 panel。
- 不是标签页保存机制，不为子代理持久写入 GUI 布局；Pi `/reload` 不重复启动或挂载子代理。

## Agent Teams 的分屏

在 Herdr 交互会话启用 `PI_COCKPIT_AGENT_TEAMS=1` 后，用 `Agent` 的 `name` 创建团队成员。主会话在左，每个 teammate 在右侧同一列占一个等高面板。新增成员追加到底部，成员退出后，其余成员重新均分右列。点击侧栏中的团队成员会聚焦其面板。

Herdr 使用 `terminal.keep` 放置已有 Core 子终端。展示器在 Core 的 `herdr-app` 布局文档中为同列的成员设置相同的纵向权重。权重随窗口尺寸生效；终端按整行显示时，舍入可能产生一行差异。提交权重使用布局文档的当前版本，并核对主会话、成员终端和相邻列。

## 模块和安装

实现位于 `herdr/panel.js`，由 `herdr/mods/cockpit-agents` 与 `herdr/mods/cockpit-pane` 共享。侧栏和标题栏基于已安装 Herdr App **0.1.16** 的第一方模块复制并修改；Apache-2.0 许可、来源和修改说明保存在 `herdr/LICENSE.herdr-app`、`herdr/NOTICE`、`herdr/upstream.json`。原始 `mods/agents`、`mods/pane` 不修改。

```bash
node --experimental-strip-types scripts/install-herdr-panel.mts --run
```

安装器只操作已存在的 Herdr 窗口，默认解析 `%LOCALAPPDATA%/Programs/herdr-app/herdr-app.exe` 和 `$HERDR_APP_HOME` 或 `~/.config/herdr-app`。非标准位置使用 `--app <absolute-executable>`、`--home <absolute-app-home>`。它不安装或升级 Herdr/Core。

操作顺序：备份布局和相关状态；通过官方 `mod.clone` 创建独立模块；部署源文件；运行 `herdr-app check`；通过 `layout.clone` 创建 `cockpit-<current-layout>`；只替换 `agents`、`pane` 模块引用；切换到新布局。遇到同名非本插件模块时拒绝覆盖。

本机已启用 `cockpit-main`。首次成功激活备份：

```text
C:/Users/maojiaxing/.pi/agent/backups/pi-cockpit/herdr-panel-2eeEdO
```

原始布局保留，恢复命令：

```bash
herdr-app do layout.switch --name main
```

Pi Core 启动逻辑的变更需要当前 Pi `/reload` 或新会话；Herdr 模块和布局无需重启即可生效。

## 第一方接口依据

- 本机 `~/.config/herdr-app/AGENTS.md` 的 terminal/sub-agent 模型与公开命令：无 GUI 标签的子代理无 panel；侧栏按 `parent` 展示；`terminal.show` 临时替换现有 panel 的终端。
- [Herdr App v0.1.16 window.rs](https://github.com/herdrdev/herdr-app/blob/v0.1.16/src/window.rs#L3287-L3307)：`terminal.show` 使用已有 panel 或 `swapped` 视图，不新建标签页。
- [model.rs](https://github.com/herdrdev/herdr-app/blob/v0.1.16/src/model.rs#L490-L504)：`pane.zoom` 是切换操作；单 panel 不设置 `zoomed`，因为已经填满标签页。
- [原生预览](https://github.com/herdrdev/herdr-app/blob/v0.1.16/src/window.rs#L3824-L3837) 固定 80% 窗口，因此没有用于最终的全屏工作区方案。
- 更多 endpoint、版本、退出和安全依据见 [先前研究](herdr-gui-panels.md)。该笔记中的“未来调用顺序”是研究时的建议，不是最终产品行为。

## 验证

```bash
npm test
node --experimental-strip-types scripts/check-core-gui.mts --run
node --experimental-strip-types scripts/check-core-lifecycle.mts --run
```

- `tests/agents/herdr/executor.test.mts`：提示栏列表清理及 launch/interrupt/reload/monitor 不再写入列表；默认无 panel、parent 树、uncertain launch、resume、cancel 和确认退出。
- `tests/agents/herdr/panel-navigation.test.mts`：真实子代理行点击处理、不冒泡/不打开悬浮窗、替换当前 panel（含子代理已拥有其他 panel）、反复全屏切换、顶层代理与原 panel 恢复、标题栏明确目标、远端 panel、无效/循环 parent 和 mod-only panel。
- `tests/commands/aliases.test.mts`：包发现与 reload 仅注册一份别名、成功新建会话后不使用旧 ctx、取消反馈和优雅退出。
- `herdr-app check`：已对安装的两份克隆模块通过真实宿主检查。
- 最终 GUI 检查（Herdr App 0.1.16 / Core 0.1.22 / Pi 1.6.0）通过：2 个后台 Pi 子终端、原生 Agents 树、反复切换和恢复、无新增标签页、reload/resume、完成/取消、3 条唯一且确认退出的结果。
- 最终 GUI 证据：`C:/Users/maojiaxing/DevTools/msys/tmp/pi-cockpit-gui-evidence-FYZE1z/passed.json`。连续两次验证均通过；`initialStatuses` 保留原始 `done` 状态，侧栏将后台子代理的该状态映射为 idle。较早仅接受 `idle` 的测试断言已修正，不能把其超时当作通过。
- 展开 Agents 侧栏后的截图与证据：`C:/Users/maojiaxing/DevTools/msys/tmp/pi-cockpit-gui-evidence-rfy8tx`，截图 `fullscreen-panel-and-agents-tree.png` 显示父代理、两个子代理的树线和全工作区 panel。
- 多 panel 标签页也已验证侧栏切换会放大目标且重复切换不取消放大：`C:/Users/maojiaxing/DevTools/msys/tmp/pi-cockpit-gui-evidence-HhSpYp`。测试只新增临时 mod panel，结束后清理，不启动额外终端。
- 当前 panel 改进后的最终 GUI 检查已通过：`C:/Users/maojiaxing/DevTools/msys/tmp/pi-cockpit-gui-evidence-xrj1UI/passed.json`，验证包含当前 panel 替换、侧栏父行恢复、reload/resume 和确认退出。先前同版本截图证据 `C:/Users/maojiaxing/DevTools/msys/tmp/pi-cockpit-gui-evidence-WoTRLI` 也显示子代理占用原 panel、sidebar 保留代理树，且没有悬浮窗；验证结束后恢复原 panel，清理测试子代理。
- 最新 `npm test` 通过 **108/108**，严格 TypeScript 5.9.3 NodeNext（ES2023）检查及 `npm pack --dry-run` 通过。截图只保存在本机，不发布到包中。
- 隔离 Core 生命周期检查在 `C:/Users/maojiaxing/DevTools/msys/tmp/pi-cockpit-test-z2rMsj/Windows space 中文` 保存证据，原始 Core PID 未改变。之前自动面板方案的证据不作为最终默认行为验收。

GUI 检查调用侧栏的 `panel:<terminal>` 命令，该命令和鼠标行点击共享同一个 `openPanel` 处理；`snapshot:<path>` 只用于读取公开 focus/panes 状态到指定新文件，不写终端内容或凭据。`restore` 与标题栏返回按钮共享恢复逻辑。
