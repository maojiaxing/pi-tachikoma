# Windows Herdr App：把已有 Core terminal 显示为 GUI pane

这是桌面插件迁出前的接口研究记录，不是 `pi-tachikoma` 的安装或使用指南。现行包仅保留 [Herdr Core 执行及可选面板打开请求](agent-backends.md)，不实现桌面布局。

## 结论

**存在第一方、Windows 可用的支持接口：`herdr-app do terminal.keep --terminal <address> --place tab|right|down`。** 它把同一 Core 中正在运行、尚无 model pane 的 terminal 加入 GUI，而不是重新启动程序。不要使用旧 Herdr TUI／Maestro 的 Unix-only API，也不要把 `hc attach` 当作 GUI 开面板接口。[A1][A2][A3]

但有四个必须保留的限制：

1. **本机给定安装路径实际报告 App `0.1.16`，不是 `0.1.17`。** 官方 `v0.1.17` 源码已单独核验；两版的 `src/control.rs`、`src/hc.rs` 完全相同，`keep_terminal`／`park_terminal`／异步挂载／`world`／`terminal_ended` 函数相同。不能声称本机已运行 0.1.17，也不能把更新说明缓存里的 0.1.17 当成已安装版本。[L1][A4]
2. `terminal.keep` **没有 `pane`、`space`、`tab`、`window` 参数**。它依据所选窗口的当前 active space 和 focused model pane 放置；要放在父面板旁边，需要先显式 `pane.focus --pane <parent-pane-id>`，再 `terminal.keep`。两次调用不是原子操作，存在用户切换焦点的竞争。[A1][A2][A5]
3. terminal 已有 pane 时，`terminal.keep` 只聚焦那个 pane，**不复制一个新 pane**。本结论针对“现有无 pane 终端”，不是任意已有面板的复制。[A2]
4. Core 插件使用 `--no-parent`，所以不能在 child 中用 Core `parent` 自动恢复 GUI 父面板。**应在父插件进程中保留原 `HC_TERMINAL_ID` 和 Core endpoint，并单独发现／验证 App home。** 本研究 child 的真实只读结果确实是 `parent: null`、没有对应 GUI pane。[L2][L3]

本次没有执行任何 `do`、GUI focus、split、keep、park、close、attach、terminal run、kill、rm、更新或配置编辑；仅写本笔记。挂载路径是“公开文档 + pinned 源码”证实，**尚未做会改变 GUI 的端到端挂载试验**。

## 1. 官方产品与资料边界

官方首页 `https://herdr.dev` 的实际链接同时指向：

- App：<https://github.com/herdrdev/herdr-app>
- Core：<https://github.com/herdrdev/herdr-core>
- 另一个 Herdr TUI 仓库：<https://github.com/herdrdev/herdr>

本题使用 **App 与 Core** 两个仓库，不能将 `herdr.dev/tui/docs/...` 中的 `herdr ...` CLI／插件接口套到 `herdr-app.exe`。

App README 明确：App 管理窗口、spaces、tabs、panes，Core 运行终端，关闭 App 不结束 Core terminal；CLI 分工是 `herdr-app` 控制 App，`hc` 控制 Core。[A6]

本次源码固定在以下标签，避免默认分支漂移：

| 产品 | 固定版本／提交 | 用途 |
|---|---|---|
| App | `v0.1.17`，`a751b75b0418bf13950f7627d122bb934ac2c46c` | 任务目标版本 |
| App | `v0.1.16`，`034f8b85f7e6bb71f8ff55cb4a80c548b2578c0f` | 本机版本对照 |
| Core | `v0.1.22` | 本机 CLI 与现有 server 的实际版本 |

标签由 GitHub 第一方 API `GET /repos/herdrdev/herdr-app/tags?per_page=10` 核对；文件通过 `https://raw.githubusercontent.com/herdrdev/herdr-app/v0.1.17/...` 等固定标签地址只读取得。

本机安装生成的 `C:/Users/maojiaxing/.config/herdr-app/AGENTS.md`（40–47、1144–1155 行）说明：生成指南和 `.d.ts` 随 App 启动重写、对应该版本；`herdr-app --skill` 是控制窗口的指南，`hc --skill` 是运行和协调程序的指南。生成文件不能编辑。[L4]

## 2. 本机只读核验

### 2.1 安装、配置与版本

