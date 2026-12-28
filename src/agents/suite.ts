/** Composition root of the agent suite: applies policy, coordinates in-process execution, and exposes the suite interface to tools, commands, and the Herdr bridge. */
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createAgentExecutor } from "./runtime/executor.ts";
import { registerConversationCards } from "./presentation/conversation-cards.ts";
import { createAgentPresenter } from "./presentation/presenter.ts";
import { registerAgentCommands } from "./commands/agent-commands.ts";
import { registerAgentMentions } from "./commands/agent-mentions.ts";
import type {
	AgentExecutor, McpAccess, McpSessionSnapshot, AgentMessage, AgentOutcome, AgentPresenter, AgentRecord, AgentSpec, ChildAgentBinding, SpawnRequest, SpawnResult, TeamContent, TeamContext, SuiteActions, SuiteSnapshot, ViewTarget,
} from "./contracts.ts";
import { DEFAULT_DEFINITION_NAME } from "./core/policy/builtin-definitions.ts";
import { findDefinition, parseSessionDefinitions, resolveDefinitions, type AgentDefinition } from "./core/policy/definitions.ts";
import { resolveMcpAccess, snapshotMcpSession, assertResumableMcpAccess, isMcpTool } from "./core/mcp/access.ts";
import { ParentWake } from "./core/parent-wake.ts";
import { AGENT_MESSAGE_TYPE, appendInbox, formatAgentMessage, MAIN_SENDER, takeInbox } from "./core/team/mailbox.ts";
import { TaskBoard } from "./core/team/task-board.ts";
import { addTeammate, approvedShutdown, closeTeam, initializeTeam, removeTeammate, sendTeamMessage, sessionTeam, teamInbox, TEAM_LEAD } from "./core/team/team.ts";
import { BOARD_TOOLS, registerBoardTools } from "./tools/task-board.ts";
import { deliverOutcome, writeOutputFile } from "./core/notifications.ts";
import { canSpawn, inheritableTools, resolveModel, resolveThinkingLevel, resolveToolSet } from "./core/policy/policy.ts";
import { readAgentRecords } from "./core/recovery.ts";
import { AgentRegistry, isTerminal, releaseSuiteState, suiteStateFor } from "./core/registry.ts";
import { createWorktree, finishWorktree } from "./core/worktree.ts";
import { buildSnapshot } from "./core/view-model.ts";
import { HerdrAgentBridge } from "./herdr/bridge.ts";
import { registerForeignToolGate } from "./core/policy/foreign-tool-gate.ts";
import { readAgentSettings, type AgentSettings } from "./settings.ts";
import { registerAgentTool } from "./tools/agent.ts";
import { registerListAgentsTool } from "./tools/list-agents.ts";
import { registerSendMessageTool } from "./tools/send-message.ts";
import { registerTaskStopTool } from "./tools/task-stop.ts";
import { registerWorktreeTools } from "./tools/worktree.ts";
import { WorkflowSuite } from "./workflow-suite.ts";
import { registerSessionAgent } from "./session-agent-suite.ts";
import { registerWorkflowTool } from "./tools/workflow.ts";
import { registerWorkflowCommands } from "./commands/workflow-commands.ts";
import { registerBatchCommand } from "./commands/batch-command.ts";
import { readWorkflowSettings } from "./core/workflow/settings.ts";
import { setBackgroundAgentCount } from "../shared/background-activity.ts";
import { isChildSessionContext } from "../shared/child-session-context.ts";

/** System prompt section that tells the model how to delegate. */
const AGENT_PROMPT_SECTION = "pi_tachikoma_agents";
const PRESENTER_UPDATE_DELAY_MS = 30;

export type { SpawnRequest, SpawnResult } from "./contracts.ts";

export interface SuiteRuntime {
	executor: AgentExecutor;
	presenters: AgentPresenter[];
}

function activeBackgroundAgentCount(records: readonly AgentRecord[]): number {
	let count = 0;
	for (const record of records) {
		if (record.backend !== "in-process" || record.kind === "workflow-agent") continue;
		if (record.state === "starting" || record.state === "running") count++;
	}
	return count;
}

export class AgentSuite implements SuiteActions {
	private registry: AgentRegistry | undefined;
	private readonly origin: Pick<AgentSpec, "id" | "name" | "kind" | "depth" | "tools" | "mcp"> | undefined;
	private context: ExtensionContext | undefined;
	private updateTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly extensionApi: ExtensionAPI;
	private pendingLaunches = 0;
	private readonly launchingNames = new Set<string>();
	private sessionMcp: McpAccess | undefined;
	private sessionMcpRestricted = false;
	/** --agent keeps its MCP boundary even when indirect/deferred tools later become active. */
	useSessionMcpAccess(access: McpAccess | undefined, restricted = true): void { this.sessionMcp = access; this.sessionMcpRestricted = restricted; }
	private teamTimer: ReturnType<typeof setInterval> | undefined;
	private cancelPollTimer: ReturnType<typeof setInterval> | undefined;
	private teamPumping = false;
	private boardRegistered = false;
	private team: TeamContext | undefined;
	private readonly worktreeFinalizers = new Map<string, Promise<void>>();
	private readonly changeListeners = new Set<() => void>();
	settings: AgentSettings;
	readonly runtime: SuiteRuntime;
	/** Everything that wakes the parent conversation goes through here, so nothing is queued after Pi's last look at its queue. */
	readonly wake: ParentWake;
	/** The `--agents` value and what it defines. A session definition replaces a file definition of the same name. */
	private sessionDefinitionsJson: string | undefined;
	private sessionDefinitions: AgentDefinition[] = [];

