/**
 * How agents and workflows appear in the parent's transcript, laid out as in Claude Code: the call on one
 * line, what became of it on a branch line below, and the full text only when the row is expanded.
 * Results from both executors are drawn here.
 */
import { basename } from "node:path";
import type { ExtensionAPI, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Container, Spacer, Text } from "@earendil-works/pi-tui";
import type { AgentState, AgentWorktreeView, BackendKind, WorktreeRecord } from "../../contracts.ts";
import type { WorkflowSuite } from "../../workflow-suite.ts";
import { WorkflowCardBindings } from "../../presentation/workflow/card-bindings.ts";
import { buildWorktreeView, type WorktreeView } from "../../presentation/worktree/view.ts";
import { renderWorktreeBadge, renderWorktreeCompletionNotice, renderWorkspaceDetails } from "../../presentation/worktree/details.ts";
import { AGENT_MESSAGE_TYPE } from "../../core/mailbox.ts";
import { AGENT_RESULT_MESSAGE_TYPE, type AgentResultDetails } from "../../core/notifications.ts";
import { agentCallFields, type AgentCallFields } from "../../tools/agent.ts";
import { stateGlyph, usageSummary } from "./ui/glyphs.ts";

const BRANCH = "  ⎿  ";
const INDENT = "     ";
const TEAMMATE_IDLE_MESSAGE_TYPE = "pi-cockpit:teammate-idle";
const WORKFLOW_RESULT_MESSAGE_TYPE = "pi-cockpit:workflow-result";

/** The part of a row's state that the renderers need: whether it is expanded and how to name the key that expands it. */
export interface CardView { expanded: boolean; expandHint?: string; isError?: boolean; }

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

function indented(text: string): string {
	return text.trim().split("\n").map((line) => `${INDENT}${line}`).join("\n");
}

function hint(view: CardView, theme: Theme): string {
	return view.expanded || !view.expandHint ? "" : theme.fg("dim", ` · ${view.expandHint}`);
}

/** `Explore(find the auth checks) @scout`, and the prompt when expanded. Arguments may still be arriving. */
export function agentCallText(args: AgentCallFields, theme: Theme, view: CardView): string {
	const title = `${theme.fg("toolTitle", theme.bold(args.definitionName || "Agent"))}(${args.description ?? ""})`;
	const name = args.name ? theme.fg("dim", ` @${args.name}`) : "";
	const badge = renderWorktreeBadge(undefined, args.isolation === "worktree");
	const workspace = badge ? theme.fg("dim", ` ${badge}`) : "";
	return view.expanded && args.prompt ? `${title}${name}${workspace}\n${theme.fg("dim", indented(args.prompt))}` : `${title}${name}${workspace}`;
}

function worktreeView(value: WorktreeRecord | AgentWorktreeView | WorktreeView | undefined): WorktreeView | undefined {
	if (!value) return undefined;
	return "availability" in value ? value : buildWorktreeView(value);
}

function workspaceCardText(workspace: WorktreeView | undefined, theme: Theme): string {
	if (!workspace) return "";
	const lines = [renderWorktreeBadge(workspace), ...(workspace.recordState === "active" ? [] : renderWorktreeCompletionNotice(workspace))];
	return "\n" + theme.fg("dim", lines.map((line) => INDENT + line).join("\n"));
}

