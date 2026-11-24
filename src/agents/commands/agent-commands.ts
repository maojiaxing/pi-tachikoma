/** Slash commands of the agent suite, named as in Claude Code. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentSuite } from "../suite.ts";

const SOURCE_LABELS = { builtin: "内置", user: "用户（~/.pi/agent/agents）", project: "项目（.pi/agents）", cli: "本次会话（--agents）" };
const STATE_LABELS = { starting: "启动中", running: "运行中", idle: "空闲", interrupted: "已中断", completed: "已完成", failed: "失败", stopped: "已停止" };

export function registerAgentCommands(extensionApi: ExtensionAPI, suite: AgentSuite): void {
	const agentLines = (): string[] => suite.records().map((record) =>
		`${record.name}（${record.id}）· ${record.definitionName} · ${STATE_LABELS[record.state]} · ${record.backend === "herdr" ? "Herdr 终端" : "进程内"} · ${record.description}`);

	extensionApi.registerCommand("agents", {
		description: "列出可用的 agent 类型及其来源",
		handler: async (_arguments, context) => {
			const lines = suite.definitions(context).map((definition) => `${definition.name} · ${SOURCE_LABELS[definition.source]}\n  ${definition.description || "（无描述）"}`);
			context.ui.notify(["Agent 类型：", ...lines, "", "新增或修改：在 ~/.pi/agent/agents/ 或受信任项目的 .pi/agents/ 下编辑 Markdown 文件，也可以直接让我来写。"].join("\n"), "info");
		},
	});

	extensionApi.registerCommand("subtask", {
		description: "从当前会话分支启动一个后台任务",
		handler: async (argumentsText, context) => {
			const prompt = argumentsText.trim();
			if (!prompt) { context.ui.notify("用法：/subtask <任务>", "warning"); return; }
			const result = await suite.spawn({ kind: "fork", description: prompt.slice(0, 80), prompt, background: true }, context);
			context.ui.notify(`已从当前分支启动 ${result.record.name}（${result.record.id}）。`, "info");
		},
	});

	extensionApi.registerCommand("tasks", {
		description: "查看和管理本会话的后台 agent",
		handler: async (_arguments, context) => {
			if (suite.settings.teams || suite.settings.tasks) {
				if (await suite.open({ list: "tasks" })) return;
				const tasks = suite.snapshot().tasks ?? [];
				context.ui.notify(tasks.length ? ["共享任务：", ...tasks.map((task) => `#${task.id} · ${task.status} · ${task.subject}${task.owner ? ` · ${task.owner}` : ""}`)].join("\n") : "暂无共享任务。", "info");
				return;
			}
			if (await suite.open({ list: "background" })) return;
			const lines = agentLines();
			context.ui.notify(lines.length ? ["后台任务：", ...lines].join("\n") : "本会话没有后台任务。", "info");
		},
	});

	for (const name of ["list-agents", "peers"]) {
		extensionApi.registerCommand(name, {
			description: name === "peers" ? "列出可以发消息的 agent（/list-agents 的别名）" : "列出可以发消息的 agent 及其名字",
			handler: async (_arguments, context) => {
				const lines = agentLines();
				context.ui.notify(lines.length ? ["可以用 id 或名字发消息的 agent：", ...lines].join("\n") : "本会话没有 agent。", "info");
			},
		});
	}

	extensionApi.registerCommand("agent-backend", {
		description: "查看 agent 的执行后端",
		handler: async (_arguments, context) => {
			const label = (backend: string): string => backend === "herdr" ? "Herdr 终端" : "进程内";
			// A tool list given on the command line, or a role's own, can leave the Agent tool out.
			const agentToolActive = extensionApi.getActiveTools().includes("Agent");
			context.ui.notify([
				`子 agent 和 teammate：${label(suite.backendFor("subagent"))}`,
				`fork 和 workflow 内的 agent：${label(suite.backendFor("fork"))}`,
				`设置 agents.backend：${suite.settings.backend}；Herdr 后端${suite.backends.herdrAvailable ? "可用" : "不可用（不是 Windows Herdr Core 终端）"}`,
				`Agent 工具：${agentToolActive ? "已启用" : "未启用（被当前会话的工具设置排除，不会自动开启）"}`,
			].join("\n"), agentToolActive ? "info" : "warning");
		},
	});
}