	constructor(extensionApi: ExtensionAPI, settings: AgentSettings, runtime: SuiteRuntime, origin?: Pick<AgentSpec, "id" | "name" | "kind" | "depth" | "tools" | "mcp">) {
		this.origin = origin;
		this.extensionApi = extensionApi;
		this.settings = settings;
		this.runtime = runtime;
		this.wake = new ParentWake(extensionApi);
	}

	subscribeChanges(listener: () => void): () => void {
		this.changeListeners.add(listener);
		return () => { this.changeListeners.delete(listener); };
	}

	/** Takes over the agents of this conversation, including ones started before a /reload. */
	async bind(context: ExtensionContext): Promise<void> {
		this.context = context;
		const stored = readAgentSettings(process.env, this.extensionApi.getSettings());
		this.settings = this.origin ? { ...stored, teams: false, tasks: false, maxDepth: this.settings.maxDepth } : stored;
		this.registry = new AgentRegistry(suiteStateFor(context.sessionManager.getSessionId()));
		this.team = sessionTeam(getAgentDir(), context.sessionManager.getSessionId());
		if (this.settings.teams) initializeTeam(this.team);
		if ((this.settings.teams || this.settings.tasks) && !this.boardRegistered) {
			registerBoardTools(this.extensionApi, () => new TaskBoard(this.team!.tasks));
			this.boardRegistered = true;
		}
		if (this.settings.teams || this.settings.tasks) {
			this.teamTimer = setInterval(() => { void this.pumpTeam(); }, 400);
			this.teamTimer.unref();
		}
		if (!this.origin) {
			this.cancelPollTimer = setInterval(() => { this.pollCancelRequests(); }, 100);
			this.cancelPollTimer.unref();
		}
		this.registry.bind((agentId, outcome) => { void this.settle(agentId, outcome); }, () => this.scheduleUpdate(), (record, text) => this.teammateIdle(record, text));
		for (const record of readAgentRecords(context.sessionManager.getSessionDir(), context.sessionManager.getSessionId())) {
			if (this.registry.get(record.id)) continue;
			this.registry.state.records.set(record.id, record);
			if (isTerminal(record.state)) continue;
			// The old foreground tool call no longer exists; its recovered result reaches this conversation.
			record.foreground = false;
			if (record.backend === "herdr") {
				this.registry.update(record, { state: "stopped", endedAt: record.endedAt ?? Date.now(), activity: undefined,
					error: "Legacy Herdr process agent is read-only and cannot be resumed." });
			} else {
				this.registry.update(record, { state: "stopped", endedAt: Date.now(), activity: undefined,
					error: "The parent process ended. Send a message to continue the saved conversation." });
			}
		}
		this.syncBackgroundCount();
		this.scheduleUpdate();
	}

	/** A reload keeps agents running for the next load. Anything else ends the ones that live in this process. */
	async unbind(reason: string): Promise<void> {
		const registry = this.registry;
		const sessionId = registry?.state.sessionId;
		this.wake.reset();
		clearInterval(this.teamTimer);
		this.teamTimer = undefined;
		clearInterval(this.cancelPollTimer);
		this.cancelPollTimer = undefined;
		if (this.updateTimer) clearTimeout(this.updateTimer);
		this.updateTimer = undefined;
		for (const presenter of this.runtime.presenters) presenter.dispose();
		if (!registry) return;
		if (reason !== "reload") {
			for (const record of registry.list()) {
				if (record.backend !== "in-process" || isTerminal(record.state)) continue;
				record.delivered = true;
				await registry.handle(record.id)?.stop().catch(() => undefined);
			}
			// An agent's outcome does not wait for its session to close; the end of the conversation does.
			await this.runtime.executor.closed?.();
			if (sessionId && !this.origin) setBackgroundAgentCount(sessionId, 0, this.extensionApi.events);
		}
		if (reason !== "reload" && this.team) closeTeam(this.team);
		registry.unbind();
		if (reason !== "reload") releaseSuiteState(registry.state.sessionId);
		this.registry = undefined;
		this.context = undefined;
	}

	/** Throws when the JSON is malformed; the definitions in use then stay as they were. */
	useSessionDefinitions(json: string | undefined): void {
		this.sessionDefinitions = json === undefined ? [] : parseSessionDefinitions(json);
		this.sessionDefinitionsJson = json;
	}

