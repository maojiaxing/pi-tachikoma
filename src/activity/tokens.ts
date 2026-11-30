/** Output accounting is request-local. Rendering uses a high-water target, not an accumulated estimate. */
export const TOKEN_FRAME_MS = 50;
export const TOKEN_EASE_MS = 150;

export interface TokenStreamEvent {
	readonly type: string;
	readonly contentIndex?: number;
	readonly delta?: string;
	readonly content?: string;
	readonly toolCall?: { readonly arguments?: unknown };
	readonly partial?: { readonly content?: readonly unknown[] };
	/** Optional provider event identity; snapshots also make repeated updates idempotent. */
	readonly eventId?: string | number;
}
interface TokenBlock {
	readonly length: number;
	readonly ended: boolean;
}
interface TokenMessage {
	readonly blocks: ReadonlyMap<number, TokenBlock>;
	readonly seenEvents: ReadonlySet<string | number>;
	readonly finished: boolean;
	readonly reported: boolean;
	readonly count: number;
}
export interface TokenState {
	readonly messages: ReadonlyMap<string, TokenMessage>;
	/** Authoritative usage plus the estimates of messages still streaming. May be corrected down. */
	readonly actual: number;
	/** Never below shown. Downward usage corrects unseen estimates, never adds debt to later messages. */
	readonly target: number;
	readonly shown: number;
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
}
function argumentsLength(args: unknown): number {
	try { return JSON.stringify(args ?? {})?.length ?? 0; }
	catch { return 0; }
}
/** Text, thinking, and tool-call arguments are output; tool results and images are not. */
export function contentBlockLength(block: unknown): number {
	const value = record(block);
	if (value?.type === "text" && typeof value.text === "string") return value.text.length;
	if (value?.type === "thinking" && typeof value.thinking === "string") return value.thinking.length;
	if (value?.type === "toolCall") return argumentsLength(value.arguments);
	return 0;
}
function reportedOutput(message: unknown): number | undefined {
	const usage = record(record(message)?.usage);
	const output = usage?.output;
	return typeof output === "number" && Number.isFinite(output) && output > 0 ? output : undefined;
}
/** Preserve the upstream fallback for missing/zero/invalid provider usage. */
export function messageOutputTokens(message: unknown): number {
	const output = reportedOutput(message);
	if (output !== undefined) return output;
	const content = record(message)?.content;
	return Array.isArray(content) ? Math.round(content.reduce((sum, block) => sum + contentBlockLength(block), 0) / 4) : 0;
}
export function createTokenState(): TokenState {
	return { messages: new Map(), actual: 0, target: 0, shown: 0 };
}
function emptyMessage(): TokenMessage {
	return { blocks: new Map(), seenEvents: new Set(), finished: false, reported: false, count: 0 };
}
function withMessage(state: TokenState, id: string, message: TokenMessage): TokenState {
	const messages = new Map(state.messages);
	messages.set(id, message);
	let actual = 0;
	for (const value of messages.values()) actual += value.count;
	return { ...state, messages, actual, target: Math.max(state.shown, actual) };
}
/** Repeated message_start/start events must not erase blocks already streamed. */
export function beginTokenMessage(state: TokenState, id: string): TokenState {
	return state.messages.has(id) ? state : withMessage(state, id, emptyMessage());
}

function snapshotLength(event: TokenStreamEvent, index: number): number | undefined {
	const block = record(event.partial?.content?.[index]);
	if (event.type.startsWith("text_") && block?.type === "text" && typeof block.text === "string") return block.text.length;
	if (event.type.startsWith("thinking_") && block?.type === "thinking" && typeof block.thinking === "string") return block.thinking.length;
	// Partial parsed arguments can omit the last JSON chunk. Only a raw JSON snapshot is exact.
	if (event.type.startsWith("toolcall_") && typeof block?.partialJson === "string") return block.partialJson.length;
	return undefined;
}
export function updateTokenStream(state: TokenState, id: string, event: TokenStreamEvent): TokenState {
	if (event.type === "start") return beginTokenMessage(state, id);
	if (!/^(?:text|thinking|toolcall)_(?:start|delta|end)$/.test(event.type)) return state;
	const index = event.contentIndex;
	if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return state;
	const message = state.messages.get(id) ?? emptyMessage();
	if (message.finished || (event.eventId !== undefined && message.seenEvents.has(event.eventId))) return state;
	const previous = message.blocks.get(index) ?? { length: 0, ended: false };
	if (previous.ended) return state;
	let length = previous.length;
	if (event.type.endsWith("_delta")) {
		const snapshot = snapshotLength(event, index);
		length = snapshot === undefined ? length + (typeof event.delta === "string" ? event.delta.length : 0) : Math.max(length, snapshot);
	} else if (event.type === "toolcall_end") {
		length = Math.max(length, argumentsLength(event.toolCall?.arguments));
	} else if (event.type.endsWith("_end") && typeof event.content === "string") {
		length = Math.max(length, event.content.length);
	}
	const blocks = new Map(message.blocks);
	blocks.set(index, { length, ended: event.type.endsWith("_end") });
	const seenEvents = new Set(message.seenEvents);
	if (event.eventId !== undefined) seenEvents.add(event.eventId);
	let characters = 0;
	for (const block of blocks.values()) characters += block.length;
	return withMessage(state, id, { ...message, blocks, seenEvents, count: Math.round(characters / 4) });
}

/** Replace one message's estimate once. Late real usage may correct an earlier fallback. */
export function finishTokenMessage(state: TokenState, id: string, finalMessage: unknown): TokenState {
	const previous = state.messages.get(id);
	const reported = reportedOutput(finalMessage) !== undefined;
	if (previous?.finished && !reported) return state;
	const value = record(finalMessage);
	const count = reported || Array.isArray(value?.content) ? messageOutputTokens(finalMessage) : previous?.count ?? 0;
	if (previous?.finished && previous.count === count && previous.reported === reported) return state;
	// Finished messages need no streaming block/event history; usage is the single source of truth.
	return withMessage(state, id, { blocks: new Map(), seenEvents: new Set(), finished: true, reported, count });
}

/** Upstream exponential interpolation, also usable for an intentional downward correction. */
export function easeTokenCount(shown: number, target: number, elapsedMs: number): number {
	const gap = target - shown;
	if (gap === 0) return target;
	const eased = Math.abs(gap) * (1 - Math.exp(-Math.max(0, elapsedMs) / TOKEN_EASE_MS));
	const step = Math.max(1, Math.round(eased));
	return step >= Math.abs(gap) ? target : shown + Math.sign(gap) * step;
}
/** The activity counter never uses downward easing: over-estimates plateau until usage catches up. */
export function advanceTokenCount(state: TokenState, elapsedMs: number): TokenState {
	const target = Math.max(state.shown, state.target, state.actual);
	if (target === state.shown && target === state.target) return state;
	return { ...state, target, shown: easeTokenCount(state.shown, target, elapsedMs) };
}
