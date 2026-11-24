# Agent 执行与展示

pi-cockpit 自带 agent 运行时。所有环境使用 `Agent`、`SendMessage`、`TaskStop`、`ListAgents`；不依赖 `@tintinweb/pi-subagents`，也不需要临时功能开关。

## 两个后端

| 环境 | 默认执行器 | 展示方式 |
| --- | --- | --- |
| Windows，具有 `HC_TERMINAL_ID` 及 `HC_TERMINAL_SOCKET` 或 `HC_SOCKET` | Herdr：通过 `hc` 启动独立 Pi 进程 | Herdr Agents 树和现有终端面板 |
| 其他环境 | 进程内：父进程里的独立 Pi SDK 会话 | 输入框下方的 agent 列表、转录查看器 |

功能和展示分别由 `AgentExecutor`、`AgentPresenter` 实现。工具和命令调用共用的 suite，视图通过 `SuiteActions` 操作 agent。`/tasks` 汇总两种后端的记录，打开具体 agent 时交给它所属的展示器。

设置 `PI_COCKPIT_AGENT_BACKEND=in-process` 可以在 Herdr 内使用进程内执行器。`herdr` 显式选择要求完整的 Windows Core 绑定；缺少绑定时报错，不自动换后端。`auto` 是默认值。也可在 Pi 设置的 `cockpit.agents.backend` 中配置。改变实际 Core 绑定后需重启 Pi；普通代码更新用 `/reload`。

在 Herdr 交互会话中，`PI_COCKPIT_AGENT_TEAMS=1` 或 `cockpit.agents.teams: true` 启用 Teams。通过 `Agent` 的 `name` 创建的 teammate 在主会话右侧等高排列，新增或退出成员后自动均分右列。进程内会话通过 `/tasks` 查看成员。

## 工具与命令

| 入口 | 行为 |
| --- | --- |
| `Agent` | 启动独立上下文的 agent。支持类型、模型、推理强度、名称和后台执行 |
| `SendMessage` | 按 ID 或名称发消息；运行中转向，结束后恢复原会话 |
| `TaskStop` | 停止 agent，通过工具结果报告停止情况；保留会话供之后恢复 |
| `ListAgents` | 显式查看本会话的 agent |
| `/agents` | 查看内置、用户和项目 agent 类型及来源 |
| `/tasks` | 打开后台任务列表；RPC/print 模式输出文本 |
| `/list-agents`、`/peers` | 查看 agent 状态 |
| `/agent-backend` | 查看执行后端及工具可用性 |

后台结果自动唤醒父会话，每次运行仅送达一次。无 UI 的 print 会话默认等待结果；定义明确要求后台时仍遵守定义。`run_in_background: false` 可显式等待。结果正文最多 16 KB，完整输出另存文件。用户在界面里停止的 agent 不会被模型发消息自动恢复；用户本人可以继续它。

内置类型为 `general-purpose`、`Explore`、`Plan`。定义来自 `~/.pi/agent/agents/*.md` 和 Pi 判定受信任项目的 `.pi/agents/*.md`，项目覆盖同名用户定义，用户定义覆盖内置。定义支持 `tools`、`disallowedTools`、`model`、`effort`、`maxTurns`、`background`、`color` 等字段。`disable-model-invocation: true` 的定义不提供给模型。

工具名匹配大小写不敏感，并接受常见 Claude Code 工具名到 Pi 工具名的对应。模型使用 `inherit`、精确 `provider/model-id` 或 `cockpit.agents.modelAliases`。没有自动换模型或失败重试。

## 权限与上下文

Agent 遵循 Pi 的工具权限、项目可信状态和模型范围，不增加独立的项目审批流程。工具集为父会话可用工具与定义要求的交集，再扣除 `disallowedTools`；间接和 deferred 调用也遵循这个集合。Pi 已判定不受信任的项目不会加载项目 agent 定义。另一个工作目录不会因当前目录受信任而自动提升信任。

进程内会话重新加载正常的 Pi 资源，并通过 `AsyncLocalStorage` 防止 cockpit 在构造子会话时递归注册父级功能。会话使用独立转录文件。当前 Pi 没有公开的父模型运行时 accessor，因此优先使用 ModelRegistry 的运行时实例；无法访问时由正常的存储和环境凭据构造。这个兼容点需要随 Pi 升级复核。

两种执行器都支持 `maxTurns`：完成当前轮工具后停止，返回 `partial` 结果，后续 `SendMessage` 可以继续。中断保留会话，停止结束当前运行；这两种操作有不同的状态和结果语义。

## Herdr 进程与生命周期

启动使用绝对路径和参数数组：

```text
hc run --json --bg --no-notify --parent <caller> --outlive-parent --cwd <directory>
  --name <resource> --label pi_context_meter_owner=<launch-id>
  --label cockpit_kind=<kind> --label cockpit_name=<name>
  -- <absolute-node> --single-threaded --experimental-strip-types <child/main.ts> <launch.json>
```

Core 父子关系维持原有 Agents 树。子进程不继承 `herdr.space` / `herdr.tab` 标签，不自动新建面板。展示器打开 [现有侧栏模块的 panel 命令](herdr-panel-navigation.md)，选择子 agent 时使用当前终端面板，返回父面板不会停止子进程。

