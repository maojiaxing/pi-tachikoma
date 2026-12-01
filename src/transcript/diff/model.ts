/** Pure diff parsing/localization. File snapshots and historical metadata are supplied by the caller. */
import { parsePatch, structuredPatch } from "diff";
import type { BundledLanguage } from "shiki";
import { langForFile } from "./highlight.ts";

export interface DiffLine {
	type: "add" | "del" | "ctx" | "sep";
	oldNum: number | null;
	newNum: number | null;
	content: string;
}

export interface ParsedDiff {
	lines: DiffLine[];
	added: number;
	removed: number;
	chars: number;
}

export interface EditOperation {
	oldText: string;
	newText: string;
}

export interface EditOperationSummary {
	diffs: ParsedDiff[];
	totalAdded: number;
	totalRemoved: number;
	totalLines: number;
	totalHunks: number;
	/** Unstyled text; terminal colors belong to the renderer. */
	summary: string;
}

/** Saved with a result so replay never needs the file (which may have changed or been deleted). */
export interface SavedEditPreview {
	oldLine: number;
	newLine: number;
	/** Actual normalized replaced text when a fuzzy match differs from the requested oldText. */
	oldText?: string;
}

export interface LocalizedEditDiff {
	diff: ParsedDiff;
	line: number;
	saved?: SavedEditPreview;
}

export interface ApplyPatchChangePreview {
	kind: "add" | "update" | "delete";
	path: string;
	displayPath: string;
	moveTo?: string;
	diff: ParsedDiff;
	language: BundledLanguage | undefined;
	hunks: number;
	summary: string;
	line: number;
}

export interface ApplyPatchPreview {
	changes: ApplyPatchChangePreview[];
	totalAdded: number;
	totalRemoved: number;
	totalHunks: number;
	totalLines: number;
	summary: string;
}

export interface ApplyPatchResultMeta {
	changeCount: number;
	totalAdded: number;
	totalRemoved: number;
	totalHunks: number;
	totalLines: number;
	firstChange?: {
		displayPath: string;
		kind: ApplyPatchChangePreview["kind"];
		hunks: number;
		line: number;
		added: number;
		removed: number;
	};
}

/** Source snapshots keyed by the patch's original path, not its formatted or moved path. */
export type ApplyPatchSourceContents = Readonly<Record<string, string | undefined>>;