export function agentResultText(result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
	const details = fields<AgentCardDetails>(result.details);
	return agentResultBody(result, theme, view) + workspaceCardText(worktreeView(details.worktree), theme);
}
function agentResultBody(result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
	const details = fields<AgentCardDetails>(result.details);
	const body = textOf(result.content);
	const usage = usageSummary({ toolCount: details.totalToolUseCount, tokenCount: details.totalTokens, durationMs: details.totalDurationMs });
	if (details.status === "running") {
		const lines = [`${BRANCH}${details.activity || "Starting…"}`];
		if (usage) lines.push(theme.fg("dim", `${INDENT}${usage}`));
		return lines.join("\n");
	}
	if (details.status === "async_launched") {
		return details.backend === "herdr"
			? `${BRANCH}Running in a Herdr terminal${theme.fg("dim", " (/tasks to manage)")}`
			: `${BRANCH}Running in the background${theme.fg("dim", " (↓ to manage)")}`;
	}
	// A call that was refused or threw has no outcome to summarize.
	if (!details.status) return `${BRANCH}${theme.fg(view.isError ? "error" : "muted", firstLine(body) || "(no output)")}`;
	const label = details.partial ? "Stopped at its turn limit" : details.status === "completed" ? "Done" : details.status === "failed" ? theme.fg("error", "Failed") : details.status === "stopped" ? "Stopped" : details.status;
	const summary = `${BRANCH}${label}${usage ? ` (${usage})` : ""}`;
	if (view.expanded) return `${summary}\n${indented(body)}`;
	// A failure says why without being opened.
	return details.status === "failed" ? `${summary}${hint(view, theme)}\n${theme.fg("error", `${INDENT}${firstLine(details.error ?? body)}`)}` : `${summary}${hint(view, theme)}`;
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
export function workflowCallText(args: WorkflowCallArguments, theme: Theme): string {
	const name = args.name ?? args.script?.match(/\bname\s*:\s*(["'`])(.+?)\1/)?.[2] ?? (args.scriptPath ? basename(args.scriptPath) : "script");
	return `${theme.fg("toolTitle", theme.bold("Workflow"))}(${name})`;
}

export function workflowResultText(result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
	const details = fields<WorkflowCardDetails>(result.details);
	if (details.status !== "async_launched") return `${BRANCH}${theme.fg(view.isError ? "error" : "muted", firstLine(textOf(result.content)) || "(no output)")}`;
	const lines = [`${BRANCH}Running in the background${theme.fg("dim", " (/workflows to view)")}`];
	if (details.phases?.length) lines.push(theme.fg("dim", `${INDENT}${details.phases.join(" → ")}`));
	return lines.join("\n");
}

/** A background agent's result: `✔ Agent "reviewer" completed (12 tool uses · 18.4k tokens · 42s)`. */
export function agentNoticeText(content: unknown, details: AgentResultDetails, theme: Theme, view: CardView): string {
	const usage = usageSummary({ toolCount: details.toolCount, tokenCount: details.tokenCount, durationMs: details.durationMs });
	const title = `${stateGlyph(details.status, 0, theme)} Agent "${theme.bold(details.name)}" ${details.partial ? "stopped at its turn limit" : details.status}${usage ? theme.fg("dim", ` (${usage})`) : ""}`;
	const workspace = workspaceCardText(worktreeView(details.worktree), theme);
	return (view.expanded ? `${title}\n${indented(textOf(content))}\n${theme.fg("dim", `${INDENT}${details.outputFile}`)}` : `${title}${hint(view, theme)}`) + workspace;
}

export function workflowNoticeText(content: unknown, details: WorkflowResultDetails, theme: Theme, view: CardView): string {
	const state = details.state === "completed" || details.state === "failed" ? details.state : "stopped";
	const counts = [details.agentCount === undefined ? "" : `${details.agentCount} agent${details.agentCount === 1 ? "" : "s"}`, usageSummary({ durationMs: details.durationMs })].filter(Boolean).join(" · ");
	const title = `${stateGlyph(state, 0, theme)} Workflow "${theme.bold(details.workflowName ?? "workflow")}" ${details.state ?? "finished"}${counts ? theme.fg("dim", ` (${counts})`) : ""}`;
	return view.expanded ? `${title}\n${indented(textOf(content))}` : `${title}${hint(view, theme)}`;
}

/** A message from another agent: a dim one-line preview, as Claude Code shows it. The wrapper written for the model is left out. */
export function agentMessageText(content: unknown, details: { from?: string; summary?: string } | undefined, theme: Theme, view: CardView): string {
	const text = textOf(content).replace(/^\[Message from [^\]]*\]\s*/, "");
	const title = theme.fg("dim", `› From @${details?.from ?? "agent"}: ${details?.summary || firstLine(text)}`);
	return view.expanded ? `${title}\n${indented(text)}` : `${title}${hint(view, theme)}`;
}

export function teammateIdleText(content: unknown, theme: Theme, view: CardView): string {
	const [title, ...rest] = textOf(content).split("\n");
	const line = `${theme.fg("muted", "◌")} ${title}`;
	return view.expanded ? `${line}\n${indented(rest.join("\n"))}` : `${line}${hint(view, theme)}`;
}

/** A notice stands apart from the message above it by one empty line and carries no background. */
function notice(text: string, outputPad: number): Container {
	const container = new Container();
	container.addChild(new Spacer(1));
	container.addChild(new Text(text, outputPad, 0));
	return container;
}

export function worktreeResultText(toolName: "EnterWorktree" | "ExitWorktree", result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
	const details = fields<{ workspace?: WorktreeRecord | AgentWorktreeView | WorktreeView; cancelled?: boolean; cwdSwitched?: boolean; commandRequired?: boolean; command?: string; cwd?: string; sessionFile?: string }>(result.details);
	const workspace = worktreeView(details.workspace);
	const title = theme.fg("toolTitle", theme.bold(toolName === "EnterWorktree" ? "Enter worktree" : "Exit worktree"));
	if (!result.details) return `${title}\n${BRANCH}${theme.fg(view.isError ? "error" : "muted", firstLine(textOf(result.content)) || "Workspace unavailable")}`;
	const state = details.commandRequired ? "No session or cwd switch was performed" : details.cancelled ? "Session switch cancelled · cwd unchanged"
		: details.cwdSwitched ? "Session switched" : "No session or cwd switch was performed";
	const lines = [title, `${BRANCH}${state}`];
	if (details.commandRequired && details.command) lines.push(`${INDENT}Use ${details.command} in the terminal.`);
	if (details.cwd) lines.push(`${INDENT}Current workspace: ${details.cwd}`);
	if (details.sessionFile) lines.push(`${INDENT}${details.cwdSwitched ? "Session" : "Requested session"}: ${details.sessionFile}`);
	lines.push(...renderWorkspaceDetails(workspace).map((line) => INDENT + line));
	if (workspace && workspace.recordState !== "active") lines.push(...renderWorktreeCompletionNotice(workspace).map((line) => INDENT + line));
	return lines.join("\n");
}

export function registerConversationCards(extensionApi: ExtensionAPI, workflows?: WorkflowSuite): void {
	const workflowCards = new WorkflowCardBindings(extensionApi, workflows);
	extensionApi.registerToolRenderer((toolName, next) => {
		if (toolName === "Agent") {
			const delegated = next();
			// Pi returns the registered ToolDefinition even when it has no renderer. Only a real native
			// renderer owns the Agent row; otherwise this resolver supplies the package fallback.
			if (delegated && (delegated.renderCall || delegated.renderResult)) return adaptAgentRenderer(delegated);
			return {
				renderCall: (args, theme, context) => new Text(agentCallText(agentCallFields(args), theme, { expanded: context.expanded }), 0, 0),
				renderResult: (result, _options, theme, context) => new Text(agentResultText(result, theme,
					{ expanded: context.expanded, isError: context.isError, expandHint: context.keyHint("app.tools.expand", "to expand") }), 0, 0),
			};
		}
		if (toolName === "Workflow") {
			return {
				renderCall: (args, theme) => new Text(workflowCallText(fields<WorkflowCallArguments>(args), theme), 0, 0),
				renderResult: (result, _options, theme, context) => workflowCards.toolResult(result.details, theme, context.expanded, context.invalidate)
					?? new Text(workflowResultText(result, theme, { expanded: context.expanded, isError: context.isError }), 0, 0),
			};
		}
		if (toolName === "EnterWorktree" || toolName === "ExitWorktree") {
			return { renderResult: (result, _options, theme, context) => new Text(worktreeResultText(toolName, result, theme,
				{ expanded: context.expanded, isError: context.isError }), 0, 0) };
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
