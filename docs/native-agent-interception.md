# Claude Code / Codex 原生子代理接入 pi-tachikoma 的可行性

## 范围与核验状态

问题：能否像 pi-tachikoma 在 Pi 中拦截代理工具一样，拦截 Claude Code / Codex 的原生子代理，并统一交给 Windows Herdr Core 与 sidebar/panel 管理？

本机只运行了版本检查、读取官方文档和 Codex 对应版本的源码，没有修改 Claude/Codex 配置，没有启动模型任务或安装第三方插件：

- Claude Code：`2.1.302`。
- Codex CLI：`0.171.0`。
- 当前 `pi-tachikoma` 的 Pi 扩展不能直接监听另一个进程里的工具事件。需要分别安装 Claude 与 Codex 适配器。

## 结论

| 宿主 | 阻止原生子代理 | 改写输入 | 接管原调用并返回自定义成功结果 |
| --- | --- | --- | --- |
| Pi | 当前扩展已具备工具路由与执行接口 | 可通过自己的工具实现 | 可通过工具实现 |
| Claude Code 常规 hooks | `PreToolUse` 权限决策可以阻止相应 Agent 工具调用 | `updatedInput` | 常规 hook 不是执行器替换接口 |
| Claude Code Mods | `tool.call` 可以短路 | 把新参数传给 `next` | **支持**：不调用 `next`，返回符合该工具结果类型的 `{ result }` |
| Codex 0.171.0 hooks | `PreToolUse` 可阻止被覆盖的本地工具路径 | `updatedInput` 替换参数对象 | **未见官方等价接口**：对应版本的处理结果只有 Blocked / Continue（含可选参数更新） |

## Claude Code：官方 Mods 是可用接入点

官方 Mods 文档说明，mod 可以观察、改写或接管事件；终端 Mods 从 `2.1.287` 起默认开启。本机 `2.1.302` 高于这一基础版本，但本文未实际验证本机所有 mod 字段的兼容性。[Mods overview](https://code.claude.com/docs/en/plugins/mods/overview.md)

`tool.call` 在工具执行前触发，覆盖子代理的工具调用以及 MCP 工具。处理函数可以不调用 `next`，直接返回 `result`，原工具不会运行。内置工具的结果必须符合当前构建导出的类型，不能用任意对象冒充成功。[React to events](https://code.claude.com/docs/en/plugins/mods/events.md)

候选入口是当前版本的 `Agent` 工具；若支持旧版 `Task`，应按实际版本的工具名分别注册，而不是假设所有版本同名。[Subagents](https://code.claude.com/docs/en/sub-agents)

概念流程（不是已经实现的代码）：

```text
Claude Agent 调用
  → Claude mod: tool.call
  → 解析任务、角色、cwd、模型与工具限制
  → 本地 Core broker 启动并跟踪受拥有权约束的子终端
  → 子终端以真实 Core parent 出现在 Herdr Agents 树
  → broker 接收结果
  → mod 返回与 Agent 工具契约相符的 result，不调用原生 next
```

Mod API 提供 `$.process.run` / `$.process.spawn`、文件和 HTTP API，可用于调用受信任的本地 broker，但应确认当前构建类型与权限限制。[Mods API](https://code.claude.com/docs/en/plugins/mods/api.md)

仅接管一次 Agent 调用不等于已经实现后台任务、任务读取/停止、消息或恢复。若返回后台任务 id，就必须同时实现它对应的后续生命周期操作；不能返回 Core terminal id 后假定 Claude 原生任务管理器会认识它。

## Codex：可拦截，但普通 hooks 不能透明替换执行器

官方 hooks 文档声明 `PreToolUse` / `PostToolUse` 覆盖多数本地函数工具；`spawn_agent` 还匹配 `Agent` 别名。PreToolUse 可以 deny，或在 allow 时用 updatedInput 替换参数。某些专门工具路径可选择不走默认 hooks，官方明确指出它不是完整强制边界。[Codex hooks](https://developers.openai.com/codex/hooks)

对本机对应的 `rust-v0.171.0` 源码核验：

- `registry.rs` 第 896 行起在执行前调用 `apply_pre_tool_use`；Blocked 返回模型错误，不继续原生执行。
- 第 1192–1208 行只有 `Blocked` 或 `Continue`，后者可以携带 `updated_input`；没有替换原工具实现并返回自定义成功结果的分支。
- `with_updated_function_input` 保持原 invocation 的 tool name，更新的是工具参数。

来源：[0.171.0 registry.rs](https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core/src/tools/registry.rs)。

**本机版本的命名陷阱**：第 1212–1220 行只对默认命名空间与 multi_agent_v1 中的 `spawn_agent` 归一化。其他命名空间走 `flat_tool_name`，它直接拼接 namespace 与 name。若调用来自 `collaboration` 命名空间，hook 名将成为 `collaborationspawn_agent`，只匹配 `spawn_agent` / `Agent` 可能漏掉。实施时需先记录真实事件并测试，不能只依赖文档的别名说明。[0.171.0 registry.rs](https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core/src/tools/registry.rs)、[0.171.0 tools/mod.rs](https://github.com/openai/codex/blob/rust-v0.171.0/codex-rs/core/src/tools/mod.rs)

PostToolUse 可反馈或替换模型看到的结果，但原工具已经运行，不能撤销它创建的子代理；不适合在此阶段进行执行器替换。[Codex hooks](https://developers.openai.com/codex/hooks)

稳妥接法是禁用/阻止原生 multi-agent，并暴露 broker 的 MCP 工具，让模型直接调用统一的 launch/wait/control 工具。它需要模型换用另一套工具，不是透明劫持 `spawn_agent`。如果要求保留原生 `spawn_agent` / `wait` / `send_input` / `close_agent` 等协议，需额外验证宿主 API，或改 Codex 源码实现整套代理适配，不能只伪造原生 thread id。

## 建议的 pi-tachikoma 结构

保留 Herdr 的 sidebar/panel 层，抽出宿主无关的本地 broker：

```text
Pi adapter ──────────────┐
Claude Code mod adapter ─┼─→ Core broker → owned child terminals → Herdr sidebar / panel
Codex MCP adapter ───────┘
```

broker 接口可收敛为 launch、inspect、interrupt、cancel、resume，以及结构化 completion events。Pi 现有的 Core 实现与 Pi SDK 会话/auth/bootstrap 密切绑定，不能只把 core.ts 作为三家 CLI 的通用执行器使用。

跨宿主需要明确：

- 子进程运行 Pi、Claude 还是 Codex；启动 Pi 并不等价于保留原宿主子代理的模型、角色和上下文。
- 会话/终端/任务 id 的映射及生命周期；后台完成、等待、恢复与取消的真实退出证据。
- 工具限制、cwd、project trust、审批与 sandbox，不能因绕到 broker 而放宽。
- 凭据不得进入 CLI 参数、任务文本、日志或结果文件；只使用宿主受支持的认证路径。
- 子终端 Core parent 必须对应正确父终端，否则原生 sidebar 无法可靠展示层级。

## 推荐实施顺序

1. 先做 Claude Code Mod 的一个前台 Agent 调用最小验证：证明原生 Agent 未执行、Core 子终端已拥有、结果回到同一次调用。
2. 抽出 broker 与拥有权/结果契约，再为 Codex 加 MCP 接口；对本机 hook 命名做一次受控离线/本地回归。
3. 最后扩展后台任务、等待/恢复和控制，并验证停止/退出与权限继承。仅有显示层接入或 hook deny 不视为完整替换成功。
