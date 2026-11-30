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
	readonly completion?: ActivityCompletion;
	readonly verb: string;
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
	| { readonly type: "tick"; readonly elapsedMs: number }
	| { readonly type: "reset" }
);
export function createActivityState(generation = 0): ActivityState {
	return { generation, requestActive: false, turnActive: false, completedTurns: new Set(), tools: new Map(), endedTools: new Set(), tokens: createTokenState(), verb: "Working", settled: true };
}
export function isActivityWorking(state: ActivityState): boolean {
	return state.turnActive || state.tools.size > 0 || (state.requestActive && state.turnId === undefined);
}
function beginRequest(state: ActivityState, now: number): ActivityState {
	if (state.requestActive) return state;
	return { ...createActivityState(state.generation), requestActive: true, requestStartedAt: now, settled: false };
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
			return { ...current, turnActive: true, turnId: id, turnStartedAt: now, pendingTurnEndAt: undefined, completion: undefined, verb: event.verb ?? current.verb,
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
			return { ...state, tools, completion: undefined, thinking: endThinking(state, now) };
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
			if (state.settled && !state.requestActive && !state.turnActive && state.tools.size === 0) return state;
			const next = state.turnActive || state.tools.size > 0 ? completeTurn(state, now) : state;
			return { ...next, settled: true, requestActive: false, turnActive: false, tools: new Map(), thinking: endThinking(next, now) };
		}
		case "tick": {
			const thinking = state.thinking?.kind === "thought" && state.thinking.expiresAt <= now ? undefined : state.thinking;
			const completion = state.completion && state.completion.expiresAt <= now ? undefined : state.completion;
			const tokens = isActivityWorking(state) ? advanceTokenCount(state.tokens, event.elapsedMs) : state.tokens;
			if (!state.requestActive && !completion) return createActivityState(state.generation);
			return { ...state, thinking, completion, tokens };
		}
	}
}
/** A single host timer takes the nearest deadline; truly idle has no timer (not even a poll). */
export function nextActivityDelay(state: ActivityState, now: number): number | undefined {
	const delays: number[] = [];
	if (isActivityWorking(state)) {
		const elapsed = Math.max(0, now - (state.requestStartedAt ?? state.turnStartedAt ?? now));
		delays.push(Math.max(1, WORKING_MESSAGE_INTERVAL_MS - elapsed % WORKING_MESSAGE_INTERVAL_MS));
		if (state.tokens.shown < state.tokens.target) delays.push(TOKEN_FRAME_MS);
	}
	if (state.completion) delays.push(Math.max(1, state.completion.expiresAt - now));
	if (state.thinking?.kind === "thought" && (isActivityWorking(state) || state.completion)) delays.push(Math.max(1, state.thinking.expiresAt - now));
	return delays.length > 0 ? Math.min(...delays) : undefined;
}
