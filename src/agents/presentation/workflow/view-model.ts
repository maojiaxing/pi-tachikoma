/** Pure workflow inspection data. Records remain authoritative; no event log, filesystem or live handles here. */
import { isWorkflowFinished, type WorkflowAgentRecord, type WorkflowAgentState, type WorkflowRecord, type WorkflowState, type WorkflowStopReason } from "../../core/workflow/run-record.ts";
import { buildWorktreeView, type WorktreeView } from "../worktree/view.ts";

export const WORKFLOW_FILTERS = ["all", "running", "queued", "done", "failed", "blocked", "skipped", "interrupted"] as const;
export type WorkflowFilter = typeof WORKFLOW_FILTERS[number];
export type WorkflowAgentStatus = Exclude<WorkflowFilter, "all">;
export interface WorkflowSelectionValue {
	readonly requested?: string;
	readonly actual?: string;
	readonly mismatch: boolean;
	readonly label: string;
}
export interface WorkflowTimingView {
	readonly elapsedMs?: number;
	/** Absent when an old journal did not record pause timing. */
	readonly pausedMs?: number;
	readonly activeMs?: number;
}
export interface WorkflowAgentCapabilities {
	readonly skipAgent: boolean;
	readonly retryAgent: boolean;
	readonly openConversation: boolean;
	readonly workspace: boolean;
}
export interface WorkflowAgentView {
	readonly runId: string;
	/** Execution identity, never the filtered/sorted UI position. */
	readonly index: number;
	readonly label: string;
	readonly phase: string;
	readonly prompt: string;
	readonly agentType?: string;
	readonly state: WorkflowAgentState;
	readonly status: WorkflowAgentStatus;
	readonly statusLabel: string;
	readonly stopReason?: WorkflowStopReason;
	readonly blockedReason?: string;
	readonly attempts?: number;
	readonly startedAt?: number;
	readonly endedAt?: number;
	readonly toolCount: number;
	readonly tokenCount: number;
	readonly model: WorkflowSelectionValue;
	readonly effort: WorkflowSelectionValue;
	readonly timing: WorkflowTimingView;
	readonly replayed: boolean;
	readonly replayNotice?: "from resume journal";
	readonly transcriptFile?: string;
	readonly result?: unknown;
	readonly error?: string;
	readonly worktree?: WorktreeView;
	readonly capabilities: WorkflowAgentCapabilities;
}
export type WorkflowStatusCounts = Readonly<Record<WorkflowFilter, number>>;
export interface WorkflowCounts {
	readonly total: number;
	readonly done: number;
	readonly finished: number;
	readonly started: number;
	readonly replayed: number;
	readonly status: WorkflowStatusCounts;
	readonly states: Readonly<Record<WorkflowAgentState, number>>;
}
export interface WorkflowPhaseView {
	readonly id: string;
	readonly title: string;
	readonly status: "running" | "queued" | "done" | "failed" | "blocked" | "interrupted";
	readonly agents: readonly WorkflowAgentView[];
	readonly counts: WorkflowCounts;
}
export interface WorkflowScaleView {
	readonly scheduledAgents: number;
	readonly startedAgents: number;
	readonly tokenCount: number;
	readonly projectedTokenCount: number;
	readonly basis: "observed" | "assumed" | "recorded";
	readonly agentCap: number;
	readonly tokenCap: number;
	readonly warning?: "agents" | "tokens" | "both";
	readonly hint?: string;
}
export interface WorkflowView {
	readonly id: string;
	readonly taskId: string;
	readonly name: string;
	readonly description: string;
	readonly state: WorkflowState;
	readonly stopReason?: WorkflowStopReason;
	readonly resumeFromRunId?: string;
	readonly agents: readonly WorkflowAgentView[];
	readonly phases: readonly WorkflowPhaseView[];
	readonly counts: WorkflowCounts;
	readonly filters: Readonly<Record<WorkflowFilter, readonly WorkflowAgentView[]>>;
	readonly toolCount: number;
	readonly tokenCount: number;
	readonly replayedTokenCount: number;
	readonly timing: WorkflowTimingView;
	readonly scale: WorkflowScaleView;
	readonly logs: readonly Readonly<{ at: number; text: string }>[];
	readonly result?: unknown;
	readonly error?: string;
	readonly capabilities: Readonly<{ pause: boolean; resume: boolean; stopWorkflow: boolean; saveWorkflow: boolean }>;
}
export interface WorkflowViewAvailability {
	/** Supplied by the composition root. A running journal alone is not evidence of a live engine. */
	readonly live?: boolean;
	readonly canSave?: boolean;
	/** Supplied by refreshed transcript caches, not merely the presence of a path in a journal. */
	readonly readableTranscripts?: readonly number[];
}

