/** Tool text, chrome and previews extracted from pi-claude-code-ui. No ambient session state. */
import { Text } from "@earendil-works/pi-tui";
import {
	padToWidth, TRANSPARENT_RESET, withBranch, wrapMarkedLine, WRAP_MARK, type BranchPalette,
} from "./text.ts";

export type ToolColorKey = "toolTitle" | "accent" | "text" | "muted" | "dim" | "success" | "error" | "warning" | "thinkingText";
/** The subset of Pi's Theme used by tool presentation; a real Theme is directly compatible. */
export interface ToolTheme {
	fg(color: ToolColorKey, text: string): string;
	bold(text: string): string;
}

export interface ToolRenderState extends Record<string, unknown> {
	_toolStatus?: string;
	_agentBreathe?: boolean;
	_liveLineCount?: number;
	_diffComponentWidth?: number;
	_codemodeStats?: string;
}
export interface ToolTextContext {
	state?: ToolRenderState;
	/** Pi's generic renderers may expose unknown arguments while validation/streaming is incomplete. */
	args?: unknown;
	argsComplete?: boolean;
	executionStarted?: boolean;
	isPartial?: boolean;
	isError?: boolean;
	invalidate?: () => void;
	ui?: { requestRender?: () => void };
}
export interface ToolTextOptions {
	palette?: BranchPalette;
	/** A host-owned palette generation, not a mutable import. */
	paletteRevision?: string | number;
}
const NEUTRAL_BRANCH_PALETTE: BranchPalette = { branchAnsi: "\x1b[90m", dimAnsi: "\x1b[90m", errorAnsi: "\x1b[31m" };
export const TOOL_TEXT_MARKER = Symbol.for("pi.tachikoma.toolText");

function safeInvalidate(ctx: ToolTextContext): void {
	try {
		if (ctx.invalidate) ctx.invalidate();
		else ctx.ui?.requestRender?.();
	} catch { /* A detached UI must not interrupt execution or another row's animation. */ }
}
function safeWidth(width: number): number {
	return Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
}

/** Pi Text with branch-aware wrapping and observation of the width actually supplied by its parent. */
export class ToolText extends Text {
	readonly [TOOL_TEXT_MARKER] = true;
	private value: string;
	private palette: BranchPalette;
	private paletteRevision?: string | number;
	private toolCachedValue?: string;
	private toolCachedWidth?: number;
	private toolCachedLines?: readonly string[];
	private observedWidth?: number;
	private pendingObservedWidth?: number;
	private widthObserver?: (width: number) => void;
	private observerScheduled = false;
	private disposed = false;

	constructor(text = "", options: ToolTextOptions = {}) {
		super("", 0, 0);
		this.value = text;
		this.palette = { ...(options.palette ?? NEUTRAL_BRANCH_PALETTE) };
		this.paletteRevision = options.paletteRevision;
	}

	getText(): string { return this.value; }
	getObservedWidth(): number | undefined { return this.observedWidth; }
	setText(text: string): void {
		if (this.disposed || this.value === text) return;
		this.value = text;
		this.invalidate();
	}
	setPalette(palette: BranchPalette, revision?: string | number): void {
		if (this.palette.branchAnsi === palette.branchAnsi && this.palette.dimAnsi === palette.dimAnsi
			&& this.palette.errorAnsi === palette.errorAnsi && this.paletteRevision === revision) return;
		this.palette = { ...palette };
		this.paletteRevision = revision;
		this.invalidate();
	}
	setWidthObserver(observer?: (width: number) => void): void {
		this.widthObserver = this.disposed ? undefined : observer;
		if (!this.widthObserver) this.pendingObservedWidth = undefined;
		// A renderer may be rebound before the previous frame's microtask runs.
		// Deliver the known width to the new context even if layout stays unchanged.
		else if (this.observedWidth !== undefined) this.queueWidthObservation(this.observedWidth);
	}
	private observeWidth(width: number): void {
		if (this.observedWidth === width) return;
		this.observedWidth = width;
		if (this.widthObserver) this.queueWidthObservation(width);
	}
	private queueWidthObservation(width: number): void {
		this.pendingObservedWidth = width;
		if (this.observerScheduled) return;
		this.observerScheduled = true;
		queueMicrotask(() => {
			this.observerScheduled = false;
			const observed = this.pendingObservedWidth;
			this.pendingObservedWidth = undefined;
			if (!this.disposed && observed !== undefined) this.widthObserver?.(observed);
		});
	}
	invalidate(): void {
		this.toolCachedValue = undefined;
		this.toolCachedWidth = undefined;
		this.toolCachedLines = undefined;
	}
	render(width: number): readonly string[] {
		if (this.disposed) return [];
		const actualWidth = safeWidth(width);
		this.observeWidth(actualWidth);
		if (this.toolCachedLines && this.toolCachedValue === this.value && this.toolCachedWidth === actualWidth) return this.toolCachedLines;
		const rendered = !this.value.trim() ? [] : this.value.replace(/\t/g, "   ").split("\n")
			.flatMap((line) => wrapMarkedLine(line, actualWidth, this.palette))
			.map((line) => padToWidth(line, actualWidth));
		this.toolCachedValue = this.value;
		this.toolCachedWidth = actualWidth;
		this.toolCachedLines = rendered;
		return rendered;
	}
	dispose(): void {
		this.disposed = true;
		this.widthObserver = undefined;
		this.pendingObservedWidth = undefined;
		this.value = "";
		this.invalidate();
	}
}

