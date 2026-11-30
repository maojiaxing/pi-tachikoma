/** Session-owned thinking presentation, extracted from pi-cc-tools (CC-04).
 * Canonical messages are read-only: timing, supersession and merges belong to this controller.
 */
import { Markdown, type DefaultTextStyle, type MarkdownOptions, type MarkdownTheme } from "@earendil-works/pi-tui";
import type { ThinkingMode } from "../preferences.ts";
import { stripTransientMagicContextTags } from "../messages/math.ts";
import { sanitizeRenderedTextBlockLines } from "../messages/components.ts";
import { clampLineWidth, copySkip, padToWidth, RESET, stripAnsi } from "../render/text.ts";
export type { ThinkingMode } from "../preferences.ts";

export interface ThinkingContentBlock {
	readonly type: string;
	readonly thinking?: string;
	readonly text?: string;
}
export interface ThinkingMessage {
	readonly role: string;
	readonly content?: string | readonly ThinkingContentBlock[];
	readonly stopReason?: string;
	readonly timestamp?: number;
}
/** Pi's public Component contract, without coupling to its private message classes. */
export interface ThinkingComponent {
	render(width: number): readonly string[];
	invalidate(): void;
}
export interface ThinkingContainer { children: ThinkingComponent[]; }
export interface AssistantThinkingComponent extends ThinkingComponent {
	lastMessage?: ThinkingMessage;
	isStreaming?: boolean;
	hideThinkingBlock?: boolean;
	thinkingVisibilityOverrides?: ReadonlyMap<number, boolean>;
	updateContent(message: ThinkingMessage, isStreaming?: boolean): void;
}
export interface ThinkingEvent {
	readonly type: string;
	readonly message?: ThinkingMessage;
	readonly messages?: readonly ThinkingMessage[];
	readonly assistantMessageEvent?: { readonly type: string };
}
export interface ThinkingContext {
	readonly ui?: { invalidate?(): void; requestRender?(): void };
}
export interface ThinkingTheme {
	readonly dimAnsi: string;
	readonly hoverAnsi?: string;
	/** Changes even when the host mutates the same theme object in place. */
	readonly revision?: string | number;
}
export interface WorkedDurationMetadata {
	readonly duration: number;
	readonly sessionTotal?: number;
	readonly turns?: number;
}
export interface ThinkingMessageMetadata {
	thinkingDurationMs?: number;
	thinkingActive?: boolean;
	streaming?: boolean;
	workedStartMs?: number;
	worked?: WorkedDurationMetadata;
}
/** Group implementations are injected: thinking must never import message/group adapters. */
export interface ThinkingGrouping {
	isSpacer?(component: ThinkingComponent): boolean;
	releaseTools?(component: ThinkingComponent): readonly ThinkingComponent[] | undefined;
	setParent?(component: ThinkingComponent, parent: ThinkingContainer): void;
	groupToolComponent?(parent: ThinkingContainer, component: ThinkingComponent): void;
	mergeToolRowsAcross?(parent: ThinkingContainer, separator: AssistantThinkingComponent): void;
}
export interface ThinkingControllerOptions {
	now?: () => number;
	preferences?: () => { readonly thinkingMode: ThinkingMode };
	theme?: () => ThinkingTheme;
	grouping?: ThinkingGrouping;
	/** Return a cancellation callback. Only called on events, never during import/render. */
	defer?: (callback: () => void) => () => void;
}
export type ThinkingVisibility = "hidden" | "summary" | "expanded";

export const HIDDEN_THINKING_SUMMARY_BRAND = Symbol.for("pi.cockpit.hidden-thinking-summary");
export const THINKING_PARAGRAPH_BRAND = Symbol.for("pi.cockpit.thinking-paragraph");
const DEFAULT_DIM_ANSI = "\x1b[38;2;140;140;140m";
const MAX_THINKING_DURATION_MS = 86_400_000;
const THINKING_DURATION_KEY = "_piClaudeStyleThinkingDurationMs";
const THINKING_ACTIVE_KEY = "_piClaudeStyleThinkingActive";
const WORKED_DURATION_KEY = "_piClaudeStyleWorkedDurationMs";
const WORKED_START_KEY = "_piClaudeStyleWorkedStartMs";
const WORKED_SESSION_TOTAL_KEY = "_piClaudeStyleWorkedSessionTotalMs";
const WORKED_TURNS_KEY = "_piClaudeStyleWorkedTurns";

