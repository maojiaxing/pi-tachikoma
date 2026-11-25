/** Slash commands of the agent suite, named as in Claude Code. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentSuite } from "../suite.ts";

const SOURCE_LABELS = { builtin: "built-in", user: "user (~/.pi/agent/agents)", project: "project (.pi/agents)", cli: "this session (--agents)" };
const SEPARATOR = "  ·  ";
/** A titled, counted list, laid out as Claude Code's /list-agents prints one. */
const listing = (title: string, rows: string[]): string => `${title} (${rows.length}):\n${rows.map((row) => `  ${row}`).join("\n")}`;
const backendLabel = (backend: string): string => backend === "herdr" ? "Herdr terminal" : "in-process";

export function registerAgentCommands(extensionApi: ExtensionAPI, suite: AgentSuite): void {
	const agentRows = (): string[] => suite.records().map((record) =>
		[`[${record.state}]`, `${record.name} (${record.id})`, record.definitionName, backendLabel(record.backend), record.description].join(SEPARATOR));

	extensionApi.registerCommand("agents", {
		description: "List available agent types and where each is defined",
		handler: async (_arguments, context) => {
			const rows = suite.definitions(context).map((definition) => `${definition.name}${SEPARATOR}${SOURCE_LABELS[definition.source]}\n    ${definition.description || "(no description)"}`);
			context.ui.notify([
				listing("Agent types", rows), "",
				"Ask Pi to create or update agent types for you, or edit the files directly:",
				"  • .pi/agents/          (this project, when trusted)",
				"  • ~/.pi/agent/agents/  (all projects)",
			].join("\n"), "info");
		},
	});

	extensionApi.registerCommand("subtask", {
		description: "Send a subagent off with your full context; its result comes back here",
		handler: async (argumentsText, context) => {
			const prompt = argumentsText.trim();
			if (!prompt) { context.ui.notify("Usage: /subtask <task>", "warning"); return; }
			const result = await suite.spawn({ kind: "fork", description: prompt.slice(0, 80), prompt, background: true }, context);
			context.ui.notify(`⑂ forked ${result.record.name} (${result.record.id})`, "info");
		},
	});

	extensionApi.registerCommand("tasks", {
		description: suite.settings.teams || suite.settings.tasks ? "View shared team tasks (use /list-agents to list background agents)" : "View and manage everything running in the background",
		handler: async (_arguments, context) => {
			if (suite.settings.teams || suite.settings.tasks) {
				if (await suite.open({ list: "tasks" })) return;
				const tasks = suite.snapshot().tasks ?? [];
				context.ui.notify(tasks.length ? listing("Tasks", tasks.map((task) => [`[${task.status}]`, `#${task.id} ${task.subject}`, ...(task.owner ? [task.owner] : [])].join(SEPARATOR))) : "No tasks found", "info");
				return;
			}
			if (await suite.open({ list: "background" })) return;
			const rows = agentRows();
			context.ui.notify(rows.length ? listing("Background agents", rows) : "No tasks currently running", "info");
		},
	});

	for (const name of ["list-agents", "peers"]) {
		extensionApi.registerCommand(name, {
			description: name === "peers" ? "List subagents and teammates you can message (alias of /list-agents)" : "List subagents and teammates you can message",
			handler: async (_arguments, context) => {
				const rows = agentRows();
				context.ui.notify(rows.length ? listing("Agents", rows) : "No subagents or teammates.", "info");
			},
		});
	}

	extensionApi.registerCommand("agent-backend", {
		description: "Show which backend runs agents",
		handler: async (_arguments, context) => {
			// A tool list given on the command line, or a role's own, can leave the Agent tool out.
			const agentToolActive = extensionApi.getActiveTools().includes("Agent");
			context.ui.notify([
				`Current agent backend: ${suite.settings.backend} (Herdr backend ${suite.backends.herdrAvailable ? "available" : "unavailable: not a Windows Herdr Core terminal"})`,
				`  Subagents and teammates${SEPARATOR}${backendLabel(suite.backendFor("subagent"))}`,
				`  Forks and workflow agents${SEPARATOR}${backendLabel(suite.backendFor("fork"))}`,
				`  Agent tool${SEPARATOR}${agentToolActive ? "enabled" : "disabled (excluded by this session's tool settings; it is not turned on automatically)"}`,
			].join("\n"), agentToolActive ? "info" : "warning");
		},
	});
}
