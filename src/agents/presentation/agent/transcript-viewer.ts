/** A live view of one in-process agent's conversation, unified with the main transcript presentation. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, visibleWidth, type Component, type Focusable, type TuiMouseEvent, type TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { AgentView } from "../../contracts.ts";
import { renderWorkspaceDetails } from "../worktree/details.ts";
import { buildWorktreeView, inspectWorktree, type WorktreeView } from "../worktree/view.ts";
import { agentMetrics, wrapText } from "./glyphs.ts";

const MINIMUM_BODY_ROWS = 1;
/** Rows taken by the title, three rules, key hints and a single-line input. */
const CHROME_ROWS = 6;
const BASH_COLLAPSED_PREVIEW_LINES = 3;
const EXPANDED_RESULT_MAX_LINES = 200;
const STATUS_RUNNING_ANSI = "\x1b[38;2;255;255;255m"; // #FFFFFF
const STATUS_SUCCESS_ANSI = "\x1b[38;2;22;163;74m"; // #16A34A
const STATUS_ERROR_ANSI = "\x1b[38;2;255;107;128m"; // #FF6B80
const SUBJECT_ARGUMENTS = ["path", "file_path", "command", "pattern", "query", "url", "description", "subject", "taskId", "task_id", "to", "name"];

export interface TranscriptRenderOptions {
	/** When true, expand thinking blocks and tool output details (ctrl+o). */
	readonly expanded?: boolean;
	/** Animation frame for blinking running dots (even: ●, odd: space). */
	readonly frame?: number;
	/** Whether the agent is actively executing right now. */
	readonly active?: boolean;
	/** Tool call IDs known to be currently executing. */
	readonly pendingToolCalls?: ReadonlySet<string>;
}

export interface TranscriptViewerOptions {
	theme: Theme;
	agent: () => AgentView | undefined;
	/** The conversation so far, in Pi's message shapes. */
	messages: () => readonly unknown[];
	/** Tool call IDs currently executing in the live session, if any. */
	pendingToolCalls?: () => ReadonlySet<string> | undefined;
	terminalRows: () => number;
	onMessage: (text: string) => void;
	onInterrupt: () => void;
	onClose: () => void;
	/** Inspection runs outside render; callers may request a redraw when the cached snapshot changes. */
	onWorkspaceChange?: () => void;
	inspectWorkspace?: typeof inspectWorktree;
}

interface PairedToolResult {
	readonly toolCallId?: string;
	readonly toolName?: string;
	readonly isError: boolean;
	readonly content: unknown;
	readonly details?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boldText(theme: Theme, text: string): string {
	return typeof theme.bold === "function" ? theme.bold(text) : text;
}

function paintDot(ansi: string): string {
	return `${ansi}\x1b[1m●\x1b[22m\x1b[39m`;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter(isRecord)
		.filter((block) => block.type === "text" && typeof block.text === "string")
		.map((block) => block.text as string)
		.join("\n");
}

function stripMagicTags(text: string): string {
	return text.replace(/<magic-context>[\s\S]*?<\/magic-context>/gi, "").replace(/^\s*\[Message from [^\]]*\]\s*/, "");
}