| 检查项 | 结果 |
|---|---|
| App executable | `C:/Users/maojiaxing/AppData/Local/Programs/herdr-app/herdr-app.exe` |
| App `--version` | `herdr-app 0.1.16` |
| Windows FileVersion／ProductVersion | 均为 `0.1.16` |
| 运行中 App executable path | 与上述路径一致；只查询路径，不读取 command line |
| Core executable | `C:/Users/maojiaxing/AppData/Local/Programs/herdr-core/hc.exe` |
| Core `--version` | `hc 0.1.22` |
| App home | `C:/Users/maojiaxing/.config/herdr-app` |
| App control endpoint | `<App home>/herdr-app.sock`，本机文件存在 |
| 环境 | `HC_TERMINAL_ID`、`HC_TERMINAL_SOCKET`、`HC_SCOPE` 存在；`HERDR_APP_HOME` 未设置；`XDG_CONFIG_HOME` 指向本机 `.config` |

注意：这里能确定的是**磁盘 executable 版本和运行进程路径**。`herdr-app status` 不提供 App version；没有额外假设运行进程内存版本与更新状态完全一致。`update-notes-cache.md` 出现 0.1.17 仅说明更新说明被缓存。[L1]

### 2.2 已调用的真实只读接口

通过 `subprocess.run([...], capture_output=True)` 或 PowerShell 将响应留在进程内，随后只打印允许字段／结构，不直接转储原始输出：

- `herdr-app.exe --version`、`--help`、`--skill`、`commands`。
- `herdr-app.exe status`：成功；字段包括 `space`、`tab`、`focused_pane`、`layout`、`agent`、`floats`、`overlays`、`errors` 等。只输出必要 IDs／形状；不输出错误正文、用户显示名称等。
- `herdr-app.exe ls`：成功；结构为 `spaces[] > tabs[] > terminals[]`，terminal entry 包含 `terminal`、`pane`、`sub_agents`。不是旧式 workspace/window/panel 命名。[A7][L2]
- `hc.exe get <本研究 HC_TERMINAL_ID> --json`：成功；仅筛选 terminal address、parent、keep、state 等必要字段。结果是 live、`keep: false`、`parent: null`，GUI `ls` 无直接 pane match。
- 向**已经存在**的 `HC_TERMINAL_SOCKET` Windows named pipe 发送只读 `hello`，未调用会自动启动 Core 的 `hc connect`：

  ```json
  {"jsonrpc":"2.0","id":1,"method":"hello","params":{"generation":1,"framed":false}}
  ```

  过滤结果：`version = 0.1.22`、`generation = 1`、`framed = false`、无 error，所需方法全部存在。[C1][L5]
- 在同一已存在 pipe 上发送只读：

  ```json
  {"jsonrpc":"2.0","id":2,"method":"doc.get","params":{"name":"herdr-app"}}
  ```

  仅在内存提取 document 中的 space IDs 与 GUI `ls` 对照，未打印布局／名称／folder。`result` 字段为 `value, version`，document 字段为 `spaces`；**核验时 GUI 的 3 个 space IDs 全部位于该 endpoint 的文档中**。这是本机 App 与 child Core endpoint 一致的实证，不仅是两个地址都形似 `tN`。[A8][L5]

GUI spaces 数量在研究期间随用户操作变化，不应将快照 IDs、数量或当前焦点持久作为父绑定。

### 2.3 只读范围与敏感信息

只检查安装目录清单、生成官方指南／类型、配置 JSON 顶层键、版本元数据、必要终端／pane IDs、endpoint 路径、ACL 类别，以及第一方源码。没有输出 credential、session input、messages、screen/history、argv、task、terminal title、配置正文或原始会话输出。

`hc get --json` 响应确实包含 `screen`、`argv`、`title` 等字段，因此其 stdout 不能原样写日志；本次只保留必要结构和允许字段。没有读取任何 credential 文件或捕获 screenshot。

## 3. App 控制接口：Windows 不是旧 Unix-only API

`src/control.rs` 1–16 行声明控制协议：`$HERDR_APP_HOME/herdr-app.sock` 上一行 JSON 请求、一行 JSON 响应。[A3]

