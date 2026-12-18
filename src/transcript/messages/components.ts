/** Message components and copy-safe framing extracted from pi-claude-code-ui. */
import { Markdown, type Component, type MarkdownOptions, type MarkdownTheme } from "@earendil-works/pi-tui";
import { buildParagraphSegments, formatMathForDisplay, stripTransientMagicContextTags } from "./math.ts";
import {
	branchGlyph, clampLineWidth, copySkip, copySkipCodeIndent, COPY_DROP_LINE, isBlankLine,
	normalizeLeadingCheckGlyph, padToWidth, stripAnsi, stripOsc133Zones, TRANSPARENT_BG,
	TRANSPARENT_RESET, truncateToWidth, visibleWidth, withFinalBranchBlock, wrapMarkedLine, wrapTextWithAnsi, WRAP_MARK, type BranchPalette,
} from "../render/text.ts";
import { paintStatusDot, STATUS_ERROR_ANSI, STATUS_SUCCESS_ANSI } from "../render/tool-text.ts";
import type { ToolBackgroundMode } from "../preferences.ts";

export interface MessagePalette extends BranchPalette {
	readonly borderAnsi?: string;
	readonly codeLanguageAnsi?: string;
	readonly successAnsi?: string;
}
const DEFAULT_PALETTE: MessagePalette = {
	branchAnsi: "\x1b[90m", dimAnsi: "\x1b[90m", errorAnsi: STATUS_ERROR_ANSI, borderAnsi: "\x1b[90m", codeLanguageAnsi: "\x1b[90m", successAnsi: STATUS_SUCCESS_ANSI,
};
const PI_CODE_BLOCK_INDENT = "  ";
export const DOTTED_PARAGRAPH_MARKER = Symbol.for("pi.tachikoma.dottedParagraph");
export const COPY_SAFE_MARKDOWN_MARKER = Symbol.for("pi.tachikoma.copySafeMarkdown");
export const PROMPT_MARKER_EDITOR_MARKER = Symbol.for("pi.tachikoma.promptMarkerEditor");

function widthOf(width: number): number { return Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0; }
function border(glyph: string, palette: MessagePalette): string { return `${palette.borderAnsi ?? palette.branchAnsi}${glyph}${TRANSPARENT_RESET}`; }
function dotFill(count: number, palette: MessagePalette): string { return count > 0 ? border("·".repeat(count), palette) : ""; }
function isCodeBoxChromeLine(line: string): boolean {
	const plain = stripAnsi(line).trim();
	return /^[╭╮╰╯│·\s]+$/.test(plain) && /[╭╮╰╯│]/.test(plain)
		|| /^╭.*╮$/.test(plain) || /^╰.*╯$/.test(plain);
}

