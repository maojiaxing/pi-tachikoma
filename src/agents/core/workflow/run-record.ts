/** Serializable workflow state. Live execution handles stay in the engine. */
import type { ThinkingLevel, WorktreeRecord } from "../../contracts.ts";
import type { WorkflowMeta } from "./script-meta.ts";

export type WorkflowState = "running" | "paused" | "stopping" | "completed" | "failed" | "stopped";
export type WorkflowAgentState = "queued" | "running" | "completed" | "failed" | "stopped" | "replayed";
export type WorkflowStopReason = "skipped" | "stopped" | "interrupted" | "failed";
export interface WorkflowAgentOptions {
	label?: string;
	phase?: string;
	schema?: Record<string, unknown>;
	model?: string;
	effort?: ThinkingLevel;
	isolation?: "worktree";
	agentType?: string;
	stallMs?: number;
}
export interface WorkflowAgentRecord {
	index: number;
	prompt: string;
	options: WorkflowAgentOptions;
	label: string;
	phase: string;
	state: WorkflowAgentState;
	/** Absent in older journals; a missing count is not an inferred first attempt. */
	attempts?: number;
	actualModel?: string;
	actualEffort?: string;
	stopReason?: WorkflowStopReason;
	/** Only a recorded dependency/admission reason may place an agent in the blocked filter. */
	blockedReason?: string;
	pausedMs?: number;
	pausedSince?: number;
	worktree?: WorktreeRecord;
	startedAt?: number;
	endedAt?: number;
	agentId?: string;
	transcriptFile?: string;
	toolCount: number;
	tokenCount: number;
	result?: unknown;
	error?: string;
}
export interface WorkflowRecord {
	version: 1;
	id: string;
	taskId: string;
	sessionId: string;
	ownerPid: number;
	meta: WorkflowMeta;
	state: WorkflowState;
	stopReason?: WorkflowStopReason;
	pausedMs?: number;
	pausedSince?: number;
	directory: string;
	scriptPath: string;
	args: unknown;
	resumeFromRunId?: string;
	startedAt: number;
	endedAt?: number;
	agents: WorkflowAgentRecord[];
	logs: Array<{ at: number; text: string }>;
	result?: unknown;
	error?: string;
}
export interface WorkflowAgentProgress {
	agentId?: string;
	transcriptFile?: string;
	toolCount?: number;
	tokenCount?: number;
	actualModel?: string;
	actualEffort?: string;
	stopReason?: WorkflowStopReason;
	worktree?: WorktreeRecord;
	/** Output and completed tools renew the stall window. A running tool suspends it. */
	activity?: boolean;
	waitingOnTool?: boolean;
}
export interface WorkflowAgentResult { value: unknown; }
export type WorkflowAgentLauncher = (
	prompt: string, options: WorkflowAgentOptions, signal: AbortSignal,
	onProgress: (progress: WorkflowAgentProgress) => void,
) => Promise<WorkflowAgentResult>;
export function isWorkflowFinished(state: WorkflowState): boolean { return ["completed", "failed", "stopped"].includes(state); }
