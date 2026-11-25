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
import type { ChildAgentBinding, ForkContext, McpAccess, TeamContext, ThinkingLevel } from "../../contracts.ts";
import { createMcpPolicy, isMcpTool, mcpPromptSection, registerInlineServers, sessionToolAllowlist, snapshotMcpSession } from "../../domain/mcp-access.ts";
import { assertInlineMcpNamesAvailable } from "../../domain/mcp-inline-conflicts.ts";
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
	mcp?: McpAccess;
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
	const mcp = createMcpPolicy(options.mcp);
	return (extensionApi) => {
		const namespace = (name: string) => extensionApi.getAllTools().find((tool) => tool.name === name)?.namespace;
		const permits = (name: string, input: unknown): boolean => options.mcp && isMcpTool(name)
			? mcp.permitsCall(name, input, namespace(name)) : allowed.has(name) || mcp.permitsCall(name, input, namespace(name));
		const restrict = (): string[] => {
			const current = extensionApi.getActiveTools();
			const active = current.filter((name) => options.mcp && isMcpTool(name) ? mcp.permitsTool(name, namespace(name)) : allowed.has(name) || mcp.permitsTool(name, namespace(name)));
			if (active.length !== current.length) extensionApi.setActiveTools(active);
			return active;
		};
		extensionApi.on("session_start", () => { restrict(); });
		extensionApi.on("before_agent_start", (event) => {
			event.systemPromptOptions.selectedTools = restrict();
			applyAgentPrompt(event.systemPromptOptions, { ...options, forkSystemPrompt: options.forkContext?.systemPrompt ?? options.forkSystemPrompt });
			if (options.mcp) event.systemPromptOptions.sections.pi_cockpit_mcp = mcpPromptSection(options.mcp);
			if (options.childBinding?.canDelegate()) event.systemPromptOptions.sections.pi_cockpit_child_agents = "You may use Agent for a bounded nested task. Nested calls return their result directly; they cannot create a team or fork. Existing parent tool permissions still apply.";
		});
		extensionApi.on("turn_start", () => { restrict(); });
		extensionApi.on("tool_result", () => { restrict(); });
		extensionApi.on("tool_call", (event) => permits(event.toolName, event.input) ? undefined
			: { block: true, reason: mcp.resourceHint(event.toolName) ?? `${event.toolName} is outside this agent's tools.` });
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

/**
 * The SDK's dispose does not close MCP transports. Only the built-in MCP instance belongs to this child;
 * file extensions can share module state with the parent through Pi's factory cache. Broadcasting quit
 * to them clears the parent's UI/web state as well. Use the public loaded-extension handlers to close
 * this session's connector, then invalidate the session. Never emit a synthetic global quit.
 */
export async function closeChildSession(session: AgentSession): Promise<void> {
	try {
		await session.abort().catch(() => undefined);
	} finally {
		try {
			const connector = session.resourceLoader.getExtensions().extensions.find((extension) => extension.path === "builtin:mcp");
			const context = session.extensionRunner.createContext();
			await Promise.allSettled((connector?.handlers.get("session_shutdown") ?? []).map(async (handler) => {
				await handler({ type: "session_shutdown", reason: "quit" }, context);
			}));
		} finally { session.dispose(); }
	}
}

export async function createChildSession(options: ChildSessionOptions): Promise<ChildSession> {
	const { context, cwd } = options;
	const separator = options.model.indexOf("/");
	const model = context.modelRegistry.find(options.model.slice(0, separator), options.model.slice(separator + 1));
	if (!model) throw new Error(`Model ${options.model} is no longer available.`);
	const agentDir = getAgentDir();
	assertInlineMcpNamesAvailable(options.mcp, agentDir, cwd, options.projectTrusted);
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
			registerAgentTool(api, { spawn: (request, context, signal) => binding.spawn(request, context, signal, snapshotMcpSession(api)) });
		} });
	}
	let structuredOutput: unknown;
	// A server of the agent's definition that Pi refuses is known only once the extensions have loaded.
	let mcpFailure: string | undefined;
	if (options.mcp) {
		const access = options.mcp;
		extensionFactories.push({ name: "pi-cockpit-mcp-servers", factory: (api) => { mcpFailure = registerInlineServers(api, access); } });
	}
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
		if (mcpFailure) throw new Error(mcpFailure);
		return createAgentSession({
			cwd, agentDir, model, thinkingLevel: options.thinkingLevel, tools: sessionToolAllowlist(options.tools, options.mcp),
			resourceLoader: loader, sessionManager, settingsManager, ...(modelRuntime ? { modelRuntime } : {}),
		});
	});
	// session_start handlers run here; without it extensions never initialise.
	try {
		if (options.mcp && !session.resourceLoader.getExtensions().extensions.some((extension) => extension.path === "builtin:mcp")) {
			throw new Error("This agent requires Pi's built-in MCP connector; it is disabled or replaced by another extension.");
		}
		await runInChildSessionContext(() => session.bindExtensions({}));
		if (options.mcp && Object.keys(options.mcp.servers).length) {
			const policy = createMcpPolicy(options.mcp);
			if (!options.mcp.reach.some((name) => session.getAllTools().some((tool) => tool.name === name && tool.reachesTools))
				&& options.mcp.reach.length && !session.getAllTools().some((tool) => tool.name.startsWith("mcp__") && policy.permitsTool(tool.name, tool.namespace))) {
				throw new Error("This agent's MCP tools require codemode or tool_search, but neither is available in this session.");
			}
		}
	} catch (error) {
		await closeChildSession(session);
		throw error;
	}
	return { session, turnLimitReached: () => limit.reached, structuredOutput: () => structuredOutput };
}
