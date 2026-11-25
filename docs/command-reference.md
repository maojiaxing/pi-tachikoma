# 命令文案参照

本次参照本机 Claude Code **2.1.302** 的嵌入式 JavaScript bundle，读取注册、描述和返回字符串，没有启动模型会话。这是源码文案核对，不是账户运行后的终端截图。Pi 的会话切换、工具权限和主机输出规则保持其自身语义。

证据文件为本机 WinGet 安装目录中的 `Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe/claude.exe`，大小 290,211,488 字节；`// Version: 2.1.302` 在十进制字节偏移 239346983 附近。下表偏移用于复核同一版本；升级后的二进制不能沿用这些偏移。

| Pi 命令 | Claude Code 参照及关键文案 | Pi 的处理 | bundle 偏移 |
| --- | --- | --- | --- |
| `/agents` | 同名；`The /agents wizard has been removed.`，随后提示创建/更新定义或编辑定义目录 | 列出 `Agent types (N):`、来源及描述，提供 Pi 定义目录；没有声称实现旧 wizard | 250677132–250678000 |
| `/subtask` | 同名；`Send a subagent off with your full context; its result comes back here`；`Usage: /subtask <task>`；`forked NAME (ID)` | 描述和反馈骨架相同，显示完整 8 位 Pi ID | 250677132、262240968 |
| `/tasks` | 同名；`View and manage everything running in the background`；`No tasks currently running` | 后台列表沿用文案；启用 shared tasks 时描述明确改为共享任务板，并指向 `/list-agents` 查看后台代理 | 250212620、271076465 |
| `/list-agents` | 同名；`List subagents, teammates, and other Claude sessions you can message`；按类别显示计数 | 合并为 `Agents (N):`；空态 `No subagents or teammates.`，不承诺发现其他独立 Pi 会话 | 264038880、277712369、277717886 |
| `/peers` | `/list-agents` 的真实别名，`aliases:["peers"]` | 两个名字共用 handler，描述明确标为 alias | 264038880 |
| `/agent-backend` | 无同名，参照 `/effort` 的 `Current …` 查询格式 | `Current agent backend: …`，列出后端可用性和 Agent 工具状态 | 261938437 |
| `/batch` | 同名可调用技能；`Provide an instruction describing the batch change you want to make.`，随后三个迁移示例 | 采用缺参文本和示例；不承诺每个 agent 都创建 PR；Agent 工具不可用时明确说明 | 258144216–258145073 |
| `/effort` | 同名；`Current effort level: …`、`Set effort level to …`、`Invalid argument: … . Valid options are: …`；Ultracode 的 on/off 文案 | 使用 Pi 的 thinking levels；不支持 CC 的 `auto`。非法或多余参数不改变设置，workflow 不可用时拒绝启用 Ultracode | 261935290、261937893–261940184 |
| `/workflow-authoring` | 同名内置可调用技能；`Load the reference for writing Workflow tool scripts` | 加载 Pi 参考文件；加载技能不增加工具、模型或项目信任权限 | 246971628、272408217–272408467 |
| `/deep-research` | 同名动态 workflow 命令；`Deep research harness — fan-out web searches, fetch sources, adversarially verify claims, synthesize a cited report.` | 采用描述，增加问题与 web 工具预检；Pi 通知为 `Started deep-research in the background (/workflows to view)`，不是 CC 逐字启动反馈 | 273779092、263992661–263993841、274429900 |
| `/workflows` | 真实同名注册；`Browse running and completed workflows`；`x stop workflow`、`p pause`、`p resume` | 支持浏览及运行控制，非 TUI 使用文本通知；`No workflow runs.` 与保存反馈是 Pi 自身文案 | 264028781、270258568–270258658、270226009 |
| `/enter-worktree` | 无静态同名 slash，参照 `EnterWorktree` 工具的路径/分支反馈 | 创建 worktree 并原生切换 session；切换后的当前 context 显示 `Entered worktree at PATH on branch BRANCH.` | 256977000、256985085、256985243 |
| `/exit-worktree` | 无静态同名 slash，参照 `ExitWorktree`：`Exited worktree. Your work is preserved at PATH …`、`Exited and removed worktree at PATH.` | 当前 context 明确通知删除或保留路径。修改或新提交始终保留，不提供 `discard_changes` | 256992967、256994083、256995098 |
| `/clear` | 同名，别名 `reset/new`；`Start a new session with empty context; previous session stays on disk (resumable with /resume)` | `/new` 的别名，通过 `newSession()` 切换；成功后不调用旧 context 通知 | 250170779 |
| `/exit` | 同名，别名 `quit`；`Goodbye!`、`See ya!`、`Bye!`、`Catch you later!` | 随机采用四句 farewell，通知失败仍通过公开 `shutdown()` 正常关闭 | 250685836、282305362 |

`/workflow-authoring` 是技能，`/deep-research` 来自 workflow metadata 到 prompt command 的动态映射；只搜索 `name:"…"` 会漏报。后者的注册链证据还包括内置 workflow 合并（262053985）、动态命令映射（263992661）和命令加载器（250709891）。

## 主机与 UI 边界

- TUI 通知显示在交互界面；RPC 的 `ui.notify()` 变成 `extension_ui_request` / `method:"notify"`。
- print 模式的默认 `ui.notify()` 是空操作，列表与状态命令不会因此写入 stdout。
- `pi-claude-code-ui@1.0.114` 存在时由它绘制 Agent 行，Workflow 保留本包卡片。结果字段适配及加载顺序/reload 有合约测试；私有 symbol 和 prototype 的依赖仍属于升级风险，不能把该版本兼容性外推到所有版本。
