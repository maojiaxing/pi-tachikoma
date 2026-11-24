# Workflows

## 启动

先让当前会话的 Pi 工具列表包含 Workflow。没有工具权限时不会自动开启或回退到外部 agent 包。

工具支持三种来源：script、scriptPath、保存的 name；scriptPath 优先，并要求当前活动工具中已有 read。例：

~~~javascript
export const meta = {
  name: "audit-routes",
  description: "审计路由鉴权并汇总",
  phases: ["Audit", "Report"]
};
const findings = await parallel(args.files, file => agent("Audit " + file, {label:file, phase:"Audit"}));
await agent("Report: " + JSON.stringify(findings.filter(value => value !== null)), {phase:"Report"});
~~~

Workflow 返回 async_launched 和 runId/taskId。结果自动发回当前会话；不要轮询 agent。脚本及 journal 存在本会话目录的 workflows/<sessionId>/<runId>/；agent 转录在该 run 的 agents/ 下。

## 控制

- /workflows 打开运行列表 → 运行（进度行、最近的 log() 输出、阶段表）→ 阶段里的 agent → agent 详情（提示词、工具调用、结果）；↑↓ 选择、Enter 或 → 进入、Esc 或 ← 返回。只有一个运行时跳过列表。
- p 暂停或继续；暂停只阻止新 agent 启动，已经运行的继续。
- x 在 agent 行或详情里停止该 agent；焦点在运行上（列表或阶段表）时停止整个 workflow，等 agent 退出才结束。
- r 重启选中的运行中 agent；自动与手动共用五次重启预算。
- s 保存脚本为项目级或用户级命令；项目必须经 Pi trust，符号链接路径被拒绝。
- f 在 all、running、failed、completed 之间循环过滤 agent；详情里 Enter 展开全文，j/k 滚动。
- 已结束的运行不再提示也不响应 p、x、r。
- RPC /非交互 hosts 用 /workflows 文本列表以及 /workflows pause|resume|stop <runId>。
- TaskStop 的 task_id 也接受 workflow taskId。

## 续跑

用原来的脚本/args 以及 resumeFromRunId。只允许同一 Pi 会话，旧 run 必须已结束（或拥有它的父进程已退出）。从首个提示词/选项变化、失败或未完成调用开始重新跑；成功前缀直接返回已保存结果。找不到 journal 报 nothing to resume，不悄悄从头启动。

reload 保持已有 agents 和 worker，后续阶段重新绑定新 suite。关闭新 workflows 后，既有运行仍可完成和停止。

## 安全与限制

- 首条语句必须是纯字面量 export const meta；不能 import、访问 Node/文件/网络/shell、动态代码生成、随机值或不确定时间。
- worker/VM 不是安全沙箱。权限归 Pi 当前活动工具、模型范围与项目 trust；没有独立 cockpit 审批。
- 每次 parallel/pipeline 最多 4096 项；一 run 最多 1000 个有序 agent 调用；超限明确报错。
- 默认并发 min(16, CPU - 2)，至少 1；PI_COCKPIT_WORKFLOW_CONCURRENCY / cockpit.workflows.concurrency 可设 1–256。
- schema 采用 JSON Schema；agent 必须用 StructuredOutput 提交值。明显矛盾的 schema 启动前拒绝；无效/停滞最多五次重试。
- 等待 agent 自己的工具时不计入 stallMs。并行工具全部结束才恢复停滞窗口。
- PI_COCKPIT_DISABLE_WORKFLOWS=1 或 cockpit.workflows.enabled=false 关闭新启动。size small/medium/large/unrestricted 仅规划建议。

## 便捷入口

/workflow-authoring 加载本包的脚本参考。/deep-research <问题> 使用多角度检索与核对，需要当前允许的网页工具。用户亲手输入且不在反引号内的 ultracode 请求编排；/effort ultracode on|off 为本会话设置自动偏好。该关键词不从 agent 消息或工具输出触发。

更多 API 依据和上游未验证的选项边界见 [workflow-api-evidence.md](workflow-api-evidence.md)。精确测试结果见 [实施计划](agent-suite-implementation-plan.md)。