启动文件版本 2 增加 kind、depth、轮次上限及收件文件，仍接受版本 1 以恢复旧会话。活动文件提供状态、工具调用数和 token 数。子扩展读取收件文件并向当前 Pi 会话投递消息；退出时尚未读取的消息由 suite 在原会话上继续执行。

默认子进程在最终响应完全结束后关闭。子进程内部仍提供 `core_subagent_done` 以显式结束长期会话；它不是父会话的公开工具。旧 `core_caller_ping` 不再注册，仅在恢复旧记录时过滤它。旧父级 `core_subagent*` 工具已移除。

匹配的结果文件不是退出证据。宿主还必须确认所拥有的 Core 终端已退出；成功要求退出码为 0。非零退出会覆盖成功声明。中断不发布完成结果。启动未确认时保留原有身份，不自动重试；此时的停止请求会在同一子进程出现后执行。

`${sessionFile}.core.lock` 防止同时恢复写入同一会话。恢复核对原父会话、Core 绑定、退出状态和当前工具/模型范围。父 `/reload` 保留运行、清理和送达状态；退出父进程会解除监控，不杀死子进程。完整重启父进程后不会自动恢复内存中的监控记录。

调用方环境和临时 API 凭据通过一次性本地通道传给子进程。凭据不会写入 Core 启动参数、任务文件或 auth.json。已解析的请求头保留字面值及 `null` 删除语义。子进程依赖正常 Pi 资源发现模型/provider 定义，不序列化任意 SDK 内存 provider。

Node 24.16.0 / Windows 的 fetch 退出路径曾触发原生关闭竞态；子进程使用 `--single-threaded` 避免该 V8 后台任务路径。异步 I/O 和多个子进程仍并发。相关依据见 [Node #61999](https://github.com/nodejs/node/pull/61999)；这不是对全局 Node 的修改。

## 外部包迁移

卸载旧 agent 包：

```bash
pi remove npm:@tintinweb/pi-subagents
```

本机已经执行卸载，并在 `~/.pi/agent/backups/remove-tintinweb-2026-11-24T01-48-50-152Z/` 备份了设置和 npm 清单。卸载后验证了配置项、依赖项和安装目录均已移除。已有 Pi 会话需 `/reload` 或重新启动才会更换已加载的工具。

仍安装外部委派包时，cockpit 按包来源撤下它们的同类工具并拦截间接调用。同名工具可能因扩展加载顺序冲突，应移除旧委派扩展；普通工具不会因名称相似而受影响。

本机保留的 `pi-herdr-agents@3.12.1` 原始扩展在 Windows Core 内会抛错，导致 Pi CLI 退出 1。因此其设置继续使用 `{ "source": "npm:pi-herdr-agents", "extensions": [] }`，并加载可选的 `compat/herdr` 条目；这保留包的 skills。兼容条目在 Windows Core 跳过旧 factory，其他环境继续调用原 factory，后者的委派工具会被 suite 撤下。外部包不是 cockpit 的运行时依赖。[旧配置补丁](windows-core-activation.patch.json) 仅为历史记录，不能直接重放到已修改的数组。

## Workflow 边界

Workflow 固定在发起 Pi 进程内编排，即使普通 agents 选择 Herdr，也不会为 workflow 的每个 agent 建 Core 终端或右侧 pane。`workflow-suite.ts` 组合共享 suite 与 domain worker/engine/journal；结构化输出使用同一进程内 session factory。`/workflows` 的三层视图和汇总 widget 都在发起终端内。

worker 以 `node:vm` 隐藏 Node 能力、禁止动态代码生成与不确定性；这不是安全沙箱。运行与 scriptPath 读取沿用 Pi 的工具白名单、项目信任和模型范围，不另建 cockpit 审批。最新 API 依据及未公开选项边界见 [workflow-api-evidence.md](workflow-api-evidence.md)。

## 验证

```bash
npm test
npm run typecheck
npm pack --dry-run
node --experimental-strip-types scripts/check-core-lifecycle.mts --run
node --experimental-strip-types scripts/check-core-coexistence.mts --run
node --experimental-strip-types scripts/check-core-gui.mts --run
```

默认测试使用真实 Pi SDK、确定性的本地 provider 和替代的 hc 边界，覆盖两个执行器的启动、工具策略、消息、停止、恢复、仅送达一次、退出确认、reload 和 UI 视图。测试不会调用付费模型。

真实生命周期检查创建隔离 Core，使用统一工具和真实 Pi CLI，覆盖并行、唤醒、消息、中断、停止、恢复、错误、凭据和中文路径，最后核对原 Core PID 未变。共存检查验证卸载 tintinweb 后的真实 CLI 启动及 Herdr 兼容配置。GUI 检查使用当前 Herdr App，验证原生 Agents 树、侧栏面板切换、返回、reload、恢复和停止，只清理自己拥有的测试子进程。

准确的已运行检查与阶段进度记录在 [实施计划](agent-suite-implementation-plan.md)。其他操作系统的 Herdr 进程后端、任意第三方 provider 和父进程重启后的监控恢复尚未完成系统验证。