	definitions(context: ExtensionContext, includeHidden = false): AgentDefinition[] {
		return resolveDefinitions(context, this.sessionDefinitions).filter((definition) => includeHidden || !definition.hidden);
	}

	records(): AgentRecord[] {
		return this.requireRegistry().list();
	}

	snapshot(): SuiteSnapshot {
		const snapshot = buildSnapshot((this.registry?.list() ?? []).filter((record) => record.kind !== "workflow-agent"));
		if ((this.settings.tasks || this.settings.teams) && this.team) snapshot.tasks = new TaskBoard(this.team.tasks).list();
		return snapshot;
	}

	async spawn(request: SpawnRequest, context: ExtensionContext, signal?: AbortSignal, caller?: Pick<AgentSpec, "id" | "name" | "kind" | "depth" | "tools" | "mcp">, mcpSession?: McpSessionSnapshot): Promise<SpawnResult> {
		const registry = this.requireRegistry();
		if (signal?.aborted) throw new Error("Agent launch was cancelled.");
		caller ??= this.origin;
		if (caller && (!canSpawn(caller.depth, this.settings.maxDepth) || !caller.tools.includes("Agent") || !this.extensionApi.getActiveTools().includes("Agent"))) {
			throw new Error("Agent delegation is unavailable at this depth or under the caller's active tool policy.");
		}
		if (caller && request.kind === "fork") throw new Error("A child cannot fork another conversation.");
		const definition = this.resolveDefinition(request.definitionName, context);
		const activeOrdinary = registry.list().filter((record) => record.kind !== "workflow-agent" && !isTerminal(record.state)).length;
		if (!request.workflow && activeOrdinary + this.pendingLaunches >= this.settings.maxConcurrentAgents) {
			throw new Error(`Concurrent subagent limit reached (${this.settings.maxConcurrentAgents}). Do not retry now; continue once a running agent has finished.`);
		}
		this.pendingLaunches++;
		let preparing = true;
		let reservedName: string | undefined;
		try {
			if (request.name) {
				registry.assertNameFree(request.name);
				if (this.launchingNames.has(request.name)) throw new Error(`An agent named "${request.name}" is already starting. Choose another name.`);
				this.launchingNames.add(request.name);
				reservedName = request.name;
			}
			const cwd = resolve(context.cwd, definition.cwd ?? ".");
			if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`Agent working directory does not exist: ${cwd}`);
			const teamMember = !caller && this.settings.teams && context.mode === "tui" && Boolean(request.name) && !(request.isolation ?? definition.isolation) && (request.kind ?? "subagent") === "subagent";
			const kind = teamMember ? "teammate" : request.kind ?? "subagent";
			const backend = "in-process" as const;
			const executor = this.runtime.executor;
			// A fork is the conversation itself with its tools; a definition's servers are for agents started as that type.
			const parentMcp = caller ? caller.mcp : this.sessionMcp;
			const boundary = parentMcp ?? (caller || this.sessionMcpRestricted ? { servers: {}, allow: [], deny: [], reach: [], resourceTools: [], resourceServers: [], inheritedTools: [], namespaces: [] } : undefined);
			const mcp = kind === "fork" ? undefined : resolveMcpAccess(definition, mcpSession ?? snapshotMcpSession(this.extensionApi), boundary);
			const model = request.model ?? definition.model ?? (kind === "fork" ? "inherit" : this.settings.defaultModel);
			const spec: AgentSpec = {
				id: registry.newId(), name: request.name ?? definition.name, kind, definitionName: definition.name,
				description: request.description, prompt: request.prompt, instructions: definition.body || undefined,
				model: resolveModel(context, model, this.settings.modelAliases),
				thinkingLevel: resolveThinkingLevel(request.effort ?? definition.thinking, this.extensionApi.getThinkingLevel()),
				tools: resolveToolSet(inheritableTools(this.extensionApi).filter((name) => !caller || caller.tools.includes(name)), definition, Boolean(mcp)),
				cwd, depth: (caller?.depth ?? 0) + 1, maxDepth: this.settings.maxDepth, parentId: caller?.id, maxTurns: definition.maxTurns, color: definition.color,
				omitContextFiles: definition.omitContextFiles, skills: definition.skills, team: teamMember ? this.team : undefined,
				forkContext: kind === "fork" ? { entries: structuredClone(context.sessionManager.getBranch()), systemPrompt: context.getSystemPrompt(), parentSession: context.sessionManager.getSessionFile() } : undefined,
				projectTrusted: context.isProjectTrusted() && realpathSync(context.cwd) === realpathSync(cwd),
				directory: request.workflow?.directory ?? join(context.sessionManager.getSessionDir(), "subagents", context.sessionManager.getSessionId()),
				outputSchema: request.workflow?.schema, sessionDefinitions: this.sessionDefinitionsJson, mcp,
			};
			if ((request.isolation ?? definition.isolation) === "worktree") {
				spec.worktree = await createWorktree(cwd, spec.name);
				spec.cwd = spec.worktree.path;
				// The worktree is a different project path; Pi supplies its own trust decision there.
				spec.projectTrusted = false;
			}
			if (kind === "fork") spec.tools = [...inheritableTools(this.extensionApi)];
			if (!teamMember && kind !== "fork" && canSpawn(spec.depth, this.settings.maxDepth) && this.extensionApi.getActiveTools().includes("Agent")
				&& (!definition.tools || definition.tools.some((name) => name.toLowerCase() === "agent"))
				&& !definition.disallowedTools?.some((name) => name.toLowerCase() === "agent")) spec.tools.push("Agent");
			if (spec.tools.includes("Agent")) spec.childBinding = this.childBindingFor(spec);
			if (teamMember) {
				const active = new Set(this.extensionApi.getActiveTools());
				spec.tools = [...new Set([...spec.tools, ...["SendMessage", ...BOARD_TOOLS].filter((name) => active.has(name))])];
			}
			if (spec.outputSchema) spec.tools = [...new Set([...spec.tools, "StructuredOutput"])];
			if (spec.team) addTeammate(spec.team, { agentId: spec.id, name: spec.name, agentType: definition.name, backend });
			// Without a UI the session ends with its turn, so nothing could receive a later result.
			const foreground = request.workflow ? true : teamMember || definition.background === true ? false : request.background === false || !context.hasUI;
			const record = registry.create(spec, backend, foreground);
			if (reservedName) { this.launchingNames.delete(reservedName); reservedName = undefined; }
			this.pendingLaunches--;
			preparing = false;
			let handle;
			try { handle = await executor.start(spec, context); }
			catch (error) {
				if (spec.team) removeTeammate(spec.team, spec.id);
				if (spec.worktree) await finishWorktree(spec.worktree);
				registry.remove(record.id);
				throw error;
			}
			registry.attach(record, handle, foreground && !request.workflow ? signal : undefined);
			request.workflow?.onProgress({ agentId: record.id, transcriptFile: record.sessionFile, actualModel: record.model,
				actualEffort: record.thinkingLevel, ...(record.worktree ? { worktree: { ...record.worktree } } : {}) });
			let workflowTools = 0;
			const detachProgress = request.workflow ? handle.onEvent((event) => {
				if (event.type === "progress") request.workflow!.onProgress({ activity: true, waitingOnTool: event.waitingOnTool });
				else if (event.type === "tool") request.workflow!.onProgress({ toolCount: ++workflowTools });
				else if (event.type === "usage") request.workflow!.onProgress({ tokenCount: event.tokenCount, activity: true });
				else if (event.type === "session") request.workflow!.onProgress({ transcriptFile: event.sessionFile });
				else if (event.type === "configuration") request.workflow!.onProgress({ actualModel: event.model, actualEffort: event.thinkingLevel });
			}) : undefined;
			// The registry's own listener, attached above, has updated the record by the time this one runs.
			const detachCallerProgress = foreground && request.onProgress ? handle.onEvent((event) => {
				if (event.type === "tool" || event.type === "activity" || event.type === "usage" || event.type === "session" || event.type === "state") request.onProgress!(record);
			}) : undefined;
			this.extensionApi.events.emit("tachikoma:subagent-start", { id: record.id, name: record.name, kind, parentId: record.parentId });
			if (!foreground) return { launched: true, record };
			const stopOnAbort = (): void => { void handle.stop(); };
			signal?.addEventListener("abort", stopOnAbort, { once: true });
			if (signal?.aborted) stopOnAbort();
			try {
				const outcome = await handle.settled;
				await this.finishWorkspace(record);
				request.workflow?.onProgress({ actualModel: record.model, actualEffort: record.thinkingLevel,
					...(record.worktree ? { worktree: { ...record.worktree } } : {}),
					...(outcome.status !== "completed" ? { stopReason: outcome.status } : {}) });
				return { launched: false, record, outcome };
			}
			finally { signal?.removeEventListener("abort", stopOnAbort); detachProgress?.(); detachCallerProgress?.(); }
		} finally {
			if (reservedName) this.launchingNames.delete(reservedName);
			if (preparing) this.pendingLaunches--;
		}
	}

	/** A running agent is steered. A finished one starts a new background run with its earlier conversation. */
	async sendMessage(target: string, text: TeamContent, summary: string | undefined, context: ExtensionContext, from = MAIN_SENDER): Promise<{ record: AgentRecord; resumed: boolean }> {
		const registry = this.requireRegistry();
		const record = registry.find(target);
		if (record.backend === "herdr") {
			throw new Error(`Agent "${record.name}" (${record.id}) is a legacy Herdr process record and cannot be resumed.`);
		}
		if (record.team && !isTerminal(record.state)) {
			sendTeamMessage(record.team, from === MAIN_SENDER || from === "user" ? TEAM_LEAD : from, record.id, text, summary);
			return { record, resumed: false };
		}
		if (typeof text !== "string") throw new Error("Shutdown messages require a live teammate.");
		const message: AgentMessage = { from, text, summary };
		const live = registry.handle(record.id);
		if (live && !isTerminal(record.state)) {
			try {
				await live.deliver(message);
				return { record, resumed: false };
			} catch (error) {
				// The agent may have finished between the lookup and the delivery; then it is resumed below.
				if (registry.handle(record.id) === live) throw error;
			}
		}
		if (record.stoppedByUser && from !== "user") throw new Error(`Agent "${record.name}" (${record.id}) was cancelled by the user. A message does not resume it.`);
		// A saved MCP snapshot remains an upper bound, not permanent authority to reopen configured tools.
		const currentMcp = this.origin?.mcp ?? this.sessionMcp;
		const currentBoundary = currentMcp ?? (this.origin || this.sessionMcpRestricted ? { servers: {}, allow: [], deny: [], reach: [], resourceTools: [], resourceServers: [], inheritedTools: [], namespaces: [] } : undefined);
		const resumeSnapshot = snapshotMcpSession(this.extensionApi);
		assertResumableMcpAccess(record.name, record.mcp, resumeSnapshot, currentBoundary);
		// A nested saved run must also retain every recorded ancestor's MCP upper bound.
		const currentTools = new Set(inheritableTools(this.extensionApi));
		const callerLimits: Array<{ tools: string[] }> = this.origin ? [this.origin] : [];
		const visited = new Set<string>([record.id]);
		for (let parentId = record.parentId; parentId;) {
			if (visited.has(parentId)) throw new Error(`Agent "${record.name}": cannot prove the saved MCP caller lineage; currently unavailable.`);
			visited.add(parentId);
			const parent = registry.state.records.get(parentId);
			if (!parent) {
				if (record.mcp?.inheritedTools?.length || record.mcp && record.mcp.inheritedTools === undefined) throw new Error(`Agent "${record.name}": saved MCP caller is currently unavailable; cannot resume configured authorization.`);
				break;
			}
			callerLimits.push(parent);
			assertResumableMcpAccess(record.name, record.mcp, resumeSnapshot, parent.mcp ?? { servers: {}, allow: [], deny: [], reach: [], resourceTools: [], resourceServers: [], inheritedTools: [], namespaces: [] });
			parentId = parent.parentId;
		}
		const resumedTools = record.tools.filter((name) => record.mcp && isMcpTool(name) || record.mcp?.reach.includes(name) || record.mcp?.resourceTools.includes(name)
			|| name === "StructuredOutput" && Boolean(record.outputSchema)
			|| name === "Agent" && this.extensionApi.getActiveTools().includes(name) && callerLimits.every((caller) => caller.tools.includes(name))
			|| currentTools.has(name) && callerLimits.every((caller) => caller.tools.includes(name)));
		if (record.worktree?.state === "removed") {
			record.worktree = await createWorktree(record.worktree.repository, record.name);
			record.cwd = record.worktree.path;
		}
		this.worktreeFinalizers.delete(record.id);
		const previous = { state: record.state, endedAt: record.endedAt, foreground: record.foreground, delivered: record.delivered, error: record.error, tools: record.tools,
			runId: record.runId, stoppedByUser: record.stoppedByUser, cancelledByParent: record.cancelledByParent };
		registry.update(record, { tools: resumedTools, state: "starting", endedAt: undefined, foreground: false, delivered: false, error: undefined,
			runId: randomUUID(), stoppedByUser: undefined, cancelledByParent: undefined });
		const childBinding = resumedTools.includes("Agent") ? this.childBindingFor(record) : undefined;
		try {
			const handle = await this.runtime.executor.resume(record, message, context, childBinding);
			(registry.state.resumedHandles ??= new WeakSet()).add(handle);
			registry.attach(record, handle);
		} catch (error) {
			registry.update(record, previous);
			throw error;
		}
		return { record, resumed: true };
	}

	async stopAgent(target: string, byUser: boolean): Promise<{ record: AgentRecord; stopped: boolean; confirmed: boolean }> {
		const registry = this.requireRegistry();
		const record = registry.find(target);
		const handle = registry.handle(record.id);
		if (!handle || isTerminal(record.state)) return { record, stopped: false, confirmed: true };
		const previous = { delivered: record.delivered, stoppedByUser: record.stoppedByUser };
		// The caller is told directly; no result message follows a stop.
		record.delivered = true;
		if (byUser) record.stoppedByUser = true;
		try { await handle.stop(); }
		catch (error) {
			Object.assign(record, previous);
			throw error;
		}
		return { record, stopped: true, confirmed: isTerminal(record.state) };
	}

	async stop(agentId: string): Promise<void> {
		await this.stopAgent(agentId, true);
	}

	async interrupt(agentId: string): Promise<void> {
		await this.registry?.handle(agentId)?.interrupt();
	}

	async message(agentId: string, text: string): Promise<void> {
		if (!this.context) throw new Error("No active session.");
		await this.sendMessage(agentId, text, undefined, this.context, "user");
	}

	dismiss(agentId: string): void {
		this.registry?.remove(agentId);
	}

	/** Opens an agent transcript, workflow inspector, or list view in the Pi terminal UI. */
	async open(target: ViewTarget): Promise<boolean> {
		const context = this.context;
		if (!context) return false;
		const snapshot = this.snapshot();
		for (const presenter of this.runtime.presenters) {
			if (await presenter.open(target, snapshot, this, context)) return true;
		}
		return false;
	}

	/** Whether this session can interactively open modal views (for immediate remote-open validation). */
	hasInteractiveTui(): boolean {
		return Boolean(this.context && this.context.hasUI && this.context.mode === "tui");
	}

	/** Triggers a presentation refresh (for example after binding an external bridge that takes over the bottom panel). */
	refreshPresenters(): void {
		this.scheduleUpdate();
	}

	promptSection(context: ExtensionContext): string {
		const types = this.definitions(context).map((definition) => `- ${definition.name}: ${definition.description || "(no description)"}`);
		return [
			"Delegate self-contained work to agents with the Agent tool. Each agent has its own context and returns one result.",
			"Agent types (subagent_type):",
			...types,
			"Agents run in the background by default: the tool returns at once and the result arrives later as a message. Do not poll, wait in a loop or guess a result. Set run_in_background to false only when you need the result before you can continue.",
			"SendMessage steers a running agent or continues a finished one by its id or name. TaskStop stops one. ListAgents shows them.",
			...(this.settings.teams && !this.origin ? ["In an interactive team, Agent with a name creates a persistent teammate. Teammates keep their conversation when idle. Use TaskCreate/TaskUpdate/TaskGet/TaskList for shared work and dependencies. SendMessage may send a shutdown_request; only the teammate's matching shutdown_response approves its exit."] : []),
		].join("\n");
	}

	private resolveDefinition(name: string | undefined, context: ExtensionContext): AgentDefinition {
		const definitions = resolveDefinitions(context, this.sessionDefinitions);
		const wanted = name ?? DEFAULT_DEFINITION_NAME;
		const definition = findDefinition(definitions, wanted);
		if (!definition) throw new Error(`Unknown agent type "${wanted}". Available types: ${definitions.filter((candidate) => !candidate.hidden).map((candidate) => candidate.name).join(", ")}.`);
		if (definition.hidden) throw new Error(`Agent type "${definition.name}" disables model invocation.`);
		return definition;
	}

	private childBindingFor(spec: Pick<AgentSpec, "id" | "name" | "kind" | "depth" | "tools" | "mcp">): ChildAgentBinding {
		return {
			id: spec.id, name: spec.name, kind: spec.kind, depth: spec.depth,
			canDelegate: () => canSpawn(spec.depth, this.settings.maxDepth) && this.extensionApi.getActiveTools().includes("Agent"),
			spawn: (request, context, signal, mcpSession) => this.spawn({ ...request, background: false }, context, signal, spec, mcpSession),
		};
	}

	private async pumpTeam(): Promise<void> {
		if (this.teamPumping || !this.team || !this.context || !this.registry) return;
		this.teamPumping = true;
		try {
			this.scheduleUpdate();
			const team = this.team;
			for (const message of takeInbox(teamInbox(team, TEAM_LEAD))) {
				if (message.shutdownResponse?.approved && approvedShutdown(team, message.from, message.shutdownResponse.id)) {
					await this.stopAgent(message.from, false);
				}
				this.wake.send(() => this.extensionApi.sendMessage({ customType: AGENT_MESSAGE_TYPE, content: formatAgentMessage(message), display: true, details: { from: message.from, summary: message.summary } }, { triggerTurn: true, deliverAs: "followUp" }));
			}
			for (const record of this.registry.list().filter((record) => record.team && record.backend === "in-process" && !isTerminal(record.state))) {
				const handle = this.registry.handle(record.id);
				if (!handle) continue;
				const inbox = teamInbox(team, record.name);
				for (const message of takeInbox(inbox)) {
					try { await handle.deliver(message); }
					catch { appendInbox(inbox, message); }
				}
			}
		} catch (error) { this.context?.ui.notify(`Team mailbox: ${error instanceof Error ? error.message : String(error)}`, "error"); }
		finally { this.teamPumping = false; }
	}

	private teammateIdle(record: AgentRecord, text: string): void {
		this.extensionApi.events.emit("tachikoma:teammate-idle", { id: record.id, name: record.name, text });
		this.wake.send(() => this.extensionApi.sendMessage({ customType: "pi-tachikoma:teammate-idle", content: `${record.name} is idle.\n\n${text}`, display: true, details: { agentId: record.id } }, { triggerTurn: true, deliverAs: "followUp" }));
		if (record.team) {
			const next = new TaskBoard(record.team.tasks).claimNext(record.name);
			if (next) sendTeamMessage(record.team, TEAM_LEAD, record.id, `Task ${next.id} assigned: ${next.subject}\n\n${next.description}\n\nUse TaskUpdate to mark it completed when finished.`);
		}
	}

	private async settle(agentId: string, outcome: AgentOutcome): Promise<void> {
		const registry = this.registry;
		const record = registry?.get(agentId);
		if (!registry || !record) return;
		this.extensionApi.events.emit("tachikoma:subagent-stop", { id: record.id, name: record.name, kind: record.kind, status: outcome.status });
		registry.update(record, { state: outcome.status, endedAt: Date.now(), error: outcome.error, activity: undefined });
		writeOutputFile(record, outcome);
		const context = this.context;
		if (outcome.unreadMessages?.length && outcome.status === "completed" && !record.delivered && context) {
			// The agent ended before reading what it was sent, so its work is not finished: it continues with those messages.
			const text = outcome.unreadMessages.map((message) => message.text).join("\n\n");
			this.sendMessage(record.id, text, undefined, context, outcome.unreadMessages[0].from).catch(() => this.report(record, outcome));
			return;
		}
		await this.finishWorkspace(record);
		if (record.team) removeTeammate(record.team, record.id);
		this.report(record, outcome);
	}

	private finishWorkspace(record: AgentRecord): Promise<void> {
		if (!record.worktree) return Promise.resolve();
		let finishing = this.worktreeFinalizers.get(record.id);
		if (!finishing) {
			const worktree = record.worktree;
			finishing = finishWorktree(worktree).then((result) => {
				record.worktree = result;
				this.registry?.persist(record);
			});
			this.worktreeFinalizers.set(record.id, finishing);
		}
		return finishing;
	}

	/** Tells the parent conversation, unless its own tool call is waiting for the result or it was told already. */
	private report(record: AgentRecord, outcome: AgentOutcome): void {
		this.wake.send(() => {
			const registry = this.registry;
			if (!registry || record.foreground || record.delivered) return;
			// A session that was disposed without a shutdown event can no longer take messages; the result stays in its output file.
			try { deliverOutcome(this.extensionApi, record, outcome); }
			catch { return; }
			record.delivered = true;
			registry.persist(record);
		});
	}

	/** Honors cancel requests written by the ACP bridge next to a live subagent's metadata file. */
	private pollCancelRequests(): void {
		const registry = this.registry;
		if (!registry) return;
		for (const record of registry.list()) {
			const handle = registry.handle(record.id);
			if (!handle || isTerminal(record.state)) continue;
			const signalFile = join(record.directory, `agent-${record.id}.cancel`);
			try {
				if (!lstatSync(signalFile, { throwIfNoEntry: false })?.isFile()) continue;
				// Claim this request before reading it so cleanup cannot delete a newer cancel.
				const claimed = `${signalFile}.${randomUUID()}`;
				renameSync(signalFile, claimed);
				try {
					const stat = lstatSync(claimed);
					if (!stat.isFile() || stat.size > 4096) continue;
					const request = JSON.parse(readFileSync(claimed, "utf8"));
					if (request?.agentId !== record.id) continue;
					if (request.runId === undefined ? registry.state.resumedHandles?.has(handle) : request.runId !== record.runId) continue;
				} finally { unlinkSync(claimed); }
			} catch { continue; }
			void this.stopAgent(record.id, true).catch(() => undefined);
		}
	}

	private syncBackgroundCount(): void {
		if (this.origin || !this.registry) return;
		setBackgroundAgentCount(this.registry.state.sessionId, activeBackgroundAgentCount(this.registry.list()), this.extensionApi.events);
	}

	private scheduleUpdate(): void {
		this.syncBackgroundCount();
		for (const listener of [...this.changeListeners]) {
			try { listener(); } catch { /* A bridge/listener failure cannot detach agent lifecycle. */ }
		}
		if (this.updateTimer) return;
		this.updateTimer = setTimeout(() => {
			this.updateTimer = undefined;
			const context = this.context;
			if (!context) return;
			const snapshot = this.snapshot();
			// Pi invalidates a context when its session is replaced or disposed; a view of a gone session is not an error.
			for (const presenter of this.runtime.presenters) {
				try { presenter.update(snapshot, context); }
				catch (error) {
					// A view failure cannot detach the mailbox or lifecycle of the live session.
					try { context.ui.notify(`Agent view: ${error instanceof Error ? error.message : String(error)}`, "error"); }
					catch { /* Pi may have invalidated the old UI during a session switch. */ }
				}
			}
		}, PRESENTER_UPDATE_DELAY_MS);
		this.updateTimer.unref();
	}

	private requireRegistry(): AgentRegistry {
		if (!this.registry) throw new Error("The agent suite is not bound to a session yet.");
		return this.registry;
	}
}

