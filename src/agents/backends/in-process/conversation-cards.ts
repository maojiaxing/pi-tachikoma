/**
 * How agents and workflows appear in the parent's transcript, laid out as in Claude Code: the call on one
 * line, what became of it on a branch line below, and the full text only when the row is expanded.
 * Results from both executors are drawn here.
 */
import { basename } from "node:path";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Container, Spacer, Text } from "@earendil-works/pi-tui";
import type { AgentState, BackendKind } from "../../contracts.ts";
import { AGENT_MESSAGE_TYPE } from "../../domain/mailbox.ts";
import { AGENT_RESULT_MESSAGE_TYPE, type AgentResultDetails } from "../../domain/notifications.ts";
import { agentCallFields, type AgentCallFields } from "../../tools/agent.ts";
import { keepOwnToolCards, type RenderedResult } from "./own-tool-cards.ts";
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
	error?: string;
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
	return view.expanded && args.prompt ? `${title}${name}\n${theme.fg("dim", indented(args.prompt))}` : `${title}${name}`;
}

export function agentResultText(result: { content: unknown; details?: unknown }, theme: Theme, view: CardView): string {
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

/**
 * An Agent result under the names pi-claude-code-ui reads, which are those of pi-subagents. That extension
 * draws the Agent row when it is loaded, so the row looks like the other tool rows.
 */
export function restyledAgentResult(result: RenderedResult): RenderedResult {
	const details = fields<AgentCardDetails>(result.details);
	if (!details.status) return result;
	const status = details.status === "async_launched" ? "background" : details.partial ? "steered" : details.status;
	// A result stored before `error` was recorded says why it failed only in its text.
	const error = details.status === "failed" ? details.error ?? firstLine(textOf(result.content)) : undefined;
	return { ...result, details: { ...details, status, toolUses: details.totalToolUseCount, durationMs: details.totalDurationMs, ...(error ? { error } : {}) } };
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
	return view.expanded ? `${title}\n${indented(textOf(content))}\n${theme.fg("dim", `${INDENT}${details.outputFile}`)}` : `${title}${hint(view, theme)}`;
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

export function registerConversationCards(extensionApi: ExtensionAPI): void {
	// Extensions load in no fixed order, so the cards are claimed again once all of them have.
	const keepCards = (): void => { keepOwnToolCards({ own: ["Workflow"], restyled: { Agent: restyledAgentResult } }); };
	keepCards();
	extensionApi.on("session_start", keepCards);
	extensionApi.on("before_agent_start", keepCards);
	extensionApi.registerToolRenderer((toolName, next) => {
		if (toolName === "Agent") {
			return {
				renderCall: (args, theme, context) => new Text(agentCallText(agentCallFields(args), theme, { expanded: context.expanded }), 0, 0),
				renderResult: (result, _options, theme, context) => new Text(agentResultText(result, theme,
					{ expanded: context.expanded, isError: context.isError, expandHint: context.keyHint("app.tools.expand", "to expand") }), 0, 0),
			};
		}
		if (toolName === "Workflow") {
			return {
				renderCall: (args, theme) => new Text(workflowCallText(fields<WorkflowCallArguments>(args), theme), 0, 0),
				renderResult: (result, _options, theme, context) => new Text(workflowResultText(result, theme, { expanded: context.expanded, isError: context.isError }), 0, 0),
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
