/** The two abstractions every backend implements, and the data they exchange with the domain layer. Types only. */
import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";

/** Historical persisted records may carry "herdr"; all live execution is in-process. */
export type BackendKind = "in-process" | "herdr";
export type AgentKind = "subagent" | "fork" | "teammate" | "workflow-agent";
export type AgentState = "starting" | "running" | "idle" | "interrupted" | "completed" | "failed" | "stopped";
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type DefinitionSource = "builtin" | "user" | "project" | "cli";

export interface SpawnRequest {
	description: string; prompt: string; definitionName?: string; model?: string; effort?: string; background?: boolean; name?: string;
	kind?: "subagent" | "fork" | "workflow-agent"; isolation?: "worktree";
	/** Called while the caller waits for the result, whenever the agent's activity or counts change. */
	onProgress?(record: AgentRecord): void;
	workflow?: { directory: string; schema?: Record<string, unknown>; onProgress(progress: AgentProgress): void };
}
export type SpawnResult = { launched: true; record: AgentRecord } | { launched: false; record: AgentRecord; outcome: AgentOutcome };
export interface AgentProgress {
	agentId?: string; transcriptFile?: string; toolCount?: number; tokenCount?: number; activity?: boolean; waitingOnTool?: boolean;
	/** Effective child configuration and an owned-workspace snapshot, never part of its output value. */
	actualModel?: string; actualEffort?: string; worktree?: WorktreeRecord;
	stopReason?: "skipped" | "stopped" | "interrupted" | "failed";
}
export interface ChildAgentBinding {
	id: string; name: string; kind: AgentKind; depth: number;
	canDelegate(): boolean;
	spawn(request: SpawnRequest, context: ExtensionContext, signal?: AbortSignal, mcpSession?: McpSessionSnapshot): Promise<SpawnResult>;
}

export interface TeamContext { name: string; sessionId: string; directory: string; tasks: string; }
export type TeamContent = string | { type: "shutdown_request"; reason?: string } | { type: "shutdown_response"; requestId: string; approve: boolean; reason?: string };

export interface WorktreeRecord {
	path: string;
	branch: string;
	repository: string;
	baseCommit: string;
	state: "active" | "retained" | "removed";
}

/** A copied, read-only workspace identity. Availability belongs to the presentation data source. */
export interface AgentWorktreeView {
	readonly path: string;
	readonly branch: string;
	readonly repository: string;
	readonly baseRef: string;
	readonly recordState: WorktreeRecord["state"];
}

/**
 * The MCP scope of an agent: configured references stay inside its caller's authority. Only an
 * explicitly new inline server may go past the caller's tools. Plain data, so a backend can hand it to another process.
 */
/** Public Pi registry captured at the actual caller; never inferred from a prompt. */
export interface McpSessionSnapshot {
	tools: Array<{ name: string; exposure: string; namespace?: { name: string; aliases?: readonly string[] } }>;
	activeTools: string[];
	registeredServers: string[];
}

export interface McpAccess {
	/** Servers the definition defines inline, by name, as it wrote them. They exist only in the agent's own session. */
	servers: Record<string, Record<string, unknown>>;
	/** Entries, as in a `tools` list, for the MCP tools the agent may call. */
	allow: string[];
	/** The definition's `disallowedTools`, which win over `allow`. */
	deny: string[];
	/** Tools through which Pi reaches MCP tools that are not declared to the model. */
	reach: string[];
	/** Resource tools the agent may use, and the only servers it may name in them. */
	resourceTools: string[];
	resourceServers: string[];
	/** Exact parent-authorized registered tools; configured references cannot exceed this set. */
	inheritedTools?: string[];
	/** Authoritative namespaces, including tools with truncated/hashed names. */
	namespaces?: string[];
	/** Only explicitly new inline namespaces may exceed inheritedTools. Other servers can reconnect inherited configs. */
	introducedNamespaces?: string[];
}

export interface ForkContext {
	entries: SessionEntry[];
	systemPrompt: string;
	parentSession?: string;
}

/** Everything a backend needs to start one agent. Policy has already been applied; backends decide nothing. */
export interface AgentSpec {
	id: string;
	name: string;
	kind: AgentKind;
	definitionName: string;
	description: string;
	prompt: string;
	/** The definition's body. Appended to the agent's system prompt. */
	instructions?: string;
	/** Exact `provider/model-id`. */
	model: string;
	thinkingLevel: ThinkingLevel;
	tools: string[];
	cwd: string;
	/** Layers below the main conversation; the main conversation's own agents are at 1. */
	depth: number;
	maxDepth?: number;
	parentId?: string;
	maxTurns?: number;
	omitContextFiles?: boolean;
	skills?: string[];
	worktree?: WorktreeRecord;
	team?: TeamContext;
	forkContext?: ForkContext;
	projectTrusted: boolean;
	color?: string;
	/** Where the agent's transcript and artifacts are kept. */
	directory: string;
	/** Live caller binding. Never serialized with the agent's metadata. */
	childBinding?: ChildAgentBinding;
	outputSchema?: Record<string, unknown>;
	/** The session's `--agents` value. An agent that delegates from another process resolves the same agent types from it. */
	sessionDefinitions?: string;
	mcp?: McpAccess;
}

