/** Serializable workflow state. Live execution handles stay in the engine. */
import type { ThinkingLevel } from "../../contracts.ts";
import type { WorkflowMeta } from "./script-meta.ts";

export type WorkflowState = "running" | "paused" | "stopping" | "completed" | "failed" | "stopped";
export type WorkflowAgentState = "queued" | "running" | "completed" | "failed" | "stopped" | "replayed";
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
	attempts: number;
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