function isToolText(value: unknown): value is ToolText {
	if (!value || typeof value !== "object") return false;
	const candidate = value as Partial<ToolText>;
	return candidate[TOOL_TEXT_MARKER] === true && typeof candidate.setText === "function"
		&& typeof candidate.setWidthObserver === "function" && typeof candidate.setPalette === "function";
}
export function makeText(last: unknown, text: string, options: ToolTextOptions = {}): ToolText {
	const component = isToolText(last) ? last : new ToolText("", options);
	component.setWidthObserver();
	if (options.palette) component.setPalette(options.palette, options.paletteRevision);
	component.setText(text);
	return component;
}
export function makeResponsiveDiffText(ctx: ToolTextContext, last: unknown, text: string, options: ToolTextOptions = {}): ToolText {
	const component = makeText(last, text, options);
	component.setWidthObserver((width) => {
		if (ctx.state?._diffComponentWidth === width) return;
		if (ctx.state) ctx.state._diffComponentWidth = width;
		safeInvalidate(ctx);
	});
	return component;
}

export interface BlinkScheduler {
	setTimeout(callback: () => void, delayMs: number): unknown;
	clearTimeout(handle: unknown): void;
}
export interface BlinkControllerOptions {
	now?: () => number;
	scheduler?: BlinkScheduler;
	intervalMs?: number;
	maxBlinkingTools?: number;
	staleTimeoutMs?: number;
	/** The session's work clock. Quiet tools keep blinking while this is true. */
	isWorking?: () => boolean;
}
interface BlinkEntry { key: object; order: number; invalidate: () => void; active: boolean; }
const AGENT_BREATHE_GLYPHS = ["●", "•", "·", " ", "·", "•"] as const;
const STATUS_DOT_BOLD = "\x1b[1m";

/** One animation timer per session, started explicitly by lifecycle code, never by render(). */
export class BlinkController {
	private readonly entries = new Map<object, BlinkEntry>();
	private readonly now: () => number;
	private readonly scheduler: BlinkScheduler;
	private readonly intervalMs: number;
	private readonly maxBlinkingTools: number;
	private readonly staleTimeoutMs: number;
	private isWorking?: () => boolean;
	private timer?: unknown;
	private order = 0;
	private phaseIndex = 0;
	private lastActivity?: number;
	private disposed = false;