- Unix 使用 `std::os::unix::net::{UnixListener, UnixStream}`。
- **Windows 使用 `uds_windows::{UnixListener, UnixStream}`**，即 Windows AF_UNIX transport。
- 它与 Core 的 `\\.\pipe\...` named pipe **是两种不同 endpoint，不能互换**。
- 一个 App home 由一个窗口持有；第二个同 home 启动会 raise 已有窗口。`listen()` 检测已有 live socket 时不创建另一控制 server。[A3]
- `ls`、`status` 连接已有窗口，不启动新窗口；无窗口返回错误。`commands` 在 client 内打印，无需窗口。CLI 分支在 GUI 初始化前退出。[A3][A9]

CLI 的公开输入：

```text
herdr-app do <command> --key value ...
herdr-app do <command> '{"key":"value"}'
```

wire 形式（仅用于说明，未执行）：

```json
{"do":"terminal.keep","args":{"terminal":"<existing-address>","place":"tab"}}
```

受支持、最稳妥的入口是**调用 App CLI**，而不是复制 socket 层实现；直接 JSON socket 也是第一方源码明确实现的控制协议，但没有独立 API generation 协商字段。应先 `commands` 检查可用命令及参数，并按实际 App 版本处理。[A1][A3]

### 相关公开 commands

| API | 语义 | 对本题的适用性 |
|---|---|---|
| `terminal.keep {terminal, place?}` | 给已有无 pane、正在运行的 terminal 添加 pane；默认 `tab`，也可 `right`／`down` | **目标 API** |
| `pane.focus {pane?, terminal?}` | 聚焦 pane 或显示 terminal 的位置 | 父位置定位后用显式 `pane` 最可靠 |
| `terminal.open {argv?, folder?, place?, name?}` | 创建新 Core terminal | 不适合已有 terminal |
| `pane.split {direction, pane?, argv?, mod?, props?}` | 新 terminal／mod split | 不是既有 terminal attach 参数 |
| `terminal.peek {terminal}` | 临时浮层查看 | 不等于持久 pane |
| `terminal.show {terminal?, pane?}` | 暂时替换 pane 显示内容 | 不等于新 pane |
| `terminal.park {terminal}` | 去掉 pane、关闭 Core keep，但继续运行 | GUI 解绑时应区别于 close |
| `pane.close`／`tab.close`／`space.close` | 去掉 GUI 结构并终止关联 terminal | **有终止副作用** |

以上来自本机 `commands` 和官方 `docs/commands.md`；不要编造 `terminal.attach` App command、`panel.open`、`window.openTerminal`、`attach_existing`、`focus:false` 或 `terminal.keep --pane ...`。[A1]

## 4. 如何定位父 terminal、pane 和当前窗口

### 4.1 三种身份必须分开

- `HC_TERMINAL_ID`：Core terminal address，**不是 GUI pane ID**；App skill 明确说明这一点。
- `HC_TERMINAL_SOCKET`：创建该 terminal 的 Core endpoint；相同字符串 `tN` 在不同 Core 下不是同一 terminal。
- App home：选择控制 socket 所属窗口；不是 Core endpoint，也不是 terminal ID。[A3][A10][C2]

### 4.2 可实施的定位流程（设计建议，未执行 GUI 修改）

1. **在原父插件 runtime 中保存** `HC_TERMINAL_ID`、`HC_TERMINAL_SOCKET || HC_SOCKET`、`HC_SESSION`。当前 `extensions/agents/core.ts` 63–81、258 行已有这部分 Core runtime 环境快照；不能在 `--no-parent` child 内用它自己的 ID 替代父 ID。[L3]
2. 发现可信 App executable 与 home；本机可使用已核验 absolute executable path。未设置 `HERDR_APP_HOME` 时按 `HERDR_APP_HOME > XDG_CONFIG_HOME/herdr-app > HOME/.config/herdr-app` 解析。[A11]
3. 对该 home 运行只读 `ls`，遍历 `spaces[].tabs[].terminals[]`，精确匹配 `terminal === parentAddress`，取 entry 的 `pane` 及所属 space/tab IDs。
4. 若父本身无 model pane，且 Core `parent` 非空，可只读沿 Core parent chain 找到 GUI model pane；同时 `sub_agents` 可辅助辨认父子关系。**本插件 `--no-parent` 不能保证这条链存在。** 遇到没有匹配时不把 `status.focused_pane` 猜成父 pane；由父进程绑定或请求明确放置策略。
5. `status.space`、`status.tab`、`status.focused_pane` 用于检查**此窗口当前上下文**，不是“调用者父终端的证明”。
6. 如果确需父 pane 旁挂载，使用显式 `pane.focus --pane <parentPane>` 后，再 keep。`Model::focus_pane()` 会选择对应 tab（及其 space）；按 terminal 聚焦可能优先落到 visible layout terminal block，反而不是 model pane，所以优先传 pane ID。[A5]

