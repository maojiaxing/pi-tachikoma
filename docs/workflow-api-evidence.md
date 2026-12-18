# Workflow API：依据与 Pi 适配边界

核对时间：2026-11-24。运行环境：Pi 1.6.0 / Node 24.16.0。

## 一手来源

- [Claude Code：Dynamic workflows](https://code.claude.com/docs/en/workflows)
- [Claude Code TypeScript Agent SDK：Workflow](https://code.claude.com/docs/en/agent-sdk/typescript#workflow)
- Pi 本机 `docs/extensions.md`、`docs/sdk.md`、`docs/skills.md`、`docs/tui.md`。

官方 workflows 页面明确规定：首条语句为纯字面量 `export const meta`；脚本不能 import 模块、访问文件系统或 shell；禁止不确定时间与随机值；每次 fan-out 4096 项、每运行 1000 个 agent；并发有限、直接调用失败中止而 fan-out 单项失败为 null；按有序调用缓存复用成功前缀；停滞最多重启五次，等待自己的工具调用不计入窗口。官方 SDK 列出了 `script`、`name`、`scriptPath`、`args`、`resumeFromRunId`；`title` 和 `description` 已忽略。

官方页面提到 `/workflow-authoring` 内置参考，但没有公开其完整 `agent()` 选项定义。官方 npm `@anthropic-ai/claude-code@2.1.331` 的 Windows 包是原生二进制，没有该 skill 的独立文本。

## 未经官方验证的材料

曾取得第三方镜像仓库里的 `workflow-authoring/SKILL.md`，其中出现 `label`、`phase`、`schema`、`model`、`effort`、`isolation: "worktree"` 和 `agentType`。**这不是官方原文的可验证发布来源，不据此标记上游选项已验证。** `stallMs` 在官方 workflows 页面公开描述。

当前 pi-tachikoma 明确提供自己的以上选项契约：`model` 采用 Pi 精确 provider/model ID 或现有 alias；`effort` 采用 Pi thinking 级别；`agentType` 从与 Agent 相同的可信定义注册表解析；`isolation` 复用安全 worktree 策略。不要把 Pi 适配行为写成 Claude Code 官方事实。

## 权限与脚本执行

用户已明确要求遵循 Pi 现有权限，不另加 tachikoma 审批。旧设计中的 workflow 运行弹窗和“不再询问”许可已撤销：模型是否能调 Workflow 由父会话的活动工具集合决定，读取 `scriptPath` 额外要求父会话现有的 `read`；项目保存/发现沿用 Pi 项目信任；子 agent 继承允许工具与模型范围。结构化输出工具只提交结果，不能执行额外外部操作。

worker 使用独立线程和 `node:vm`，不提供 Node/文件/网络/shell 能力，禁用字符串代码生成，并以短执行超时约束同步循环；主线程再次检查有序请求和 agent 数量。**Node VM 不是安全沙箱**。这些限制防止错误脚本破坏编排，不承诺抵抗恶意代码。控制点仍是 Pi 工具策略、可信来源和运行中的停止。

本机最小探针已证明 Node 24.16.0 在普通模式和 `--single-threaded` 父进程中都能建立 worker。正式 worker 不继承 `--single-threaded`、测试、inspect 参数；任何子 agent 不获得 Workflow，所以不会递归 worker。

## 当前验证

- worker/元数据/schema/journal 首轮：9 tests PASS，覆盖并发、失败传播、非确定性与 Node 能力拒绝、两个数量上限、缓存前缀、pause/stop、schema 和 stall 重试。
- 真实 Pi SDK 初轮：3 tests PASS，覆盖 Workflow 调用、进程内 agents、StructuredOutput、结果通知、resume 和显式工具白名单。
- 最新 SDK 8 tests PASS，覆盖跨阶段 reload、关闭新启动后继续完成、显式工具集合和 Pi settings 关闭。
- 引擎快速回归 9 tests PASS，包含 40 个文件审计+报告；保存/UI/架构 11 tests PASS。
- 最新冻结快照完整回归 172/172、HUD 两个 PASS、EXIT 0；TypeScript 5.9.3、diff check 和打包通过（133 files）。
- 最新隔离真实 Core 与真实 CLI 共存检查通过，原 Core PID 9336 未变。GUI 重跑在启动前发现 Herdr App 窗口已关闭，没有启动；不记作通过。