export function roundedCodeBlockTop(width: number, language: string, palette: MessagePalette = DEFAULT_PALETTE): string {
	const safeWidth = widthOf(width);
	if (!safeWidth) return "";
	if (safeWidth === 1) return border("│", palette);
	const label = language.trim().toLowerCase();
	if (!label || safeWidth < 8) return `${border("╭", palette)}${dotFill(safeWidth - 2, palette)}${border("╮", palette)}`;
	const clippedLabel = truncateToWidth(label, safeWidth - 6, "", false);
	const styledLabel = `${palette.codeLanguageAnsi ?? palette.dimAnsi ?? ""}\x1b[3m${clippedLabel}${TRANSPARENT_RESET}`;
	return `${border("╭· ", palette)}${styledLabel} ${dotFill(safeWidth - 6 - visibleWidth(clippedLabel), palette)}${border(" ╮", palette)}`;
}
export function roundedCodeBlockBottom(width: number, palette: MessagePalette = DEFAULT_PALETTE): string {
	const safeWidth = widthOf(width);
	if (!safeWidth) return "";
	if (safeWidth === 1) return border("│", palette);
	return `${border("╰", palette)}${dotFill(safeWidth - 2, palette)}${border("╯", palette)}`;
}
export function borderedCodeBlockLine(line: string, width: number, palette: MessagePalette = DEFAULT_PALETTE): string {
	const safeWidth = widthOf(width);
	if (!safeWidth) return "";
	if (safeWidth === 1) return copySkip(border("│", palette));
	if (safeWidth < 4) return `${copySkip(border("│", palette))}${" ".repeat(safeWidth - 2)}${copySkip(border("│", palette))}`;
	const innerWidth = safeWidth - 4;
	const content = truncateToWidth(line, innerWidth, "", false);
	const padding = " ".repeat(Math.max(0, innerWidth - visibleWidth(content)));
	const indent = content.startsWith(PI_CODE_BLOCK_INDENT) ? PI_CODE_BLOCK_INDENT : "";
	// Remove Pi's two-column code pad, not the source code's own indentation, from selections.
	return `${copySkip(`${border("│", palette)} ${indent}`)}${content.slice(indent.length)}${padding}${copySkip(` ${border("│", palette)}`)}`;
}
export function boxRenderedCodeBlock(bodyLines: readonly string[], language: string, width: number, palette: MessagePalette = DEFAULT_PALETTE): string[] {
	const safeWidth = widthOf(width);
	return [
		`${COPY_DROP_LINE}${roundedCodeBlockTop(safeWidth, language, palette)}`,
		...bodyLines.map((line) => borderedCodeBlockLine(line, safeWidth, palette)),
		`${COPY_DROP_LINE}${roundedCodeBlockBottom(safeWidth, palette)}`,
	].map((line) => padToWidth(line, safeWidth));
}
function renderedFence(line: string): { language: string; bare: boolean } | undefined {
	const plain = stripAnsi(line).trim();
	if (!plain.startsWith("```")) return undefined;
	const rest = plain.slice(3).trim();
	return rest.includes("`") ? undefined : { language: rest, bare: !rest };
}
/** Accept Pi 1.6.1's readonly output without mutating its cached arrays. Code bodies stay literal. */
export function sanitizeRenderedTextBlockLines(lines: readonly string[], width?: number, palette: MessagePalette = DEFAULT_PALETTE): string[] {
	const result: string[] = [];
	for (let index = 0; index < lines.length;) {
		const fence = renderedFence(lines[index]);
		if (fence) {
			const body: string[] = [];
			index++;
			while (index < lines.length && !renderedFence(lines[index])?.bare) body.push(lines[index++]);
			if (index < lines.length) index++;
			const language = fence.language.trim().toLowerCase();
			const plainFence = ["", "text", "txt", "plain", "plaintext"].includes(language);
			if (!plainFence && width !== undefined && width > 0) result.push(...boxRenderedCodeBlock(body, language, width, palette));
			else result.push(...body.map(copySkipCodeIndent));
			continue;
		}
		result.push(lines[index++].replace(/^((?:\x1b\[[0-9;]*m|[ \t])*)#{3,6}[ \t]*((?:\x1b\[[0-9;]*m)*)/, "$1$2"));
	}
	return result;
}
export function assistantListBulletMarker(marker: string): string { return marker.startsWith("- ") ? `◉ ${marker.slice(2)}` : marker; }
export function copySafeMarkdownTheme(theme: MarkdownTheme): MarkdownTheme {
	return {
		...theme,
		link: (text) => stripAnsi(text),
		linkUrl: (text) => stripAnsi(text),
		listBullet: (marker) => theme.listBullet(assistantListBulletMarker(marker)),
	};
}
/** Narrow per-instance Pi adapter. It is opt-in and does not patch Markdown.prototype. */
export function makeMarkdownLinksCopySafe(markdown: Markdown): void {
	const adapter = markdown as unknown as { theme?: MarkdownTheme; [COPY_SAFE_MARKDOWN_MARKER]?: boolean };
	if (adapter[COPY_SAFE_MARKDOWN_MARKER] || !adapter.theme) return;
	adapter.theme = copySafeMarkdownTheme(adapter.theme);
	adapter[COPY_SAFE_MARKDOWN_MARKER] = true;
	markdown.invalidate();
}
export function trimRenderedBlankLines(lines: readonly string[]): string[] {
	let start = 0;
	let end = lines.length;
	while (start < end && isBlankLine(lines[start])) start++;
	while (end > start && isBlankLine(lines[end - 1])) end--;
	return lines.slice(start, end);
}

interface MarkdownParagraphSegment { kind: "markdown"; markdown: Markdown; }
interface MathParagraphSegment { kind: "math"; raw: string; }
/** Assistant paragraph with a copy-excluded dot/gutter, literal code, and preprocessed Unicode math. */
export class DottedParagraph implements Component {
	readonly [DOTTED_PARAGRAPH_MARKER] = true;
	private readonly segments: (MarkdownParagraphSegment | MathParagraphSegment)[];
	private readonly markdownTheme: MarkdownTheme;
	private readonly palette: MessagePalette;
	private cachedWidth?: number;
	private cachedLines?: readonly string[];
	private disposed = false;

	constructor(text: string, markdownTheme: MarkdownTheme, options?: MarkdownOptions, palette: MessagePalette = DEFAULT_PALETTE) {
		this.markdownTheme = copySafeMarkdownTheme(markdownTheme);
		this.palette = { ...palette };
		this.segments = buildParagraphSegments(stripTransientMagicContextTags(text)).map((segment) => segment.kind === "math" ? segment : {
			kind: "markdown", markdown: new Markdown(segment.text, 0, 0, this.markdownTheme, undefined, { renderLatex: false, ...options }),
		});
	}
	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
		for (const segment of this.segments) if (segment.kind === "markdown") segment.markdown.invalidate();
	}
	render(width: number): readonly string[] {
		if (this.disposed) return [];
		const safeWidth = widthOf(width);
		if (this.cachedLines && this.cachedWidth === safeWidth) return this.cachedLines;
		const prefixWidth = 3;
		let rendered: string[];
		if (safeWidth <= prefixWidth) rendered = [clampLineWidth(copySkip(" ● "), safeWidth)];
		else {
			const contentWidth = safeWidth - prefixWidth;
			const lines = this.segments.flatMap((segment) => segment.kind === "math"
				? (formatMathForDisplay(segment.raw, true) || segment.raw).split("\n").flatMap((line) => wrapTextWithAnsi(this.markdownTheme.bold(line), contentWidth))
				: sanitizeRenderedTextBlockLines(segment.markdown.render(contentWidth), contentWidth, this.palette));
			const taskStatus = lines.some((line) => /\b(?:transcript:|No output\.|Wrapped up)/.test(stripAnsi(line)));
			let dotPlaced = false;
			rendered = lines.map((raw) => {
				const line = taskStatus ? normalizeLeadingCheckGlyph(raw) : raw;
				if (!dotPlaced && stripAnsi(line).trim() && !isCodeBoxChromeLine(line)) {
					dotPlaced = true;
					return padToWidth(`${copySkip(" ● ")}${line}`, safeWidth);
				}
				return padToWidth(`${copySkip("   ")}${line}`, safeWidth);
			});
		}
		this.cachedWidth = safeWidth;
		this.cachedLines = rendered;
		return rendered;
	}
	dispose(): void {
		this.disposed = true;
		this.invalidate();
		this.segments.length = 0;
	}
}

export function formatTodoOverlayLines(lines: readonly string[], width: number, palette: MessagePalette = DEFAULT_PALETTE): readonly string[] {
	const firstContent = lines.find((line) => stripAnsi(line).trim());
	if (!firstContent || !/^[●○]\s+Todos\s+—/.test(stripAnsi(firstContent).trim())) return lines;
	return lines.map((line) => {
		const plain = stripAnsi(line);
		if (/^[●○]\s+Todos\s+—/.test(plain)) return clampLineWidth(` ${line}`, width);
		if (!/^[├└]─?\s+/.test(plain)) return line;
		const bare = line.replace(/#(?=[A-Za-z0-9_-]+)/, "").replace(/([├└])─/, "$1");
		return clampLineWidth(`   ${bare.replace(/[├└]/, (glyph) => branchGlyph(glyph as "├" | "└", palette))}`, width);
	});
}
function stripBackgroundAnsi(text: string): string {
	return text.replace(/\x1b\[([0-9;]*)m/g, (_match, paramsText: string) => {
		const params = paramsText === "" ? ["0"] : paramsText.split(";");
		const kept: string[] = [];
		for (let index = 0; index < params.length; index++) {
			const code = Number(params[index] || "0");
			if (code === 48) { const mode = Number(params[index + 1] || "0"); index += mode === 2 ? 4 : mode === 5 ? 2 : 0; continue; }
			if (code === 49 || code >= 40 && code <= 47 || code >= 100 && code <= 107) continue;
			kept.push(params[index]);
		}
		return kept.length ? `\x1b[${kept.join(";")}m` : "";
	});
}
function trimAnsiRight(text: string): string {
	let current = text;
	while (true) {
		const next = current.replace(/[ \t]+((?:\x1b\[[0-9;]*m)*)$/, "$1");
		if (next === current) return current;
		current = next;
	}
}
export function cleanUserMessageLine(line: string): string {
	return `${TRANSPARENT_BG}${trimAnsiRight(stripBackgroundAnsi(stripOsc133Zones(line)))}${TRANSPARENT_BG}`;
}
export function markUserPromptLine(line: string, copyMarked = false, markerAnsi = "\x1b[90m"): string {
	const mark = `${markerAnsi}❯\x1b[39m`;
	return line.replace(/^((?:\x1b\[[0-9;]*m)*) {3}/, (_match, escapes: string) => `${escapes}${copyMarked ? copySkip(` ${mark} `) : ` ${mark} `}`);
}
export function copySkipUserPad(line: string): string {
	return line.replace(/^((?:\x1b\[[0-9;]*m)*) {3}/, (_match, escapes: string) => `${escapes}${copySkip("   ")}`);
}
export function withUserBand(line: string, width: number, band: string): string {
	const safeWidth = widthOf(width);
	const content = clampLineWidth(line, safeWidth);
	if (!band) return content;
	const padding = " ".repeat(Math.max(0, safeWidth - visibleWidth(content)));
	return `${band}${content.replace(/\x1b\[0?m|\x1b\[49m/g, (reset) => reset + band)}${padding}${TRANSPARENT_BG}`;
}
export interface PromptEditorLike extends Component {
	getPaddingX?: () => number;
	setPaddingX?: (padding: number) => void;
	dispose?: () => void;
}
// Constructor mixins require this rest type; instances and their rendering stay strictly typed.
export type PromptEditorConstructor = new (...args: any[]) => PromptEditorLike;
/** Wrap the selected editor class, retaining its key/input behavior instead of installing a new editor. */
export function createPromptMarkerEditorClass<T extends PromptEditorConstructor>(Base: T, markerAnsi = "\x1b[90m") {
	return class PromptMarkerEditor extends Base {
		readonly [PROMPT_MARKER_EDITOR_MARKER] = true;
		render(width: number): string[] {
			if (this.setPaddingX && (this.getPaddingX?.() ?? 0) < 3) this.setPaddingX(3);
			const lines = [...super.render(width)];
			if (lines.length > 1) lines[1] = markUserPromptLine(lines[1], false, markerAnsi);
			return lines;
		}
	};
}

export function isSubagentNotificationMessage(message: unknown): boolean {
	return !!message && typeof message === "object" && (message as { customType?: unknown }).customType === "subagent-notification";
}
export interface NotificationOptions { palette?: MessagePalette; toolBackground?: ToolBackgroundMode; }
function frameNotification(lines: readonly string[], width: number, options: NotificationOptions): string[] {
	const palette = options.palette ?? DEFAULT_PALETTE;
	const core = trimRenderedBlankLines(lines).flatMap((line) => wrapMarkedLine(line, widthOf(width), palette));
	if (!core.length || options.toolBackground === "default") return core;
	const spacer = " ".repeat(widthOf(width));
	if (options.toolBackground === "outlines") {
		const rule = border("─".repeat(widthOf(width)), options.palette ?? DEFAULT_PALETTE);
		return [spacer, rule, ...core, rule];
	}
	return [spacer, ...core];
}
export function formatSubagentNotification(lines: readonly string[], width: number, options: NotificationOptions = {}): string[] {
	const core = trimRenderedBlankLines(lines);
	if (!core.length) return [...lines];
	const palette = options.palette ?? DEFAULT_PALETTE;
	const groups: string[][] = [];
	for (const line of core) {
		if (!groups.length || /^[✓✔✗■●]\s+/.test(stripAnsi(line).trimStart()) && groups[groups.length - 1].length) groups.push([]);
		groups[groups.length - 1].push(line);
	}
	const formatted = groups.flatMap((group, groupIndex) => {
		const header = normalizeLeadingCheckGlyph(group[0]).replace(/^((?:\x1b\[[0-9;]*m)*[●○✗■✓✔](?:\x1b\[[0-9;]*m)*\s+)/, `$1${WRAP_MARK}`);
		const rest = group.slice(1);
		const detailStart = rest.findIndex((line) => /^(?:⎿|transcript:|No output\.|Done\b|Wrapped up\b|Stopped\b|Error:|Aborted\b)/.test(stripAnsi(line).trimStart()));
		const lead = (detailStart < 0 ? rest : rest.slice(0, detailStart)).map((line) => line.replace(/^((?:\x1b\[[0-9;]*m)*\s+)/, `$1${WRAP_MARK}`));
		const body = detailStart < 0 ? lead : [...lead, ...withFinalBranchBlock(rest.slice(detailStart).map((line) => {
			const marker = line.indexOf("⎿");
			if (marker >= 0) return `${(line.slice(0, marker).match(/\x1b\[[0-9;]*m/g) ?? []).join("")}${line.slice(marker + 1).trimStart()}`;
			return line.replace(/^((?:\x1b\[[0-9;]*m)*)\s{2}/, "$1");
		}).filter((line) => !isBlankLine(line)).join("\n"), palette).split("\n").filter(Boolean)];
		return [...(groupIndex ? [""] : []), header, ...body];
	}).map((line) => line ? ` ${line}` : line);
	return frameNotification(formatted, width, options);
}
const ANSI_PREFIX = "((?:\\x1b\\[[0-9;]*m)*)";
const AGENT_WIDGET_HEADING_RE = new RegExp(`^${ANSI_PREFIX}([●○])${ANSI_PREFIX}\\s+${ANSI_PREFIX}Agents`);
const AGENT_WIDGET_ITEM_RE = new RegExp(`^${ANSI_PREFIX}([├└])─${ANSI_PREFIX} (.*)$`);
const AGENT_WIDGET_ACTIVITY_RE = new RegExp(`^${ANSI_PREFIX}(│| )  ${ANSI_PREFIX}(?:${ANSI_PREFIX})?\\s*⎿\\s+(.*)$`);
export function restyleAgentWidgetLines(lines: readonly string[], width: number, palette: MessagePalette = DEFAULT_PALETTE): string[] {
	return lines.map((raw) => {
		const line = raw.replace(/[ \t]*\r?\n\s*/g, " ");
		if (AGENT_WIDGET_HEADING_RE.test(line)) return clampLineWidth(` ${paintStatusDot(palette.successAnsi ?? STATUS_SUCCESS_ANSI)} Agents`, width);
		const item = AGENT_WIDGET_ITEM_RE.exec(line);
		if (item) {
			const rest = item[4].replace(/^((?:\x1b\[[0-9;]*m)*)([✓✔✗✘■○])((?:\x1b\[[0-9;]*m)*)(?=\s)/,
				(_match, lead: string, glyph: string, tail: string) =>
					`${lead}${glyph === "✓" || glyph === "✔" ? "✔" : glyph === "✗" || glyph === "✘" ? "✗" : "○"}${tail}`);
			return clampLineWidth(`   ${branchGlyph(item[2] as "├" | "└", palette)} ${rest}`, width);
		}
		const activity = AGENT_WIDGET_ACTIVITY_RE.exec(line);
		if (activity) return clampLineWidth(`   ${activity[2] === "│" ? branchGlyph("│", palette) : " "}   ${palette.dimAnsi ?? ""}${stripAnsi(activity[5])}${TRANSPARENT_RESET}`, width);
		return clampLineWidth(line, width);
	});
}

export interface MessageRenderCacheOptions {
	paletteRevision?: string | number;
	epoch?: string | number;
	mode?: ToolBackgroundMode;
	/** Explicit generation for changes to private/custom layout state. */
	generation?: unknown;
	contentRevision?: unknown;
	expanded?: boolean;
}
interface MessageSnapshot {
	message: unknown;
	content: unknown;
	blocks: { block: unknown; text: unknown; thinking: unknown }[];
	expanded: unknown;
}
interface MessageCacheEntry { width: number; options: MessageRenderCacheOptions; snapshot: MessageSnapshot; lines: readonly string[]; }
function messageSnapshot(owner: object): MessageSnapshot {
	const candidate = owner as { lastMessage?: unknown; message?: unknown; content?: unknown; expanded?: unknown; _expanded?: unknown };
	const message = candidate.lastMessage ?? candidate.message ?? owner;
	const content = message && typeof message === "object" ? (message as { content?: unknown }).content : message;
	const blocks = Array.isArray(content) ? content.map((block: unknown) => ({
		block, text: block && typeof block === "object" ? (block as { text?: unknown }).text : undefined,
		thinking: block && typeof block === "object" ? (block as { thinking?: unknown }).thinking : undefined,
	})) : [];
	return { message, content, blocks, expanded: candidate.expanded ?? candidate._expanded };
}
function sameSnapshot(first: MessageSnapshot, next: MessageSnapshot): boolean {
	return first.message === next.message && first.content === next.content && first.expanded === next.expanded
		&& first.blocks.length === next.blocks.length && first.blocks.every((block, index) => block.block === next.blocks[index].block
			&& block.text === next.blocks[index].text && block.thinking === next.blocks[index].thinking);
}
/** Bounded, session-owned LRU. Explicit clear on rebuild; width/palette/content changes miss automatically. */
export class MessageRenderCache {
	private readonly entries = new Map<object, MessageCacheEntry>();
	private readonly limit: number;
	private disposed = false;
	constructor(limit = 256) { this.limit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 256; }
	get size(): number { return this.entries.size; }
	get(owner: object, width: number, options: MessageRenderCacheOptions = {}): readonly string[] | undefined {
		if (this.disposed) return undefined;
		const cached = this.entries.get(owner);
		if (!cached) return undefined;
		if (cached.width !== width || cached.options.paletteRevision !== options.paletteRevision || cached.options.epoch !== options.epoch
			|| cached.options.mode !== options.mode || cached.options.generation !== options.generation || cached.options.contentRevision !== options.contentRevision
			|| cached.options.expanded !== options.expanded || !sameSnapshot(cached.snapshot, messageSnapshot(owner))) {
			this.entries.delete(owner);
			return undefined;
		}
		this.entries.delete(owner);
		this.entries.set(owner, cached);
		return cached.lines;
	}
	set(owner: object, width: number, lines: readonly string[], options: MessageRenderCacheOptions = {}): readonly string[] {
		if (this.disposed || !this.limit) return lines;
		this.entries.delete(owner);
		this.entries.set(owner, { width, lines, options: { ...options }, snapshot: messageSnapshot(owner) });
		while (this.entries.size > this.limit) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			this.entries.delete(oldest);
		}
		return lines;
	}
	clear(owner?: object): void { if (owner) this.entries.delete(owner); else this.entries.clear(); }
	dispose(): void { this.clear(); this.disposed = true; }
}