本次 child 的 `HC_TERMINAL_ID` 没有 model pane、Core parent 为 null，因此**只凭 child 环境无法确定原 GUI 父 pane**。当前 window 的 focused pane 可读取，但两者不可混同。[L2]

### 4.3 多窗口／可发现环境变量

`HERDR_APP_HOME` 是官方现有的窗口 selector；同 home 第二次启动只 raise 第一窗口，所以多个独立 App 窗口需要不同 home。`status`／`ls` 没有全局窗口枚举 API 或 OS window ID selector。[A3][A10][A11]

本机没有 `HERDR_APP_HOME`，默认 home 工作，但这只能用于本机默认窗口。Core 提供的 `HC_TERMINAL_ID`／`HC_TERMINAL_SOCKET` **不携带 App home**；App `Core::run()` 显式 terminal env 只有 `TERM`、`COLORTERM`、`TERM_PROGRAM`，没有 GUI pane/window selector；既有 terminal 更不会因将来被 keep 而自动获得新的 GUI env。[A12][C3]

建议将“显式 App executable/home 的父 runtime 绑定”作为未来集成的输入。**没有证据支持现成的 `HERDR_APP_SOCKET`、`HERDR_WINDOW_ID`、`HC_PANE_ID` 等环境变量，不应创造后再声称它们是官方接口。** 如果默认 home 中无法找到父 pane，应安全失败，而不是扫描其他用户目录、启动 App、自动 raise 或改配置。

## 5. 同 endpoint 与版本兼容约束

### 5.1 Endpoint

`keep_terminal` 检查：

- terminal 已有 pane：直接 focus 并返回 `{pane}`。
- terminal 必须存在于 App 的 `live` map。
- 同一 terminal 不可同时有 pane change in progress。
- 必须有 active space。
- terminal 的 remote machine prefix 必须与目标 space machine 一致，否则明确报 `A terminal's pane must stay on its own machine.`
- 所属 machine 的 layout document 必须可用。[A2]

本机 local terminal address 无 `machine/` prefix，目标 local space 的 `machine` 为 null。同 machine check **不代替 same endpoint check**：`tN` 只是该 Core 内的 address。App 不接受在 `terminal.keep` 参数里传另一 Core socket。

Core CLI endpoint 选择读取 `HC_SOCKET`，不是自动从 `HC_TERMINAL_SOCKET` 解析；本插件 69／79 行明确把后者映射到前者。App 自己通过选定 `hc` executable 执行 `hc connect`，继承 App 进程环境。仅把调用 `herdr-app do` 的进程 `HC_SOCKET` 改到别处，并不会重绑定已经运行的 GUI。[C2][A12][L3]

本机现有 pipe 的 `hello` 与 `doc.get`／GUI space ID 对拍已验证正确 endpoint。未来实现同样应先只读核验，不应单凭 `HC_SCOPE`、terminal address 或“默认”假设兼容。

### 5.2 Core compatibility

App `v0.1.17/src/hc.rs` 206–263 行实际检查：[A13]

- `GENERATION = 1`。
- `distribution/core-version` 最低 Core 为 **`0.1.11`**，不是 App 版本数字相同才兼容。
- required methods：`terminal.run`、`terminal.list`、`terminal.kill`、`terminal.label`、`terminal.attach`、`terminal.keep`、`doc.get`、`doc.set`、`events.subscribe`。
- 过新 generation 要更新 App；过旧 generation／版本或缺方法要更新 Core。

本机运行 Core `hello` 是 `0.1.22 / generation 1`，required methods 全部存在，符合两版 App 的这些源码检查。[L5]

本机 0.1.16 与目标 0.1.17 的 keep/park 主路径一致；0.1.17 增加如 `pane.resize` 等命令，不能把整个命令集都声明为完全相同。实际安装版仍应以本机 `commands` 为准。本次没有更新 App/Core。[A4]