function clipOneLine(text: string, max = 72): string {
	const single = text.replace(/\s+/g, " ").trim();
	return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

function strArg(args: Record<string, unknown>, ...keys: string[]): string {
	for (const key of keys) if (typeof args[key] === "string" && args[key].trim()) return args[key] as string;
	return "";
}

function argsFallbackSummary(args: Record<string, unknown>): string {
	return clipOneLine(Object.entries(args).slice(0, 3).map(([key, value]) => {
		const repr = typeof value === "string" ? value : typeof value === "object" ? (Array.isArray(value) ? `[${value.length}]` : "{…}") : String(value);
		return `${key}=${clipOneLine(repr, 48)}`;
	}).join(", "));
}

function titleCaseTool(name: string): string {
	return name.replace(/([a-z\d])([A-Z])/g, "$1 $2").split(/[_\s-]+/).filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function leadingComment(code: string): string {
	for (const raw of code.replace(/\r\n/g, "\n").split("\n")) {
		const line = raw.trim();
		if (!line || /^\/\/\s*@options\b/i.test(line)) continue;
		if (line.startsWith("//")) return line.slice(2).trim();
		return "";
	}
	return "";
}

function formatToolHeader(name: string, toolArguments: unknown): { title: string; summary: string; suffix?: string } {
	const args = isRecord(toolArguments) ? toolArguments : {};
	const path = strArg(args, "path", "file_path");
	if (name === "read") {
		const pieces = path.split(/[\\/]/);
		if (pieces.at(-1) === "SKILL.md") return { title: "[skill]", summary: pieces.at(-2) || "SKILL.md" };
		const range = ["offset", "limit"].filter((key) => typeof args[key] === "number").map((key) => `${key}=${args[key]}`);
		return { title: "Read", summary: path + (range.length ? ` (${range.join(", ")})` : "") };
	}
	if (name === "write" || name === "edit") return { title: name === "write" ? "Write" : "Edit", summary: path };
	if (name === "ls") return { title: "List", summary: path || "." };
	if (name === "grep" || name === "find") {
		const pattern = clipOneLine(strArg(args, "pattern"), 40);
		return { title: name === "grep" ? "Grep" : "Find", summary: pattern ? `"${pattern}"${path ? ` in ${path}` : ""}` : path };
	}
	if (name === "bash") {
		const command = strArg(args, "command");
		const firstCmd = command ? clipOneLine(command.split(/\r?\n/).find((line) => line.trim()) ?? command, 60) : "";
		const intent = strArg(args, "displaySummary");
		if (intent && firstCmd && intent !== firstCmd) return { title: "Bash", summary: clipOneLine(intent), suffix: `(${firstCmd})` };
		return { title: "Bash", summary: clipOneLine(intent || firstCmd) };
	}
	if (name === "codemode") {
		const intent = strArg(args, "displaySummary") || leadingComment(strArg(args, "code"));
		return { title: "Codemode", summary: clipOneLine(intent) };
	}
	if (name === "apply_patch") return { title: "Apply Patch", summary: path || "patch" };
	if (name === "Agent") {
		const rawType = strArg(args, "subagent_type").trim();
		const type = rawType && rawType !== "Agent" ? rawType : "";
		const desc = clipOneLine(strArg(args, "description"));
		const agentName = strArg(args, "name").trim();
		const suffix = type && agentName ? (type === agentName ? type : `${type}@${agentName}`) : type || (agentName ? `@${agentName}` : undefined);
		return { title: "Agent", summary: desc, suffix };
	}
	if (name === "Workflow") return { title: "Workflow", summary: clipOneLine(strArg(args, "name") || strArg(args, "scriptPath") || "script") };
	const direct = /^mcp__(.+?)__(.+)$/.exec(name);
	if (direct) return { title: "MCP", summary: `${direct[1]}:${direct[2]} ${argsFallbackSummary(args)}`.trim() };
	if (name === "mcp") {
		const target = args.tool ? [strArg(args, "server"), strArg(args, "tool")].filter(Boolean).join(":") : strArg(args, "search", "describe", "server", "action") || "status";
		return { title: "MCP", summary: target };
	}
	const subject = strArg(args, ...SUBJECT_ARGUMENTS);
	return { title: titleCaseTool(name), summary: clipOneLine(subject || argsFallbackSummary(args)) };
}

export function toolSubject(toolArguments: unknown): string {
	if (!isRecord(toolArguments)) return "";
	const subject = SUBJECT_ARGUMENTS.map((name) => toolArguments[name]).find((value): value is string => typeof value === "string" && value.length > 0);
	return subject ? ` ${subject.replace(/\s+/g, " ")}` : "";
}

function nonEmptyLines(text: string): string[] {
	return text.replace(/\r\n/g, "\n").split("\n").filter((line) => line.trim().length > 0);
}

function formatToolResultRows(
	toolName: string,
	result: PairedToolResult,
	expanded: boolean,
	theme: Theme,
): Array<{ text: string; color: "dim" | "error" | "success" }> {
	const raw = textOf(result.content).replace(/\r\n/g, "\n").trimEnd();
	const hint = " (ctrl+o to expand)";
	if (result.isError) {
		const lines = raw ? raw.split("\n") : ["Failed"];
		if (!expanded) {
			const first = lines[0] || "Failed";
			return [{ text: lines.length > 1 ? `${first}${hint}` : first, color: "error" }];
		}
		const shown = lines.slice(0, EXPANDED_RESULT_MAX_LINES);
		const rows: Array<{ text: string; color: "dim" | "error" | "success" }> = shown.map((line) => ({ text: line, color: "error" }));
		if (lines.length > shown.length) rows.push({ text: `… +${lines.length - shown.length} more lines`, color: "dim" });
		return rows;
	}
	if (toolName === "read") {
		const hasImage = Array.isArray(result.content) && result.content.some((block) => isRecord(block) && block.type === "image");
		if (hasImage) return [{ text: "Image loaded", color: "dim" }];
		const lines = raw ? raw.split("\n") : [];
		const title = `${lines.length} line${lines.length === 1 ? "" : "s"} loaded`;
		if (!expanded || !lines.length) return [{ text: lines.length ? `${title}${hint}` : title, color: "dim" }];
		const shown = lines.slice(0, EXPANDED_RESULT_MAX_LINES);
		const rows: Array<{ text: string; color: "dim" | "error" | "success" }> = [{ text: title, color: "dim" }, ...shown.map((line) => ({ text: line || " ", color: "dim" as const }))];
		if (lines.length > shown.length) rows.push({ text: `… +${lines.length - shown.length} more lines`, color: "dim" });
		return rows;
	}
	if (toolName === "bash") {
		const lines = nonEmptyLines(raw);
		if (!lines.length) return [{ text: "Done", color: "success" }];
		if (!expanded) {
			const shown = lines.slice(0, BASH_COLLAPSED_PREVIEW_LINES).map((line) => ({ text: line, color: "dim" as const }));
			if (lines.length > shown.length) shown.push({ text: `… +${lines.length - shown.length} lines${hint}`, color: "dim" });
			return shown;
		}
		const shown = lines.slice(0, EXPANDED_RESULT_MAX_LINES);
		const rows: Array<{ text: string; color: "dim" | "error" | "success" }> = [
			{ text: `Done (${lines.length} lines)`, color: "dim" },
			...shown.map((line) => ({ text: line, color: "dim" as const })),
		];
		if (lines.length > shown.length) rows.push({ text: `… +${lines.length - shown.length} more lines`, color: "dim" });
		return rows;
	}
	if (toolName === "ls" || toolName === "find" || toolName === "grep") {
		const empty = toolName === "ls" ? "(empty directory)" : toolName === "find" ? "No files found matching pattern" : "No matches found";
		if (raw === empty) return [{ text: empty, color: "dim" }];
		const lines = nonEmptyLines(raw);
		if (!lines.length) return [{ text: toolName === "ls" ? "empty directory" : toolName === "find" ? "no files found" : "no matches", color: "dim" }];
		const unit = toolName === "ls" ? "entries" : toolName === "find" ? "files" : "matches";
		const title = `${lines.length} ${unit}`;
		if (!expanded) return [{ text: `${title}${hint}`, color: "dim" }];
		const shown = lines.slice(0, EXPANDED_RESULT_MAX_LINES);
		const rows: Array<{ text: string; color: "dim" | "error" | "success" }> = [{ text: title, color: "dim" }, ...shown.map((line) => ({ text: line, color: "dim" as const }))];
		if (lines.length > shown.length) rows.push({ text: `… +${lines.length - shown.length} more ${unit}`, color: "dim" });
		return rows;
	}
	if (toolName === "edit" || toolName === "write" || toolName === "apply_patch") {
		const details = result.details;
		const summary = details?._type === "editInfo" && typeof details.added === "number" && typeof details.removed === "number"
			? `+${details.added} -${details.removed}`
			: details?._type === "multiEditInfo" && typeof details.editCount === "number"
				? `${details.editCount} edits · +${details.totalAdded ?? 0} -${details.totalRemoved ?? 0}`
				: toolName === "write" ? "Done" : "Applied";
		if (!expanded || !raw) return [{ text: summary, color: "dim" }];
		const lines = raw.split("\n").slice(0, EXPANDED_RESULT_MAX_LINES);
		return [{ text: summary, color: "dim" }, ...lines.map((line) => ({ text: line, color: "dim" as const }))];
	}
	const lines = raw ? raw.split("\n") : [];
	if (toolName === "mcp" || toolName.startsWith("mcp__")) {
		const title = lines.length ? `${lines.length} line${lines.length === 1 ? "" : "s"} returned` : "Done";
		if (!expanded || !lines.length) return [{ text: lines.length ? `${title}${hint}` : title, color: "dim" }];
		const shown = lines.slice(0, EXPANDED_RESULT_MAX_LINES);
		const rows: Array<{ text: string; color: "dim" | "error" | "success" }> = [{ text: title, color: "dim" }, ...shown.map((line) => ({ text: line, color: "dim" as const }))];
		if (lines.length > shown.length) rows.push({ text: `… +${lines.length - shown.length} more lines`, color: "dim" });
		return rows;
	}
	if (!lines.length) return [{ text: "Done", color: "dim" }];
	if (!expanded) return [{ text: lines.length > 1 ? `${lines[0]}${hint}` : lines[0], color: "dim" }];
	const shown = lines.slice(0, EXPANDED_RESULT_MAX_LINES);
	const rows = shown.map((line) => ({ text: line, color: "dim" as const }));
	if (lines.length > shown.length) rows.push({ text: `… +${lines.length - shown.length} more lines`, color: "dim" });
	void theme;
	return rows;
}

/**
 * Formats an agent's conversation using the exact same visual language as the main transcript:
 * ` ❯ ` user turns, ` ∴ ` thinking summaries/blocks, ` ● ` assistant replies, and paired
 * ` ● ToolName summary` + `   └ result` tool rows with unified status dots.
 */
export function transcriptLines(
	messages: readonly unknown[],
	theme: Theme,
	width: number,
	options: TranscriptRenderOptions = {},
): string[] {
	const safeWidth = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 80;
	const expanded = options.expanded === true;
	const frame = options.frame ?? 0;
	const active = options.active === true;
	const pendingIds = options.pendingToolCalls;

	const resultsById = new Map<string, PairedToolResult>();
	const anonymousResults: PairedToolResult[] = [];
	for (const message of messages) {
		if (!isRecord(message) || message.role !== "toolResult") continue;
		const entry: PairedToolResult = {
			toolCallId: typeof message.toolCallId === "string" && message.toolCallId ? message.toolCallId : undefined,
			toolName: typeof message.toolName === "string" ? message.toolName : undefined,
			isError: message.isError === true,
			content: message.content,
			details: isRecord(message.details) ? message.details : undefined,
		};
		if (entry.toolCallId) resultsById.set(entry.toolCallId, entry);
		else anonymousResults.push(entry);
	}

	const blocks: string[][] = [];
	const pushBlock = (blockLines: string[]): void => {
		if (blockLines.length) blocks.push(blockLines);
	};
	const wrapPrefixed = (firstPrefix: string, contPrefix: string, text: string, style: (line: string) => string = (line) => line): string[] => {
		const bodyWidth = Math.max(1, safeWidth - visibleWidth(firstPrefix));
		const out: string[] = [];
		wrapText(text.trim(), bodyWidth).forEach((line, index) => {
			out.push(`${index === 0 ? firstPrefix : contPrefix}${style(line)}`);
		});
		return out;
	};
	const paintResultLine = (entry: { text: string; color: "dim" | "error" | "success" }): string => {
		if (entry.color === "error") return `${STATUS_ERROR_ANSI}${entry.text}\x1b[39m`;
		if (entry.color === "success") return `${STATUS_SUCCESS_ANSI}${entry.text}\x1b[39m`;
		return theme.fg("dim", entry.text);
	};

	const consumedResults = new Set<PairedToolResult>();
	const takeResult = (callId: string | undefined, toolName: string): PairedToolResult | undefined => {
		if (callId) {
			const matched = resultsById.get(callId);
			if (matched) { consumedResults.add(matched); return matched; }
		}
		const fallback = anonymousResults.find((candidate) => !consumedResults.has(candidate) && (!candidate.toolName || candidate.toolName === toolName));
		if (fallback) consumedResults.add(fallback);
		return fallback;
	};

	for (let messageIndex = 0; messageIndex < messages.length; messageIndex++) {
		const message = messages[messageIndex];
		if (!isRecord(message)) continue;
		const isLastMessage = messageIndex === messages.length - 1;

		if (message.role === "user" || message.role === "custom") {
			const text = stripMagicTags(textOf(message.content)).trim();
			if (text) pushBlock(wrapPrefixed(` ${theme.fg("dim", "❯")} `, "   ", text));
			continue;
		}

		if (message.role === "assistant" && Array.isArray(message.content)) {
			const parts = message.content.filter(isRecord);
			let thinkingRun: string[] = [];
			const flushThinking = (trailing: boolean): void => {
				if (!thinkingRun.length) return;
				const combined = thinkingRun.join("\n\n");
				thinkingRun = [];
				if (!expanded) {
					const label = active && isLastMessage && trailing ? "Thinking…" : "Thought… (ctrl+o to expand)";
					pushBlock([` ${theme.fg("dim", `∴ ${label}`)}`]);
				} else {
					pushBlock(wrapPrefixed(` ${theme.fg("dim", "∴")} `, "   ", combined, (line) => theme.fg("dim", line)));
				}
			};

			for (let partIndex = 0; partIndex < parts.length; partIndex++) {
				const part = parts[partIndex];
				if (part.type === "thinking" && typeof part.thinking === "string" && part.thinking.trim()) {
					thinkingRun.push(part.thinking.trim());
					continue;
				}
				flushThinking(false);
				if (part.type === "text" && typeof part.text === "string") {
					const text = stripMagicTags(part.text).trim();
					if (text) pushBlock(wrapPrefixed(" ● ", "   ", text));
				} else if (part.type === "toolCall" && typeof part.name === "string") {
					const callId = typeof part.id === "string" && part.id ? part.id : undefined;
					const paired = takeResult(callId, part.name);
					const isRunning = !paired && (active || (callId !== undefined && pendingIds?.has(callId) === true));
					const dot = paired
						? paintDot(paired.isError ? STATUS_ERROR_ANSI : STATUS_SUCCESS_ANSI)
						: isRunning
							? (Math.abs(Math.trunc(frame)) % 2 === 0 ? paintDot(STATUS_RUNNING_ANSI) : " ")
							: theme.fg("dim", "◌");
					const header = formatToolHeader(part.name, part.arguments);
					const titlePart = theme.fg("toolTitle", boldText(theme, header.title));
					const summaryPart = header.summary ? ` ${theme.fg("accent", header.summary)}` : "";
					const suffixPart = header.suffix ? ` ${theme.fg("dim", header.suffix)}` : "";
					const toolBlock = [` ${dot} ${titlePart}${summaryPart}${suffixPart}`];
					if (expanded && part.name === "bash" && isRecord(part.arguments) && typeof part.arguments.command === "string") {
						for (const cmdLine of part.arguments.command.replace(/\r\n/g, "\n").trimEnd().split("\n").slice(0, 12)) {
							toolBlock.push(`   ${theme.fg("dim", cmdLine)}`);
						}
					}
					if (paired) {
						const rows = formatToolResultRows(part.name, paired, expanded, theme);
						rows.forEach((entry, index) => {
							const prefix = index === 0 ? `   ${theme.fg("dim", "└")} ` : "     ";
							const bodyWidth = Math.max(1, safeWidth - 5);
							wrapText(entry.text, bodyWidth).forEach((wrappedLine, wrapIndex) => {
								toolBlock.push(`${wrapIndex === 0 ? prefix : "     "}${paintResultLine({ text: wrappedLine, color: entry.color })}`);
							});
						});
					} else if (isRunning) {
						toolBlock.push(`   ${theme.fg("dim", "└")} ${theme.fg("dim", "Running…")}`);
					}
					pushBlock(toolBlock);
				}
			}
			flushThinking(true);
			if (message.stopReason === "error" && typeof message.errorMessage === "string" && message.errorMessage.trim()) {
				pushBlock(wrapPrefixed(` ${paintDot(STATUS_ERROR_ANSI)} `, "   ", message.errorMessage, (line) => `${STATUS_ERROR_ANSI}${line}\x1b[39m`));
			}
			continue;
		}

		if (message.role === "toolResult") {
			// Render any unmatched/orphan tool results (e.g. after history truncation) cleanly.
			const callId = typeof message.toolCallId === "string" && message.toolCallId ? message.toolCallId : undefined;
			const matched = callId ? resultsById.get(callId) : anonymousResults.find((entry) => entry.content === message.content && entry.isError === (message.isError === true));
			if (matched && !consumedResults.has(matched)) {
				consumedResults.add(matched);
				const name = typeof message.toolName === "string" ? message.toolName : "Tool";
				const dot = paintDot(matched.isError ? STATUS_ERROR_ANSI : STATUS_SUCCESS_ANSI);
				const orphanBlock = [` ${dot} ${theme.fg("toolTitle", boldText(theme, titleCaseTool(name)))}`];
				const rows = formatToolResultRows(name, matched, expanded, theme);
				rows.forEach((entry, index) => {
					const prefix = index === 0 ? `   ${theme.fg("dim", "└")} ` : "     ";
					const bodyWidth = Math.max(1, safeWidth - 5);
					wrapText(entry.text, bodyWidth).forEach((wrappedLine, wrapIndex) => {
						orphanBlock.push(`${wrapIndex === 0 ? prefix : "     "}${paintResultLine({ text: wrappedLine, color: entry.color })}`);
					});
				});
				pushBlock(orphanBlock);
			}
		}
	}

	const output: string[] = [];
	blocks.forEach((blockLines, index) => {
		if (index > 0) output.push("");
		for (const line of blockLines) output.push(truncateToWidth(line, safeWidth));
	});
	return output;
}

export class TranscriptViewer implements Component, Focusable {
	private readonly options: TranscriptViewerOptions;
	private readonly input: Input;
	/** Lines scrolled up from the end; zero follows new output. */
	private scrollOffset = 0;
	private lastBodyRows = MINIMUM_BODY_ROWS;
	private expanded = false;
	private frame = 0;
	private workspace: WorktreeView | undefined;
	private workspaceKey: string | undefined;
	private workspaceRefresh: ReturnType<typeof setTimeout> | undefined;
	private disposed = false;
	private externalDispose: (() => void) | undefined;
	private readonly disposeViewer = (): void => {
		if (this.disposed) return;
		this.disposed = true;
		if (this.workspaceRefresh) clearTimeout(this.workspaceRefresh);
		this.workspaceRefresh = undefined;
		this.workspace = undefined;
		this.workspaceKey = undefined;
		const dispose = this.externalDispose;
		this.externalDispose = undefined;
		dispose?.();
	};

	// Existing modal hosts attach their own disposer with Object.assign. Compose it rather than
	// allowing it to replace workspace cleanup; closing also cancels any pending refresh.
	get dispose(): () => void { return this.disposeViewer; }
	set dispose(callback: () => void) {
		if (callback === this.disposeViewer) return;
		if (this.disposed) callback();
		else this.externalDispose = callback;
	}

	get focused(): boolean { return this.input.focused; }
	set focused(value: boolean) { this.input.focused = value; }

	tick(): void {
		this.frame++;
	}

	private async refreshWorkspace(): Promise<void> {
		if (this.disposed) return;
		const identity = this.options.agent()?.worktree;
		const key = identity ? JSON.stringify(identity) : undefined;
		if (key !== this.workspaceKey) {
			this.workspaceKey = key;
			this.workspace = identity ? buildWorktreeView(identity) : undefined;
		}
		try {
			if (identity) {
				const inspected = await (this.options.inspectWorkspace ?? inspectWorktree)(identity);
				if (!this.disposed && key === JSON.stringify(this.options.agent()?.worktree)) {
					this.workspace = inspected;
					this.options.onWorkspaceChange?.();
				}
			}
		} catch { /* Keep the last observation (initially unknown); never infer clean after an error. */ }
		finally {
			if (!this.disposed) {
				this.workspaceRefresh = setTimeout(() => { void this.refreshWorkspace(); }, 2_000);
				this.workspaceRefresh.unref();
			}
		}
	}

	constructor(options: TranscriptViewerOptions) {
		this.options = options;
		this.input = new Input({ prompt: "❯ " });
		this.input.focused = true;
		this.input.onEscape = () => { this.dispose(); options.onClose(); };
		this.input.onSubmit = (value) => {
			const text = value.trim();
			if (!text) return;
			this.input.setValue("");
			this.scrollOffset = 0;
			options.onMessage(text);
		};
		void this.refreshWorkspace();
	}

	render(width: number): string[] {
		const { theme } = this.options;
		const agent = this.options.agent();
		const rule = theme.fg("borderMuted", "─".repeat(width));
		const title = agent
			? [agent.name, agent.definitionName === agent.name ? "" : agent.definitionName, agent.model, agent.state, ...agentMetrics(agent, Date.now())].filter(Boolean).join(" · ")
			: "This agent is no longer listed";
		const workspace = agent?.worktree && JSON.stringify(agent.worktree) === this.workspaceKey ? this.workspace : undefined;
		const totalRows = Math.max(1, Math.floor(this.options.terminalRows()));
		const inputLines = this.input.render(width);
		// Title, top rule, input top/bottom rules, key hints, plus rendered input lines.
		const chromeRows = 5 + inputLines.length;
		// Workspace paths can be very long; keep every chrome line inside the viewport even on short terminals.
		const workspaceLines = renderWorkspaceDetails(workspace)
			.slice(0, Math.max(0, totalRows - chromeRows - MINIMUM_BODY_ROWS))
			.map((line) => truncateToWidth(line, width));
		const bodyRows = Math.max(MINIMUM_BODY_ROWS, totalRows - chromeRows - workspaceLines.length);
		this.lastBodyRows = bodyRows;
		const isActive = agent?.state === "starting" || agent?.state === "running";
		const all = transcriptLines(this.options.messages(), theme, width, {
			expanded: this.expanded,
			frame: this.frame,
			active: isActive,
			pendingToolCalls: this.options.pendingToolCalls?.(),
		});
		this.scrollOffset = Math.min(this.scrollOffset, Math.max(0, all.length - bodyRows));
		const end = all.length - this.scrollOffset;
		const body = all.slice(Math.max(0, end - bodyRows), end);
		while (body.length < bodyRows) body.push("");
		const scrolled = this.scrollOffset ? ` · scrolled up ${this.scrollOffset} lines` : "";
		const toggleHint = this.expanded ? "ctrl+o collapse" : "ctrl+o expand";
		return [
			truncateToWidth(theme.fg("accent", title), width), ...workspaceLines.map((line) => theme.fg("muted", line)), rule, ...body, rule, ...inputLines, rule,
			truncateToWidth(theme.fg("dim", `⏎ send · ${toggleHint} · ctrl+c interrupt · pgup/pgdn scroll · esc back${scrolled}`), width),
		];
	}

	handleInput(data: string): void {
		if (this.disposed) return;
		const page = Math.max(1, this.lastBodyRows > MINIMUM_BODY_ROWS ? this.lastBodyRows - 1 : this.options.terminalRows() - CHROME_ROWS - renderWorkspaceDetails(this.workspace).length - 1);
		if (matchesKey(data, "pageUp")) this.scrollOffset += page;
		else if (matchesKey(data, "pageDown")) this.scrollOffset = Math.max(0, this.scrollOffset - page);
		else if (matchesKey(data, "ctrl+o")) this.expanded = !this.expanded;
		else if (matchesKey(data, "ctrl+c")) this.options.onInterrupt();
		else this.input.handleInput(data);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (this.disposed || event.type !== "wheel" || !event.wheelDelta) return undefined;
		this.scrollOffset = Math.max(0, this.scrollOffset - event.wheelDelta);
		return { handled: true, render: true };
	}

	invalidate(): void {
		this.input.invalidate();
	}
}