function object(value: unknown): value is object { return value !== null && typeof value === "object"; }
function field(value: object, key: PropertyKey): unknown { return (value as Record<PropertyKey, unknown>)[key]; }
function stateKey(message: ThinkingMessage): object { return Array.isArray(message.content) ? message.content : message; }
/** User/custom messages may carry canonical strings; only block arrays participate in thinking. */
function contentBlocks(message: ThinkingMessage | undefined): readonly ThinkingContentBlock[] {
	return message?.content !== undefined && typeof message.content !== "string" ? message.content : [];
}
function validDuration(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_THINKING_DURATION_MS;
}
function hasThinking(message: ThinkingMessage | undefined): boolean {
	return contentBlocks(message).some((block) => block.type === "thinking" && !!block.thinking?.trim());
}
function isAssistantComponent(value: unknown): value is AssistantThinkingComponent {
	return object(value) && typeof field(value, "render") === "function"
		&& typeof field(value, "invalidate") === "function" && typeof field(value, "updateContent") === "function"
		&& object(field(value, "lastMessage")) && field(field(value, "lastMessage") as object, "role") === "assistant";
}
function defaultDefer(callback: () => void): () => void {
	const timer = setTimeout(callback, 0);
	return () => clearTimeout(timer);
}
interface ThinkingMerge { readonly original: ThinkingMessage; readonly removed: ThinkingComponent[]; }

export class ThinkingController {
	thinkingBlockStartMs = 0;
	thinkingBlockInFlight = false;
	currentAgentWorkStartMs: number | undefined;
	currentAssistantMessageStartMs: number | undefined;
	sessionStartMs: number | undefined;
	userTurnCount = 0;
	/** Content-array identity survives Pi's fresh shallow partial message copies. */
	messageMetadata = new WeakMap<object, ThinkingMessageMetadata>();
	private options: ThinkingControllerOptions;
	private readonly chats = new Set<ThinkingContainer>();
	private readonly deferred = new Set<() => void>();
	private sequences = new WeakMap<object, number>();
	private superseded = new WeakSet<object>();
	private merges = new WeakMap<object, ThinkingMerge>();
	private addSequence = 0;
	private activeMessage: ThinkingMessage | undefined;
	private streamingMessage: ThinkingMessage | undefined;
	private generation = 0;
	private disposed = false;