## 6. 挂载、退出和关闭的真实行为

`terminal.keep` 不只是 App 本地挂一个 view，它会在后台：[A2]

1. 发送 Core `terminal.label`，写入 `herdr.space`、`herdr.tab`。
2. 发送 Core `terminal.keep`，设置 `keep: true`。
3. 成功后 split 或新增 tab，并聚焦新 pane。

新挂载响应为：

```json
{"pending":true,"terminal":"<address>","pane":"<new-pane-id>","tab":"<tab-id>"}
```

这只是开始异步操作，**不是挂载完成的保证**。Core call 失败会显示通知；terminal 已消失则不建 pane；space 在等待期间被关闭会尝试 park；不存在原 split target 时会回退到该 tab 中的 pane 或新 tab。未来调用方必须再用 `ls`／`status` 验证结果并防重复。[A2]

| 情况 | 源码／文档行为 |
|---|---|
| `terminal.keep place=tab` | 在当前 active space 新增 tab；并非新的 OS window |
| `terminal.keep place=right/down` | 依赖 focused model pane；没有合适 target 时可能按源码回落新 tab；layout terminal block focus 会拒绝隐式 split |
| terminal 已有 model pane | 只 focus，不复制 |
| `terminal.park` | 清空布局 labels、`keep=false`；成功后移除 pane；程序继续运行 |
| GUI pane close | 多 pane tab 中 remove pane + kill；最后一个 pane 转入 `tab.close` |
| `tab.close`／`space.close` | 终止包含的终端；不是 detach |
| App window 关闭／App 更新 | Core terminal 继续运行；关闭 App 与关闭 pane 不等价 |
| terminal 程序自行退出／被 kill | stream 明确 `exited`／`killed`／`finished` 时移除 pane；stream 断线不直接当作 terminal 退出 |
| 插件监控后 `hc rm` | 删除已结束 terminal record；不必另造 GUI 关闭调用，GUI 按 Core 事件／listing reconcile |

依据：commands 文档、`window.rs` 2553–2582、2832–2935、3303–3315；layout block focus 的例外另见本机 `herdr.d.ts` 257–269 行。[A1][A2][A14][L4]

`keep=true` 与插件原始 terminal 的生命周期策略是两层概念。现有 `--outlive-parent` 让 child 不随 Core parent 死亡，`--no-parent` 则根本不建立 Core parent；**GUI close 仍可主动 kill 它**。不能以这些启动 flags 推断“关闭 pane 不会结束 agent”。[C3][L3]

## 7. 安全与认证

### 7.1 App control socket

App `control.rs` 的 listener 收到一行 JSON 就投递 `Request::Control`；`window.rs` 分发 `do`。**本次核验的 0.1.16／0.1.17 控制层没有 bearer token、credential 文件、session cookie、peer identity check 或认证握手；也没有将 `HC_SCOPE` 作为认证字段。** 不应从未知配置寻找 token 或发明 token header。[A3][A7]

安全边界是本机 App home／AF_UNIX socket 的 Windows 访问控制与可信本地调用者。源码 `listen()` 没有自行设置仅当前用户的 socket ACL；本机 `Get-Acl` 显示继承的多个 Allow 条目，包含当前用户、SYSTEM、Administrators 和另外两个 Modify 条目。没有把“路径位于用户目录”夸大为已证明仅当前用户可访问；本次也没有修改 ACL 或尝试跨用户连接。

对 GUI 控制应视为**高权限本地能力**：只允许可信 executable/home，限制为所需命令，传参使用 argv 数组而非拼接 shell，IDs 只接受字符串，不让 session 文本变成 command/JSON。不要把 socket endpoint 暴露为无鉴权网络服务。

### 7.2 Core named pipe

Core Windows transport 采用另外的安全机制：`pipe_security()` 对当前 token user SID 和 SYSTEM 授予访问；mandatory integrity label 根据 elevation 为 ME 或 HI，并设置 NRNW；`CreateNamedPipeW` 使用 `PIPE_REJECT_REMOTE_CLIENTS`。[C4]

它依赖 Windows token／ACL，不要求从文件读取 API credential；本次以当前用户连接已有 pipe，`hello` 成功。若高/低权限不匹配，应报告权限问题，不绕过 ACL 或自动提权。

### 7.3 `HC_SCOPE` 不是认证、不是 Core endpoint