	constructor(options: BlinkControllerOptions = {}) {
		this.now = options.now ?? Date.now;
		this.scheduler = options.scheduler ?? {
			setTimeout: (callback, delay) => setTimeout(callback, delay),
			clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
		};
		this.intervalMs = positiveLimit(options.intervalMs, 500);
		this.maxBlinkingTools = positiveLimit(options.maxBlinkingTools, 5);
		this.staleTimeoutMs = positiveLimit(options.staleTimeoutMs, 15_000);
		this.isWorking = options.isWorking;
	}
	get size(): number { return this.entries.size; }
	get hasTimer(): boolean { return this.timer !== undefined; }
	getPhaseIndex(): number { return this.phaseIndex; }
	private key(ctx: ToolTextContext): object { return ctx.state ?? ctx; }
	markActivity(): void { if (!this.disposed) this.lastActivity = this.now(); }
	isActive(ctx: ToolTextContext): boolean { return this.entries.get(this.key(ctx))?.active === true; }
	isBlinkOn(ctx?: ToolTextContext): boolean {
		return !this.disposed && this.phaseIndex % 2 === 0 && (!ctx || this.isActive(ctx));
	}
	private invalidate(entry: BlinkEntry): void {
		try { entry.invalidate(); } catch { /* Detached rows are isolated from other blinkers. */ }
	}
	private activeEntries(): BlinkEntry[] {
		return [...this.entries.values()].sort((a, b) => b.order - a.order).slice(0, this.maxBlinkingTools);
	}
	private updateActiveStates(): void {
		const active = new Set(this.activeEntries());
		for (const entry of [...this.entries.values()]) {
			const next = active.has(entry);
			if (entry.active === next) continue;
			entry.active = next;
			this.invalidate(entry);
		}
	}
	setup(ctx: ToolTextContext): void {
		if (this.disposed) return;
		const key = this.key(ctx);
		const invalidate = () => safeInvalidate(ctx);
		const existing = this.entries.get(key);
		if (existing) existing.invalidate = invalidate;
		else this.entries.set(key, { key, order: ++this.order, invalidate, active: false });
		this.markActivity();
		this.updateActiveStates();
		this.schedule();
	}
	clear(ctx: ToolTextContext): void {
		this.entries.delete(this.key(ctx));
		// Cancel before invalidating other entries; the empty registry must have zero timers immediately.
		if (this.entries.size === 0) this.stopTimer();
		this.updateActiveStates();
	}
	private stopTimer(): void {
		if (this.timer === undefined) return;
		this.scheduler.clearTimeout(this.timer);
		this.timer = undefined;
	}
	/** A settled/aborted turn has no live rows, but the controller is reusable next turn. */
	settle(): void { this.clearEntries(); }
	private clearEntries(): void {
		this.stopTimer();
		this.entries.clear();
	}
	private schedule(): void {
		if (this.disposed || this.timer !== undefined || this.entries.size === 0) return;
		this.timer = this.scheduler.setTimeout(() => {
			this.timer = undefined;
			if (this.disposed || this.entries.size === 0) return;
			if (this.isWorking?.()) this.markActivity();
			else if (this.isWorking && this.lastActivity !== undefined && this.now() - this.lastActivity > this.staleTimeoutMs) {
				this.clearEntries();
				return;
			}
			this.phaseIndex = (this.phaseIndex + 1) % AGENT_BREATHE_GLYPHS.length;
			for (const entry of this.activeEntries()) this.invalidate(entry);
			this.schedule();
		}, this.intervalMs);
		const handle = this.timer as { unref?: () => void } | undefined;
		handle?.unref?.();
	}
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.clearEntries();
		this.isWorking = undefined;
		this.lastActivity = undefined;
		this.order = 0;
		this.phaseIndex = 0;
	}
}

export const STATUS_RUNNING_ANSI = "\x1b[38;2;255;255;255m"; // #FFFFFF
export const STATUS_SUCCESS_ANSI = "\x1b[38;2;22;163;74m"; // #16A34A
export const STATUS_ERROR_ANSI = "\x1b[38;2;255;107;128m"; // #FF6B80
export function paintStatusDot(colorAnsi: string): string { return `${colorAnsi}${STATUS_DOT_BOLD}●${TRANSPARENT_RESET}`; }
export function themeStatusDot(theme: ToolTheme, color: "success" | "error" | "dim" | "muted"): string {
	if (color === "success") return paintStatusDot(STATUS_SUCCESS_ANSI);
	if (color === "error") return paintStatusDot(STATUS_ERROR_ANSI);
	return theme.fg(color, `${STATUS_DOT_BOLD}●`);
}
export function agentBreatheDot(_theme: ToolTheme, phase: number | BlinkController = 0): string {
	const index = typeof phase === "number" ? phase : phase.getPhaseIndex();
	const glyph = AGENT_BREATHE_GLYPHS[((Math.floor(index) % AGENT_BREATHE_GLYPHS.length) + AGENT_BREATHE_GLYPHS.length) % AGENT_BREATHE_GLYPHS.length];
	return glyph === " " ? " " : `${STATUS_RUNNING_ANSI}${glyph === "●" ? STATUS_DOT_BOLD : ""}${glyph}${TRANSPARENT_RESET}`;
}
/** Reading a dot does not arm a timer; call BlinkController.setup() when execution starts. */
export function blinkDot(ctx: ToolTextContext, theme: ToolTheme, blink?: BlinkController): string {
	if (ctx.state?._toolStatus !== "pending") return themeStatusDot(theme, "dim");
	if (!blink) return paintStatusDot(STATUS_RUNNING_ANSI);
	if (!blink.isActive(ctx)) return " ";
	if (ctx.state?._agentBreathe === true) return agentBreatheDot(theme, blink);
	return blink.isBlinkOn(ctx) ? paintStatusDot(STATUS_RUNNING_ANSI) : " ";
}
export function toolStatusDot(ctx: ToolTextContext, theme: ToolTheme, blink?: BlinkController): string {
	const status = ctx.state?._toolStatus;
	const dot = status === "success" ? themeStatusDot(theme, "success")
		: status === "error" || status === "failed" ? themeStatusDot(theme, "error")
			: status === "idle" ? theme.fg("dim", "◌")
				: status === "cancelled" ? themeStatusDot(theme, "dim") : blinkDot(ctx, theme, blink);
	return `${dot} `;
}
export function toolHeader(tool: string, summary: string, theme: ToolTheme, prefix = "", trailing = "", summaryColor: "accent" | "text" = "accent"): string {
	const label = theme.fg("toolTitle", theme.bold(tool));
	// Keep the marker here rather than in the summary so branch-aware Text can preserve the label.
	const body = summary ? `${label} ${WRAP_MARK}${theme.fg(summaryColor, summary)}`
		: prefix || trailing ? `${WRAP_MARK}${label}` : label;
	return `${prefix}${body}${trailing}`;
}
export function liveLineCountTrailing(ctx: ToolTextContext, theme: ToolTheme): string {
	const count = ctx.state?._liveLineCount;
	return ctx.isPartial === true && typeof count === "number" && Number.isFinite(count) && count > 0
		? ` ${theme.fg("muted", `(${lineCountLabel(count)})`)}` : "";
}
export function shouldRevealCallArgs(ctx: ToolTextContext): boolean {
	if (ctx.argsComplete === true || ctx.executionStarted === true) return true;
	const args = ctx.args;
	return !!args && typeof args === "object" && Object.values(args).some((value) => value !== undefined && value !== null && value !== "");
}
/** The row's explicit state retains a completed summary across result/header redraws. */
export function stableCallSummary(ctx: ToolTextContext, key: string, build: () => string, reveal = shouldRevealCallArgs(ctx)): string {
	const cached = ctx.state?.[key];
	const completeKey = `${key}Complete`;
	if (!reveal) return typeof cached === "string" ? cached : "";
	if (ctx.argsComplete === true && ctx.state?.[completeKey] === true && typeof cached === "string") return cached;
	if (!shouldRevealCallArgs(ctx) && typeof cached === "string" && cached) return cached;
	const summary = build();
	if (ctx.state) {
		ctx.state[key] = summary;
		if (ctx.argsComplete === true) ctx.state[completeKey] = true;
		else delete ctx.state[completeKey];
	}
	return summary;
}