export function workflowAgentStatus(call: WorkflowAgentRecord): WorkflowAgentStatus {
	if (call.state === "completed" || call.state === "replayed") return "done";
	if (["failed", "stopped"].includes(call.state) && call.stopReason === "skipped") return "skipped";
	if (["queued", "failed", "stopped"].includes(call.state) && call.blockedReason?.trim()) return "blocked";
	if (call.state === "stopped" || call.state === "failed" && ["stopped", "interrupted"].includes(call.stopReason ?? "")) return "interrupted";
	return call.state;
}
function statusLabel(call: WorkflowAgentRecord, status: WorkflowAgentStatus): string {
	if (call.state === "replayed") return "Replayed";
	// The interrupted filter contains stopped agents too; never relabel an unexplained stop as skipped/blocked.
	if (status === "interrupted" && call.stopReason !== "interrupted") return "Stopped";
	return { running: "Running", queued: "Queued", done: "Done", failed: "Failed", blocked: "Blocked", skipped: "Skipped", interrupted: "Interrupted" }[status];
}
function selection(requested: string | undefined, actual: string | undefined): WorkflowSelectionValue {
	const mismatch = requested !== undefined && actual !== undefined && requested !== actual;
	return Object.freeze({ ...(requested !== undefined ? { requested } : {}), ...(actual !== undefined ? { actual } : {}), mismatch,
		label: actual === undefined ? "unknown" + (requested !== undefined ? " (requested " + requested + ")" : "")
			: actual + (mismatch ? " (asked " + requested + ")" : "") });
}
function timing(record: { startedAt?: number; endedAt?: number; pausedMs?: number; pausedSince?: number }, nowMs: number): WorkflowTimingView {
	if (record.startedAt === undefined) return Object.freeze({});
	const end = record.endedAt ?? nowMs;
	const elapsedMs = Math.max(0, end - record.startedAt);
	const known = record.pausedMs !== undefined || record.pausedSince !== undefined;
	const pausedMs = Math.max(0, record.pausedMs ?? 0) + (record.pausedSince === undefined ? 0 : Math.max(0, end - Math.max(record.startedAt, record.pausedSince)));
	return Object.freeze({ elapsedMs, ...(known ? { pausedMs, activeMs: Math.max(0, elapsedMs - pausedMs) } : {}) });
}
function copiedValue(value: unknown): unknown {
	// Result is JSON data from the worker/journal. A view may not hand mutable business output to a component.
	const copy: unknown = structuredClone(value);
	function freeze(item: unknown): void {
		if (item && typeof item === "object" && !Object.isFrozen(item)) {
			for (const child of Object.values(item)) freeze(child);
			Object.freeze(item);
		}
	}
	freeze(copy);
	return copy;
}
function counts(agents: readonly WorkflowAgentView[]): WorkflowCounts {
	const status: Record<WorkflowFilter, number> = { all: agents.length, running: 0, queued: 0, done: 0, failed: 0, blocked: 0, skipped: 0, interrupted: 0 };
	const states: Record<WorkflowAgentState, number> = { queued: 0, running: 0, completed: 0, failed: 0, stopped: 0, replayed: 0 };
	for (const call of agents) { status[call.status]++; states[call.state]++; }
	return Object.freeze({ total: agents.length, done: status.done, finished: agents.filter((call) => ["completed", "failed", "stopped", "replayed"].includes(call.state)).length,
		started: agents.filter((call) => call.startedAt !== undefined).length, replayed: states.replayed,
		status: Object.freeze(status), states: Object.freeze(states) });
}
function phaseStatus(agents: readonly WorkflowAgentView[]): WorkflowPhaseView["status"] {
	if (agents.some((call) => call.status === "running")) return "running";
	if (agents.some((call) => call.status === "failed")) return "failed";
	if (agents.some((call) => call.status === "blocked")) return "blocked";
	if (agents.some((call) => call.status === "queued") || agents.length === 0) return "queued";
	if (agents.some((call) => ["skipped", "interrupted"].includes(call.status))) return "interrupted";
	return "done";
}
function scale(agents: readonly WorkflowAgentView[], finished: boolean): WorkflowScaleView {
	const fresh = agents.filter((call) => !call.replayed);
	const startedAgents = fresh.filter((call) => call.startedAt !== undefined || call.state === "running").length;
	const tokenCount = fresh.reduce((total, call) => total + call.tokenCount, 0);
	const basis = finished ? "recorded" : startedAgents > 0 ? "observed" : "assumed";
	const projectedTokenCount = finished ? tokenCount : Math.max(tokenCount, Math.round((startedAgents > 0 ? tokenCount / startedAgents : 70_000) * fresh.length));
	const agentCap = 25, tokenCap = 1_500_000;
	const overAgents = fresh.length > agentCap, overTokens = projectedTokenCount > tokenCap || tokenCount > tokenCap;
	const warning = overAgents && overTokens ? "both" : overAgents ? "agents" : overTokens ? "tokens" : undefined;
	return Object.freeze({ scheduledAgents: fresh.length, startedAgents, tokenCount, projectedTokenCount, basis, agentCap, tokenCap,
		...(warning ? { warning, hint: fresh.length + " agents · " + projectedTokenCount + (basis === "recorded" ? " recorded tokens" : " projected tokens")
			+ (basis === "assumed" ? " (assumes 70,000 tokens per agent; not measured usage)" : "") } : {}) });
}