	constructor(options: ThinkingControllerOptions = {}) { this.options = { ...options, grouping: options.grouping ? { ...options.grouping } : undefined }; }
	get mode(): ThinkingMode { return this.options.preferences?.().thinkingMode ?? "live"; }
	get theme(): ThinkingTheme { return this.options.theme?.() ?? { dimAnsi: DEFAULT_DIM_ANSI }; }
	private now(): number { return this.options.now?.() ?? Date.now(); }
	private metadata(message: ThinkingMessage): ThinkingMessageMetadata {
		const key = stateKey(message);
		let metadata = this.messageMetadata.get(key);
		if (!metadata) { metadata = {}; this.messageMetadata.set(key, metadata); }
		return metadata;
	}
	getThinkingDurationMetadata(message: ThinkingMessage): number | undefined {
		const duration = this.messageMetadata.get(stateKey(message))?.thinkingDurationMs ?? field(message, THINKING_DURATION_KEY);
		return validDuration(duration) ? duration : undefined;
	}
	getWorkedDurationMetadata(message: ThinkingMessage): WorkedDurationMetadata | undefined {
		const stored = this.messageMetadata.get(stateKey(message))?.worked;
		if (stored) return stored;
		const duration = field(message, WORKED_DURATION_KEY);
		if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) return undefined;
		const sessionTotal = field(message, WORKED_SESSION_TOTAL_KEY);
		const turns = field(message, WORKED_TURNS_KEY);
		return { duration, sessionTotal: typeof sessionTotal === "number" ? sessionTotal : undefined, turns: typeof turns === "number" ? turns : undefined };
	}
	isAssistantMessageStreaming(message: ThinkingMessage): boolean {
		return this.messageMetadata.get(stateKey(message))?.streaming === true;
	}
	private isThinkingActive(message: ThinkingMessage): boolean {
		return this.messageMetadata.get(stateKey(message))?.thinkingActive === true
			|| (this.isAssistantMessageStreaming(message) && field(message, THINKING_ACTIVE_KEY) === true);
	}
	isAssistantThinkingComplete(_component: AssistantThinkingComponent | undefined, message: ThinkingMessage | undefined): boolean {
		if (message?.role !== "assistant") return false;
		if (this.getThinkingDurationMetadata(message) !== undefined) return true;
		if (this.isThinkingActive(message)) return false;
		const streaming = this.isAssistantMessageStreaming(message);
		// A restored interrupted message is history, not a fresh live stream (even if Pi marks its row partial).
		if (!streaming) return true;
		if (message.stopReason === "pending" || message.stopReason === "deferred") return false;
		let sawThinking = false;
		for (const block of contentBlocks(message)) {
			if (block.type === "thinking" && block.thinking?.trim()) sawThinking = true;
			else if (sawThinking && ((block.type === "text" && block.text?.trim()) || block.type === "toolCall")) return true;
		}
		return !sawThinking;
	}
	isLiveThinkingMessage(component: AssistantThinkingComponent | undefined, message: ThinkingMessage | undefined): boolean {
		return message?.role === "assistant" && !this.isAssistantThinkingComplete(component, message)
			&& (this.isThinkingActive(message) || (this.isAssistantMessageStreaming(message) && hasThinking(message)));
	}
	getMessageThinkingDurationMs(message: ThinkingMessage): number {
		const stored = this.getThinkingDurationMetadata(message);
		if (stored !== undefined) return stored;
		const chars = contentBlocks(message).reduce((sum, block) => sum + (block.type === "thinking" ? block.thinking?.length ?? 0 : 0), 0);
		return Math.max(1000, Math.round(chars / 150 * 1000));
	}
	hiddenThinkingSummaryForMessage(message: ThinkingMessage, component?: AssistantThinkingComponent): string {
		return this.isLiveThinkingMessage(component, message) ? "Thinking…" : `Thought for ${formatThoughtDuration(this.getMessageThinkingDurationMs(message))}`;
	}
	isSuperseded(component: ThinkingComponent): boolean { return this.superseded.has(component); }
	hidesSupersededThinking(component: ThinkingComponent, message: ThinkingMessage): boolean {
		return this.mode === "latest" && this.isSuperseded(component) && hasThinking(message);
	}
	/** `full` preserves stock Pi expand/collapse; live/latest additionally expand active thinking.
	 * Explicit per-block visibility overrides always win, as in the upstream renderer.
	 */
	thinkingVisibility(component: AssistantThinkingComponent, message: ThinkingMessage): ThinkingVisibility {
		if (this.hidesSupersededThinking(component, message)) return "hidden";
		const override = component.thinkingVisibilityOverrides?.get(0);
		if (override !== undefined) return override ? "summary" : "expanded";
		if (!component.hideThinkingBlock) return "expanded";
		return this.mode !== "full" && this.isLiveThinkingMessage(component, message) ? "expanded" : "summary";
	}
	workedDurationText(ms: number, sessionTotalMs?: number, turns?: number): string {
		return workedDurationText(ms, sessionTotalMs, turns, this.theme);
	}
	private refresh(ctx: ThinkingContext | undefined, defer = false): void {
		const generation = this.generation;
		const render = () => {
			if (this.disposed || generation !== this.generation) return;
			try { ctx?.ui?.invalidate?.(); ctx?.ui?.requestRender?.(); } catch { /* Detached UI must not break event delivery. */ }
		};
		render();
		if (!defer || !ctx?.ui || this.disposed) return;
		let cancel: () => void = () => {};
		let completed = false;
		cancel = (this.options.defer ?? defaultDefer)(() => { completed = true; this.deferred.delete(cancel); render(); });
		if (!completed) this.deferred.add(cancel);
	}
	private finishThinking(message = this.activeMessage): void {
		if (message?.role === "assistant") {
			const metadata = this.metadata(message);
			metadata.thinkingActive = false;
			if (this.thinkingBlockInFlight && this.activeMessage && stateKey(this.activeMessage) === stateKey(message)) {
				const duration = Math.max(0, this.now() - this.thinkingBlockStartMs);
				if (validDuration(duration)) metadata.thinkingDurationMs = duration;
			}
		}
		this.thinkingBlockInFlight = false;
		this.thinkingBlockStartMs = 0;
		this.activeMessage = undefined;
	}
	trackEvent(event: ThinkingEvent, ctx?: ThinkingContext): void {
		if (this.disposed) return;
		const message = event.message;
		if (event.type === "session_start") { this.reset(); return; }
		if (event.type === "context") {
			let earliest: number | undefined;
			let users = 0;
			for (const entry of event.messages ?? []) {
				if (entry.role === "user") users++;
				if (typeof entry.timestamp === "number" && Number.isFinite(entry.timestamp)) earliest = Math.min(earliest ?? entry.timestamp, entry.timestamp);
			}
			if (earliest !== undefined) this.sessionStartMs = Math.min(this.sessionStartMs ?? earliest, earliest);
			this.userTurnCount = Math.max(this.userTurnCount, users);
			return;
		}
		if (event.type === "before_agent_start" || event.type === "agent_start") {
			this.currentAgentWorkStartMs ??= this.now();
			this.sessionStartMs ??= this.now();
			this.currentAssistantMessageStartMs = undefined;
			return;
		}
		if (event.type === "message_start") {
			if (message?.role === "user") this.currentAgentWorkStartMs ??= this.now();
			if (message?.role === "assistant") {
				this.finishThinking();
				if (this.streamingMessage) this.metadata(this.streamingMessage).streaming = false;
				this.streamingMessage = message;
				this.currentAssistantMessageStartMs = this.now();
				const metadata = this.metadata(message);
				metadata.workedStartMs = this.currentAssistantMessageStartMs;
				metadata.thinkingActive = false;
				metadata.streaming = true;
			}
			return;
		}
		if (event.type === "message_update") {
			const type = event.assistantMessageEvent?.type;
			if (message?.role !== "assistant" || !type) return;
			if (type === "thinking_start") {
				if (this.activeMessage && stateKey(this.activeMessage) !== stateKey(message)) this.finishThinking();
				if (!this.thinkingBlockInFlight) this.thinkingBlockStartMs = this.now();
				this.thinkingBlockInFlight = true;
				this.activeMessage = message;
				const metadata = this.metadata(message);
				metadata.thinkingActive = true;
				metadata.thinkingDurationMs = undefined;
				this.refresh(ctx, true);
			} else if (type === "thinking_end" || ["text_start", "text_delta", "toolcall_start", "toolcall_end"].includes(type)) {
				// Do not let a late end for an earlier stream settle the current message.
				if (this.activeMessage && stateKey(this.activeMessage) === stateKey(message)) { this.finishThinking(message); this.refresh(ctx, true); }
			}
			return;
		}
		if (event.type === "message_end" && message?.role === "assistant") {
			if (this.activeMessage && stateKey(this.activeMessage) === stateKey(message)) this.finishThinking(message);
			const metadata = this.metadata(message);
			const alreadyEnded = metadata.streaming === false;
			metadata.thinkingActive = false;
			metadata.streaming = false;
			const legacyStart = field(message, WORKED_START_KEY);
			const started = this.currentAgentWorkStartMs ?? metadata.workedStartMs
				?? (typeof legacyStart === "number" ? legacyStart : this.currentAssistantMessageStartMs);
			if (!alreadyEnded && started !== undefined && message.stopReason === "stop") {
				metadata.worked = { duration: Math.max(0, this.now() - started),
					sessionTotal: this.sessionStartMs === undefined ? undefined : Math.max(0, this.now() - this.sessionStartMs),
					turns: this.userTurnCount || undefined };
			}
			if (this.streamingMessage && stateKey(this.streamingMessage) === stateKey(message)) {
				this.streamingMessage = undefined;
				this.currentAssistantMessageStartMs = undefined;
			}
			this.refresh(ctx);
		} else if (event.type === "agent_end") {
			this.finishThinking();
			if (this.streamingMessage) this.metadata(this.streamingMessage).streaming = false;
			this.streamingMessage = undefined;
			this.currentAgentWorkStartMs = undefined;
			this.currentAssistantMessageStartMs = undefined;
			this.refresh(ctx);
		}
	}
	registerChat(parent: ThinkingContainer): void {
		if (this.disposed || this.chats.has(parent)) return;
		this.chats.add(parent);
		for (const child of parent.children) if (!this.sequences.has(child)) this.sequences.set(child, ++this.addSequence);
	}
	/** Call before grouping removes a freshly inserted row; its order remains controller-owned. */
	registerComponent(parent: ThinkingContainer, component: ThinkingComponent): void {
		this.registerChat(parent);
		if (!this.disposed && !this.sequences.has(component)) this.sequences.set(component, ++this.addSequence);
	}
	private isSpacer(component: ThinkingComponent): boolean {
		return this.options.grouping?.isSpacer?.(component) ?? (typeof field(component, "lines") === "number" && !isAssistantComponent(component));
	}
	isThinkingOnlyAssistantComponent(component: unknown): component is AssistantThinkingComponent {
		if (!isAssistantComponent(component) || !hasThinking(component.lastMessage) || component.isStreaming === true) return false;
		const message = component.lastMessage;
		return !!message && !this.isThinkingActive(message) && !this.isAssistantMessageStreaming(message)
			&& !contentBlocks(message).some((block) => (block.type === "text" && !!block.text?.trim()) || block.type === "toolCall");
	}
	maybeMergeConsecutiveThinkingMessages(parent: ThinkingContainer, fromIndex = 0): void {
		if (this.disposed) return;
		this.registerChat(parent);
		const children = parent.children;
		for (let index = Math.max(0, fromIndex); index < children.length; index++) {
			const current = children[index];
			if (!this.isThinkingOnlyAssistantComponent(current) || !current.lastMessage) continue;
			let nextIndex = index + 1;
			while (nextIndex < children.length && this.isSpacer(children[nextIndex])) nextIndex++;
			const next = children[nextIndex];
			if (!this.isThinkingOnlyAssistantComponent(next) || !next.lastMessage) continue;
			const original = current.lastMessage;
			const duration = this.getMessageThinkingDurationMs(original) + this.getMessageThinkingDurationMs(next.lastMessage);
			const merged: ThinkingMessage = { ...original, content: [...contentBlocks(original), ...contentBlocks(next.lastMessage).filter((block) => block.type === "thinking")] };
			this.metadata(merged).thinkingDurationMs = duration;
			const prior = this.merges.get(current);
			this.merges.set(current, { original: prior?.original ?? original, removed: [...prior?.removed ?? [], ...children.slice(index + 1, nextIndex + 1)] });
			current.updateContent(merged);
			children.splice(index + 1, nextIndex - index);
			index--;
		}
	}
	supersedeEarlierAssistantMessages(parent: ThinkingContainer, latest: ThinkingComponent): void {
		if (this.disposed) return;
		this.registerChat(parent);
		const index = parent.children.indexOf(latest);
		const changed: AssistantThinkingComponent[] = [];
		for (let i = index - 1; i >= 0; i--) {
			const child = parent.children[i];
			if (!isAssistantComponent(child)) continue;
			if (this.superseded.has(child)) break;
			this.superseded.add(child);
			changed.push(child);
		}
		if (this.mode !== "latest") return;
		for (const child of changed.reverse()) if (hasThinking(child.lastMessage)) {
			child.invalidate();
			this.options.grouping?.mergeToolRowsAcross?.(parent, child);
		}
	}
	/** Rebuild by insertion order; on host teardown restore native rows without forming new groups. */
	applyThinkingModeToChats(regroup = true): void {
		if (this.disposed) return;
		for (const parent of this.chats) {
			const flat: ThinkingComponent[] = [];
			const restore = (child: ThinkingComponent): void => {
				const merge = this.merges.get(child);
				if (merge && isAssistantComponent(child)) {
					this.merges.delete(child);
					child.updateContent(merge.original);
					flat.push(child);
					merge.removed.forEach(restore);
					return;
				}
				const tools = this.options.grouping?.releaseTools?.(child);
				if (tools) for (const tool of tools) { this.options.grouping?.setParent?.(tool, parent); flat.push(tool); }
				else flat.push(child);
			};
			parent.children.forEach(restore);
			let sequence = 0;
			const ordered = flat.map((child) => { sequence = this.sequences.get(child) ?? sequence + 1e-6; return { child, sequence }; })
				.sort((a, b) => a.sequence - b.sequence).map((entry) => entry.child);
			const assistants = ordered.filter(isAssistantComponent);
			for (const child of assistants) {
				if (!regroup || child === assistants.at(-1)) this.superseded.delete(child); else this.superseded.add(child);
				if (hasThinking(child.lastMessage)) child.invalidate();
			}
			parent.children.length = 0;
			for (const child of ordered) { parent.children.push(child); if (regroup) this.options.grouping?.groupToolComponent?.(parent, child); }
		}
	}
	private reset(): void {
		this.generation++;
		for (const cancel of this.deferred) cancel();
		this.deferred.clear();
		this.thinkingBlockStartMs = 0;
		this.thinkingBlockInFlight = false;
		this.currentAgentWorkStartMs = undefined;
		this.currentAssistantMessageStartMs = undefined;
		this.sessionStartMs = undefined;
		this.userTurnCount = 0;
		this.activeMessage = undefined;
		this.streamingMessage = undefined;
		this.messageMetadata = new WeakMap();
		this.sequences = new WeakMap();
		this.superseded = new WeakSet();
		this.merges = new WeakMap();
		this.addSequence = 0;
		this.chats.clear();
	}
	dispose(): void { if (!this.disposed) { this.disposed = true; this.reset(); this.options = {}; } }
}