/** Persisted state of one agent. One record covers every run of the agent, including resumed ones. */
export interface AgentRecord {
	version: 1;
	id: string;
	/** Changes on resume even though the agent id and transcript stay the same. */
	runId?: string;
	name: string;
	kind: AgentKind;
	backend: BackendKind;
	definitionName: string;
	description: string;
	model: string;
	thinkingLevel: ThinkingLevel;
	tools: string[];
	cwd: string;
	depth: number;
	maxDepth?: number;
	parentId?: string;
	maxTurns?: number;
	omitContextFiles?: boolean;
	skills?: string[];
	worktree?: WorktreeRecord;
	team?: TeamContext;
	outputSchema?: Record<string, unknown>;
	mcp?: McpAccess;
	/** The inherited system prompt, retained when a fork is resumed. */
	forkSystemPrompt?: string;
	instructions?: string;
	projectTrusted: boolean;
	color?: string;
	directory: string;
	sessionFile?: string;
	outputFile: string;
	state: AgentState;
	startedAt: number;
	endedAt?: number;
	/** The caller awaits this run's result instead of receiving a notification. */
	foreground: boolean;
	/** Set when the user, not the model, stopped the agent. Such an agent is not resumed by a model's message. */
	stoppedByUser?: boolean;
	/** The caller cancelled this foreground run; a later message may still resume it. */
	cancelledByParent?: boolean;
	/** The latest outcome has reached the parent conversation. */
	delivered?: boolean;
	idleSince?: number;
	activity?: string;
	toolCount: number;
	tokenCount: number;
	error?: string;
}

export interface AgentOutcome {
	status: "completed" | "failed" | "stopped";
	text: string;
	/** The agent stopped at its turn limit; its work can be continued by resuming it. */
	partial?: boolean;
	error?: string;
	structuredOutput?: unknown;
	/** Messages that were accepted for the agent but had not been read when it ended. */
	unreadMessages?: AgentMessage[];
	/** Set by a backend that runs the agent as a process: whether its exit was observed, and with which code. */
	exitConfirmed?: boolean;
	exitCode?: number;
}

export type AgentEvent =
	| { type: "progress"; waitingOnTool?: boolean }
	| { type: "idle"; text: string }
	| { type: "state"; state: AgentState }
	| { type: "activity"; activity: string }
	| { type: "tool"; toolName: string }
	| { type: "usage"; tokenCount: number; toolCount?: number }
	| { type: "session"; sessionFile: string }
	| { type: "configuration"; model?: string; thinkingLevel?: ThinkingLevel };

export interface AgentMessage {
	/** Display name of the sender: `main`, or an agent's name. */
	from: string;
	text: string;
	shutdownResponse?: { id: string; approved: boolean };
	summary?: string;
}

/** Control over one running agent. */
export interface AgentHandle {
	readonly id: string;
	/** Steers the current turn, or continues an idle agent with a new one. */
	deliver(message: AgentMessage): Promise<void>;
	/** Ends the current turn and keeps the agent. */
	interrupt(): Promise<void>;
	/**
	 * Ends the agent. Resolves once its exit is confirmed. For an agent whose process was never confirmed
	 * to exist it resolves once the stop is recorded, and `settled` follows if the process ever appears.
	 */
	stop(): Promise<void>;
	readonly settled: Promise<AgentOutcome>;
	onEvent(listener: (event: AgentEvent) => void): () => void;
}

/** Functional abstraction: how an agent runs. */
export interface AgentExecutor {
	start(spec: AgentSpec, context: ExtensionContext): Promise<AgentHandle>;
	/** Starts a new run of a settled agent with its earlier conversation, under the same id. */
	resume(record: AgentRecord, message: AgentMessage, context: ExtensionContext, childBinding?: ChildAgentBinding): Promise<AgentHandle>;
	/** Resolves once the sessions of the agents that have ended are closed, with what they started. */
	closed?(): Promise<void>;
}

export interface AgentView {
	id: string;
	name: string;
	backend: BackendKind;
	kind: AgentKind;
	definitionName: string;
	description: string;
	color?: string;
	model: string;
	parentId?: string;
	depth: number;
	descendantCount: number;
	idleSince?: number;
	state: AgentState;
	partial?: boolean;
	activity?: string;
	toolCount: number;
	tokenCount: number;
	startedAt: number;
	endedAt?: number;
	error?: string;
	sessionFile?: string;
	readonly worktree?: AgentWorktreeView;
}

/** The registry snapshot. Presenters may enrich copied data with external observations, never mutate records. */
export interface SuiteSnapshot {
	agents: AgentView[];
	tasks?: Array<{ id: string; subject: string; description: string; activeForm?: string; status: "pending" | "in_progress" | "completed"; owner?: string; blockedBy: string[] }>;
}

export type ViewTarget = { agent: string } | { workflow: string; agentIndex?: number } | { list: "background" | "agents" | "tasks" };

/** What a user can do from any view. Presenters call these; they never reach an executor. */
export interface SuiteActions {
	stop(agentId: string): Promise<void>;
	interrupt(agentId: string): Promise<void>;
	message(agentId: string, text: string): Promise<void>;
	dismiss(agentId: string): void;
	open(target: ViewTarget): Promise<boolean>;
}

/** Presentation abstraction: how agents are shown, and how the user reaches them. */
export interface AgentPresenter {
	/** Called on every change of the snapshot. */
	update(snapshot: SuiteSnapshot, context: ExtensionContext): void;
	/** Shows the target. Returns false when this presenter does not own it. */
	open(target: ViewTarget, snapshot: SuiteSnapshot, actions: SuiteActions, context: ExtensionContext): Promise<boolean>;
	dispose(): void;
}