/** Same line/hunk/character shape as the upstream renderer; separator newNum holds omitted old-line count. */
export function parseDiff(oldContent: string, newContent: string, ctxLines = 3): ParsedDiff {
	const patch = structuredPatch("", "", oldContent, newContent, "", "", { context: ctxLines });
	const lines: DiffLine[] = [];
	let added = 0;
	let removed = 0;
	for (let index = 0; index < patch.hunks.length; index++) {
		const hunk = patch.hunks[index];
		if (index > 0) {
			const previous = patch.hunks[index - 1];
			const gap = hunk.oldStart - (previous.oldStart + previous.oldLines);
			lines.push({ type: "sep", oldNum: null, newNum: gap > 0 ? gap : null, content: "" });
		}
		let oldLine = hunk.oldStart;
		let newLine = hunk.newStart;
		for (const raw of hunk.lines) {
			if (raw === "\\ No newline at end of file") continue;
			const content = raw.slice(1);
			if (raw[0] === "+") {
				lines.push({ type: "add", oldNum: null, newNum: newLine++, content });
				added++;
			} else if (raw[0] === "-") {
				lines.push({ type: "del", oldNum: oldLine++, newNum: null, content });
				removed++;
			} else {
				lines.push({ type: "ctx", oldNum: oldLine++, newNum: newLine++, content });
			}
		}
	}
	return { lines, added, removed, chars: oldContent.length + newContent.length };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function editOperation(value: unknown): EditOperation {
	if (!isRecord(value)) return { oldText: "", newText: "" };
	return {
		oldText: typeof value.oldText === "string" ? value.oldText : typeof value.old_text === "string" ? value.old_text : "",
		newText: typeof value.newText === "string" ? value.newText : typeof value.new_text === "string" ? value.new_text : "",
	};
}

export function getEditOperations(input: unknown): EditOperation[] {
	const candidates = isRecord(input) && Array.isArray(input.edits) ? input.edits : [input];
	return candidates.map(editOperation).filter((edit) => edit.oldText.length > 0 && edit.oldText !== edit.newText);
}

function summarizeCounts(added: number, removed: number): string {
	const parts: string[] = [];
	if (added > 0) parts.push(`+${added}`);
	if (removed > 0) parts.push(`-${removed}`);
	return parts.join(" ") || "no changes";
}

export function summarizeEditOperations(operations: readonly EditOperation[]): EditOperationSummary {
	const diffs = operations.map((edit) => parseDiff(edit.oldText, edit.newText));
	const totalAdded = diffs.reduce((sum, diff) => sum + diff.added, 0);
	const totalRemoved = diffs.reduce((sum, diff) => sum + diff.removed, 0);
	const totalLines = diffs.reduce((sum, diff) => sum + diff.lines.length, 0);
	const totalHunks = diffs.reduce((sum, diff) => sum + countDiffHunks(diff), 0);
	return { diffs, totalAdded, totalRemoved, totalLines, totalHunks, summary: summarizeCounts(totalAdded, totalRemoved) };
}

export function normalizeToLf(text: string): string {
	return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function stripBomText(text: string): string {
	return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

export function normalizeTextForFuzzyMatch(text: string): string {
	return text.normalize("NFKC").split("\n").map((line) => line.trimEnd()).join("\n")
		.replace(/[\u2018\u2019\u201A\u201B]/g, "'")
		.replace(/[\u201C\u201D\u201E\u201F]/g, '"')
		.replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
		.replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

/** Fuzzy indices/lengths address normalizeTextForFuzzyMatch(content), not the raw text. */
export function findEditMatch(content: string, oldText: string): { found: boolean; index: number; matchLength: number; usedFuzzyMatch: boolean } {
	const exactIndex = content.indexOf(oldText);
	if (exactIndex !== -1) return { found: true, index: exactIndex, matchLength: oldText.length, usedFuzzyMatch: false };
	const fuzzyOldText = normalizeTextForFuzzyMatch(oldText);
	const fuzzyIndex = normalizeTextForFuzzyMatch(content).indexOf(fuzzyOldText);
	return fuzzyIndex === -1
		? { found: false, index: -1, matchLength: 0, usedFuzzyMatch: false }
		: { found: true, index: fuzzyIndex, matchLength: fuzzyOldText.length, usedFuzzyMatch: true };
}

/** Count overlapping matches too: even an exact hit is unsafe when a second fuzzy-equivalent hit exists. */
export function countFuzzyOccurrences(content: string, oldText: string): number {
	const haystack = normalizeTextForFuzzyMatch(content);
	const needle = normalizeTextForFuzzyMatch(oldText);
	if (!needle) return 0;
	let count = 0;
	let from = 0;
	while (from <= haystack.length - needle.length) {
		const index = haystack.indexOf(needle, from);
		if (index === -1) break;
		count++;
		from = index + 1;
	}
	return count;
}

/** Callers normalize line endings before positioning. */
export function lineNumberAtIndex(text: string, index: number): number {
	return text.slice(0, Math.max(0, index)).split("\n").length;
}

export function countLineBreaks(text: string): number {
	return (text.match(/\n/g) ?? []).length;
}

export function offsetParsedDiff(diff: ParsedDiff, oldOffset: number, newOffset = oldOffset): ParsedDiff {
	return {
		...diff,
		lines: diff.lines.map((line) => line.type === "sep" ? { ...line } : {
			...line,
			oldNum: line.oldNum === null ? null : line.oldNum + oldOffset,
			newNum: line.newNum === null ? null : line.newNum + newOffset,
		}),
	};
}

export function getFirstChangedNewLine(diff: ParsedDiff): number {
	let currentNewLine = 0;
	for (let index = 0; index < diff.lines.length; index++) {
		const line = diff.lines[index];
		if (line.type === "sep") {
			currentNewLine = 0;
			continue;
		}
		if (line.type === "ctx") {
			currentNewLine = (line.newNum ?? currentNewLine) + 1;
			continue;
		}
		if (line.type === "add") return line.newNum ?? currentNewLine;
		if (currentNewLine > 0) return currentNewLine;
		const next = diff.lines.slice(index + 1).find((entry) => entry.type !== "sep" && entry.newNum !== null);
		if (next?.newNum !== null && next?.newNum !== undefined) return next.newNum;
		return line.oldNum ?? 0;
	}
	return 0;
}

function isSavedEditPreview(value: unknown): value is SavedEditPreview {
	return isRecord(value)
		&& typeof value.oldLine === "number" && Number.isSafeInteger(value.oldLine) && value.oldLine > 0
		&& typeof value.newLine === "number" && Number.isSafeInteger(value.newLine) && value.newLine > 0
		&& (value.oldText === undefined || typeof value.oldText === "string");
}

export function restoreLocalizedEditDiffs(saved: unknown, operations: readonly EditOperation[]): LocalizedEditDiff[] | null {
	if (!Array.isArray(saved) || saved.length !== operations.length) return null;
	// Array.from materializes holes so a sparse saved array cannot bypass validation.
	const previews: unknown[] = Array.from(saved);
	if (!previews.every(isSavedEditPreview)) return null;
	return operations.map((edit, index) => {
		const { oldLine, newLine, oldText } = previews[index];
		const diff = offsetParsedDiff(parseDiff(normalizeToLf(oldText ?? edit.oldText), normalizeToLf(edit.newText)), oldLine - 1, newLine - 1);
		return { diff, line: getFirstChangedNewLine(diff) };
	});
}

/** Reconstruct old lines from the saved unified patch; unknown lines use an unmatchable sentinel. */
export function oldContentFromPatch(patch: string, operations: readonly EditOperation[]): string {
	const known: string[] = [];
	const changes: number[] = [];
	for (const hunk of parsePatch(normalizeToLf(patch))[0]?.hunks ?? []) {
		let at = Math.max(0, hunk.oldStart - 1);
		for (const line of hunk.lines) {
			if (line[0] === "-" || line[0] === "+") changes.push(at);
			if (line[0] === " " || line[0] === "-") known[at++] = line.slice(1);
		}
	}
	// A long oldText supplies context omitted by the patch only when one fitting location touches a change.
	const fuzzy = known.map(normalizeTextForFuzzyMatch);
	for (const { oldText } of operations) {
		const own = normalizeToLf(oldText).split("\n");
		const want = normalizeTextForFuzzyMatch(normalizeToLf(oldText)).split("\n");
		const last = want.length - 1;
		const starts = new Set<number>();
		for (const change of changes) {
			for (let at = Math.max(0, change - want.length); at <= change; at++) starts.add(at);
		}
		const fits = [...starts].filter((at) => {
			let overlaps = false;
			return want.every((line, index) => {
				const have = fuzzy[at + index];
				if (have === undefined) return true;
				overlaps = true;
				return index === 0 ? have.endsWith(line) : index === last ? have.startsWith(line) : have === line;
			}) && overlaps;
		});
		// Empty edge pieces denote only the line break adjoining oldText.
		if (fits.length === 1) own.forEach((line, index) => {
			if (line || (index > 0 && index < last)) known[fits[0] + index] ??= line;
		});
	}
	return `${Array.from(known, (line) => line ?? "\u0000").join("\n")}\n`;
}

/**
 * Localize an atomic edit batch against an explicit pre-edit snapshot (never sequential replacement text).
 * Results retain operation order; new line numbers include line deltas from earlier file positions.
 * savedPatch, when supplied, takes precedence over fileContent for legacy historical replay.
 */
export function computeLocalizedEditDiffs(fileContent: string | undefined, operations: readonly EditOperation[], savedPatch?: string): LocalizedEditDiff[] | null {
	if (operations.length === 0 || (fileContent === undefined && savedPatch === undefined)) return null;
	try {
		const rawContent = savedPatch === undefined ? fileContent : oldContentFromPatch(savedPatch, operations);
		if (rawContent === undefined) return null;
		const normalizedContent = normalizeToLf(stripBomText(rawContent));
		const normalizedOps = operations.map((edit) => ({ oldText: normalizeToLf(edit.oldText), newText: normalizeToLf(edit.newText) }));
		const baseContent = normalizedOps.some((edit) => findEditMatch(normalizedContent, edit.oldText).usedFuzzyMatch)
			? normalizeTextForFuzzyMatch(normalizedContent) : normalizedContent;
		const matches: Array<{ editIndex: number; matchIndex: number; matchLength: number; newText: string }> = [];
		for (const [editIndex, edit] of normalizedOps.entries()) {
			const match = findEditMatch(baseContent, edit.oldText);
			if (!match.found || countFuzzyOccurrences(baseContent, edit.oldText) !== 1) return null;
			matches.push({ editIndex, matchIndex: match.index, matchLength: match.matchLength, newText: edit.newText });
		}
		const ordered = [...matches].sort((a, b) => a.matchIndex - b.matchIndex);
		for (let index = 1; index < ordered.length; index++) {
			if (ordered[index - 1].matchIndex + ordered[index - 1].matchLength > ordered[index].matchIndex) return null;
		}
		const localized: LocalizedEditDiff[] = [];
		let lineDelta = 0;
		for (const match of ordered) {
			const oldChunk = baseContent.slice(match.matchIndex, match.matchIndex + match.matchLength);
			const oldStartLine = lineNumberAtIndex(baseContent, match.matchIndex);
			const newStartLine = oldStartLine + lineDelta;
			const diff = offsetParsedDiff(parseDiff(oldChunk, match.newText), oldStartLine - 1, newStartLine - 1);
			const saved: SavedEditPreview = { oldLine: oldStartLine, newLine: newStartLine };
			if (oldChunk !== normalizedOps[match.editIndex].oldText) saved.oldText = oldChunk;
			localized[match.editIndex] = { diff, line: getFirstChangedNewLine(diff), saved };
			lineDelta += countLineBreaks(match.newText) - countLineBreaks(oldChunk);
		}
		return localized;
	} catch {
		// Corrupt legacy patches must not prevent displaying the tool result's unlocalized diff.
		return null;
	}
}

export function countDiffHunks(diff: ParsedDiff): number {
	return diff.lines.length === 0 ? 0 : diff.lines.filter((line) => line.type === "sep").length + 1;
}

export function extractApplyPatchFiles(patchText: string): string[] {
	const files = new Set<string>();
	for (const match of normalizeToLf(patchText).matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) {
		const path = match[1].trim();
		if (path) files.add(path);
	}
	return [...files];
}

function parsePatchBodyLine(rawLine: string): { marker: "+" | "-" | " "; content: string } {
	const marker = rawLine[0];
	return marker === "+" || marker === "-" || marker === " " ? { marker, content: rawLine.slice(1) } : { marker: " ", content: rawLine };
}

function findLineSequence(haystack: readonly string[], needle: readonly string[], fromIndex = 0): number {
	if (needle.length === 0) return Math.max(0, fromIndex);
	outer: for (let index = Math.max(0, fromIndex); index <= haystack.length - needle.length; index++) {
		for (let offset = 0; offset < needle.length; offset++) {
			if (haystack[index + offset] !== needle[offset]) continue outer;
		}
		return index;
	}
	return -1;
}

function isPatchBodyMetadata(line: string): boolean {
	return line.startsWith("*** Move to: ") || line === "*** End of File" || line === "\\ No newline at end of file";
}

function inferApplyPatchHunkStarts(lines: readonly string[], sourceContent: string): Array<{ oldStart: number | null; newStart: number | null }> {
	const sourceLines = normalizeToLf(stripBomText(sourceContent)).split("\n");
	const hunks: string[][] = [];
	let currentHunk: string[] | undefined;
	for (const rawLine of lines) {
		if (isPatchBodyMetadata(rawLine)) continue;
		if (rawLine.startsWith("@@")) {
			if (currentHunk) hunks.push(currentHunk);
			currentHunk = [];
			continue;
		}
		currentHunk ??= [];
		currentHunk.push(rawLine);
	}
	if (currentHunk) hunks.push(currentHunk);
	const starts: Array<{ oldStart: number | null; newStart: number | null }> = [];
	let searchFrom = 0;
	let lineDelta = 0;
	for (const hunk of hunks) {
		const body = hunk.map(parsePatchBodyLine);
		const oldLines = body.filter((line) => line.marker !== "+").map((line) => line.content);
		let matchIndex = findLineSequence(sourceLines, oldLines, searchFrom);
		if (matchIndex === -1) matchIndex = findLineSequence(sourceLines, oldLines);
		const oldStart = matchIndex === -1 ? null : matchIndex + 1;
		starts.push({ oldStart, newStart: oldStart === null ? null : oldStart + lineDelta });
		if (matchIndex === -1) continue;
		searchFrom = matchIndex + oldLines.length;
		lineDelta += body.filter((line) => line.marker === "+").length - body.filter((line) => line.marker === "-").length;
	}
	return starts;
}

function trimDiffSeparators(lines: DiffLine[]): DiffLine[] {
	const trimmed = [...lines];
	while (trimmed[0]?.type === "sep") trimmed.shift();
	while (trimmed[trimmed.length - 1]?.type === "sep") trimmed.pop();
	return trimmed;
}

/** Parse apply_patch update bodies, which may use numeric unified headers or unnumbered context markers. */
export function parseApplyPatchUpdateDiff(lines: readonly string[], sourceContent?: string): ParsedDiff {
	const diffLines: DiffLine[] = [];
	let added = 0;
	let removed = 0;
	let chars = 0;
	let oldLine: number | null = null;
	let newLine: number | null = null;
	let inHunk = false;
	const inferredStarts = sourceContent === undefined ? [] : inferApplyPatchHunkStarts(lines, sourceContent);
	let hunkIndex = 0;
	for (const rawLine of lines) {
		if (isPatchBodyMetadata(rawLine)) continue;
		if (rawLine.startsWith("@@")) {
			if (diffLines.length > 0 && diffLines[diffLines.length - 1].type !== "sep") diffLines.push({ type: "sep", oldNum: null, newNum: null, content: "" });
			const match = rawLine.match(/^@@\s*-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s*@@/);
			const inferred = inferredStarts[hunkIndex] ?? { oldStart: null, newStart: null };
			oldLine = match ? Number.parseInt(match[1], 10) : inferred.oldStart;
			newLine = match ? Number.parseInt(match[2], 10) : inferred.newStart;
			hunkIndex++;
			inHunk = true;
			continue;
		}
		if (!inHunk) {
			const inferred = inferredStarts[hunkIndex] ?? { oldStart: null, newStart: null };
			oldLine = inferred.oldStart;
			newLine = inferred.newStart;
			hunkIndex++;
			inHunk = true;
		}
		const { marker, content } = parsePatchBodyLine(rawLine);
		chars += content.length;
		if (marker === "+") {
			diffLines.push({ type: "add", oldNum: null, newNum: newLine, content });
			added++;
			if (newLine !== null) newLine++;
		} else if (marker === "-") {
			diffLines.push({ type: "del", oldNum: oldLine, newNum: null, content });
			removed++;
			if (oldLine !== null) oldLine++;
		} else {
			diffLines.push({ type: "ctx", oldNum: oldLine, newNum: newLine, content });
			if (oldLine !== null) oldLine++;
			if (newLine !== null) newLine++;
		}
	}
	return { lines: trimDiffSeparators(diffLines), added, removed, chars };
}

function getApplyPatchLine(diff: ParsedDiff, kind: ApplyPatchChangePreview["kind"]): number {
	if (kind === "add") return diff.lines.find((line) => line.type === "add" && line.newNum !== null)?.newNum ?? 1;
	if (kind === "delete") return diff.lines.find((line) => line.type === "del" && line.oldNum !== null)?.oldNum ?? 1;
	for (const line of diff.lines) {
		if (line.type === "add" && line.newNum !== null) return line.newNum;
		if (line.type === "del" && line.oldNum !== null) return line.oldNum;
	}
	return 0;
}

/** No cwd/global filesystem dependency. Supply pre-edit source snapshots to infer unnumbered hunks. */
export function parseApplyPatchPreview(patchText: string, displayPath: (path: string) => string = (path) => path, sourceContents: ApplyPatchSourceContents = {}): ApplyPatchPreview {
	const lines = normalizeToLf(stripBomText(patchText)).split("\n");
	const changes: ApplyPatchChangePreview[] = [];
	const fileHeader = /^\*\*\* (Add|Update|Delete) File: (.+)$/;
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (line === "*** End Patch") break;
		const header = line.match(fileHeader);
		if (!header) { index++; continue; }
		const kind = header[1] === "Add" ? "add" : header[1] === "Delete" ? "delete" : "update";
		const path = header[2].trim();
		index++;
		let moveTo: string | undefined;
		const body: string[] = [];
		while (index < lines.length && !fileHeader.test(lines[index]) && lines[index] !== "*** End Patch") {
			const entry = lines[index++];
			if (entry.startsWith("*** Move to: ")) moveTo = entry.slice("*** Move to: ".length).trim() || undefined;
			else if (!isPatchBodyMetadata(entry)) body.push(entry);
		}
		// An unmarked final empty split piece is transport whitespace, not a patch context line.
		while (body[body.length - 1] === "") body.pop();
		const sourceContent = Object.hasOwn(sourceContents, path) ? sourceContents[path] : undefined;
		const diff = kind === "add"
			? parseDiff("", body.map((entry) => entry.startsWith("+") ? entry.slice(1) : entry).join("\n"))
			: kind === "delete"
				? parseDiff(body.length > 0 ? body.map((entry) => entry.startsWith("-") ? entry.slice(1) : entry).join("\n") : normalizeToLf(stripBomText(sourceContent ?? "")), "")
				: parseApplyPatchUpdateDiff(body, sourceContent);
		changes.push({
			kind, path, displayPath: moveTo ? `${displayPath(path)} → ${displayPath(moveTo)}` : displayPath(path), moveTo,
			diff, language: langForFile(moveTo || path), hunks: countDiffHunks(diff),
			summary: summarizeCounts(diff.added, diff.removed), line: getApplyPatchLine(diff, kind),
		});
	}
	const totalAdded = changes.reduce((sum, change) => sum + change.diff.added, 0);
	const totalRemoved = changes.reduce((sum, change) => sum + change.diff.removed, 0);
	const totalHunks = changes.reduce((sum, change) => sum + change.hunks, 0);
	const totalLines = changes.reduce((sum, change) => sum + change.diff.lines.length, 0);
	return { changes, totalAdded, totalRemoved, totalHunks, totalLines, summary: summarizeCounts(totalAdded, totalRemoved) };
}

export function buildApplyPatchResultMeta(preview: ApplyPatchPreview): ApplyPatchResultMeta {
	const first = preview.changes[0];
	return {
		changeCount: preview.changes.length, totalAdded: preview.totalAdded, totalRemoved: preview.totalRemoved,
		totalHunks: preview.totalHunks, totalLines: preview.totalLines,
		firstChange: first ? {
			displayPath: first.displayPath, kind: first.kind, hunks: first.hunks, line: first.line, added: first.diff.added, removed: first.diff.removed,
		} : undefined,
	};
}

export function describeApplyPatchChange(change: ApplyPatchChangePreview): string {
	if (change.moveTo) return `Rename ${change.displayPath}`;
	if (change.kind === "add") return `Create ${change.displayPath}`;
	if (change.kind === "delete") return `Delete ${change.displayPath}`;
	return `Update ${change.displayPath}`;
}
