/** Reconstruct an edit from the recorded reply, not from a file which may no longer exist. */
import type { Component } from "@earendil-works/pi-tui";
import { langForFile } from "../diff/highlight.ts";
import { renderSplit } from "../diff/layout.ts";
import { computeLocalizedEditDiffs, getEditOperations, parseApplyPatchPreview, parseDiff, restoreLocalizedEditDiffs, type ParsedDiff } from "../diff/model.ts";
import { truncateToWidth, visibleWidth, wrapMarkedLine, WRAP_MARK } from "../render/text.ts";
import type { ToolRenderEnvironment } from "./environment.ts";
import { fields, arg } from "./call-label.ts";

interface Section { title: string; path: string; diff: ParsedDiff; }
function recorded(value: unknown): value is ParsedDiff {
	const data = fields(value);
	return Array.isArray(data.lines) && typeof data.added === "number" && typeof data.removed === "number" && typeof data.chars === "number" && data.lines.every((item) => {
		const row = fields(item);
		return ["add", "del", "ctx", "sep"].includes(String(row.type)) && typeof row.content === "string";
	});
}
export function diffSections(name: string, raw: unknown, details: Record<string, unknown>): Section[] {
	const args = fields(raw), path = arg(args, "path", "file_path");
	if (name === "write" && recorded(details.diff)) return [{ title: "", diff: details.diff, path }];
	if (name === "bash" && Array.isArray(details.fileEdits)) return details.fileEdits.flatMap((item) => {
		const file = fields(item);
		return typeof file.path === "string" && recorded(file.diff) ? [{ title: `${file.created ? "Created" : "Updated"} ${file.path}`, path: file.path, diff: file.diff }] : [];
	});
	if (name === "edit") {
		const operations = getEditOperations(args);
		const localized = Object.hasOwn(details, "preview") ? restoreLocalizedEditDiffs(details.preview, operations)
			: typeof details.patch === "string" ? computeLocalizedEditDiffs(undefined, operations, details.patch) : null;
		return operations.map((op, i) => ({
			path,
			title: operations.length > 1 ? [`Edit ${i + 1}/${operations.length}`, localized?.[i].line ? `line ${localized[i].line}` : ""].filter(Boolean).join(" · ") : "",
			diff: localized?.[i].diff ?? parseDiff(op.oldText, op.newText),
		}));
	}
	if (name === "apply_patch") return parseApplyPatchPreview(arg(args, "patchText", "patch_text", "patch", "input")).changes.map((change) => ({ path: change.path, title: `${change.kind} ${change.displayPath}`, diff: change.diff }));
	return [];
}

/** A single row owns one asynchronous generation. A late highlight never paints over a resize, reload or updated argument. */
export class DiffRow implements Component {
	private env?: ToolRenderEnvironment;
	private sections: readonly Section[];
	private readonly summary: string;
	private readonly maxLines: number;
	private redraw?: () => void;
	private width?: number;
	private lines?: string[];
	private generation = 0;
	constructor(summary: string, sections: readonly Section[], expanded: boolean, env: ToolRenderEnvironment, redraw: () => void) {
		this.env = env; this.summary = summary; this.sections = sections;
		this.maxLines = expanded ? env.preferences.extraToolOutputExpanded ? env.preferences.extraExpandedPreviewMaxLines : env.preferences.expandedPreviewMaxLines : env.preferences.diffCollapsedLines;
		this.redraw = redraw;
	}
	dispose(): void {
		this.generation++; this.env = undefined; this.redraw = undefined; this.sections = []; this.lines = undefined;
	}
	invalidate(): void { /* The Pi row is rebuilt on invalidate; matching input can keep its highlighted layout. */ }
	private bodyIndentWidth(): number {
		const marker = this.summary.indexOf(WRAP_MARK);
		if (marker === -1) return 2;
		return Math.max(0, visibleWidth(this.summary.slice(0, marker)));
	}
	private hasSummary(): boolean {
		const marker = this.summary.indexOf(WRAP_MARK);
		return marker === -1 ? this.summary.length > 0 : this.summary.slice(marker + WRAP_MARK.length).length > 0;
	}
	render(width: number): readonly string[] {
		const env = this.env;
		if (!env || env.signal.aborted || width <= 0) return [];
		const showSummary = this.hasSummary();
		if (width !== this.width) {
			this.width = width; this.lines = undefined;
			const generation = ++this.generation;
			const alive = () => this.generation === generation && !env.signal.aborted;
			const indentWidth = this.bodyIndentWidth();
			const effectiveIndent = indentWidth < width ? indentWidth : 0;
			const indent = " ".repeat(effectiveIndent);
			const contentWidth = Math.max(1, width - effectiveIndent);
			void Promise.resolve().then(async () => {
				const body: string[] = [];
				let remaining = this.maxLines;
				for (const section of this.sections) {
					if (!alive()) return;
					if (remaining <= 0) { body.push(`${indent}… more changes`); break; }
					if (section.title) body.push(...wrapMarkedLine(`${indent}${WRAP_MARK}${section.title}`, width, env.palette));
					const text = await renderSplit(section.diff, langForFile(section.path), env.palette, env.highlights,
						{ width: contentWidth, maxLines: remaining, layout: env.preferences.diffLayout });
					if (text) body.push(...text.split("\n").slice(0, remaining + 4).map((line) => truncateToWidth(`${indent}${line}`, width)));
					remaining -= Math.max(1, section.diff.lines.length);
				}
				if (!alive()) return;
				this.lines = showSummary ? [...wrapMarkedLine(this.summary, width, env.palette), ...body] : body;
				this.redraw?.();
			}).catch(() => { /* Plain summary survives an unavailable highlighter or a stopped host. */ });
		}
		return this.lines ?? (showSummary ? wrapMarkedLine(this.summary, width, env.palette) : []);
	}
}
