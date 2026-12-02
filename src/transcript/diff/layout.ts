/** Pure unified/split diff layout extracted from pi-claude-code-ui; every render receives its palette and cache. */
import { diffWords } from "diff";
import type { BundledLanguage } from "shiki";
import type { DiffLayout } from "../preferences.ts";
import { TRANSPARENT_RESET, truncateToWidth, visibleWidth } from "../render/text.ts";
import type { DiffColors, PaletteSnapshot } from "../theme/palette.ts";
import { hlBlock, MAX_HL_CHARS, type HighlightCache } from "./highlight.ts";
import { countDiffHunks, type DiffLine, type ParsedDiff } from "./model.ts";

const BOLD = "\x1b[1m";
const DIM = "\x1b[2m";
const MAX_TERM_WIDTH = 210;
const DEFAULT_TERM_WIDTH = 200;
const MAX_PREVIEW_LINES = 60;
const MAX_RENDER_LINES = 150;
const WORD_DIFF_MIN_SIMILARITY = 0.15;
const TERMINAL_SEQUENCE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-_])/g;

export interface TerminalWidthSource {
	readonly stdoutColumns?: number;
	readonly stderrColumns?: number;
	readonly columns?: string | number;
}

/** Caller supplies terminal measurements. No process.stdout/env reads occur during layout. */
export function termWidth(source: number | TerminalWidthSource = {}): number {
	const options = typeof source === "number" ? { stdoutColumns: source } : source;
	const configured = typeof options.columns === "string" ? parseInt(options.columns, 10) : options.columns;
	const raw = [options.stdoutColumns, options.stderrColumns, configured].find((width) => typeof width === "number" && Number.isFinite(width) && width > 0) ?? DEFAULT_TERM_WIDTH;
	return Math.max(40, Math.min(Math.floor(raw) - 4, MAX_TERM_WIDTH));
}

export function branchDiffWidth(componentWidth?: number, chromeWidth = 4, terminalWidth = termWidth()): number {
	const width = typeof componentWidth === "number" && Number.isFinite(componentWidth) ? Math.floor(componentWidth) : terminalWidth;
	return Math.max(20, Math.min(width - Math.max(0, Math.floor(chromeWidth)), MAX_TERM_WIDTH));
}

export function adaptiveWrapRows(width = termWidth()): number { return width >= 180 ? 3 : width >= 120 ? 2 : 1; }
function tabs(text: string): string { return text.replaceAll("\t", "  "); }
function validWidth(width: number): number { return Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0; }
function normalizedLayout(layout: string): DiffLayout { return layout === "split" || layout === "unified" ? layout : "auto"; }

export interface AnsiCell { readonly text: string; readonly width: number; }

/** ANSI controls occupy zero cells; CJK/combining marks/ZWJ emoji stay in complete grapheme clusters. */
export function toCells(text: string): AnsiCell[] {
	const cells: AnsiCell[] = [];
	// Constructed only on demand, not at module evaluation; no shared mutable segmentation/width caches.
	let segmenter: Intl.Segmenter | undefined;
	const append = (plain: string): void => {
		if (/^[\x20-\x7e]*$/.test(plain)) {
			for (const character of plain) cells.push({ text: character, width: 1 });
		} else {
			segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
			for (const { segment } of segmenter.segment(plain)) cells.push({ text: segment, width: visibleWidth(segment) });
		}
	};
	let cursor = 0;
	for (const match of text.matchAll(TERMINAL_SEQUENCE)) {
		append(text.slice(cursor, match.index));
		cells.push({ text: match[0], width: 0 });
		cursor = match.index + match[0].length;
	}
	append(text.slice(cursor));
	return cells;
}

