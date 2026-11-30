/** Official renderers: a tool's executor and its registered source are never consulted here. */
import type { Theme, ToolRenderers, ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { getCapabilities, getImageDimensions, imageFallback, type Component } from "@earendil-works/pi-tui";
import { buildBashCommandPresentation, buildBashPreview } from "../bash/command.ts";
import { scrubMagicContextForDisplay, stripTransientMagicContextTags } from "../messages/math.ts";
import { copySkip, dirIcon, fileIcon, RESET, shortPath, withBranch } from "../render/text.ts";
import { buildPreviewText, collectNonEmptyLines, formatElapsedSeconds, getTextContent, liveLineCountTrailing, makeText, runningPreviewBlock, toolHeader, toolOutputDetailHint, toolStatusDot } from "../render/tool-text.ts";
import { arg, callLabel, fields } from "./call-label.ts";
import { DiffRow, diffSections } from "./diff-row.ts";
import type { ToolRenderEnvironment } from "./environment.ts";

type RowContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
type ToolResult = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
interface CachedDiff { key: string; row: DiffRow; signal: AbortSignal; }
interface RowState {
	call?: CachedDiff; result?: CachedDiff; clearWatch?: () => void; watching?: string;
	blinkRequested?: boolean; clearBlink?: () => void; startedAt?: number;
}
function forgetDiff(state: RowState, slot: "call" | "result"): void { state[slot]?.row.dispose(); delete state[slot]; }
function diffView(slot: "call" | "result", name: string, details: Record<string, unknown>, title: string, state: RowState, env: ToolRenderEnvironment, ctx: RowContext): Component | undefined {
	// Only the edit/patch/file results using diff rows pay fingerprinting cost. Source strings are
	// part of the key because Pi (and streaming extensions) can mutate an existing args/result object.
	const key = JSON.stringify([ctx.args, details, title, ctx.expanded, env.palette.revision]);
	const last = state[slot];
	if (last?.key === key && last.signal === env.signal) return last.row;
	forgetDiff(state, slot);
	const sections = diffSections(name, ctx.args, details);
	if (!sections.length) return undefined;
	const row = new DiffRow(title, sections, ctx.expanded, env, ctx.invalidate);
	state[slot] = { key, row, signal: env.signal };
	return row;
}
function previewOptions(env: ToolRenderEnvironment, ctx: RowContext) {
	return { ...env.preferences, palette: env.palette, expandKey: ctx.keyText?.("app.tools.expand") };
}
function resultTitle(name: string, details: Record<string, unknown>): string {
	switch (details._type) {
		case "noChange": return "No changes";
		case "new": return `Created ${details.filePath ?? "file"} (${details.lines ?? 0} lines)`;
		case "multiEditInfo": return `${details.editCount} edits · +${details.totalAdded} -${details.totalRemoved}`;
		case "editInfo": return `+${details.added} -${details.removed}${details.editLine ? ` · line ${details.editLine}` : ""}`;
		case "diff": return typeof details.summary === "string" ? details.summary : "Updated file";
		default: return name === "apply_patch" || name === "edit" ? "Applied" : "Done";
	}
}
function textResult(name: string, result: ToolResult, theme: Theme, ctx: RowContext, env: ToolRenderEnvironment): string {
	const prefs = env.preferences, hints = previewOptions(env, ctx), expanded = ctx.expanded;
	const text = scrubMagicContextForDisplay(stripTransientMagicContextTags(getTextContent(result))).replace(/\r\n/g, "\n");
	const raw = text.trimEnd();
	const hint = () => toolOutputDetailHint(theme, expanded, false, hints);
	const more = (lines: string[], count?: number) => buildPreviewText(lines, expanded, theme, prefs.previewLines, count ?? lines.length, undefined, hints);
	const detail = fields(result.details);
	const truncated = fields(detail.truncation).truncated ? theme.fg("warning", " (truncated)") : "";
	if (name === "bash") {
		const exit = ctx.isError && /\s*Command exited with code (\d+)\s*$/.exec(raw);
		const lines = collectNonEmptyLines(exit ? raw.slice(0, exit.index) : raw).lines;
		const status = theme.fg(ctx.isError ? "error" : "success", exit ? `Exit ${exit[1]}` : ctx.isError ? "Failed" : "Done");
		const head = `${status} (${lines.length} lines)${truncated}`;
		const rewrite = expanded && env.rtkRewrite(ctx.toolCallId);
		const annotation = rewrite ? `\nRTK rewrite\noriginal : ${rewrite.original}\nrewritten: ${rewrite.rewritten}` : "";
		if (prefs.bashOutputMode === "summary") return head + annotation;
		if (!expanded && prefs.bashOutputMode !== "preview") return head + (lines.length ? hint() : "");
		return head + annotation + (lines.length ? `\n${buildPreviewText(lines, expanded, theme, prefs.bashCollapsedLines, lines.length, undefined, { ...hints, previewLines: prefs.bashCollapsedLines })}` : "");
	}
	if (ctx.isError) return theme.fg("error", (expanded ? raw : raw.split("\n")[0]) || "Failed");
	if (name === "read") {
		const image = result.content.find((block) => block.type === "image");
		if (image?.type === "image") {
			const title = `Image loaded [${image.mimeType}]`;
			if (!expanded) return title + hint();
			const notes = raw.split("\n").filter((line) => line && !/^Read image file\b/i.test(line));
			if (!ctx.showImages || !getCapabilities().images) {
				let size; try { size = getImageDimensions(image.data, image.mimeType) ?? undefined; } catch { /* unavailable dimensions */ }
				notes.push(imageFallback(image.mimeType, size, arg(fields(ctx.args), "path")));
			}
			return [title, ...notes].join("\n");
		}
		if (prefs.readOutputMode === "hidden") return "";
		if (!result.content.some(block => block.type === "text")) return theme.fg("error", "No text content");
		const lines = text.split("\n"), title = `${lines.length} lines loaded${truncated}`;
		if (prefs.readOutputMode === "summary" || !expanded) return title + (prefs.readOutputMode === "preview" ? hint() : "");
		return `${title}\n${buildPreviewText(lines, false, theme, prefs.previewLines, lines.length, line => theme.fg("dim", line || " "), hints)}`;
	}
	if (name === "ls" || name === "find" || name === "grep") {
		if (prefs.searchOutputMode === "hidden") return "";
		// Pi reports no hits as a successful single text block. Never count that message as a pathname or match.
		const empty = name === "ls" ? "(empty directory)" : name === "find" ? "No files found matching pattern" : "No matches found";
		if (raw === empty) return empty;
		const lines = raw.split("\n").filter(line => line.trim());
		if (!lines.length) return name === "ls" ? "empty directory" : name === "find" ? "no files found" : "no matches";
		const unit = name === "ls" ? "entries" : name === "find" ? "files" : "matches";
		const title = `${lines.length} ${unit}${truncated}`;
		if (prefs.searchOutputMode === "count" || !expanded) return title + (prefs.searchOutputMode === "preview" ? hint() : "");
		if (name === "grep") return `${title}\n${buildPreviewText(lines, false, theme, prefs.previewLines, lines.length, line => theme.fg("dim", line), hints)}`;
		const limit = Math.min(lines.length, prefs.previewLines);
		const tree = (last: boolean) => `${env.palette.fgRule}${last ? "└──" : "├──"}${RESET} `;
		const rows = lines.slice(0, limit).map((path, i) => {
			const directory = name === "ls" && path.endsWith("/");
			const prefix = (name === "ls" ? tree(i === lines.length - 1) : "  ") + (directory ? dirIcon() : fileIcon(path));
			return copySkip(prefix) + (directory ? theme.fg("accent", theme.bold(path)) : theme.fg("dim", path));
		});
		if (limit < lines.length) rows.push(copySkip(name === "ls" ? tree(true) : "  ") + theme.fg("muted", `… ${lines.length - limit} more ${unit}`));
		return [title, ...rows].join("\n");
	}
	const lines = raw ? raw.split("\n") : [];
	if (name === "mcp" || name.startsWith("mcp__")) {
		if (prefs.mcpOutputMode === "hidden") return "";
		const title = lines.length ? `${lines.length} line${lines.length === 1 ? "" : "s"} returned` : "Done";
		return prefs.mcpOutputMode === "summary" || !lines.length ? title : expanded ? `${title}\n${more(lines)}` : title + hint();
	}
	return lines.length ? expanded ? more(lines) : lines[0] + (lines.length > 1 ? hint() : "") : "Done";
}

export interface ToolRendererRowLifecycle {
	/** True if a previously detached row needs its current SDK result rendered again. */
	mountRow(state: object): boolean;
	releaseRow(state: object): void;
}
const detachedComponent: Component = Object.freeze({ render: () => [], invalidate() {} });
export function createToolRendererResolver(environment: (theme: Theme) => ToolRenderEnvironment, owns: (name: string) => boolean): ToolRendererResolver & ToolRendererRowLifecycle {
	const states = new WeakMap<object, RowState>();
	const detached = new WeakSet<object>();
	function state(ctx: RowContext): RowState {
		const key = ctx.state as object;
		let value = states.get(key);
		if (!value) states.set(key, value = {});
		return value;
	}
	const resolve: ToolRendererResolver = (name, next) => {
		if (!name || owns(name)) return next();
		return {
			renderShell: "self",
			renderCall(args, theme, ctx) {
				if (detached.has(ctx.state)) return detachedComponent;
				const env = environment(theme);
				if (env.signal.aborted) return detachedComponent;
				const row = state(ctx);
				ctx.state._toolStatus = ctx.isError ? "error" : !ctx.isPartial ? "success" : ctx.executionStarted ? "pending" : "idle";
				if (ctx.executionStarted && ctx.isPartial && !row.blinkRequested) {
					row.blinkRequested = true; row.startedAt = Date.now();
					row.clearBlink = () => env.blink.clear(ctx);
					queueMicrotask(() => { if (!env.signal.aborted && row.blinkRequested) env.blink.setup(ctx); });
				}
				const ready = ctx.argsComplete || ctx.executionStarted;
				const [label, detail] = callLabel(name, args, ctx.cwd, env, ready);
				const command = arg(fields(args), "command");
				if (name === "bash" && ctx.isPartial && command && env.localIntents && ready && row.watching !== command) {
					row.clearWatch?.(); row.clearWatch = env.localIntents.watch(command, ctx.invalidate); row.watching = command;
				}
				const duration = name === "bash" ? ctx.durationMs ?? (ctx.isPartial && row.startedAt ? Date.now() - row.startedAt : 0) : 0;
				const badge = name === "bash" && env.rtkRewrite(ctx.toolCallId) ? " (RTK)" : "";
				let line = toolHeader(label, detail + badge, theme, toolStatusDot(ctx, theme, env.blink), liveLineCountTrailing(ctx, theme) + (duration >= 1000 ? ` · ${formatElapsedSeconds(duration)}` : ""));
				if (name === "bash" && ready && (ctx.expanded || ctx.isPartial || ctx.isError) && env.preferences.bashCommandPreviewLines) {
					line += `\n${buildBashPreview(buildBashCommandPresentation(command).sourceLines, env.preferences.bashCommandPreviewLines).join("\n")}`;
				}
				if ((name === "edit" || name === "apply_patch") && ready && ctx.isPartial) {
					const component = diffView("call", name, {}, `${copySkip(" ● ")}${label} ${shortPath(ctx.cwd, detail)}`, row, env, ctx);
					if (component) return component;
				}
				forgetDiff(row, "call");
				return makeText(ctx.lastComponent, line, { palette: env.palette, paletteRevision: env.palette.revision });
			},
			renderResult(result, options, theme, ctx) {
				if (detached.has(ctx.state)) return detachedComponent;
				const env = environment(theme);
				if (env.signal.aborted) return detachedComponent;
				const row = state(ctx);
				let body: string;
				if (options.isPartial) {
					body = runningPreviewBlock(result, "", ctx.expanded, theme, ctx, { ...previewOptions(env, ctx), tail: name === "bash" });
				} else {
					row.blinkRequested = false; env.blink.clear(ctx); row.clearBlink = undefined;
					row.clearWatch?.(); row.clearWatch = undefined; row.watching = undefined;
					const details = fields(result.details);
					const changes = name === "edit" || name === "apply_patch" || name === "write" || (name === "bash" && Array.isArray(details.fileEdits) && details.fileEdits.length > 0);
					if (changes && !ctx.isError) {
						body = resultTitle(name, details);
						const component = diffView("result", name, details, `${copySkip("  └ ")}${body}`, row, env, ctx);
						if (component) return component;
					} else body = textResult(name, result, theme, ctx, env);
					body = withBranch(body, env.palette, ctx.isError, false, false);
				}
				forgetDiff(row, "result");
				return makeText(ctx.lastComponent, body, { palette: env.palette, paletteRevision: env.palette.revision });
			},
		};
	};
	return Object.assign(resolve, {
		mountRow(key: object) { return detached.delete(key); },
		releaseRow(key: object) {
			detached.add(key);
			const row = states.get(key);
			if (!row) return;
			states.delete(key); row.blinkRequested = false;
			forgetDiff(row, "call"); forgetDiff(row, "result");
			try { row.clearWatch?.(); } finally { row.clearBlink?.(); }
		},
	});
}
