/**
 * How agents and workflows appear in the parent's transcript, laid out as in Claude Code: the call on one
 * line, what became of it on a branch line below, and the full text only when the row is expanded.
 * Results from both executors are drawn here.
 */
import { basename } from "node:path";
import type { ExtensionAPI, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { AgentState, AgentWorktreeView, BackendKind, WorktreeRecord } from "../contracts.ts";
import type { WorkflowSuite } from "../workflow-suite.ts";
import { WorkflowCardBindings } from "./workflow/card-bindings.ts";
import { buildWorktreeView, type WorktreeView } from "./worktree/view.ts";
import { renderWorktreeCompletionNotice, renderWorkspaceDetails } from "./worktree/details.ts";
import { AGENT_MESSAGE_TYPE } from "../core/team/mailbox.ts";
import { AGENT_RESULT_MESSAGE_TYPE, type AgentResultDetails } from "../core/notifications.ts";
import { agentCallFields, type AgentCallFields } from "../tools/agent.ts";
import { usageSummary } from "./agent/glyphs.ts";

const BRANCH_GLYPH = "└";
const INDENT = "    ";
const STATUS_RUNNING_ANSI = "\x1b[38;2;255;255;255m"; // #FFFFFF
const STATUS_SUCCESS_ANSI = "\x1b[38;2;22;163;74m"; // #16A34A
const STATUS_ERROR_ANSI = "\x1b[38;2;255;107;128m"; // #FF6B80
const TEAMMATE_IDLE_MESSAGE_TYPE = "pi-tachikoma:teammate-idle";
const WORKFLOW_RESULT_MESSAGE_TYPE = "pi-tachikoma:workflow-result";

export type CardStatus = "idle" | "running" | "success" | "error";

/** The part of a row's state that the renderers need: whether it is expanded and how to name the key that expands it. */
export interface CardView { expanded: boolean; expandHint?: string; isError?: boolean; status?: CardStatus; blinkOn?: boolean; }

/** `details` of an Agent result: a live update, a background launch, or the outcome the caller waited for. */
interface AgentCardDetails {
	status?: "running" | "async_launched" | AgentState; name?: string; agentType?: string; activity?: string; partial?: boolean; backend?: BackendKind;
	totalToolUseCount?: number; totalTokens?: number; totalDurationMs?: number;
	/** Why a failed agent failed. */
	error?: string; worktree?: WorktreeRecord | AgentWorktreeView | WorktreeView;
}
interface WorkflowCallArguments { script?: string; scriptPath?: string; name?: string; }
interface WorkflowCardDetails { status?: string; workflowName?: string; phases?: string[]; }
interface WorkflowResultDetails { state?: string; workflowName?: string; agentCount?: number; durationMs?: number; }

/** Arguments still arriving from the model, and details written by an earlier version, may lack any field. */
function fields<T extends object>(value: unknown): Partial<T> {
	return typeof value === "object" && value !== null ? value : {};
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n") : "";
}

function firstLine(text: string): string {
	return text.trim().split("\n")[0] ?? "";
}

function indentedDim(text: string, theme: Theme): string {
	return text.trim().split("\n").map((line) => `${INDENT}${line ? theme.fg("dim", line) : ""}`).join("\n");
}

function hint(view: CardView, theme: Theme): string {
	if (view.expanded || !view.expandHint) return "";
	const clean = view.expandHint.replace(/\x1b\[[0-9;]*m/g, "").trim();
	return clean ? ` ${theme.fg("dim", `(${clean})`)}` : "";
}

function callStatus(context: { isError?: boolean; isPartial?: boolean; executionStarted?: boolean }): CardStatus {
	if (context.isError) return "error";
	if (context.isPartial === false) return "success";
	if (context.executionStarted) return "running";
	if (context.isPartial === true) return "idle";
	return "success";
}

function paintStatus(ansi: string, text: string): string {
	return `${ansi}${text}\x1b[39m`;
}

function statusDot(view: { status?: CardStatus; isError?: boolean; blinkOn?: boolean } | undefined, theme: Theme): string {
	const status = view?.status ?? (view?.isError ? "error" : "success");
	if (status === "error") return `${paintStatus(STATUS_ERROR_ANSI, theme.bold("●"))} `;
	if (status === "idle") return `${theme.fg("dim", "◌")} `;
	if (status === "running") return view?.blinkOn === false ? "  " : `${paintStatus(STATUS_RUNNING_ANSI, theme.bold("●"))} `;
	return `${paintStatus(STATUS_SUCCESS_ANSI, theme.bold("●"))} `;
}

function agentTag(definitionName: string | undefined, name: string | undefined, bareNameFallback = false): string {
	const rawType = definitionName?.trim();
	const type = rawType && rawType !== "Agent" ? rawType : "";
	const cleanName = name?.trim() ?? "";
	if (type && cleanName) return type === cleanName ? type : `${type}@${cleanName}`;
	if (type) return type;
	if (cleanName) return bareNameFallback ? cleanName : `@${cleanName}`;
	return "";
}

/** `● Agent find the auth checks Explorer@scout`, and the prompt when expanded. Arguments may still be arriving. */
export function agentCallText(args: AgentCallFields, theme: Theme, view: CardView): string {
	const head = `${statusDot(view, theme)}${theme.fg("toolTitle", theme.bold("Agent"))}`;
	const desc = args.description ? ` ${theme.fg("accent", args.description)}` : "";
	const tag = agentTag(args.definitionName, args.name);
	const suffix = tag ? theme.fg("dim", ` ${tag}`) : "";
	return view.expanded && args.prompt ? `${head}${desc}${suffix}\n${indentedDim(args.prompt, theme)}` : `${head}${desc}${suffix}`;
}

function worktreeView(value: WorktreeRecord | AgentWorktreeView | WorktreeView | undefined): WorktreeView | undefined {
	if (!value) return undefined;
	return "availability" in value ? value : buildWorktreeView(value);
}

function workspaceCardText(workspace: WorktreeView | undefined, theme: Theme): string {
	if (!workspace || workspace.recordState !== "retained") return "";
	const lines = renderWorktreeCompletionNotice(workspace);
	return "\n" + theme.fg("dim", lines.map((line) => INDENT + line).join("\n"));
}

export function agentResultText(result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
	const details = fields<AgentCardDetails>(result.details);
	return agentResultBody(result, theme, view) + workspaceCardText(worktreeView(details.worktree), theme);
}
function branch(theme: Theme): string {
	return `  ${theme.fg("dim", BRANCH_GLYPH)} `;
}

function noticeStatus(status: AgentState | string): CardStatus {
	if (status === "failed") return "error";
	if (status === "completed") return "success";
	return "idle";
}

function stripOutcomePreamble(text: string): string {
	return text.replace(/^Agent "[^"]+" \([^)]+\) [^\n]+\.\n\n/, "");
}

function agentResultBody(result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
	const details = fields<AgentCardDetails>(result.details);
	const body = textOf(result.content);
	const usage = usageSummary({ toolCount: details.totalToolUseCount, tokenCount: details.totalTokens, durationMs: details.totalDurationMs });
	if (details.status === "running") {
		const lines = [`${branch(theme)}${details.activity || "Starting…"}`];
		if (usage) lines.push(theme.fg("dim", `${INDENT}${usage}`));
		return lines.join("\n");
	}
	if (details.status === "async_launched") {
		return `${branch(theme)}Running in the background${theme.fg("dim", " (↓ to manage)")}`;
	}
	// A call that was refused or threw has no outcome to summarize.
	if (!details.status) return `${branch(theme)}${view.isError ? paintStatus(STATUS_ERROR_ANSI, firstLine(body) || "(no output)") : theme.fg("muted", firstLine(body) || "(no output)")}`;
	const label = details.partial ? "Stopped at its turn limit" : details.status === "completed" ? "Done" : details.status === "failed" ? paintStatus(STATUS_ERROR_ANSI, "Failed") : details.status === "stopped" ? "Stopped" : details.status;
	const summary = `${branch(theme)}${label}${usage ? theme.fg("dim", ` · ${usage}`) : ""}`;
	if (view.expanded) return `${summary}\n${indentedDim(body, theme)}`;
	// A failure says why without being opened.
	return details.status === "failed" ? `${summary}${hint(view, theme)}\n${paintStatus(STATUS_ERROR_ANSI, `${INDENT}${firstLine(details.error ?? body)}`)}` : `${summary}${hint(view, theme)}`;
}

/** The small result shape shared by native renderers and the historical Agent field adapter. */
export interface RenderedResult { content: unknown; details?: unknown; }

/**
 * An Agent result under the names pi-claude-code-ui reads, which are those of pi-subagents. The adapter is
 * applied only at a native resolver boundary; the stored result and background notification details stay intact.
 */
export function restyledAgentResult(result: RenderedResult): RenderedResult {
	const details = fields<AgentCardDetails>(result.details);
	if (!details.status) return result;
	const status = details.status === "async_launched" ? "background" : details.partial ? "steered" : details.status;
	// A result stored before `error` was recorded says why without being opened.
	const error = details.status === "failed" ? details.error ?? firstLine(textOf(result.content)) : undefined;
	return { ...result, details: { ...details, status, toolUses: details.totalToolUseCount, durationMs: details.totalDurationMs, ...(error ? { error } : {}) } };
}

/**
 * Compose a downstream native renderer without reaching into ToolExecutionComponent. This is the supported
 * resolver-chain seam and works regardless of whether a general renderer was registered before or after us.
 */
export function adaptAgentRenderer(renderer: ToolRenderers): ToolRenderers {
	if (!renderer.renderResult) return renderer;
	const renderResult = renderer.renderResult;
	return { ...renderer, renderResult: (result, options, theme, context) => {
		const adapted = restyledAgentResult({ content: result.content, details: result.details });
		return renderResult({ ...result, details: adapted.details }, options, theme, context);
	} };
}

/** The workflow's name is in `name`, in the script's `meta`, or in the file the script is read from. */
export function workflowCallText(args: WorkflowCallArguments, theme: Theme, view?: Pick<CardView, "status" | "isError" | "blinkOn">): string {
	const name = args.name ?? args.script?.match(/\bname\s*:\s*(["'`])(.+?)\1/)?.[2] ?? (args.scriptPath ? basename(args.scriptPath) : "script");
	return `${statusDot(view, theme)}${theme.fg("toolTitle", theme.bold("Workflow"))} ${theme.fg("accent", name)}`;
}

export function workflowResultText(result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
	const details = fields<WorkflowCardDetails>(result.details);
	if (details.status !== "async_launched") return `${branch(theme)}${theme.fg(view.isError ? "error" : "muted", firstLine(textOf(result.content)) || "(no output)")}`;
	const lines = [`${branch(theme)}Running in the background${theme.fg("dim", " (/workflows to view)")}`];
	if (details.phases?.length) lines.push(theme.fg("dim", `${INDENT}${details.phases.join(" → ")}`));
	return lines.join("\n");
}

/** A background agent's result, aligned with tool cards: `● Agent Explorer@reviewer · completed` and a `└` branch below. */
export function agentNoticeText(content: unknown, details: AgentResultDetails, theme: Theme, view: CardView): string {
	const usage = usageSummary({ toolCount: details.toolCount, tokenCount: details.tokenCount, durationMs: details.durationMs });
	const stateText = details.partial ? "stopped at its turn limit" : details.status;
	const label = agentTag(details.definitionName, details.name, true);
	const title = `${statusDot({ status: noticeStatus(details.status) }, theme)}${theme.fg("toolTitle", theme.bold("Agent"))}${label ? ` ${theme.fg("accent", label)}` : ""}${theme.fg("dim", ` · ${stateText}`)}`;
	const summary = `${branch(theme)}${usage ? theme.fg("dim", usage) : theme.fg("dim", stateText)}`;
	const workspace = workspaceCardText(worktreeView(details.worktree), theme);
	if (!view.expanded) return `${title}\n${summary}${hint(view, theme)}${workspace}`;
	const body = stripOutcomePreamble(textOf(content)).trim();
	const lines = [title, summary];
	if (body) lines.push(indentedDim(body, theme));
	if (details.outputFile) lines.push(`${INDENT}${theme.fg("dim", details.outputFile)}`);
	return lines.join("\n") + workspace;
}

export function workflowNoticeText(content: unknown, details: WorkflowResultDetails, theme: Theme, view: CardView): string {
	const state = details.state === "completed" || details.state === "failed" ? details.state : "stopped";
	const counts = [details.agentCount === undefined ? "" : `${details.agentCount} agent${details.agentCount === 1 ? "" : "s"}`, usageSummary({ durationMs: details.durationMs })].filter(Boolean).join(" · ");
	const title = `${statusDot({ status: noticeStatus(state) }, theme)}${theme.fg("toolTitle", theme.bold("Workflow"))} ${theme.fg("accent", details.workflowName ?? "workflow")}${theme.fg("dim", ` · ${details.state ?? "finished"}`)}`;
	const summary = `${branch(theme)}${counts ? theme.fg("dim", counts) : theme.fg("dim", details.state ?? "finished")}`;
	if (!view.expanded) return `${title}\n${summary}${hint(view, theme)}`;
	const body = textOf(content).trim();
	return body ? `${title}\n${summary}\n${indentedDim(body, theme)}` : `${title}\n${summary}`;
}

/** A message from another agent: a dim one-line preview, as Claude Code shows it. The wrapper written for the model is left out. */
export function agentMessageText(content: unknown, details: { from?: string; summary?: string } | undefined, theme: Theme, view: CardView): string {
	const text = textOf(content).replace(/^\[Message from [^\]]*\]\s*/, "");
	const title = theme.fg("dim", `› From @${details?.from ?? "agent"}: ${details?.summary || firstLine(text)}`);
	return view.expanded ? `${title}\n${indentedDim(text, theme)}` : `${title}${hint(view, theme)}`;
}

export function teammateIdleText(content: unknown, theme: Theme, view: CardView): string {
	const [title, ...rest] = textOf(content).split("\n");
	const line = `${theme.fg("muted", "◌")} ${title}`;
	return view.expanded ? `${line}\n${indentedDim(rest.join("\n"), theme)}` : `${line}${hint(view, theme)}`;
}

const ANSI_SGR_RE = /\x1b\[([0-9;]*)m/g;

function updateSgrState(state: Map<string, string>, paramsText: string): void {
	const parts = (paramsText || "0").split(";").map(Number);
	for (let index = 0; index < parts.length; index++) {
		const code = parts[index];
		if (code === 0) { state.clear(); continue; }
		let count = 1;
		let key = String(code);
		if (code === 38 || code === 48) { count = parts[index + 1] === 2 ? 5 : parts[index + 1] === 5 ? 3 : 1; key = code === 38 ? "fg" : "bg"; }
		else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) key = "fg";
		else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) key = "bg";
		else if (code === 39 || code === 49) { state.delete(code === 39 ? "fg" : "bg"); continue; }
		else if (code === 22) { state.delete("1"); state.delete("2"); continue; }
		else if (code === 23 || code === 24 || code === 25 || code === 27 || code === 28 || code === 29) {
			state.delete(String(code - 20)); continue;
		}
		state.set(key, `\x1b[${parts.slice(index, index + count).join(";")}m`);
		index += count - 1;
	}
}

function splitAtColumn(line: string, targetColumns: number): { prefix: string; rest: string } {
	if (targetColumns <= 0) return { prefix: "", rest: line };
	let index = 0;
	let columns = 0;
	let prefix = "";
	const state = new Map<string, string>();
	while (index < line.length && columns < targetColumns) {
		if (line[index] === "\x1b") {
			ANSI_SGR_RE.lastIndex = index;
			const match = ANSI_SGR_RE.exec(line);
			if (match && match.index === index) {
				prefix += match[0];
				updateSgrState(state, match[1]);
				index += match[0].length;
				continue;
			}
		}
		const cp = line.codePointAt(index)!;
		const ch = String.fromCodePoint(cp);
		const w = visibleWidth(ch);
		if (columns + w > targetColumns) break;
		prefix += ch;
		columns += w;
		index += ch.length;
	}
	const activeAnsi = [...state.values()].join("");
	return { prefix, rest: activeAnsi ? `${activeAnsi}${line.slice(index)}` : line.slice(index) };
}

function hangingIndentColumns(line: string): number {
	const plain = stripTerminalSequences(line);
	const branchMatch = /^(\s*)(?:└|├|│)\s+/.exec(plain);
	if (branchMatch) return visibleWidth(branchMatch[0]);
	const glyphMatch = /^(?:●|›|◌)\s+/.exec(plain);
	if (glyphMatch) return visibleWidth(glyphMatch[0]);
	const spaceMatch = /^(\s+)(?=\S)/.exec(plain);
	if (spaceMatch) return visibleWidth(spaceMatch[1]);
	return 0;
}

class AlignedCardText extends Text {
	private readonly rawText: string;
	private readonly leftPad: number;
	constructor(text: string, outputPad: number) {
		super("", 0, 0);
		this.rawText = text;
		this.leftPad = Number.isFinite(outputPad) ? Math.max(0, Math.floor(outputPad)) : 0;
	}
	override render(width: number): string[] {
		const safeWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
		if (!safeWidth || !this.rawText) return [];
		const pad = " ".repeat(Math.min(this.leftPad, Math.max(0, safeWidth - 1)));
		const padWidth = pad.length;
		const output: string[] = [];
		for (const rawLine of this.rawText.replace(/\t/g, "   ").split("\n")) {
			if (!stripTerminalSequences(rawLine).trim()) {
				output.push("");
				continue;
			}
			const hang = hangingIndentColumns(rawLine);
			const effectiveHang = hang > 0 && padWidth + hang < safeWidth ? hang : 0;
			if (effectiveHang === 0) {
				const wrapped = wrapTextWithAnsi(rawLine, Math.max(1, safeWidth - padWidth));
				for (const part of wrapped) output.push(truncateToWidth(`${pad}${part}`, safeWidth, ""));
				continue;
			}
			const { prefix, rest } = splitAtColumn(rawLine, effectiveHang);
			const continuation = `${pad}${" ".repeat(effectiveHang)}`;
			const bodyWidth = Math.max(1, safeWidth - padWidth - effectiveHang);
			const wrapped = wrapTextWithAnsi(rest, bodyWidth);
			wrapped.forEach((part, index) => {
				const lead = index === 0 ? `${pad}${prefix}` : continuation;
				output.push(truncateToWidth(`${lead}${part}`, safeWidth, ""));
			});
		}
		return output;
	}
}

/** A notice carries no background; CustomMessageComponent already supplies the blank line above it. */
function notice(text: string, outputPad: number): Text {
	return new AlignedCardText(text, outputPad);
}

export function worktreeResultText(toolName: "EnterWorktree" | "ExitWorktree", result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
	const details = fields<{ workspace?: WorktreeRecord | AgentWorktreeView | WorktreeView; cancelled?: boolean; cwdSwitched?: boolean; commandRequired?: boolean; command?: string; cwd?: string; sessionFile?: string }>(result.details);
	const workspace = worktreeView(details.workspace);
	const title = `${statusDot(view, theme)}${theme.fg("toolTitle", theme.bold(toolName === "EnterWorktree" ? "Enter worktree" : "Exit worktree"))}`;
	if (!result.details) return `${title}\n${branch(theme)}${theme.fg(view.isError ? "error" : "muted", firstLine(textOf(result.content)) || "Workspace unavailable")}`;
	const state = details.commandRequired ? "No session or cwd switch was performed" : details.cancelled ? "Session switch cancelled · cwd unchanged"
		: details.cwdSwitched ? "Session switched" : "No session or cwd switch was performed";
	const lines = [title, `${branch(theme)}${state}`];
	if (details.commandRequired && details.command) lines.push(`${INDENT}${theme.fg("dim", `Use ${details.command} in the terminal.`)}`);
	if (details.cwd) lines.push(`${INDENT}${theme.fg("dim", `Current workspace: ${details.cwd}`)}`);
	if (details.sessionFile) lines.push(`${INDENT}${theme.fg("dim", `${details.cwdSwitched ? "Session" : "Requested session"}: ${details.sessionFile}`)}`);
	lines.push(...renderWorkspaceDetails(workspace).map((line) => `${INDENT}${theme.fg("dim", line)}`));
	if (workspace && workspace.recordState !== "active") lines.push(...renderWorktreeCompletionNotice(workspace).map((line) => `${INDENT}${theme.fg("dim", line)}`));
	return lines.join("\n");
}

const CARD_BLINK_INTERVAL_MS = 500;

class CardBlink {
	private readonly entries = new Map<object, () => void>();
	private readonly active = new WeakSet<object>();
	private timer: ReturnType<typeof setInterval> | undefined;
	private phase = 0;
	private disposed = false;

	isOn(): boolean { return this.phase % 2 === 0; }

	track(key: object, invalidate: (() => void) | undefined): void {
		if (this.disposed || typeof invalidate !== "function") return;
		this.active.add(key);
		queueMicrotask(() => {
			if (this.disposed || !this.active.has(key)) return;
			this.entries.set(key, invalidate);
			if (!this.timer) {
				this.timer = setInterval(() => {
					if (this.disposed || !this.entries.size) { this.stop(); return; }
					this.phase = (this.phase + 1) % 2;
					for (const callback of [...this.entries.values()]) {
						try { callback(); } catch { /* detached row */ }
					}
				}, CARD_BLINK_INTERVAL_MS);
				this.timer.unref?.();
			}
		});
	}

	clear(key: object): void {
		this.active.delete(key);
		this.entries.delete(key);
		if (!this.entries.size) this.stop();
	}

	reset(): void {
		this.disposed = false;
		this.entries.clear();
		this.phase = 0;
		this.stop();
	}

	dispose(): void {
		this.disposed = true;
		this.entries.clear();
		this.stop();
	}

	private stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
	}
}

export function registerConversationCards(extensionApi: ExtensionAPI, workflows?: WorkflowSuite): void {
	const workflowCards = new WorkflowCardBindings(extensionApi, workflows);
	const cardBlink = new CardBlink();
	extensionApi.on("session_start", () => cardBlink.reset());
	extensionApi.on("session_shutdown", () => cardBlink.dispose());
	extensionApi.registerToolRenderer((toolName, next) => {
		if (toolName === "Agent") {
			const delegated = next();
			// Pi returns the registered ToolDefinition even when it has no renderer. Only a real native
			// renderer owns the Agent row; otherwise this resolver supplies the package fallback.
			if (delegated && (delegated.renderCall || delegated.renderResult)) return adaptAgentRenderer(delegated);
			return {
				renderShell: "self",
				renderCall: (args, theme, context) => {
					const status = callStatus(context);
					const key = (context.state as object | undefined) ?? context;
					if (status === "running") cardBlink.track(key, context.invalidate);
					else cardBlink.clear(key);
					return new AlignedCardText(agentCallText(agentCallFields(args), theme,
						{ expanded: context.expanded, isError: context.isError, status, blinkOn: status === "running" ? cardBlink.isOn() : true }), context.outputPad ?? 0);
				},
				renderResult: (result, options, theme, context) => {
					if (!options?.isPartial) cardBlink.clear((context.state as object | undefined) ?? context);
					return new AlignedCardText(agentResultText(result, theme,
						{ expanded: context.expanded, isError: context.isError, expandHint: context.keyHint("app.tools.expand", "to expand") }), context.outputPad ?? 0);
				},
			};
		}
		if (toolName === "Workflow") {
			return {
				renderShell: "self",
				renderCall: (args, theme, context) => {
					const status = callStatus(context);
					const key = (context.state as object | undefined) ?? context;
					if (status === "running") cardBlink.track(key, context.invalidate);
					else cardBlink.clear(key);
					return new AlignedCardText(workflowCallText(fields<WorkflowCallArguments>(args), theme,
						{ isError: context.isError, status, blinkOn: status === "running" ? cardBlink.isOn() : true }), context.outputPad ?? 0);
				},
				renderResult: (result, options, theme, context) => {
					if (!options?.isPartial) cardBlink.clear((context.state as object | undefined) ?? context);
					return workflowCards.toolResult(result.details, theme, context.expanded, context.invalidate, context.outputPad ?? 0)
						?? new AlignedCardText(workflowResultText(result, theme, { expanded: context.expanded, isError: context.isError }), context.outputPad ?? 0);
				},
			};
		}
		if (toolName === "EnterWorktree" || toolName === "ExitWorktree") {
			return {
				renderShell: "self",
				renderResult: (result, _options, theme, context) => new AlignedCardText(worktreeResultText(toolName, result, theme,
					{ expanded: context.expanded, isError: context.isError }), context.outputPad ?? 0),
			};
		}
		return next();
	});
	extensionApi.registerMessageRenderer<AgentResultDetails>(AGENT_RESULT_MESSAGE_TYPE, (message, options, theme) => message.details
		? notice(agentNoticeText(message.content, message.details, theme, { expanded: options.expanded, expandHint: options.keyHint("app.tools.expand", "to expand") }), options.outputPad) : undefined);
	extensionApi.registerMessageRenderer<WorkflowResultDetails>(WORKFLOW_RESULT_MESSAGE_TYPE, (message, options, theme) =>
		notice(workflowNoticeText(message.content, message.details ?? {}, theme, { expanded: options.expanded, expandHint: options.keyHint("app.tools.expand", "to expand") }), options.outputPad));
	extensionApi.registerMessageRenderer<{ from?: string; summary?: string }>(AGENT_MESSAGE_TYPE, (message, options, theme) =>
		notice(agentMessageText(message.content, message.details, theme, { expanded: options.expanded, expandHint: options.keyHint("app.tools.expand", "to expand") }), options.outputPad));
	extensionApi.registerMessageRenderer(TEAMMATE_IDLE_MESSAGE_TYPE, (message, options, theme) =>
		notice(teammateIdleText(message.content, theme, { expanded: options.expanded, expandHint: options.keyHint("app.tools.expand", "to expand") }), options.outputPad));
}