/**
 * The agents entry. An agent's own session takes no part in delegation: an in-process one is marked
 * while it is built.
 */
export function registerAgents(extensionApi: ExtensionAPI): void {
	if (isChildSessionContext()) return;
	registerForeignToolGate(extensionApi);
	// Pi's settings cannot be read while extensions load; the suite reads them when a session starts.
	registerAgentSuite(extensionApi, readAgentSettings(process.env));
}

export function registerAgentSuite(extensionApi: ExtensionAPI, settings: AgentSettings, origin?: Pick<AgentSpec, "id" | "name" | "kind" | "depth" | "tools" | "mcp">): AgentSuite {
	let workflows: WorkflowSuite | undefined;
	const herdrBridge = !origin ? new HerdrAgentBridge() : undefined;
	const suite: AgentSuite = new AgentSuite(extensionApi, settings, {
		executor: createAgentExecutor(),
		presenters: [createAgentPresenter((): SuiteActions => suite, () => workflows, { hidePanel: () => herdrBridge?.isActive() === true })],
	}, origin);
	workflows = !origin ? new WorkflowSuite(extensionApi, suite) : undefined;
	if (herdrBridge) {
		suite.subscribeChanges(() => herdrBridge.sync());
		workflows?.subscribe(() => herdrBridge.sync());
	}
	extensionApi.on("session_start", async (_event, context) => {
		await suite.bind(context);
		if (workflows) {
			workflows.bind(context);
			if (!readWorkflowSettings(extensionApi.getSettings()).enabled) extensionApi.setActiveTools(extensionApi.getActiveTools().filter((name) => name !== "Workflow"));
		}
		if (herdrBridge) {
			const sessionId = context.sessionManager.getSessionId();
			herdrBridge.bind({
				sessionId: () => sessionId,
				agents: () => suite.records(),
				workflows: () => workflows?.list() ?? [],
				openAgent: async (agentId) => {
					if (!suite.hasInteractiveTui() || !suite.records().some((record) => record.id === agentId)) return false;
					void suite.open({ agent: agentId }).catch(() => undefined);
					return true;
				},
				openWorkflow: async (runId, agentIndex) => {
					if (!suite.hasInteractiveTui() || !workflows?.list().some((run) => run.id === runId)) return false;
					void suite.open({ workflow: runId, agentIndex }).catch(() => undefined);
					return true;
				},
				stopAgent: (agentId) => suite.stop(agentId),
				interruptAgent: (agentId) => suite.interrupt(agentId),
				messageAgent: (agentId, text) => suite.message(agentId, text),
				dismissAgent: (agentId) => suite.dismiss(agentId),
				pauseWorkflow: (runId) => workflows ? workflows.pause(runId) : { status: "unavailable", message: "Workflows are unavailable." },
				resumeWorkflow: (runId) => workflows ? workflows.resume(runId) : { status: "unavailable", message: "Workflows are unavailable." },
				stopWorkflow: (runId) => workflows ? workflows.stopWorkflow(runId) : Promise.resolve({ status: "unavailable", message: "Workflows are unavailable." }),
				skipWorkflowAgent: (runId, agentIndex) => workflows ? workflows.skipAgent(runId, agentIndex) : { status: "unavailable", message: "Workflows are unavailable." },
				retryWorkflowAgent: (runId, agentIndex) => workflows ? workflows.retryAgent(runId, agentIndex) : { status: "unavailable", message: "Workflows are unavailable." },
			});
			if (herdrBridge.isActive()) suite.refreshPresenters();
		}
	});
	extensionApi.on("session_shutdown", async (event) => {
		await herdrBridge?.unbind(event.reason);
		await workflows?.unbind(event.reason);
		await suite.unbind(event.reason);
	});
	extensionApi.on("before_agent_start", (event, context) => {
		event.systemPromptOptions.sections[AGENT_PROMPT_SECTION] = suite.promptSection(context);
	});
	registerAgentTool(extensionApi, suite);
	registerSendMessageTool(extensionApi, suite);
	if (workflows) {
		extensionApi.on("resources_discover", () => readWorkflowSettings(extensionApi.getSettings()).enabled
			? { skillPaths: [fileURLToPath(new URL("../../skills/workflow-authoring", import.meta.url))] } : undefined);
		extensionApi.on("before_agent_start", (event) => {
			if (!readWorkflowSettings(extensionApi.getSettings()).enabled) {
				extensionApi.setActiveTools(extensionApi.getActiveTools().filter((name) => name !== "Workflow"));
				event.systemPromptOptions.selectedTools = extensionApi.getActiveTools();
			}
		});
		if (readWorkflowSettings(undefined).enabled) registerWorkflowTool(extensionApi, workflows);
		registerWorkflowCommands(extensionApi, workflows);
	}
	// Bind journals/live engines before card/list subscriptions are attached at session_start.
	registerConversationCards(extensionApi, workflows);
	registerTaskStopTool(extensionApi, suite, workflows);
	registerListAgentsTool(extensionApi, suite);
	registerAgentCommands(extensionApi, suite);
	if (!origin) registerAgentMentions(extensionApi, suite);
	if (!origin) registerWorktreeTools(extensionApi);
	if (!origin) registerBatchCommand(extensionApi);
	// Last, so its session_start handler sees the tools the handlers above activate.
	if (!origin) registerSessionAgent(extensionApi, suite, process.argv.slice(2));
	return suite;
}