export function fit(value: string, width: number, palette?: Pick<PaletteSnapshot, "fgDim">): string {
	const ceiling = validWidth(width);
	if (!ceiling) return "";
	const measured = visibleWidth(value);
	if (measured <= ceiling) return value + " ".repeat(ceiling - measured);
	const budget = ceiling > 2 ? ceiling - 1 : ceiling;
	let output = "";
	let columns = 0;
	for (const cell of toCells(value)) {
		if (columns + cell.width > budget) break;
		output += cell.text;
		columns += cell.width;
	}
	return output + " ".repeat(budget - columns) + TRANSPARENT_RESET
		+ (ceiling > 2 ? `${palette?.fgDim ?? ""}›${TRANSPARENT_RESET}` : "");
}

/** Track SGR state across wraps, including combined foreground/background/attribute sequences. */
function ansiState(text: string): string {
	const attributes = new Map<string, string>();
	for (const match of text.matchAll(/\x1b\[([\d;]*)m/g)) {
		const parts = (match[1] || "0").split(";").map(Number);
		for (let index = 0; index < parts.length; index++) {
			const code = parts[index];
			if (code === 0) { attributes.clear(); continue; }
			let count = 1;
			let key = String(code);
			if (code === 38 || code === 48) { count = parts[index + 1] === 2 ? 5 : parts[index + 1] === 5 ? 3 : 1; key = code === 38 ? "fg" : "bg"; }
			else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) key = "fg";
			else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) key = "bg";
			else if (code === 39 || code === 49) { attributes.delete(code === 39 ? "fg" : "bg"); continue; }
			else if (code === 22) { attributes.delete("1"); attributes.delete("2"); continue; }
			else if (code === 23 || code === 24 || code === 25 || code === 27 || code === 28 || code === 29) {
				attributes.delete(String(code - 20)); continue;
			}
			attributes.set(key, `\x1b[${parts.slice(index, index + count).join(";")}m`);
			index += count - 1;
		}
	}
	return [...attributes.values()].join("");
}

/** Cell-exact, bounded wrapping. Too-wide graphemes become a single-cell marker rather than leaking columns. */
export function wrapAnsi(
	text: string, width: number, maxRows = adaptiveWrapRows(), fillBg = "", palette?: Pick<PaletteSnapshot, "fgDim">,
): string[] {
	const ceiling = validWidth(width);
	if (!ceiling) return [""];
	const limit = Number.isFinite(maxRows) ? Math.max(1, Math.floor(maxRows)) : 1;
	const cells = toCells(text);
	const rows: string[] = [];
	let cursor = 0;
	let style = "";
	let remaining = cells.reduce((sum, cell) => sum + cell.width, 0);
	while (cursor < cells.length || rows.length === 0) {
		const last = rows.length === limit - 1;
		const clipped = last && remaining > ceiling;
		const budget = clipped && ceiling > 2 ? ceiling - 1 : ceiling;
		let row = fillBg + style;
		let columns = 0;
		let consumed = false;
		while (cursor < cells.length) {
			const cell = cells[cursor];
			if (columns + cell.width > budget) {
				if (cell.width > budget && columns === 0 && !clipped) {
					row += "›";
					columns++;
					remaining -= cell.width;
					cursor++;
					consumed = true;
				}
				break;
			}
			row += cell.text;
			columns += cell.width;
			remaining -= cell.width;
			cursor++;
			if (cell.width) consumed = true;
		}
		style = ansiState(row);
		row += fillBg + " ".repeat(Math.max(0, budget - columns));
		if (clipped && ceiling > 2) row += `${TRANSPARENT_RESET}${palette?.fgDim ?? ""}›`;
		rows.push(`${row}${TRANSPARENT_RESET}`);
		if (last || cursor === cells.length) break;
		// Defensive progress for controls and malformed zero-width input.
		if (!consumed && columns === 0 && cursor < cells.length) cursor++;
	}
	return rows;
}

/** Both old and new numbers count; ctx numbers can differ after a preceding insertion. */
export function maxLineNumber(lines: readonly DiffLine[]): number {
	let maximum = 0;
	for (const line of lines) if (line.type !== "sep") maximum = Math.max(maximum, line.oldNum ?? 0, line.newNum ?? 0);
	return maximum;
}