Core `sweep.rs` 1–17 行定义 `HC_SCOPE` 为用于清理遗留进程的 inherited cleanup token；`api/run.rs` 给每个 terminal 生成、注入它。Windows 通过 terminal job object 清理子进程，`sweep()` 在 Windows 是空函数。[C5][C3]

因此任务中“本机 Core scope”的环境事实可以用于确认运行上下文，但 **`HC_SCOPE` 不是 GUI window selector、不是 terminal parent、不是 Core session selector，更不是访问令牌**。笔记不记录其随机值。Core 隔离 session 对应的是 `HC_SESSION`，连接 endpoint 对应 `HC_SOCKET`／`HC_TERMINAL_SOCKET`。[C2][C5]

## 8. 建议的未来调用顺序（仅说明，未运行）

前提：用户已授权改变 GUI；父 pane、child address、App home 和 same Core endpoint 已核验。

PowerShell 示意，全部是**未来可能执行的命令，不是本次操作记录**：

```powershell
# 使用已核验的 absolute executable；App home 应与父窗口绑定。
$app = 'C:/Users/maojiaxing/AppData/Local/Programs/herdr-app/herdr-app.exe'

# 新 tab：依据当前 active space，存在焦点变化，应先核验上下文。
& $app do terminal.keep --terminal '<existing-child-address>' --place tab

# 若需要父 model pane 右侧，先定位父 pane；两次调用不是原子操作。
& $app do pane.focus --pane '<verified-parent-pane-id>'
& $app do terminal.keep --terminal '<existing-child-address>' --place right

# keep 可能返回 pending，随后只读确认真实 pane 映射。
& $app ls
& $app status
```

未来实现应通过子进程 env 传入已验证 `HERDR_APP_HOME`，不要改持久用户配置／父 shell 全局变量。本题要求仅研究，以上修改类命令一条也没执行。

**落地取舍：** 默认“已有无 pane child → 新 tab”是公开接口可达路径；“严格原子地指定父 pane 旁边、同时不抢焦点”在本次核验命令集中**没有直接支持接口**。可以做明确授权下的 focus + keep，但必须承认竞争及聚焦副作用，不能虚构带 target/focus 参数的 API。

## 9. 来源与复核命令

### 第一方 App 源码／文档

