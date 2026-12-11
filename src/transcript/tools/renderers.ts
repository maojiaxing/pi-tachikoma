/** Official renderers: a tool's executor and its registered source are never consulted here. */
import type { Theme, ToolRenderers, ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { Box, getCapabilities, getImageDimensions, imageFallback, type Component } from "@earendil-works/pi-tui";
import { buildBashCommandPresentation, buildBashPreview } from "../bash/command.ts";
import { scrubMagicContextForDisplay, stripTransientMagicContextTags } from "../messages/math.ts";
import { branchGlyph, copySkip, dirIcon, fileIcon, RESET, shortPath, withBranch, WRAP_MARK } from "../render/text.ts";
import { buildPreviewText, collectNonEmptyLines, formatElapsedSeconds, getTextContent, liveLineCountTrailing, makeText, paintStatusDot, runningPreviewBlock, STATUS_RUNNING_ANSI, toolHeader, toolOutputDetailHint, toolStatusDot } from "../render/tool-text.ts";
import { arg, callLabel, fields, formatCodemodeCallArgs, isSkillReadArgs } from "./call-label.ts";
import { DiffRow, diffSections } from "./diff-row.ts";
import type { ToolRenderEnvironment } from "./environment.ts";

type RowContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
type ToolResult = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
interface CachedDiff { key: string; row: DiffRow; signal: AbortSignal; }
interface RowState {
	call?: CachedDiff; result?: CachedDiff; clearWatch?: () => void; watching?: string;
	blinkRequested?: boolean; clearBlink?: () => void; startedAt?: number;
	nativeBox?: Box; nativeCall?: Component; nativeResult?: Component;
}
function forgetDiff(state: RowState, slot: "call" | "result"): void { state[slot]?.row.dispose(); delete state[slot]; }
function forgetNative(state: RowState): void {
	state.nativeBox?.clear();
	delete state.nativeBox;
	delete state.nativeCall;
	delete state.nativeResult;
}
function nativeToolBg(theme: Theme, isPartial: boolean, isError: boolean): (text: string) => string {
	return isPartial
		? (text) => theme.bg("toolPendingBg", text)
		: isError
			? (text) => theme.bg("toolErrorBg", text)
			: (text) => theme.bg("toolSuccessBg", text);
}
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
const BASH_DEFAULT_PREVIEW_LINES = 3;
const BASH_COLLAPSED_COMMAND_CHARS = 60;
const CODEMODE_COLLAPSED_CALLS = 8;
const CODEMODE_COLLAPSED_ARGS_CHARS = 72;
const CODEMODE_SCRIPT_HEADER = /^Script (?:completed|failed)\nWall time ([\d.]+) seconds\nOutput:\n*/;

interface CodemodeCall {
	name: string;
	args?: string;
	status?: string;
	durationMs?: number;
	cost?: number;
	error?: string;
}

function clipText(value: string, max: number): string {
	const single = value.replace(/\s+/g, " ").trim();
	return single.length > max ? `${single.slice(0, max - 3)}...` : single;
}

function formatCallMs(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms)) return "";
	return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function renderCodemodeResult(result: ToolResult, isPartial: boolean, theme: Theme, ctx: RowContext, env: ToolRenderEnvironment, pad: string): string {
	const details = fields(result.details);
	const rawCalls = Array.isArray(details.calls) ? details.calls : [];
	const calls = rawCalls.filter((entry): entry is CodemodeCall =>
		!!entry && typeof entry === "object" && typeof (entry as CodemodeCall).name === "string");
	const expanded = ctx.expanded;
	const hints = previewOptions(env, ctx);
	const hint = () => toolOutputDetailHint(theme, expanded, false, hints);
	const branchPrefix = (last: boolean) => `${pad}  ${branchGlyph(last ? "└" : "├", env.palette)} `;
	const contPrefix = (continued: boolean) => `${pad}  ${continued ? `${branchGlyph("│", env.palette)} ` : "  "}`;
	const branchOf = (last: boolean) => `${branchPrefix(last)}${WRAP_MARK}`;
	const contOf = (continued: boolean) => `${contPrefix(continued)}${WRAP_MARK}`;
	const formatCall = (call: CodemodeCall): { icon: string; head: string; errorLines: string[] } => {
		const icon = call.status === "error" ? `${env.palette.statusError}✗\x1b[39m`
			: call.status === "running" ? paintStatusDot(STATUS_RUNNING_ANSI)
				: call.status === "cancelled" ? `${env.palette.fgSafeMuted}○\x1b[39m`
					: `${env.palette.statusSuccess}✔\x1b[39m`;
		const rawArgs = formatCodemodeCallArgs(call.name, call.args, ctx.cwd, expanded);
		const callArgs = rawArgs ? expanded ? rawArgs : clipText(rawArgs, CODEMODE_COLLAPSED_ARGS_CHARS) : "";
		const duration = formatCallMs(call.durationMs);
		const suffix = call.status === "running" ? "…" : duration ? ` ${duration}` : "";
		const head = `${theme.fg("toolTitle", call.name)}${callArgs ? ` ${theme.fg("dim", callArgs)}` : ""}${suffix ? theme.fg("dim", suffix) : ""}`;
		const errorLines = expanded && typeof call.error === "string" && call.error.trim()
			? call.error.trim().split("\n").map((line) => `${env.palette.statusError}${line}\x1b[39m`) : [];
		return { icon, head, errorLines };
	};

	const rawText = scrubMagicContextForDisplay(stripTransientMagicContextTags(getTextContent(result))).replace(/\r\n/g, "\n");
	const headerMatch = CODEMODE_SCRIPT_HEADER.exec(rawText);
	const strippedText = headerMatch ? rawText.slice(headerMatch[0].length).trimEnd() : rawText.trimEnd();
	const outputLines = strippedText ? strippedText.split("\n") : [];

	const failedCount = calls.filter((call) => call.status === "error").length;
	const wallTime = headerMatch ? `${headerMatch[1]}s` : formatCallMs(ctx.durationMs);
	const statParts: string[] = [];
	if (calls.length > 0) statParts.push(`${calls.length} call${calls.length === 1 ? "" : "s"}`);
	if (failedCount > 0) statParts.push(`${failedCount} failed`);
	if (wallTime) statParts.push(wallTime);
	const nextStats = statParts.join(" · ");
	if (nextStats && ctx.state._codemodeStats !== nextStats) {
		ctx.state._codemodeStats = nextStats;
		queueMicrotask(() => { if (!env.signal.aborted) ctx.invalidate(); });
	}

	if (!expanded) {
		const rows: string[] = [];
		if (calls.length > 0) {
			const shown = calls.slice(-CODEMODE_COLLAPSED_CALLS);
			if (shown.length < calls.length) {
				rows.push(`${branchOf(false)}${theme.fg("dim", `… +${calls.length - shown.length} earlier calls`)}`);
			}
			shown.forEach((call, index) => {
				const isLast = isPartial && index === shown.length - 1;
				const { icon, head } = formatCall(call);
				rows.push(`${branchPrefix(isLast)}${icon} ${WRAP_MARK}${head}`);
			});
			if (isPartial) return rows.join("\n");
		} else if (isPartial) {
			return `${branchOf(true)}${theme.fg("dim", "Running…")}`;
		}
		if (ctx.isError) {
			const errLine = outputLines.find((line) => line.trim() && !/^Script error:?$/i.test(line.trim())) ?? "Script failed";
			rows.push(`${branchOf(true)}${env.palette.statusError}${clipText(errLine, 90)}\x1b[39m${hint()}`);
		} else if (outputLines.length > 0) {
			rows.push(`${branchOf(true)}${theme.fg("dim", `${outputLines.length} line${outputLines.length === 1 ? "" : "s"} output`)}${hint()}`);
		} else {
			rows.push(`${branchOf(true)}${env.palette.statusSuccess}Done\x1b[39m${hint()}`);
		}
		return rows.join("\n");
	}

	// Expanded: show every nested call (with full args & errors) and full script output.
	const rows: string[] = [];
	const hasOutput = !isPartial && outputLines.length > 0;
	const fullOutputPath = typeof details.fullOutputPath === "string" ? details.fullOutputPath : undefined;
	calls.forEach((call, index) => {
		const isLast = !hasOutput && !fullOutputPath && index === calls.length - 1;
		const { icon, head, errorLines } = formatCall(call);
		rows.push(`${branchPrefix(isLast)}${icon} ${WRAP_MARK}${head}`);
		for (const err of errorLines) rows.push(`${contPrefix(!isLast)}  ${WRAP_MARK}${err}`);
	});
	if (hasOutput) {
		const preview = buildPreviewText(outputLines, true, theme, env.preferences.previewLines, outputLines.length,
			ctx.isError ? (line) => `${env.palette.statusError}${line}\x1b[39m` : (line) => theme.fg("dim", line || " "), hints);
		const previewLines = preview.split("\n");
		const hasPathAfter = !!fullOutputPath;
		rows.push(`${branchOf(!hasPathAfter)}${previewLines[0] ?? ""}`);
		for (const line of previewLines.slice(1)) rows.push(`${contOf(hasPathAfter)}${line}`);
	} else if (!calls.length) {
		rows.push(`${branchOf(!fullOutputPath)}${ctx.isError ? `${env.palette.statusError}Script failed\x1b[39m` : `${env.palette.statusSuccess}Done\x1b[39m`}`);
	}
	if (fullOutputPath) rows.push(`${branchOf(true)}${theme.fg("dim", `Full output: ${fullOutputPath}`)}`);
	return rows.join("\n");
}

function textResult(name: string, result: ToolResult, theme: Theme, ctx: RowContext, env: ToolRenderEnvironment): string {
	const prefs = env.preferences, hints = previewOptions(env, ctx), expanded = ctx.expanded;
	const text = scrubMagicContextForDisplay(stripTransientMagicContextTags(getTextContent(result))).replace(/\r\n/g, "\n");
	const raw = text.trimEnd();
	const dimLine = (line: string) => theme.fg("dim", line || " ");
	const hint = () => toolOutputDetailHint(theme, expanded, false, hints);
	const more = (lines: string[], count?: number) => buildPreviewText(lines, expanded, theme, prefs.previewLines, count ?? lines.length, dimLine, hints);
	const detail = fields(result.details);
	const truncated = fields(detail.truncation).truncated ? theme.fg("warning", " (truncated)") : "";
	if (name === "bash") {
		const exit = ctx.isError && /\s*Command exited with code (\d+)\s*$/.exec(raw);
		const lines = collectNonEmptyLines(exit ? raw.slice(0, exit.index) : raw).lines;
		const status = `${ctx.isError ? env.palette.statusError : env.palette.statusSuccess}${exit ? `Exit ${exit[1]}` : ctx.isError ? "Failed" : "Done"}\x1b[39m`;
		const head = `${status}${theme.fg("dim", ` (${lines.length} lines)`)}${truncated}`;
		const rewrite = expanded && env.rtkRewrite(ctx.toolCallId);
		const annotation = rewrite ? ["", "RTK rewrite", `original : ${rewrite.original}`, `rewritten: ${rewrite.rewritten}`]
			.map((entry) => entry ? theme.fg("dim", entry) : "").join("\n") : "";
		if (prefs.bashOutputMode === "summary") return head + annotation;
		if (!expanded) {
			if (!lines.length) return `${status}${truncated}`;
			const limit = prefs.bashOutputMode === "preview" ? Math.max(1, prefs.bashCollapsedLines) : BASH_DEFAULT_PREVIEW_LINES;
			const shown = lines.slice(0, limit).map((line) => theme.fg("dim", line));
			const remaining = lines.length - shown.length;
			if (remaining > 0) shown.push(`${theme.fg("dim", `… +${remaining} lines`)}${hint()}`);
			if (ctx.isError) return [`${status}${truncated}`, ...shown].join("\n");
			if (truncated) shown[0] = `${shown[0]}${truncated}`;
			return shown.join("\n");
		}
		return head + annotation + (lines.length ? `\n${buildPreviewText(lines, expanded, theme, prefs.bashCollapsedLines, lines.length, dimLine, { ...hints, previewLines: prefs.bashCollapsedLines })}` : "");
	}
	if (ctx.isError) return `${env.palette.statusError}${(expanded ? raw : raw.split("\n")[0]) || "Failed"}\x1b[39m`;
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
			return [title, ...notes.map((line) => theme.fg("dim", line))].join("\n");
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
		const tree = (last: boolean) => `${env.palette.branchAnsi}${last ? "└──" : "├──"}${RESET} `;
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
				if (name === "read" && isSkillReadArgs(args)) {
					const native = next();
					if (native?.renderCall) {
						row.blinkRequested = false; row.clearBlink?.(); row.clearBlink = undefined;
						forgetDiff(row, "call");
						const padX = Math.max(0, ctx.outputPad ?? 1);
						const box = row.nativeBox ?? (row.nativeBox = new Box(padX, 1));
						box.setPaddingX(padX);
						box.setBgFn(nativeToolBg(theme, ctx.isPartial, ctx.isError));
						box.clear();
						const callComponent = native.renderCall(args, theme, { ...ctx, lastComponent: row.nativeCall });
						row.nativeCall = callComponent;
						box.addChild(callComponent);
						return box;
					}
				}
				forgetNative(row);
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
				const pad = " ".repeat(Math.max(0, ctx.outputPad ?? 0));
				const duration = name === "bash" ? ctx.durationMs ?? (ctx.isPartial && row.startedAt ? Date.now() - row.startedAt : 0) : 0;
				const badge = name === "bash" && env.rtkRewrite(ctx.toolCallId) ? " (RTK)" : "";
				const bashHeadline = name === "bash" && label === "Bash" && command ? buildBashCommandPresentation(command).headline : "";
				const bashCommandSuffix = bashHeadline && detail && detail !== bashHeadline
					? ` ${theme.fg("dim", `(${ctx.expanded ? bashHeadline : clipText(bashHeadline, BASH_COLLAPSED_COMMAND_CHARS)})`)}` : "";
				const cmStats = name === "codemode" && typeof ctx.state._codemodeStats === "string" && ctx.state._codemodeStats
					? ` ${theme.fg("dim", `(${ctx.state._codemodeStats})`)}` : "";
				let line = toolHeader(label, detail + badge, theme, `${pad}${toolStatusDot(ctx, theme, env.blink)}`,
					bashCommandSuffix + cmStats + liveLineCountTrailing(ctx, theme) + (duration >= 1000 ? ` · ${formatElapsedSeconds(duration)}` : ""));
				if (name === "codemode" && ctx.expanded) {
					const code = arg(fields(args), "code").replace(/\r\n/g, "\n").trimEnd();
					if (code) line += `\n${code.split("\n").map((entry) => `${pad}  ${WRAP_MARK}${theme.fg("dim", entry)}`).join("\n")}`;
				}
				if (name === "bash" && ready && (ctx.expanded || ctx.isPartial || ctx.isError) && env.preferences.bashCommandPreviewLines) {
					line += `\n${buildBashPreview(buildBashCommandPresentation(command).sourceLines, env.preferences.bashCommandPreviewLines).map((entry) => `${pad}  ${WRAP_MARK}${theme.fg("dim", entry)}`).join("\n")}`;
				}
				if ((name === "edit" || name === "apply_patch") && ready && ctx.isPartial) {
					const component = diffView("call", name, {}, `${copySkip(`${pad || " "}● `)}${WRAP_MARK}${label} ${shortPath(ctx.cwd, detail)}`, row, env, ctx);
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
				if (name === "read" && isSkillReadArgs(ctx.args)) {
					const native = next();
					if (native?.renderResult) {
						if (!options.isPartial) {
							row.blinkRequested = false; env.blink.clear(ctx); row.clearBlink = undefined;
						}
						forgetDiff(row, "result");
						const padX = Math.max(0, ctx.outputPad ?? 1);
						const bgFn = nativeToolBg(theme, options.isPartial, ctx.isError);
						const resultComponent = native.renderResult(result, options, theme, { ...ctx, lastComponent: row.nativeResult });
						row.nativeResult = resultComponent;
						if (row.nativeBox) {
							row.nativeBox.setPaddingX(padX);
							row.nativeBox.setBgFn(bgFn);
							row.nativeBox.addChild(resultComponent);
							return detachedComponent;
						}
						const box = new Box(padX, 1, bgFn);
						box.addChild(resultComponent);
						return box;
					}
				}
				const pad = " ".repeat(Math.max(0, ctx.outputPad ?? 0));
				if (name === "codemode") {
					if (!options.isPartial) {
						row.blinkRequested = false; env.blink.clear(ctx); row.clearBlink = undefined;
					}
					forgetDiff(row, "result");
					return makeText(ctx.lastComponent, renderCodemodeResult(result, options.isPartial, theme, ctx, env, pad),
						{ palette: env.palette, paletteRevision: env.palette.revision });
				}
				let body: string;
				if (options.isPartial) {
					body = runningPreviewBlock(result, "", ctx.expanded, theme, ctx, { ...previewOptions(env, ctx), tail: name === "bash" });
					if (pad && body) body = body.split("\n").map((entry) => `${pad}${entry}`).join("\n");
				} else {
					row.blinkRequested = false; env.blink.clear(ctx); row.clearBlink = undefined;
					row.clearWatch?.(); row.clearWatch = undefined; row.watching = undefined;
					const details = fields(result.details);
					const changes = name === "edit" || name === "apply_patch" || name === "write" || (name === "bash" && Array.isArray(details.fileEdits) && details.fileEdits.length > 0);
					if (changes && !ctx.isError) {
						body = resultTitle(name, details);
						const summary = name === "edit"
							? `${pad}  ${WRAP_MARK}`
							: `${copySkip(`${pad || " "}  ${branchGlyph("└", env.palette)} `)}${WRAP_MARK}${body}`;
						const component = diffView("result", name, details, summary, row, env, ctx);
						if (component) return component;
					} else body = textResult(name, result, theme, ctx, env);
					body = withBranch(body, env.palette, ctx.isError, false, false);
					if (pad && body) body = body.split("\n").map((entry) => `${pad}${entry}`).join("\n");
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
			forgetDiff(row, "call"); forgetDiff(row, "result"); forgetNative(row);
			try { row.clearWatch?.(); } finally { row.clearBlink?.(); }
		},
	});
}