/** Safe for historical journals with only (record, nowMs); callers explicitly opt in to live/readable actions. */
export function buildWorkflowView(record: WorkflowRecord, nowMs: number, availability: WorkflowViewAvailability = {}): WorkflowView {
	const live = availability.live === true && !isWorkflowFinished(record.state) && record.state !== "stopping";
	const transcripts = new Set(availability.readableTranscripts);
	const agents: readonly WorkflowAgentView[] = Object.freeze([...record.agents].sort((left, right) => left.index - right.index).map((call) => {
		const status = workflowAgentStatus(call);
		return Object.freeze({ runId: record.id, index: call.index, label: call.label, phase: call.phase || "Agents", prompt: call.prompt,
			...(call.options.agentType !== undefined ? { agentType: call.options.agentType } : {}), state: call.state, status, statusLabel: statusLabel(call, status),
			...(call.stopReason !== undefined ? { stopReason: call.stopReason } : {}), ...(call.blockedReason !== undefined ? { blockedReason: call.blockedReason } : {}),
			...(call.attempts !== undefined ? { attempts: call.attempts } : {}),
			...(call.startedAt !== undefined ? { startedAt: call.startedAt } : {}), ...(call.endedAt !== undefined ? { endedAt: call.endedAt } : {}),
			toolCount: call.toolCount, tokenCount: call.tokenCount,
			model: selection(call.options.model, call.actualModel), effort: selection(call.options.effort, call.actualEffort),
			timing: call.endedAt === undefined && (isWorkflowFinished(record.state) || ["completed", "failed", "stopped", "replayed"].includes(call.state)) ? Object.freeze({}) : timing(call, nowMs),
			replayed: call.state === "replayed", ...(call.state === "replayed" ? { replayNotice: "from resume journal" as const } : {}),
			...(call.transcriptFile !== undefined ? { transcriptFile: call.transcriptFile } : {}),
			...(call.result !== undefined ? { result: copiedValue(call.result) } : {}), ...(call.error !== undefined ? { error: call.error } : {}),
			...(call.worktree ? { worktree: buildWorktreeView(call.worktree) } : {}),
			capabilities: Object.freeze({ skipAgent: live && ["queued", "running"].includes(call.state),
				retryAgent: live && call.state === "running" && (call.attempts ?? 0) < 6,
				openConversation: call.transcriptFile !== undefined && transcripts.has(call.index), workspace: call.worktree !== undefined }),
		});
	}));
	const titles = [...new Set([...record.meta.phases, ...agents.map((call) => call.phase)])];
	const phases = Object.freeze(titles.map((title) => {
		const children = Object.freeze(agents.filter((call) => call.phase === title));
		return Object.freeze({ id: record.id + ":phase:" + title, title, status: phaseStatus(children), agents: children, counts: counts(children) });
	}));
	const filters = Object.freeze(Object.fromEntries(WORKFLOW_FILTERS.map((filter) => [filter, filter === "all" ? agents : Object.freeze(agents.filter((call) => call.status === filter))])) as Record<WorkflowFilter, readonly WorkflowAgentView[]>);
	return Object.freeze({ id: record.id, taskId: record.taskId, name: record.meta.name, description: record.meta.description, state: record.state,
		...(record.stopReason !== undefined ? { stopReason: record.stopReason } : {}), ...(record.resumeFromRunId !== undefined ? { resumeFromRunId: record.resumeFromRunId } : {}),
		agents, phases, counts: counts(agents), filters, toolCount: agents.reduce((total, call) => total + call.toolCount, 0),
		tokenCount: agents.reduce((total, call) => total + call.tokenCount, 0), replayedTokenCount: agents.filter((call) => call.replayed).reduce((total, call) => total + call.tokenCount, 0),
		timing: isWorkflowFinished(record.state) && record.endedAt === undefined ? Object.freeze({}) : timing(record, nowMs), scale: scale(agents, isWorkflowFinished(record.state)), logs: Object.freeze(record.logs.map((entry) => Object.freeze({ ...entry }))),
		...(record.result !== undefined ? { result: copiedValue(record.result) } : {}), ...(record.error !== undefined ? { error: record.error } : {}),
		capabilities: Object.freeze({ pause: live && record.state === "running", resume: live && record.state === "paused", stopWorkflow: live, saveWorkflow: availability.canSave === true }),
	});
}
