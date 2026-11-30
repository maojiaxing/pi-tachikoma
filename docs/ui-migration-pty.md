# 开发包的真实 CLI / PTY 验收

**结果：Pi 1.6.1、1.7.0 均通过，两个进程退出码均为 0。** 以下记录来自 [check-ui-migration.mts](../scripts/check-ui-migration.mts)，不是快照测试，也不是线上切换。可与[终端组件验证](ui-migration-terminal-verification.md)和 [Workflow 验证](ui-migration-workflow-verification.md)对照。

## 如何复验

在开发 checkout 安装锁定依赖，使用支持 `--experimental-strip-types` 的 Node。设置 `PI_PKG_ROOT` 指向要验证的 `@earendil-works/pi-coding-agent` SDK 目录；不设置时使用自动发现的版本。本次使用 Windows、Node 24.16.0 和本机已有的 `hc`。不用获取上游 checkout，也不需要模型账户。

```sh
# 完整检查；--screens 可选，输出每个断言命中时的可见帧
node --experimental-strip-types scripts/check-ui-migration.mts --run --screens

# 只运行实际 print 和 RPC；不启动 Core，不计为交互通过
node --experimental-strip-types scripts/check-ui-migration.mts --run --headless-only
```

无 `--run` 只显示用法。完整模式缺少 Windows/`hc` 会失败，不会静默改算通过。每次使用六入口的独立开发包副本、临时 `PI_CODING_AGENT_DIR`、工作区和主目录；模型只访问随机端口上的 `127.0.0.1`。私有 Core 有独立的 socket 和状态目录，清理时核对 PID 和终端归属。用户 Core 只读查询；不会向其终端发送输入。Pi 子进程屏蔽 Herdr 终端标记以检查普通 footer；这不是在 Herdr 桌面中目测 footer。

## 两版均观察到的行为

| 路径 | 成功必须满足的条件 |
| --- | --- |
| Print / RPC | Print 的 stdout 只有预期回复；RPC 的每一行都是合法 JSON，指定 prompt 恰有一条成功响应，收到 `agent_settled` 后关闭 stdin。两者退出 0，stdout 不含 ESC，也没有安装终端主题恢复标记。 |
| 主题 | 从临时设置的 `dark` 启动。在原生 `/settings` 中读到 `Theme … system`；原子替换临时设置、关闭 `terminalTheme` 后，不 reload 就在相同选择器读到 `dark`，恢复标记消失。未以此推断物理终端颜色。 |
| Regular 中的活动、meter 与 footer | 真正的 Bash 子进程写入启动标记并等待放行。只读当前帧 `hc read --lines 0`：**同一条编辑器边框**左边有 `Running node ui-work.cjs …`，右边有形如 `1.2k (1.9%) ──` 的 meter；含工作区和模型的 footer 在它下方。单独出现工具标签不足以通过。 |
| 同进程切换与执行 | 用原生 `/settings → TUI mode → Enter` 将 regular 切为 fullscreen；设置持久化，先前回复仍可见。切换前后各运行一次真正的 Bash：stdout 标记既出现在当前屏幕，也出现在下一次模型请求的 `tool` 消息。没有把两次冷启动算成切换。 |
| 分组 | 两次原生 `read` 读取不同的临时文件。屏幕显示 `Read 2 files`，模型收到两个各含正确文件内容的结果，未因分组而合并或丢失。 |
| 运行中的 Workflow | 在两名子 agent 等待各自回复时读到 `0/2 agents`，打开并关闭 `/workflows`，实际键入 `/reload` 并观察 Pi 的重载确认。放行后为 `2/2 agents`，两名 agent 各只请求一次，结束通知只触发一次父会话模型回合。 |
| 双栏检查器与完整对话 | 当前帧同一行可见 `Phases 1/1` 与 `Agents 1/2`。进入细节，选择第二名，用 `c` 看到其只读会话标题、提示和回复。`Esc` 返回仍是 `Agents 2/2`，再逐级返回阶段与原会话。 |

完整脚本断言 **14 个** loopback 模型请求，按场景分别核对次数。它比较的是实际可见文本、模型输入和退出状态，而非像素或颜色；不与默认 `npm test` 累计计数。

## 独立的 Agent 与主会话 worktree 验收

- [check-agent-display.mts](../scripts/check-agent-display.mts) 只加载 Agent 入口。旧检查在 1.7.0 的真实屏幕上等不到旧 Workflow 文案而失败；实际卡片已显示 `0/2 agents`、阶段和两个运行中的 agent。按当前 UI 断言后，两版均退出 0：前台 agent 真正读取文件，后台 agent 收到一次请求并显示独立的行与完成通知，codemode 不能借脚本启动 Agent，双栏检查器可进入完整对话并返回。
- [check-native-session.mts](../scripts/check-native-session.mts) 的 `--only=worktree-native-switching` 在 1.6.1、1.7.0 均退出 0。真正键入进入/退出命令，PID 不变、session ID 与 cwd 切换；干净工作树可删除。随后让模型用**原生 `write`** 写相对路径：第一个文件只在脏工作树，退出并请求 `remove` 后仍保留；第二个文件只在恢复后的父工作区。两次写入的原生结果都回到模型，每次各一轮调用、一轮结果。每版记录五次会话启动、三份终端文本快照及两个 cwd 的文件断言；这里的快照允许 scrollback，整包冒烟则只读当前帧。首轮 1.7.0 等待旧文案 `Entered worktree at` 曾超时，未将其记为通过。
- 同一脚本的 `--only=herdr-workflow-keyboard` 使用**私有 Herdr Core 的父终端**，Workflow 子 agent 仍为 in-process。两版均退出 0：核对完成 journal 和子 agent 转录；用当前可见帧检查双栏及全部八个过滤器；在详情中展开、滚到结果后用 `c` 进入只读转录，`Esc` 后仍能看到原详情的滚动结果与焦点提示，最后回到同一父会话。未运行 Herdr 桌面 GUI，也未用这两个定向场景代替单独的父进程重启验收。

## 未据此验收

- `hc keys` 驱动命名键，不是物理鼠标。全屏拖选、单格抖动、展开后的滚动定位和复制去装饰另有[实际 SDK 宿主测试](ui-migration-terminal-verification.md)；未读取或写入系统剪贴板。
- Kitty/iTerm2 图片协议、原生终端窗口的字体/调色及连续 resize、macOS FoundationModels 本地 intent、Herdr 桌面 GUI 仍需对应环境。这里的 Core PTY 不替代它们。
- 本次运行使用临时会话；没有验证用户安装、修改用户设置、操作现有工作树或执行[切换清单](ui-migration-cutover.md)。
