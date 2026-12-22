/** The Agent tool. Parameter names follow Claude Code; they are converted to this package's naming here and nowhere else. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import type { AgentSuite } from "../suite.ts";

const AGENT_INPUT_SCHEMA = Type.Object({
	description: Type.String({ minLength: 1, description: "A short (3-5 word) description of the task." }),
	prompt: Type.String({ minLength: 1, description: "The task for the agent. It starts with no knowledge of this conversation, so include everything it needs." }),
	subagent_type: Type.Optional(Type.String({ description: "The agent type to use. Defaults to Generalist." })),
	model: Type.Optional(Type.String({ description: "\"inherit\", an exact provider/model-id, or a configured alias. Omit to use the agent type's model, then the configured subagent default, then the caller's model." })),
	effort: Type.Optional(Type.String({ description: "Reasoning effort: off, minimal, low, medium, high, xhigh or max. Defaults to the agent type's, then this conversation's." })),
	run_in_background: Type.Optional(Type.Boolean({ description: "Defaults to true: return at once and receive the result later as a message. Set false to wait for the result." })),
	isolation: Type.Optional(Type.Literal("worktree", { description: "Run in a Git worktree. Changed worktrees are retained and returned in the result." })),
	name: Type.Optional(Type.String({ minLength: 1, description: "A name to address the agent by in SendMessage and TaskStop." })),
}, { additionalProperties: false });

/** What a card shows of an Agent call, under this package's own names. */
export interface AgentCallFields { description?: string; definitionName?: string; name?: string; prompt?: string; isolation?: "worktree"; }

/** Arguments that are still arriving from the model may lack any field. */
export function agentCallFields(args: unknown): AgentCallFields {
	const fields: Partial<Static<typeof AGENT_INPUT_SCHEMA>> = typeof args === "object" && args !== null ? args : {};
	return { description: fields.description, definitionName: fields.subagent_type, name: fields.name, prompt: fields.prompt,
		...(fields.isolation === "worktree" ? { isolation: fields.isolation } : {}) };
}

export function registerAgentTool(extensionApi: ExtensionAPI, suite: Pick<AgentSuite, "spawn">): void {
	extensionApi.registerTool({
		// Never callable from another tool, such as a codemode script: the launch and its result are shown as this tool's own card.
		name: "Agent", label: "Agent", parameters: AGENT_INPUT_SCHEMA, exposure: "model-only",
		description: "Launch an agent to handle a task in its own context. It works autonomously and returns one result; you do not see its intermediate steps. The available agent types are listed in the system prompt. Launch several agents in one response to run them in parallel.",
		async execute(_toolCallId, parameters, signal, onUpdate, context) {
			const result = await suite.spawn({
				onProgress: (record) => onUpdate?.({
					content: [{ type: "text", text: record.activity ?? "" }],
					details: { status: "running", agentId: record.id, name: record.name, agentType: record.definitionName, activity: record.activity, totalToolUseCount: record.toolCount, totalTokens: record.tokenCount, backend: record.backend, worktree: record.worktree, ...(record.sessionFile ? { sessionFile: record.sessionFile } : {}) },
				}),
				description: parameters.description, prompt: parameters.prompt, definitionName: parameters.subagent_type,
				model: parameters.model, effort: parameters.effort, background: parameters.run_in_background, name: parameters.name, isolation: parameters.isolation,
			}, context, signal);
			const { record } = result;
			if (result.launched) {
				return {
					content: [{ type: "text", text: `Agent "${record.name}" (${record.id}) is running in the background. Its result arrives as a message when it finishes; do not poll or guess it, and do not launch a replacement for it. Address it as "${record.id}" in SendMessage or TaskStop.` }],
					details: { status: "async_launched", agentId: record.id, name: record.name, agentType: record.definitionName, description: record.description, prompt: parameters.prompt, outputFile: record.outputFile, ...(record.sessionFile ? { sessionFile: record.sessionFile } : {}), resolvedModel: record.model, backend: record.backend, worktree: record.worktree },
				};
			}
			const { outcome } = result;
			const workspace = record.worktree?.state === "retained" ? `\n\nWorktree retained: ${record.worktree.path}\nBranch: ${record.worktree.branch}` : "";
			const body = [outcome.text, outcome.error].filter(Boolean).join("\n\n") + workspace;
			const note = outcome.partial ? "\n\n[The agent stopped at its turn limit. Send it a message with SendMessage to continue.]"
				: outcome.status === "completed" ? "" : `\n\n[The agent ${outcome.status}.]`;
			return {
				content: [{ type: "text", text: `${body.length ? body : "(no output)"}${note}\n\nagentId: ${record.id}` }],
				details: {
					status: outcome.status, agentId: record.id, name: record.name, agentType: record.definitionName, partial: outcome.partial === true,
					error: outcome.error,
					resolvedModel: record.model, totalToolUseCount: record.toolCount, totalTokens: record.tokenCount,
					totalDurationMs: (record.endedAt ?? Date.now()) - record.startedAt, outputFile: record.outputFile, ...(record.sessionFile ? { sessionFile: record.sessionFile } : {}), backend: record.backend,
					exitConfirmed: outcome.exitConfirmed, exitCode: outcome.exitCode, worktree: record.worktree,
				},
			};
		},
	});
}