export function formatWorkedDuration(ms: number): string {
	const safeMs = Math.max(0, Number.isFinite(ms) ? ms : 0);
	if (safeMs < 60_000) return `${Math.floor(safeMs / 1000)}s`;
	let days = Math.floor(safeMs / 86_400_000);
	let hours = Math.floor(safeMs % 86_400_000 / 3_600_000);
	let minutes = Math.floor(safeMs % 3_600_000 / 60_000);
	let seconds = Math.round(safeMs % 60_000 / 1000);
	if (seconds === 60) { seconds = 0; minutes++; }
	if (minutes === 60) { minutes = 0; hours++; }
	if (hours === 24) { hours = 0; days++; }
	if (days > 0) return `${days}d ${hours}h ${minutes}m`;
	return hours > 0 ? `${hours}h ${minutes}m ${seconds}s` : `${minutes}m ${seconds}s`;
}
export function formatThoughtDuration(ms: number): string {
	const safeMs = Math.max(0, Number.isFinite(ms) ? ms : 0);
	return safeMs < 60_000 ? `${Math.max(1, Math.round(safeMs / 1000))}s` : formatWorkedDuration(safeMs);
}
export function formatSessionTotal(ms: number): string {
	const seconds = Math.floor(Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000);
	const minutes = Math.floor(seconds / 60);
	const hours = Math.floor(minutes / 60);
	return hours > 0 ? `${hours}h ${minutes % 60}m ${seconds % 60}s` : minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}