export function shouldUseSplit(diff: ParsedDiff, width: number, maxRows = MAX_PREVIEW_LINES, layout: DiffLayout | string = "auto"): boolean {
	if (!diff.lines.length || normalizedLayout(layout) === "unified") return false;
	const ceiling = validWidth(width);
	const numberWidth = Math.max(2, String(maxLineNumber(diff.lines)).length);
	const codeWidth = Math.floor((ceiling - 1) / 2) - numberWidth - 5;
	if (layout === "split") return codeWidth >= 12;
	if (ceiling < 150 || codeWidth < 60) return false;
	let count = 0;
	let wraps = 0;
	for (const line of diff.lines.slice(0, Math.max(0, maxRows))) {
		if (line.type === "sep") continue;
		count++;
		if (visibleWidth(tabs(line.content)) > codeWidth) wraps++;
	}
	return count === 0 || (wraps < 8 && wraps / count < 0.2);
}

export interface WordDiffAnalysis {
	readonly similarity: number;
	readonly oldRanges: Array<[number, number]>;
	readonly newRanges: Array<[number, number]>;
}

/** Ranges use UTF-16 offsets, exactly like diffWords; they are not terminal cell positions. */
export function wordDiffAnalysis(oldText: string, newText: string): WordDiffAnalysis {
	const oldRanges: Array<[number, number]> = [];
	const newRanges: Array<[number, number]> = [];
	let oldOffset = 0;
	let newOffset = 0;
	let unchanged = 0;
	for (const part of diffWords(oldText, newText)) {
		if (part.removed) { oldRanges.push([oldOffset, oldOffset + part.value.length]); oldOffset += part.value.length; }
		else if (part.added) { newRanges.push([newOffset, newOffset + part.value.length]); newOffset += part.value.length; }
		else { oldOffset += part.value.length; newOffset += part.value.length; unchanged += part.value.length; }
	}
	return { similarity: Math.max(oldText.length, newText.length) ? unchanged / Math.max(oldText.length, newText.length) : 1, oldRanges, newRanges };
}