- **[A1]** [v0.1.17 docs/commands.md](https://github.com/herdrdev/herdr-app/blob/v0.1.17/docs/commands.md)，104–150 行：split/open/keep/park；其余 pane.focus、close、peek/show 条目。另本机 `herdr-app.exe commands` 对照。
- **[A2]** [v0.1.17 src/window.rs#L2832-L2935](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/window.rs#L2832-L2935)：keep 检查、place、pending、Core label/keep、完成／回滚、park；3396–3402 行 dispatch。
- **[A3]** [v0.1.17 src/control.rs](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/control.rs)，1–143 行：Windows `uds_windows`、socket、单 home、JSON 协议、CLI。
- **[A4]** [v0.1.16 control.rs](https://github.com/herdrdev/herdr-app/blob/v0.1.16/src/control.rs)、[v0.1.16 window.rs](https://github.com/herdrdev/herdr-app/blob/v0.1.16/src/window.rs)、[v0.1.16 hc.rs](https://github.com/herdrdev/herdr-app/blob/v0.1.16/src/hc.rs)，与 v0.1.17 直接逐文件／函数比较；[v0.1.17 Cargo.toml](https://github.com/herdrdev/herdr-app/blob/v0.1.17/Cargo.toml) 12–13 行版本。
- **[A5]** [model.rs#L508-L521](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/model.rs#L508-L521)，focus/pane address 映射；[window.rs#L3322-L3345](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/window.rs#L3322-L3345)，layout block／model pane focus。
- **[A6]** [v0.1.17 README.md](https://github.com/herdrdev/herdr-app/blob/v0.1.17/README.md)：安装、Core 分工、更新、agents；本机生成 AGENTS.md 17–25 行。
- **[A7]** [window.rs#L4165-L4251](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/window.rs#L4165-L4251)：status 和 ls/world 的实际结构、sub_agents。
- **[A8]** [mirror_sync.rs#L74-L83](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/mirror_sync.rs#L74-L83)、[mirror.rs#L10-L24](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/mirror.rs#L10-L24)：Core `doc.get("herdr-app")` 与 layout document。
- **[A9]** [main.rs#L121-L126](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/main.rs#L121-L126)：控制 CLI 在 GUI launch 前分流。
- **[A10]** [v0.1.17 src/SKILL.md](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/SKILL.md)：terminal ID 不是 pane ID，先 inspect，home selector；本机 `--skill` 对照。
- **[A11]** [mods.rs#L62-L65](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/mods.rs#L62-L65)：App home 优先级。
- **[A12]** [hc.rs#L323-L343](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/hc.rs#L323-L343)、[hc.rs#L464-L507](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/hc.rs#L464-L507)：App Core connect、terminal run env 和 attach stream。
- **[A13]** [hc.rs#L206-L263](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/hc.rs#L206-L263)、[distribution/core-version](https://github.com/herdrdev/herdr-app/blob/v0.1.17/distribution/core-version)：兼容检查与最低版本。
- **[A14]** [window.rs#L2553-L2582](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/window.rs#L2553-L2582)、[window.rs#L3303-L3315](https://github.com/herdrdev/herdr-app/blob/v0.1.17/src/window.rs#L3303-L3315)：退出自动移除与 pane close kill。

### 第一方 Core 源码

- **[C1]** [v0.1.22 api.rs#L194-L213](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/api.rs#L194-L213)、[server.rs#L177-L199](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/server.rs#L177-L199)：只读 hello、JSON line protocol。
- **[C2]** [paths.rs#L16-L34](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/paths.rs#L16-L34)：HC_SESSION／HC_SOCKET 与实际 endpoint。
- **[C3]** [api/run.rs#L149-L170](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/api/run.rs#L149-L170)、[api/run.rs#L210-L224](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/api/run.rs#L210-L224)：parent/outlive_parent、terminal env 注入。
- **[C4]** [platform/windows.rs#L197-L248](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/platform/windows.rs#L197-L248)：named pipe ACL、integrity、拒绝远程 client。
- **[C5]** [sweep.rs#L1-L17](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/sweep.rs#L1-L17)、[sweep.rs#L55-L67](https://github.com/herdrdev/herdr-core/blob/v0.1.22/crates/herdr-core/src/sweep.rs#L55-L67)：HC_SCOPE cleanup token、Windows job 清理。

### 本机证据／命令

- **[L1]** absolute `herdr-app.exe --version`；PowerShell `(Get-Item '<App executable>').VersionInfo | Select-Object FileVersion,ProductVersion`；`Get-CimInstance Win32_Process -Filter "Name='herdr-app.exe'" | Select-Object ProcessId,ExecutablePath`；absolute `hc.exe --version`。未取 process command line。
- **[L2]** 捕获 stdout 后筛选的 `herdr-app.exe ls`、`herdr-app.exe status`、`hc.exe get <HC_TERMINAL_ID> --json`；pane mapping 和 parent 检查。
- **[L3]** 只读 `C:/Users/maojiaxing/.pi/agent/extensions/pi-cockpit/extensions/agents/core.ts`：63–81 行 parent/Core binding，258 行 runtime env，342 行 run flags，179 行 finished terminal `rm`。未改代码。
- **[L4]** `C:/Users/maojiaxing/.config/herdr-app/AGENTS.md` 40–47、63–72、1144–1155 行；`herdr.d.ts` 16–22、257–269 行。只读。
- **[L5]** `.NET System.IO.Pipes.NamedPipeClientStream('.', <HC_TERMINAL_SOCKET 去 named pipe prefix>, InOut)` 连接已存在 pipe，发上述 `hello`／`doc.get`，只输出兼容性和 ID 匹配统计。不会 `hc connect` 自动启动，不发 framed attach。
- **ACL** `Get-Acl -LiteralPath 'C:/Users/maojiaxing/.config/herdr-app/herdr-app.sock'` 与 home directory；只输出权限、继承和主体类别，不输出身份值。
- **官方首页** Python `urllib.request.urlopen('https://herdr.dev')`，仅提取 `https://github.com/herdrdev/...` 链接，以确认产品仓库归属。

**最终判断：可以通过受支持的 `terminal.keep` 实现“同 endpoint 的既有无 pane terminal → GUI 新 tab/split”；不能只凭本研究 child 环境可靠推导原父 pane，也没有原子指定父 pane且不聚焦的公开 keep API。**