export function workedDurationText(ms: number, sessionTotalMs?: number, turns?: number, theme?: ThinkingTheme): string {
	let text = `${theme?.dimAnsi ?? DEFAULT_DIM_ANSI}✻ Turn took ${formatWorkedDuration(ms)}`;
	if (typeof sessionTotalMs === "number" && typeof turns === "number" && turns > 0) text += ` (Total time ${formatSessionTotal(sessionTotalMs)} · ${turns} turn${turns === 1 ? "" : "s"})`;
	return `${text}${RESET}`;
}
export function isWorkedDurationLine(line: string): boolean { return line.includes("Turn took") && /^✻ Turn took [^\r\n]+$/.test(stripAnsi(line).trim()); }
export function stripWorkedDurationLine(text: string): string {
	return text.includes("Turn took") ? text.split(/\r?\n/).filter((line) => !isWorkedDurationLine(line)).join("\n").replace(/\n{3,}/g, "\n\n") : text;
}
export function hasWorkedDurationLine(message: ThinkingMessage): boolean {
	return contentBlocks(message).some((block) => block.type === "text" && block.text?.split(/\r?\n/).some(isWorkedDurationLine));
}
function brightenAnsi(ansi: string): string {
	const rgb = /^\x1b\[38;2;(\d+);(\d+);(\d+)m$/.exec(ansi);
	if (!rgb) return "\x1b[97m";
	const channels = rgb.slice(1).map(Number);
	const maximum = Math.max(...channels);
	const scale = maximum === 0 ? 1 : Math.min(1.12, 255 / maximum);
	return `\x1b[38;2;${channels.map((channel) => Math.round(channel * scale)).join(";")}m`;
}
function readTheme(theme?: ThinkingTheme | (() => ThinkingTheme)): ThinkingTheme {
	return typeof theme === "function" ? theme() : theme ?? { dimAnsi: DEFAULT_DIM_ANSI };
}

export class HiddenThinkingSummary implements ThinkingComponent {
	readonly [HIDDEN_THINKING_SUMMARY_BRAND] = true;
	private body: string;
	private hovered = false;
	private themeSource: ThinkingTheme | (() => ThinkingTheme) | undefined;
	private cache: { key: string; lines: string[] } | undefined;
	private disposed = false;
	constructor(body: string, theme?: ThinkingTheme | (() => ThinkingTheme)) { this.body = stripAnsi(body).trim(); this.themeSource = typeof theme === "function" ? theme : theme ? { ...theme } : undefined; }
	setSummary(body: string): void { if (this.disposed) return; const plain = stripAnsi(body).trim(); if (plain !== this.body) { this.body = plain; this.invalidate(); } }
	setHovered(hovered: boolean): void { if (!this.disposed && hovered !== this.hovered) { this.hovered = hovered; this.invalidate(); } }
	invalidate(): void { this.cache = undefined; }
	dispose(): void { this.disposed = true; this.body = ""; this.hovered = false; this.themeSource = undefined; this.invalidate(); }
	render(width: number): string[] {
		if (this.disposed) return [];
		const theme = readTheme(this.themeSource);
		const key = JSON.stringify([width, this.hovered, theme.dimAnsi, theme.hoverAnsi, theme.revision]);
		if (this.cache?.key === key) return this.cache.lines;
		const color = this.hovered ? theme.hoverAnsi ?? brightenAnsi(theme.dimAnsi) : theme.dimAnsi;
		const lines = [padToWidth(`   ${color}${this.body}${RESET}`, width)];
		this.cache = { key, lines };
		return lines;
	}
}
export interface ThinkingParagraphOptions {
	readonly theme?: ThinkingTheme | (() => ThinkingTheme);
	/** Pi 1.6.1 Markdown.render returns readonly string[]; we only map it, never mutate it. */
	readonly createMarkdown?: (text: string, theme: MarkdownTheme, style: DefaultTextStyle, options?: MarkdownOptions) => ThinkingComponent;
}
export class ThinkingParagraph implements ThinkingComponent {
	readonly [THINKING_PARAGRAPH_BRAND] = true;
	private text: string;
	private markdownOptions: MarkdownOptions | undefined;
	private options: ThinkingParagraphOptions;
	private hovered = false;
	private cache: { key: string; lines: string[] } | undefined;
	private disposed = false;
	constructor(text: string, _markdownTheme?: MarkdownTheme, _defaultTextStyle?: DefaultTextStyle, markdownOptions?: MarkdownOptions, options: ThinkingParagraphOptions = {}) {
		const cleaned = stripAnsi(stripTransientMagicContextTags(text)).replace(/^(?:\s*thinking:\s*)+/i, "").trim();
		this.text = cleaned ? `Thinking: ${cleaned}` : "";
		this.markdownOptions = markdownOptions ? { ...markdownOptions } : undefined;
		this.options = { ...options, theme: typeof options.theme === "function" ? options.theme : options.theme ? { ...options.theme } : undefined };
	}
	setHovered(hovered: boolean): void { if (!this.disposed && this.hovered !== hovered) { this.hovered = hovered; this.invalidate(); } }
	invalidate(): void { this.cache = undefined; }
	dispose(): void { this.disposed = true; this.text = ""; this.hovered = false; this.markdownOptions = undefined; this.options = {}; this.invalidate(); }
	render(width: number): string[] {
		if (this.disposed) return [];
		const theme = readTheme(this.options.theme);
		const safeWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
		const key = JSON.stringify([safeWidth, this.hovered, theme.dimAnsi, theme.hoverAnsi, theme.revision]);
		if (this.cache?.key === key) return this.cache.lines;
		const color = this.hovered ? theme.hoverAnsi ?? brightenAnsi(theme.dimAnsi) : theme.dimAnsi;
		let lines: string[];
		if (safeWidth <= 3) lines = [clampLineWidth(` ${color}∴${RESET} `, safeWidth)];
		else {
			const wrap = (value: string) => `${color}${value}`;
			const plain = (value: string) => wrap(stripAnsi(value));
			const markdownTheme: MarkdownTheme = { heading: wrap, link: plain, linkUrl: plain, code: wrap, codeBlock: wrap, codeBlockBorder: wrap,
				quote: wrap, quoteBorder: wrap, hr: wrap, listBullet: wrap, bold: wrap, italic: wrap, strikethrough: wrap, underline: wrap,
				highlightCode: (code) => code.split("\n").map(wrap) };
			const style: DefaultTextStyle = { italic: false, color: wrap };
			const markdown = this.options.createMarkdown?.(this.text, markdownTheme, style, this.markdownOptions)
				?? new Markdown(this.text, 0, 0, markdownTheme, style, this.markdownOptions);
			let symbolPlaced = false;
			lines = sanitizeRenderedTextBlockLines(markdown.render(safeWidth - 3), safeWidth - 3, {
				branchAnsi: color, dimAnsi: color, borderAnsi: color, codeLanguageAnsi: color,
			}).map((line) => {
				if (!symbolPlaced && stripAnsi(line).trim()) {
					symbolPlaced = true;
					const unlabeled = line.replace(/^((?:\x1b\[[0-9;]*m)*)Thinking: /, (_match, escapes: string) => `${escapes}${copySkip("Thinking: ")}`);
					return clampLineWidth(`${copySkip(` ${color}∴${RESET} `)}${unlabeled}`, safeWidth);
				}
				return clampLineWidth(`${copySkip("   ")}${line}`, safeWidth);
			});
		}
		this.cache = { key, lines };
		return lines;
	}
}
interface SummaryComponent extends ThinkingComponent { setSummary(body: string): void; }
function isSummary(value: ThinkingComponent): value is SummaryComponent {
	return field(value, HIDDEN_THINKING_SUMMARY_BRAND) === true && typeof field(value, "setSummary") === "function";
}
function isPlaceholder(value: ThinkingComponent): boolean {
	const text = field(value, "text");
	if (typeof text !== "string") return false;
	const plain = stripAnsi(text).trim();
	return /^[✻∴]\s*(?:Thinking|Thought for)/i.test(plain) || /^Thought for\b/i.test(plain) || /^Thinking(?:\.\.\.|…|:?\s*)$/i.test(plain);
}
export function replaceHiddenThinkingPlaceholders(controller: ThinkingController, container: ThinkingContainer, message: ThinkingMessage): void {
	const summary = controller.hiddenThinkingSummaryForMessage(message);
	let replaced = false;
	for (let i = 0; i < container.children.length; i++) {
		const child = container.children[i];
		const wrapped = field(child, "child");
		const inner = object(wrapped) && typeof field(wrapped, "render") === "function" ? wrapped as ThinkingComponent : child;
		if (!isSummary(inner) && !isPlaceholder(inner)) continue;
		if (replaced) { container.children.splice(i--, 1); continue; }
		if (isSummary(inner)) inner.setSummary(summary);
		else {
			const replacement = new HiddenThinkingSummary(summary, () => controller.theme);
			if (inner !== child) (child as ThinkingComponent & { child: ThinkingComponent }).child = replacement;
			else container.children[i] = replacement;
		}
		replaced = true;
	}
}

/** Controller-first functions are convenient for adapters which do not subclass Pi components. */
export function trackEvent(controller: ThinkingController, event: ThinkingEvent, ctx?: ThinkingContext): void { controller.trackEvent(event, ctx); }
export function isAssistantThinkingComplete(controller: ThinkingController, component: AssistantThinkingComponent | undefined, message: ThinkingMessage | undefined): boolean { return controller.isAssistantThinkingComplete(component, message); }
export function isLiveThinkingMessage(controller: ThinkingController, component: AssistantThinkingComponent | undefined, message: ThinkingMessage | undefined): boolean { return controller.isLiveThinkingMessage(component, message); }
export function getMessageThinkingDurationMs(controller: ThinkingController, message: ThinkingMessage): number { return controller.getMessageThinkingDurationMs(message); }
export function isThinkingOnlyAssistantComponent(controller: ThinkingController, component: unknown): component is AssistantThinkingComponent { return controller.isThinkingOnlyAssistantComponent(component); }
export function maybeMergeConsecutiveThinkingMessages(controller: ThinkingController, parent: ThinkingContainer, fromIndex = 0): void { controller.maybeMergeConsecutiveThinkingMessages(parent, fromIndex); }
export function supersedeEarlierAssistantMessages(controller: ThinkingController, parent: ThinkingContainer, latest: ThinkingComponent): void { controller.supersedeEarlierAssistantMessages(parent, latest); }
export function applyThinkingModeToChats(controller: ThinkingController): void { controller.applyThinkingModeToChats(); }