function changesBackground(sequence: string): boolean {
	const match = /^\x1b\[([\d;]*)m$/.exec(sequence);
	if (!match) return false;
	const parts = (match[1] || "0").split(";").map(Number);
	for (let index = 0; index < parts.length; index++) {
		const code = parts[index];
		if (code === 0 || code === 49 || code === 48 || (code >= 40 && code <= 47) || (code >= 100 && code <= 107)) return true;
		if (code === 38) index += parts[index + 1] === 2 ? 4 : parts[index + 1] === 5 ? 2 : 0;
	}
	return false;
}

/** Preserve syntax/controls and reassert word backgrounds after resets; never split a grapheme to add an escape. */
export function injectBg(ansiLine: string, ranges: ReadonlyArray<readonly [number, number]>, baseBg: string, highlightBg: string): string {
	let output = baseBg;
	let offset = 0;
	let highlighted = false;
	for (const cell of toCells(ansiLine)) {
		if (cell.text.startsWith("\x1b")) {
			output += cell.text;
			if (changesBackground(cell.text)) {
				output += highlighted ? highlightBg : baseBg;
			}
			continue;
		}
		const end = offset + cell.text.length;
		const wanted = ranges.some(([start, stop]) => start < end && stop > offset);
		if (wanted !== highlighted) { highlighted = wanted; output += highlighted ? highlightBg : baseBg; }
		output += cell.text;
		offset = end;
	}
	return output + TRANSPARENT_RESET;
}

export function plainWordDiff(oldText: string, newText: string, palette: PaletteSnapshot): { old: string; new: string } {
	const analysis = wordDiffAnalysis(oldText, newText);
	return {
		old: injectBg(oldText, analysis.oldRanges, palette.bgDel, palette.bgDelWord),
		new: injectBg(newText, analysis.newRanges, palette.bgAdd, palette.bgAddWord),
	};
}

export function summarizeDiff(added: number, removed: number, palette: PaletteSnapshot): string {
	const parts: string[] = [];
	if (added > 0) parts.push(`${palette.fgAdd}+${added}${TRANSPARENT_RESET}`);
	if (removed > 0) parts.push(`${palette.fgDel}-${removed}${TRANSPARENT_RESET}`);
	return parts.length ? parts.join(" ") : `${palette.fgDim}no changes${TRANSPARENT_RESET}`;
}

export function diffSummaryWithMeta(added: number, removed: number, hunks: number, mode: string, palette: PaletteSnapshot): string {
	const extras: string[] = [];
	if (hunks > 0) extras.push(`${palette.fgDim}${hunks} hunk${hunks === 1 ? "" : "s"}${TRANSPARENT_RESET}`);
	if (mode) extras.push(`${palette.fgDim}${mode}${TRANSPARENT_RESET}`);
	const separator = ` ${palette.fgDim}·${TRANSPARENT_RESET} `;
	return summarizeDiff(added, removed, palette) + (extras.length ? separator + extras.join(separator) : "");
}

export function collapsedDiffHint(remainingLines: number, hiddenHunks: number, width = termWidth(), toggleHint = "ctrl+o to expand"): string {
	const ceiling = validWidth(width);
	const candidates = [
		`… (${remainingLines} more diff lines${hiddenHunks > 0 ? ` · ${hiddenHunks} more hunks` : ""}${toggleHint ? ` · ${toggleHint}` : ""})`,
		`… (${remainingLines} more lines${hiddenHunks > 0 ? ` · ${hiddenHunks} hunks` : ""})`,
		`… (+${remainingLines}${hiddenHunks > 0 ? ` · +${hiddenHunks}h` : ""})`, "…",
	];
	return candidates.find((candidate) => visibleWidth(candidate) <= ceiling) ?? truncateToWidth("…", ceiling, "");
}

export function diffRule(width: number, palette: PaletteSnapshot): string {
	return `${palette.bgBase}${palette.fgRule}${"─".repeat(validWidth(width))}${TRANSPARENT_RESET}`;
}

export interface DiffRenderOptions {
	readonly width?: number;
	readonly maxLines?: number;
	readonly layout?: DiffLayout | string;
	readonly diffColors?: DiffColors;
	readonly toggleHint?: string;
}

function lineNumber(number: number | null, width: number, foreground: string): string {
	return number === null ? " ".repeat(width) : foreground + String(number).padStart(width, " ");
}
function stripes(width: number, palette: PaletteSnapshot): string {
	return `${palette.bgBase}${palette.fgStripe}${"╱".repeat(Math.max(0, width))}${TRANSPARENT_RESET}`;
}
function limitLines(max: number | undefined, fallback: number): number {
	return max === undefined || !Number.isFinite(max) ? fallback : Math.max(0, Math.floor(max));
}
function hintRow(remaining: readonly DiffLine[], remainingCount: number, width: number, palette: PaletteSnapshot, toggleHint?: string): string {
	return fit(`${palette.bgBase}${palette.fgDim}  ${collapsedDiffHint(remainingCount, countDiffHunks({ lines: [...remaining], added: 0, removed: 0, chars: 0 }), Math.max(0, width - 2), toggleHint)}${TRANSPARENT_RESET}`, width, palette);
}

export async function renderUnified(
	diff: ParsedDiff, language: BundledLanguage | undefined, palette: PaletteSnapshot, cache: HighlightCache, options: DiffRenderOptions = {},
): Promise<string> {
	if (!diff.lines.length) return "";
	const width = validWidth(options.width ?? termWidth());
	if (!width) return "";
	const visible = diff.lines.slice(0, limitLines(options.maxLines, MAX_RENDER_LINES));
	const colors = options.diffColors ?? palette.diffColors;
	// Narrow rows must still fit the actual supplied width; do not force a 20-cell code column.
	const numberWidth = Math.min(Math.max(2, String(maxLineNumber(visible)).length), Math.max(1, width - 6));
	const gutterWidth = numberWidth + 5;
	const codeWidth = Math.max(0, width - gutterWidth);
	const canHighlight = diff.chars <= MAX_HL_CHARS && visible.length <= MAX_RENDER_LINES;
	const oldSource: string[] = [];
	const newSource: string[] = [];
	for (const line of visible) {
		if (line.type === "ctx" || line.type === "del") oldSource.push(line.content);
		if (line.type === "ctx" || line.type === "add") newSource.push(line.content);
	}
	const [oldHighlight, newHighlight] = canHighlight
		? await Promise.all([hlBlock(oldSource.join("\n"), language, palette, cache), hlBlock(newSource.join("\n"), language, palette, cache)])
		: [oldSource, newSource];
	let oldIndex = 0;
	let newIndex = 0;
	let index = 0;
	const output: string[] = [diffRule(width, palette)];
	const emit = (number: number | null, sign: "-" | "+" | " ", gutterBg: string, signFg: string, body: string, bodyBg: string): void => {
		const foreground = sign === "-" ? colors.fgDel : sign === "+" ? colors.fgAdd : "";
		const border = foreground ? `${foreground}▌${TRANSPARENT_RESET}` : `${palette.bgBase} `;
		const gutter = `${border}${gutterBg}${lineNumber(number, numberWidth, foreground || palette.fgLnum)}${signFg}${sign} ${TRANSPARENT_RESET}${palette.divider} `;
		const continuation = `${border}${gutterBg}${" ".repeat(numberWidth + 2)}${TRANSPARENT_RESET}${palette.divider} `;
		const rows = wrapAnsi(tabs(body), codeWidth, adaptiveWrapRows(width), bodyBg, palette);
		for (let row = 0; row < rows.length; row++) output.push(fit(`${row === 0 ? gutter : continuation}${rows[row]}${TRANSPARENT_RESET}`, width, palette));
	};
	while (index < visible.length) {
		const line = visible[index];
		if (line.type === "sep") {
			const label = line.newNum && line.newNum > 0 ? ` ${line.newNum} unmodified lines ` : "···";
			const labelWidth = Math.min(width, 72);
			const pad = Math.max(0, labelWidth - visibleWidth(label) - 2);
			output.push(fit(`${palette.bgBase}${palette.fgDim}${"─".repeat(Math.floor(pad / 2))}${label}${"─".repeat(pad - Math.floor(pad / 2))}${TRANSPARENT_RESET}`, labelWidth, palette));
			index++;
			continue;
		}
		if (line.type === "ctx") {
			emit(line.newNum, " ", palette.bgBase, colors.fgCtx, `${palette.bgBase}${DIM}${oldHighlight[oldIndex] ?? line.content}`, palette.bgBase);
			oldIndex++; newIndex++; index++;
			continue;
		}
		const deletions: Array<{ line: DiffLine; highlight: string }> = [];
		const additions: Array<{ line: DiffLine; highlight: string }> = [];
		while (index < visible.length && visible[index].type === "del") {
			deletions.push({ line: visible[index], highlight: oldHighlight[oldIndex++] ?? visible[index].content }); index++;
		}
		while (index < visible.length && visible[index].type === "add") {
			additions.push({ line: visible[index], highlight: newHighlight[newIndex++] ?? visible[index].content }); index++;
		}
		const analysis = deletions.length === 1 && additions.length === 1 ? wordDiffAnalysis(deletions[0].line.content, additions[0].line.content) : null;
		const paired = analysis && analysis.similarity >= WORD_DIFF_MIN_SIMILARITY;
		for (const deletion of deletions) emit(deletion.line.oldNum, "-", palette.bgGutterDel, colors.fgDel + BOLD,
			paired ? injectBg(deletion.highlight, analysis.oldRanges, palette.bgDel, palette.bgDelWord) : palette.bgDel + deletion.highlight, palette.bgDel);
		for (const addition of additions) emit(addition.line.newNum, "+", palette.bgGutterAdd, colors.fgAdd + BOLD,
			paired ? injectBg(addition.highlight, analysis.newRanges, palette.bgAdd, palette.bgAddWord) : palette.bgAdd + addition.highlight, palette.bgAdd);
	}
	output.push(diffRule(width, palette));
	if (diff.lines.length > visible.length) output.push(hintRow(diff.lines.slice(visible.length), diff.lines.length - visible.length, width, palette, options.toggleHint));
	return output.join("\n");
}

/** Entry for auto/forced split layouts; safely delegates to unified when both code columns cannot fit. */
export async function renderSplit(
	diff: ParsedDiff, language: BundledLanguage | undefined, palette: PaletteSnapshot, cache: HighlightCache, options: DiffRenderOptions = {},
): Promise<string> {
	const width = validWidth(options.width ?? termWidth());
	const max = limitLines(options.maxLines, MAX_PREVIEW_LINES);
	const layout = normalizedLayout(options.layout ?? "auto");
	if (!shouldUseSplit(diff, width, max, layout)) return renderUnified(diff, language, palette, cache, options);
	type Row = { left: DiffLine | null; right: DiffLine | null };
	const rows: Row[] = [];
	let index = 0;
	while (index < diff.lines.length) {
		const line = diff.lines[index];
		if (line.type === "sep" || line.type === "ctx") { rows.push({ left: line, right: line }); index++; continue; }
		const deletions: DiffLine[] = [];
		const additions: DiffLine[] = [];
		while (index < diff.lines.length && diff.lines[index].type === "del") deletions.push(diff.lines[index++]);
		while (index < diff.lines.length && diff.lines[index].type === "add") additions.push(diff.lines[index++]);
		for (let row = 0; row < Math.max(deletions.length, additions.length); row++) rows.push({ left: deletions[row] ?? null, right: additions[row] ?? null });
	}
	const visible = rows.slice(0, max);
	const halfWidth = Math.floor((width - 1) / 2);
	const numberWidth = Math.max(2, String(maxLineNumber(diff.lines)).length);
	const codeWidth = halfWidth - numberWidth - 5;
	const wrapRows = layout === "split" ? Math.max(adaptiveWrapRows(width), 8) : adaptiveWrapRows(width);
	const colors = options.diffColors ?? palette.diffColors;
	const canHighlight = diff.chars <= MAX_HL_CHARS && visible.length <= MAX_RENDER_LINES;
	const leftSource = visible.flatMap((row) => row.left && row.left.type !== "sep" ? [row.left.content] : []);
	const rightSource = visible.flatMap((row) => row.right && row.right.type !== "sep" ? [row.right.content] : []);
	const [leftHighlight, rightHighlight] = canHighlight
		? await Promise.all([hlBlock(leftSource.join("\n"), language, palette, cache), hlBlock(rightSource.join("\n"), language, palette, cache)])
		: [leftSource, rightSource];
	let leftIndex = 0;
	let rightIndex = 0;
	type Half = { gutter: string; continuation: string; body: string[] };
	const buildHalf = (line: DiffLine | null, highlight: string, ranges: Array<[number, number]> | undefined, side: "left" | "right"): Half => {
		if (!line) {
			const gutter = ` ${palette.fgStripe}${"╱".repeat(numberWidth + 2)}${TRANSPARENT_RESET}${palette.divider} `;
			return { gutter, continuation: gutter, body: [stripes(codeWidth, palette)] };
		}
		if (line.type === "sep") {
			const label = line.newNum && line.newNum > 0 ? `··· ${line.newNum} lines ···` : "···";
			const gutter = `${palette.bgBase} ${" ".repeat(numberWidth + 2)}${palette.divider} `;
			return { gutter, continuation: gutter, body: [`${palette.bgBase}${palette.fgDim}${fit(label, codeWidth, palette)}${TRANSPARENT_RESET}`] };
		}
		const deletion = line.type === "del";
		const addition = line.type === "add";
		const gutterBg = deletion ? palette.bgGutterDel : addition ? palette.bgGutterAdd : palette.bgBase;
		const bodyBg = deletion ? palette.bgDel : addition ? palette.bgAdd : palette.bgBase;
		const foreground = deletion ? colors.fgDel : addition ? colors.fgAdd : colors.fgCtx;
		const sign = deletion ? "-" : addition ? "+" : " ";
		const number = deletion ? line.oldNum : addition ? line.newNum : side === "left" ? line.oldNum : line.newNum;
		const borderFg = deletion ? colors.fgDel : addition ? colors.fgAdd : "";
		const border = borderFg ? `${borderFg}▌${TRANSPARENT_RESET}` : ` ${palette.bgBase}`;
		const body = ranges?.length ? injectBg(highlight, ranges, bodyBg, deletion ? palette.bgDelWord : palette.bgAddWord)
			: `${bodyBg}${deletion || addition ? "" : DIM}${highlight}`;
		const gutter = `${border}${gutterBg}${lineNumber(number, numberWidth, borderFg || palette.fgLnum)}${foreground}${BOLD}${sign} ${TRANSPARENT_RESET}${palette.divider} `;
		const continuation = `${border}${gutterBg}${" ".repeat(numberWidth + 2)}${TRANSPARENT_RESET}${palette.divider} `;
		return { gutter, continuation, body: wrapAnsi(tabs(body), codeWidth, wrapRows, bodyBg, palette) };
	};
	const join = (left: string, right: string, separator = palette.divider): string => `${fit(left, halfWidth, palette)}${separator}${fit(right, width - halfWidth - 1, palette)}`;
	const ruleDivider = `${palette.fgRule}┊${TRANSPARENT_RESET}`;
	const headingIndent = " ".repeat(Math.max(0, numberWidth - 2));
	const output = [join(`${palette.bgBase}${headingIndent}${colors.fgDel}${DIM}old${TRANSPARENT_RESET}`, `${palette.bgBase}${headingIndent}${colors.fgAdd}${DIM}new${TRANSPARENT_RESET}`, ruleDivider),
		join(diffRule(halfWidth, palette), diffRule(width - halfWidth - 1, palette), ruleDivider)];
	for (const row of visible) {
		const paired = row.left?.type === "del" && row.right?.type === "add";
		const analysis = paired && row.left && row.right ? wordDiffAnalysis(row.left.content, row.right.content) : undefined;
		const ranges = analysis && analysis.similarity >= WORD_DIFF_MIN_SIMILARITY ? analysis : undefined;
		const left = buildHalf(row.left, row.left && row.left.type !== "sep" ? leftHighlight[leftIndex++] ?? row.left.content : "", ranges?.oldRanges, "left");
		const right = buildHalf(row.right, row.right && row.right.type !== "sep" ? rightHighlight[rightIndex++] ?? row.right.content : "", ranges?.newRanges, "right");
		for (let part = 0; part < Math.max(left.body.length, right.body.length); part++) {
			const leftBody = left.body[part] ?? (!row.left ? stripes(codeWidth, palette) : `${palette.bgEmpty}${" ".repeat(codeWidth)}${TRANSPARENT_RESET}`);
			const rightBody = right.body[part] ?? (!row.right ? stripes(codeWidth, palette) : `${palette.bgEmpty}${" ".repeat(codeWidth)}${TRANSPARENT_RESET}`);
			output.push(join((part ? left.continuation : left.gutter) + leftBody, (part ? right.continuation : right.gutter) + rightBody));
		}
	}
	output.push(join(diffRule(halfWidth, palette), diffRule(width - halfWidth - 1, palette), ruleDivider));
	if (rows.length > visible.length) output.push(hintRow(rows.slice(visible.length).flatMap((row) => row.left ? [row.left] : row.right ? [row.right] : []), rows.length - visible.length, width, palette, options.toggleHint));
	return output.join("\n");
}
