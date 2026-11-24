/** Builds the Pi session an in-process agent runs in: same resources as the parent, bounded tools, its own transcript. */
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
	createAgentSession, createCodemodeExtension, createMcpExtension, createToolSearchExtension, DefaultResourceLoader, getAgentDir,
	SessionManager, SettingsManager, type AgentSession, type ExtensionContext, type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { applyAgentPrompt } from "../../domain/prompt-policy.ts";
import { compileOutputSchema } from "../../domain/workflow/output-schema.ts";
import { runInChildSessionContext } from "../../../shared/child-session-context.ts";
import { registerTeammateTools } from "../../tools/send-message.ts";
import { TEAM_LEAD } from "../../domain/team.ts";
import type { ChildAgentBinding, ForkContext, TeamContext, ThinkingLevel } from "../../contracts.ts";
import { registerAgentTool } from "../../tools/agent.ts";
import { AGENT_NOTICE } from "../../domain/agent-notice.ts";

export interface ChildSessionOptions {
	context: ExtensionContext;
	cwd: string;
	/** Exact `provider/model-id`, already validated. */
	model: string;
	thinkingLevel: ThinkingLevel;
	tools: string[];
	childBinding?: ChildAgentBinding;
	outputSchema?: Record<string, unknown>;
	instructions?: string;
	maxTurns?: number;
	omitContextFiles?: boolean;
	skills?: string[];
	team?: TeamContext;
	teamMemberName?: string;
	forkContext?: ForkContext;
	forkSystemPrompt?: string;
	projectTrusted: boolean;
	/** Transcript directory. */
	directory: string;
	/** Reopens this transcript instead of starting a new one. */
	sessionFile?: string;
}

export interface ChildSession {
	session: AgentSession;
	/** The run was cut off at the definition's turn limit. */
	turnLimitReached(): boolean;
	structuredOutput(): unknown;
}

/** Keeps the session inside its tool set, including tools reached indirectly, and counts turns against the limit. */
function agentPolicy(tools: string[], maxTurns: number | undefined, limit: { reached: boolean }, options: ChildSessionOptions): ExtensionFactory {
	const allowed = new Set(tools);
	return (extensionApi) => {
		const restrict = (): string[] => {
			const current = extensionApi.getActiveTools();
			const active = current.filter((name) => allowed.has(name));
			if (active.length !== current.length) extensionApi.setActiveTools(active);
			return active;
		};
		extensionApi.on("session_start", () => { restrict(); });
		extensionApi.on("before_agent_start", (event) => {
			event.systemPromptOptions.selectedTools = restrict();
			applyAgentPrompt(event.systemPromptOptions, { ...options, forkSystemPrompt: options.forkContext?.systemPrompt ?? options.forkSystemPrompt });
			if (options.childBinding?.canDelegate()) event.systemPromptOptions.sections.pi_cockpit_child_agents = "You may use Agent for a bounded nested task. Nested calls return their result directly; they cannot create a team or fork. Existing parent tool permissions still apply.";
		});
		extensionApi.on("turn_start", () => { restrict(); });
		extensionApi.on("tool_result", () => { restrict(); });
		extensionApi.on("tool_call", (event) => allowed.has(event.toolName) ? undefined
			: { block: true, reason: `${event.toolName} is outside this agent's tools.` });
		let turnCount = 0;
		extensionApi.on("turn_end", (event, context) => {
			turnCount++;
			// A turn that used tools is followed by another one; the limit ends the run there.
			if (maxTurns !== undefined && turnCount >= maxTurns && event.toolResults.length) {
				limit.reached = true;
				context.abort();
			}
		});
	};
}