export interface DetailHintOptions {
	extraToolOutputExpanded?: boolean;
	expandKey?: string;
	detailKey?: string;
}
export interface PreviewOptions extends DetailHintOptions {
	previewLines?: number;
	expandedPreviewMaxLines?: number;
	extraExpandedPreviewMaxLines?: number;
	liveToolPreview?: boolean;
	liveToolPreviewLines?: number;
	showTruncationHints?: boolean;
	palette?: BranchPalette;
}
function positiveLimit(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : fallback;
}
function nonNegativeLimit(value: number | undefined, fallback: number): number {
	return value !== undefined && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}
function detailHintParts(expanded: boolean, hasMore: boolean, options: DetailHintOptions): string[] {
	const parts = [`${options.expandKey ?? "ctrl+o"} ${expanded ? "to collapse" : "to expand"}`];
	if (expanded && (hasMore || options.extraToolOutputExpanded)) parts.push(`${options.detailKey ?? "ctrl+shift+o"} ${options.extraToolOutputExpanded ? "less detail" : "more detail"}`);
	return parts;
}
export function toolOutputDetailHint(theme: ToolTheme | undefined, expanded: boolean, hasMore = false, options: DetailHintOptions = {}): string {
	const hint = `(${detailHintParts(expanded, hasMore, options).join(" · ")})`;
	return ` ${theme ? theme.fg("dim", hint) : hint}`;
}
export function inlineDetailHint(expanded: boolean, hasMore = false, options: DetailHintOptions = {}): string {
	return detailHintParts(expanded, hasMore, options).map((part) => ` · ${part}`).join("");
}
export function buildPreviewText(
	lines: readonly string[], expanded: boolean, theme: ToolTheme, fallbackCollapsed = 8,
	totalLineCount = lines.length, styleLine?: (line: string) => string, options: PreviewOptions = {},
): string {
	if (lines.length === 0 && totalLineCount === 0) return theme.fg("muted", "(no output)");
	const maxLines = expanded ? (options.extraToolOutputExpanded
		? positiveLimit(options.extraExpandedPreviewMaxLines, 12_000) : positiveLimit(options.expandedPreviewMaxLines, 4_000))
		: nonNegativeLimit(options.previewLines, nonNegativeLimit(fallbackCollapsed, 8));
	const limit = Math.min(lines.length, maxLines);
	// Style only the preview window, not an entire potentially huge tool result.
	const shown: string[] = [];
	for (let index = 0; index < limit; index++) shown.push(styleLine ? styleLine(lines[index]) : lines[index]);
	const remaining = Math.max(0, totalLineCount - limit);
	if (remaining > 0 && options.showTruncationHints !== false) shown.push(theme.fg("muted", `... (${remaining} more lines${inlineDetailHint(expanded, true, options)})`));
	if (expanded && totalLineCount > maxLines && options.showTruncationHints !== false) {
		shown.push(theme.fg("warning", `(display capped at ${maxLines} lines · ${options.detailKey ?? "ctrl+shift+o"} ${options.extraToolOutputExpanded ? "less detail" : "more detail"})`));
	}
	return shown.join("\n");
}
export function getTextContent(result: unknown): string {
	if (!result || typeof result !== "object" || !Array.isArray((result as { content?: unknown }).content)) return "";
	const content = (result as { content: unknown[] }).content;
	return content.filter((block): block is { type: "text"; text: string } => !!block && typeof block === "object"
		&& (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string")
		.map((block) => block.text).join("\n");
}
export function collectNonEmptyLines(text: string, tailLimit?: number): { lines: string[]; total: number } {
	const keepTail = tailLimit !== undefined && Number.isFinite(tailLimit);
	const limit = keepTail ? Math.max(0, Math.floor(tailLimit)) : 0;
	const lines: string[] = [];
	let total = 0;
	let start = 0;
	let ringIndex = 0;
	while (start <= text.length) {
		const newline = text.indexOf("\n", start);
		const end = newline === -1 ? text.length : newline;
		const line = text.slice(start, end);
		if (line.trim()) {
			total++;
			if (!keepTail || lines.length < limit) lines.push(line);
			else if (limit > 0) { lines[ringIndex] = line; ringIndex = (ringIndex + 1) % limit; }
		}
		if (newline === -1) break;
		start = newline + 1;
	}
	return { lines: ringIndex ? [...lines.slice(ringIndex), ...lines.slice(0, ringIndex)] : lines, total };
}
export function lineCountLabel(count: number): string { return `${count} line${count === 1 ? "" : "s"}`; }
export function formatElapsedSeconds(ms: number): string {
	const seconds = Number.isFinite(ms) ? Math.max(0, Math.round(ms / 1_000)) : 0;
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
export interface RunningPreviewOptions extends PreviewOptions {
	lines?: readonly string[];
	totalLineCount?: number;
	styleLine?: (line: string) => string;
	tail?: boolean;
}
/** Pure presentation apart from the row-owned live line count. Animation is managed by the host. */
export function runningPreviewBlock(result: unknown, _statusText: string, expanded: boolean, theme: ToolTheme, ctx: ToolTextContext, options: RunningPreviewOptions = {}): string {
	const limit = nonNegativeLimit(options.liveToolPreviewLines, 5);
	const collected = options.lines ? { lines: options.lines, total: options.totalLineCount ?? options.lines.length }
		: collectNonEmptyLines(getTextContent(result).replace(/\r\n/g, "\n").trimEnd(), expanded ? undefined : limit);
	if (ctx.state) ctx.state._liveLineCount = collected.total;
	if (!options.liveToolPreview || limit <= 0 || collected.total === 0) return "";
	const source = options.tail && !expanded && collected.lines.length > limit ? collected.lines.slice(-limit) : collected.lines;
	const previewTotal = options.tail && !expanded ? source.length : collected.total;
	let preview = buildPreviewText(source, expanded, theme, limit, previewTotal, options.styleLine ?? ((line) => theme.fg("dim", line || " ")), { ...options, previewLines: limit });
	if (options.tail && !expanded && collected.total > source.length && options.showTruncationHints !== false) {
		preview = `${theme.fg("muted", `... (${collected.total - source.length} earlier lines${inlineDetailHint(expanded, true, options)})`)}\n${preview}`;
	}
	return withBranch(preview, options.palette ?? NEUTRAL_BRANCH_PALETTE);
}
export function buildPersistentBashPreview(lines: readonly string[], theme: ToolTheme, options: PreviewOptions = {}): string {
	const limit = nonNegativeLimit(options.liveToolPreviewLines, 5);
	if (!options.liveToolPreview || limit <= 0 || lines.length === 0) return "";
	const start = Math.max(0, lines.length - limit);
	const shown = lines.slice(start).map((line) => theme.fg("dim", line));
	if (start > 0 && options.showTruncationHints !== false) shown.unshift(theme.fg("muted", `... (${start} earlier lines)`));
	return shown.join("\n");
}
