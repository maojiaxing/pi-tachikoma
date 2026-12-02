/** Pure activity lifecycle. Time enters as data; no contexts, listeners, or timers live here. */
import { advanceTokenCount, beginTokenMessage, createTokenState, finishTokenMessage, TOKEN_FRAME_MS, updateTokenStream, type TokenState, type TokenStreamEvent } from "./tokens.ts";

export const SHOW_TIMER_AFTER_MS = 30_000;
export const THOUGHT_DISPLAY_MS = 3_500;
export const MIN_THINKING_SHOW_MS = 100;
export const TURN_COMPLETION_MS = 2_500;
export const WORKING_MESSAGE_INTERVAL_MS = 1_000;

export interface RunningActivityTool {
	readonly name: string;
	readonly args: unknown;
}
export type ThinkingActivity = { readonly kind: "thinking"; readonly startedAt: number }
	| { readonly kind: "thought"; readonly durationMs: number; readonly expiresAt: number };
export interface ActivityCompletion {
	readonly elapsedMs: number;
	readonly expiresAt: number;
	readonly turnId?: number;
}
export type HostActivityKind = "retry" | "compaction" | "branchSummary";
export interface HostActivityStatus {
	readonly kind: HostActivityKind;
	readonly attempt?: number;
	readonly maxAttempts?: number;
	/** Absolute timestamp (ms) when backoff sleep ends, when known from delayMs. */
	readonly retryAt?: number;
	/** Explicit remaining seconds pushed by a host countdown indicator. */
	readonly remainingSeconds?: number;
	readonly cancelHint?: string;
	/** Display text from the host indicator (e.g. Auto-compacting, Summarizing branch). */
	readonly message?: string;
}
const RETRY_INDICATOR_RE = /^Retrying\s*\((\d+)\/(\d+)\)\s+in\s+(\d+)s(?:\.{1,3}|…)?(?:\s*\(([^)]+)\))?$/i;
const TRAILING_HINT_RE = /^(.*?)\s*\(([^)]+)\)$/;
function stripHostIndicatorChrome(raw: string): string {
	return raw
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
		.replace(/^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏·✢✳✶✻✽*\s]+/, "")
		.trim();
}
export function parseHostStatusText(kind: HostActivityKind, raw: string): HostActivityStatus {
	const clean = stripHostIndicatorChrome(raw);
	if (kind === "retry") {
		const match = RETRY_INDICATOR_RE.exec(clean);
		if (match) {
			return {
				kind,
				attempt: Number(match[1]),
				maxAttempts: Number(match[2]),
				remainingSeconds: Number(match[3]),
				cancelHint: match[4]?.trim() || undefined,
			};
		}
		return clean ? { kind, message: clean } : { kind };
	}
	const hintMatch = TRAILING_HINT_RE.exec(clean);
	const body = (hintMatch ? hintMatch[1] : clean).replace(/(?:\.{1,3}|…)+$/, "").trim();
	const cancelHint = hintMatch?.[2]?.trim() || undefined;
	return { kind, message: body || undefined, cancelHint };
}
export type TrackedTaskStatus = "pending" | "in_progress" | "completed";
export interface TrackedTask {
	readonly subject: string;
	readonly activeForm?: string;
	readonly status: TrackedTaskStatus;
}
export interface ActivityState {
	readonly generation: number;
	readonly requestStartedAt?: number;
	readonly requestActive: boolean;
	readonly turnStartedAt?: number;
	readonly turnId?: number;
	readonly turnActive: boolean;
	readonly pendingTurnEndAt?: number;
	readonly completedTurns: ReadonlySet<number>;
	readonly thinking?: ThinkingActivity;
	readonly tools: ReadonlyMap<string, RunningActivityTool>;
	readonly endedTools: ReadonlySet<string>;
	readonly tokens: TokenState;
	readonly hostStatus?: HostActivityStatus;
	readonly workingMessage?: string;
	readonly completion?: ActivityCompletion;
	readonly verb: string;
	readonly thinkingHeading?: string;
	/** Session-scoped task/todo entries keyed by id; preserves active and pending tasks across turns. */
	readonly tasks: ReadonlyMap<string, TrackedTask>;
	/** agent_end is not settled: retry, compaction, and queued follow-ups may still occur. */
	readonly settled: boolean;
}
type TimedEvent = { readonly now: number; readonly generation?: number };
export type ActivityEvent = TimedEvent & (
	| { readonly type: "request-start" }
	| { readonly type: "request-end" }
	| { readonly type: "settled" }
	| { readonly type: "turn-start"; readonly turnId?: number; readonly verb?: string }
	| { readonly type: "turn-end"; readonly turnId?: number }
	| { readonly type: "message-start"; readonly messageId: string }
	| { readonly type: "message-update"; readonly messageId: string; readonly event: TokenStreamEvent }
	| { readonly type: "message-end"; readonly messageId: string; readonly message: unknown }
	| { readonly type: "tool-start"; readonly toolCallId: string; readonly name: string; readonly args?: unknown }
	| { readonly type: "tool-end"; readonly toolCallId: string }
	| { readonly type: "thinking-heading"; readonly heading?: string }
	| { readonly type: "working-message"; readonly message?: string }
	| { readonly type: "task-update"; readonly taskId: string; readonly status?: string; readonly subject?: string; readonly activeForm?: string }
	| { readonly type: "task-sync"; readonly activeLabel?: string; readonly nextPendingLabel?: string }
	| { readonly type: "host-status-start"; readonly status: HostActivityStatus }
	| { readonly type: "host-status-update"; readonly status: HostActivityStatus }
	| { readonly type: "host-status-end"; readonly kind?: HostActivityKind }
	| { readonly type: "tick"; readonly elapsedMs: number }
	| { readonly type: "reset" }
);
export function createActivityState(generation = 0): ActivityState {
	return { generation, requestActive: false, turnActive: false, completedTurns: new Set(), tools: new Map(), endedTools: new Set(), tokens: createTokenState(), verb: "Working", tasks: new Map(), settled: true };
}
export function isActivityWorking(state: ActivityState): boolean {
	return state.turnActive || state.tools.size > 0 || state.hostStatus !== undefined || (state.requestActive && state.turnId === undefined);
}
export function activeTaskLabel(state: ActivityState): string | undefined {
	let latest: string | undefined;
	for (const task of state.tasks.values()) {
		if (task.status === "in_progress") {
			const label = task.activeForm || task.subject;
			if (label) latest = label;
		}
	}
	return latest;
}
export function nextPendingTaskLabel(state: ActivityState): string | undefined {
	for (const task of state.tasks.values()) {
		if (task.status === "pending") {
			const label = task.subject || task.activeForm;
			if (label) return label;
		}
	}
	return undefined;
}
function beginRequest(state: ActivityState, now: number): ActivityState {
	if (state.requestActive) return state;
	return {
		...createActivityState(state.generation),
		requestActive: true,
		requestStartedAt: now,
		workingMessage: state.workingMessage,
		tasks: state.tasks,
		settled: false,
	};
}
function endThinking(state: ActivityState, now: number): ThinkingActivity | undefined {
	if (state.thinking?.kind !== "thinking") return state.thinking;
	const durationMs = Math.max(0, now - state.thinking.startedAt);
	return durationMs < MIN_THINKING_SHOW_MS ? undefined : { kind: "thought", durationMs, expiresAt: now + THOUGHT_DISPLAY_MS };
}
function completeTurn(state: ActivityState, now: number): ActivityState {
	return {
		...state, turnActive: false, pendingTurnEndAt: undefined,
		thinking: endThinking(state, now),
		completion: { elapsedMs: Math.max(0, now - (state.requestStartedAt ?? state.turnStartedAt ?? now)), expiresAt: now + TURN_COMPLETION_MS, turnId: state.turnId },
	};
}
export function reduceActivityState(state: ActivityState, event: ActivityEvent): ActivityState {
	if (event.generation !== undefined && event.generation !== state.generation) return state;
	const now = event.now;
	switch (event.type) {
		case "reset": return createActivityState(state.generation + 1);
		case "request-start": return beginRequest(state, now);
		case "turn-start": {
			const id = event.turnId ?? (state.turnId ?? -1) + 1;
			if (state.completedTurns.has(id) || (state.turnActive && state.turnId === id)) return state;
			if (state.turnId !== undefined && id < state.turnId) return state;
			const current = state.requestActive ? state : beginRequest(state, now);
			return { ...current, turnActive: true, turnId: id, turnStartedAt: now, pendingTurnEndAt: undefined, hostStatus: undefined, completion: undefined, thinkingHeading: undefined, verb: event.verb ?? current.verb,
				thinking: current.thinking?.kind === "thought" && current.thinking.expiresAt > now ? current.thinking : undefined };
		}
		case "message-start":
			if (!state.requestActive || state.completedTurns.has(state.turnId ?? -1)) return state;
			return { ...state, tokens: beginTokenMessage(state.tokens, event.messageId) };
		case "message-update": {
			if (!state.requestActive || state.completedTurns.has(state.turnId ?? -1) || state.tokens.messages.get(event.messageId)?.finished) return state;
			let thinking = state.thinking;
			if (event.event.type === "thinking_start" && thinking?.kind !== "thinking") thinking = { kind: "thinking", startedAt: now };
			if (event.event.type === "thinking_end" || event.event.type === "error" || event.event.type === "done") thinking = endThinking(state, now);
			const tokens = updateTokenStream(state.tokens, event.messageId, event.event);
			return tokens === state.tokens && thinking === state.thinking ? state : { ...state, tokens, thinking };
		}
		case "message-end": {
			if (!state.requestActive && !state.completion) return state;
			const tokens = finishTokenMessage(state.tokens, event.messageId, event.message);
			const thinking = endThinking(state, now);
			return tokens === state.tokens && thinking === state.thinking ? state : { ...state, tokens, thinking };
		}
		case "tool-start": {
			if (!state.requestActive || state.endedTools.has(event.toolCallId) || state.tools.has(event.toolCallId)) return state;
			const tools = new Map(state.tools);
			tools.set(event.toolCallId, { name: event.name, args: event.args });
			return { ...state, tools, hostStatus: undefined, completion: undefined, thinking: endThinking(state, now) };
		}
		case "tool-end": {
			if (state.endedTools.has(event.toolCallId)) return state;
			const endedTools = new Set(state.endedTools);
			endedTools.add(event.toolCallId);
			const tools = new Map(state.tools);
			tools.delete(event.toolCallId);
			const next = { ...state, tools, endedTools };
			return state.pendingTurnEndAt !== undefined && tools.size === 0 ? completeTurn(next, now) : next;
		}
		case "turn-end": {
			const id = event.turnId ?? state.turnId;
			if (id === undefined || id !== state.turnId || state.completedTurns.has(id) || !state.turnActive) return state;
			const completedTurns = new Set(state.completedTurns);
			completedTurns.add(id);
			const next = { ...state, completedTurns, thinking: endThinking(state, now) };
			return state.tools.size > 0 ? { ...next, pendingTurnEndAt: now } : completeTurn(next, now);
		}
		case "request-end": {
			if (!state.requestActive && !state.turnActive) return state;
			const next = state.turnActive || state.tools.size > 0 ? completeTurn(state, now) : state;
			return { ...next, requestActive: false, turnActive: false, tools: new Map(), thinking: endThinking(next, now) };
		}
		case "settled": {
			if (state.settled && !state.requestActive && !state.turnActive && state.tools.size === 0 && !state.hostStatus && !state.workingMessage) return state;
			const next = state.turnActive || state.tools.size > 0 ? completeTurn(state, now) : state;
			return { ...next, settled: true, requestActive: false, turnActive: false, hostStatus: undefined, workingMessage: undefined, thinkingHeading: undefined, tools: new Map(), thinking: endThinking(next, now) };
		}
		case "thinking-heading": {
			if (!state.requestActive) return state;
			const next = event.heading?.trim() || undefined;
			return state.thinkingHeading === next ? state : { ...state, thinkingHeading: next };
		}
		case "working-message": {
			const next = event.message?.trim() || undefined;
			return state.workingMessage === next ? state : { ...state, workingMessage: next };
		}
		case "task-update": {
			const tasks = new Map(state.tasks);
			if (event.status === "deleted") {
				if (!tasks.delete(event.taskId)) return state;
				return { ...state, tasks };
			}
			const existing = tasks.get(event.taskId);
			const subject = event.subject?.trim() || existing?.subject || "";
			const activeForm = event.activeForm?.trim() || existing?.activeForm;
			const status: TrackedTaskStatus = event.status === "in_progress" || event.status === "completed" || event.status === "pending"
				? event.status : (existing?.status ?? "pending");
			if (existing && existing.subject === subject && existing.activeForm === activeForm && existing.status === status) return state;
			if (status === "in_progress") tasks.delete(event.taskId); // Move latest active task to the end.
			tasks.set(event.taskId, { subject, activeForm, status });
			return { ...state, tasks };
		}
		case "task-sync": {
			const tasks = new Map(state.tasks);
			const activeKey = "__todo_active__";
			const nextKey = "__todo_next__";
			const activeLabel = event.activeLabel?.trim() || "";
			const nextPendingLabel = event.nextPendingLabel?.trim() || "";
			let changed = false;
			if (activeLabel) {
				const prev = tasks.get(activeKey);
				if (!prev || prev.activeForm !== activeLabel || prev.status !== "in_progress") {
					tasks.delete(activeKey);
					tasks.set(activeKey, { subject: activeLabel, activeForm: activeLabel, status: "in_progress" });
					changed = true;
				}
			} else if (tasks.delete(activeKey)) {
				changed = true;
			}
			if (nextPendingLabel) {
				const prev = tasks.get(nextKey);
				if (!prev || prev.subject !== nextPendingLabel || prev.status !== "pending") {
					tasks.delete(nextKey);
					tasks.set(nextKey, { subject: nextPendingLabel, status: "pending" });
					changed = true;
				}
			} else if (tasks.delete(nextKey)) {
				changed = true;
			}
			return changed ? { ...state, tasks } : state;
		}
		case "host-status-start":
			return { ...state, hostStatus: event.status, completion: undefined, settled: false, thinking: endThinking(state, now) };
		case "host-status-update":
			return state.hostStatus ? { ...state, hostStatus: event.status } : { ...state, hostStatus: event.status, completion: undefined, settled: false };
		case "host-status-end":
			if (!state.hostStatus) return state;
			if (event.kind && state.hostStatus.kind !== event.kind) return state;
			return { ...state, hostStatus: undefined };
		case "tick": {
			const thinking = state.thinking?.kind === "thought" && state.thinking.expiresAt <= now ? undefined : state.thinking;
			const completion = state.completion && state.completion.expiresAt <= now ? undefined : state.completion;
			const tokens = isActivityWorking(state) ? advanceTokenCount(state.tokens, event.elapsedMs) : state.tokens;
			if (!state.requestActive && !state.hostStatus && !completion) return { ...createActivityState(state.generation), workingMessage: state.workingMessage, tasks: state.tasks };
			return { ...state, thinking, completion, tokens };
		}
	}
}
/** A single host timer takes the nearest deadline; truly idle has no timer (not even a poll). */
export function nextActivityDelay(state: ActivityState, now: number): number | undefined {
	const delays: number[] = [];
	if (isActivityWorking(state)) {
		if (state.hostStatus?.retryAt !== undefined && state.hostStatus.retryAt > now) {
			const remaining = state.hostStatus.retryAt - now;
			delays.push(Math.max(1, remaining % WORKING_MESSAGE_INTERVAL_MS || WORKING_MESSAGE_INTERVAL_MS));
		}
		const elapsed = Math.max(0, now - (state.requestStartedAt ?? state.turnStartedAt ?? now));
		delays.push(Math.max(1, WORKING_MESSAGE_INTERVAL_MS - elapsed % WORKING_MESSAGE_INTERVAL_MS));
		if (state.tokens.shown < state.tokens.target) delays.push(TOKEN_FRAME_MS);
	}
	if (state.completion) delays.push(Math.max(1, state.completion.expiresAt - now));
	if (state.thinking?.kind === "thought" && (isActivityWorking(state) || state.completion)) delays.push(Math.max(1, state.thinking.expiresAt - now));
	return delays.length > 0 ? Math.min(...delays) : undefined;
}