export async function createChildSession(options: ChildSessionOptions): Promise<ChildSession> {
	const { context, cwd } = options;
	const separator = options.model.indexOf("/");
	const model = context.modelRegistry.find(options.model.slice(0, separator), options.model.slice(separator + 1));
	if (!model) throw new Error(`Model ${options.model} is no longer available.`);
	const agentDir = getAgentDir();
	const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: options.projectTrusted });
	const limit = { reached: false };
	const extensionFactories = [
		// The CLI supplies these built-ins; an SDK loader starts without them.
		{ name: "codemode", factory: createCodemodeExtension(), builtin: true, replaceable: true },
		{ name: "tool-search", factory: createToolSearchExtension(), builtin: true, replaceable: true },
		{ name: "mcp", factory: createMcpExtension(), builtin: true, replaceable: true },
		{ name: "pi-cockpit-agent-policy", factory: agentPolicy(options.tools, options.maxTurns, limit, options) },
	];
	if (options.team) {
		const team = options.team;
		extensionFactories.push({ name: "pi-cockpit-team", factory: (api) => {
			registerTeammateTools(api, team, options.teamMemberName ?? TEAM_LEAD);
		} });
	}
	if (options.childBinding?.canDelegate()) {
		const binding = options.childBinding;
		extensionFactories.push({ name: "pi-cockpit-nested-agent", factory: (api) => {
			registerAgentTool(api, { spawn: binding.spawn });
		} });
	}
	let structuredOutput: unknown;
	if (options.outputSchema) {
		const schema = compileOutputSchema(options.outputSchema);
		extensionFactories.push({ name: "pi-cockpit-structured-output", factory: (api) => {
			api.registerTool({ name: "StructuredOutput", label: "Structured output", description: "Return the final JSON value matching this schema: " + JSON.stringify(schema.source),
				parameters: Type.Object({ value: Type.Unknown() }, { additionalProperties: false }),
				async execute(_id, { value }) {
					if (value === undefined) throw new Error("StructuredOutput requires a JSON value.");
					const error = schema.check(value);
					if (error) throw new Error("Structured output does not match schema: " + error);
					structuredOutput = JSON.parse(JSON.stringify(value));
					return { content: [{ type: "text", text: "Structured result recorded. Finish this turn." }], details: { value } };
				},
			});
		} });
	}
	const loader = new DefaultResourceLoader({
		cwd, agentDir, settingsManager, noContextFiles: options.omitContextFiles,
		appendSystemPrompt: [AGENT_NOTICE, options.instructions, options.outputSchema ? "You must return your final result using StructuredOutput with a JSON value that satisfies its schema. After a successful call, finish your turn." : undefined].filter((text): text is string => Boolean(text)),
		extensionFactories,
	});
	mkdirSync(options.directory, { recursive: true });
	let sessionFile = options.sessionFile;
	if (!sessionFile && options.forkContext) {
		const id = randomUUID();
		sessionFile = join(options.directory, `${id}.jsonl`);
		const header = { type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd, parentSession: options.forkContext.parentSession };
		writeFileSync(sessionFile, [header, ...options.forkContext.entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n", { mode: 0o600 });
	}
	const sessionManager = sessionFile ? SessionManager.open(sessionFile, options.directory) : SessionManager.create(cwd, options.directory);
	// Pi exposes no accessor for the parent's model runtime. Without it the session builds its own
	// from stored and environment credentials, which lacks only a key passed on the parent's command line.
	const modelRuntime = (context.modelRegistry as unknown as { runtime?: NonNullable<Parameters<typeof createAgentSession>[0]>["modelRuntime"] }).runtime;
	const { session } = await runInChildSessionContext(async () => {
		await loader.reload();
		return createAgentSession({
			cwd, agentDir, model, thinkingLevel: options.thinkingLevel, tools: options.tools,
			resourceLoader: loader, sessionManager, settingsManager, ...(modelRuntime ? { modelRuntime } : {}),
		});
	});
	// session_start handlers run here; without it extensions never initialise.
	await runInChildSessionContext(() => session.bindExtensions({}));
	return { session, turnLimitReached: () => limit.reached, structuredOutput: () => structuredOutput };
}
