/** Inline workflow presentation. Snapshots own all timing and workspace facts; drawing performs no I/O. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { WorkflowRecord } from "../../core/workflow/run-record.ts";
import { renderWorktreeBadge, renderWorktreeCompletionNotice } from "../worktree/details.ts";
import type { WorkflowAgentView, WorkflowSelectionValue, WorkflowView } from "./view-model.ts";

const STATUS_RUNNING_ANSI = "\x1b[38;2;255;255;255m"; // #FFFFFF

export const WORKFLOW_TICK_MS = 1000;
export const WORKFLOW_ENTRY_TYPE = "pi-tachikoma:workflow-entry";
export interface WorkflowEntryData {
	readonly runId: string;
	readonly record: WorkflowRecord;
}
export type WorkflowCardColor = "running" | "success" | "error" | "warning" | "dim" | "muted" | "toolTitle" | "accent";
export interface WorkflowCardSegment {
	text: string;
	color?: WorkflowCardColor;
	bold?: boolean;
}
export type WorkflowCardLine = WorkflowCardSegment[];
export type WorkflowCardTheme = Pick<Theme, "fg" | "bold">;
export interface WorkflowCardOptions {
	width?: number;
	/** ASCII decorations only; user-supplied names and paths retain their original spelling. */
	ascii?: boolean;
	showToolTitle?: boolean;
	/** Raises the finite tree/log limits, never reads transcripts or expands schema results. */
	expanded?: boolean;
	/** Animation frame for blinking running indicators; even frames show the dot, odd frames hide it. */
	frame?: number;
}
export interface WorkflowGlyphs {
	pointer: string;
	tick: string;
	cross: string;
	running: string;
	queued: string;
	groupTop: string;
	groupMid: string;
	groupBottom: string;
	vertical: string;
	branch: string;
	lastBranch: string;
	log: string;
	logBranch: string;
	warning: string;
}
export const UNICODE_GLYPHS: Readonly<WorkflowGlyphs> = Object.freeze({
	pointer: "▸", tick: "✔", cross: "✗", running: "●", queued: "◌", groupTop: "╭─", groupMid: "├─", groupBottom: "╰─",
	vertical: "│", branch: "├─", lastBranch: "└─", log: "└", logBranch: "├", warning: "⚠",
});
export const ASCII_GLYPHS: Readonly<WorkflowGlyphs> = Object.freeze({
	pointer: ">", tick: "+", cross: "x", running: "*", queued: ".", groupTop: ",-", groupMid: "|-", groupBottom: "`-",
	vertical: "|", branch: "|-", lastBranch: "`-", log: "\\", logBranch: "|", warning: "!",
});

export function formatCompactTokens(count: number): string {
	if (!Number.isFinite(count)) return "unknown";
	const value = Math.max(0, count);
	if (value >= 1_000_000) return (value / 1_000_000).toFixed(1) + "M";
	if (value >= 1_000) return (value / 1_000).toFixed(1) + "k";
	return String(Math.round(value));
}
export function formatWorkflowDuration(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms)) return "unknown";
	const value = Math.max(0, ms);
	if (value < 1000) return Math.round(value) + "ms";
	const seconds = Math.round(value / 1000);
	return seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m" + String(seconds % 60).padStart(2, "0") + "s";
}
function safeText(text: string): string {
	// Also discard unterminated OSC/DCS payloads; snapshot text is not terminal markup.
	return text.replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, "")
		.replace(/(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])[^\x1b\x9c]*(?:\x1b\\|\x9c|$)/g, "")
		.replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b[ -/]*[0-~]/g, "")
		.replace(/[\r\n\t]+/g, " ").replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}
function selectionLabel(value: WorkflowSelectionValue): string {
	// Read the facts rather than substituting a requested value (or trusting a stale label).
	if (value.actual === undefined) return "unknown" + (value.requested === undefined ? "" : " (requested " + value.requested + ")");
	return value.actual + (value.requested !== undefined && value.requested !== value.actual ? " (asked " + value.requested + ")" : "");
}
export function workflowAgentStats(agent: WorkflowAgentView): string[] {
	const parts: string[] = [];
	if (agent.replayed) parts.push("from resume journal");
	if (agent.agentType) parts.push(agent.agentType);
	parts.push("model: " + selectionLabel(agent.model), "effort: " + selectionLabel(agent.effort),
		formatCompactTokens(agent.tokenCount) + " tokens", agent.toolCount + " tool call" + (agent.toolCount === 1 ? "" : "s"));
	// A replay is historical work, not a currently running stopwatch, even when an old duration exists.
	if (!agent.replayed && agent.state !== "queued") parts.push(agent.timing.elapsedMs === undefined && agent.timing.activeMs === undefined
		? "time unknown" : formatWorkflowDuration(agent.timing.activeMs ?? agent.timing.elapsedMs));
	if (!agent.replayed && agent.timing.pausedMs !== undefined && agent.timing.pausedMs > 0) parts.push("paused " + formatWorkflowDuration(agent.timing.pausedMs));
	return parts.map(safeText);
}
function rowGlyph(agent: WorkflowAgentView, glyphs: Readonly<WorkflowGlyphs>, frame: number): WorkflowCardSegment {
	// Inline semantics deliberately follow raw execution state, unlike dialog filter glyphs.
	if (agent.state === "completed" || agent.state === "replayed") return { text: glyphs.tick, color: "success" };
	if (agent.state === "failed" || agent.state === "stopped") return { text: glyphs.cross, color: "error" };
	if (agent.state === "queued") return { text: glyphs.queued, color: "dim" };
	return Math.abs(Math.trunc(frame)) % 2 === 0 ? { text: glyphs.running, color: "running" } : { text: " " };
}
function cardWidth(width: number | undefined): number {
	return width === undefined || !Number.isFinite(width) ? 80 : Math.max(1, Math.floor(width));
}
function clampLine(line: WorkflowCardLine, width: number, ascii: boolean): WorkflowCardLine {
	const result: WorkflowCardLine = [];
	let remaining = width;
	for (const segment of line) {
		const text = safeText(segment.text);
		const size = visibleWidth(text);
		if (size <= remaining) { result.push({ ...segment, text }); remaining -= size; continue; }
		if (remaining > 0) result.push({ ...segment, text: stripTerminalSequences(truncateToWidth(text, remaining, ascii ? "." : "…")) });
		break;
	}
	return result;
}

/** Pure, finite layout shared by tool results and standalone session entries. */
export function layoutWorkflowCard(view: WorkflowView, options: WorkflowCardOptions = {}): WorkflowCardLine[] {
	const ascii = options.ascii === true;
	const glyphs = ascii ? ASCII_GLYPHS : UNICODE_GLYPHS;
	const separator = ascii ? " | " : " · ";
	const width = cardWidth(options.width);
	const expanded = options.expanded === true;
	const frame = options.frame ?? 0;
	const lines: WorkflowCardLine[] = [];
	const add = (line: WorkflowCardLine): void => { lines.push(clampLine(line, width, ascii)); };
	const dim = (text: string): WorkflowCardSegment => ({ text, color: "dim" });
	const stats = [view.counts.done + "/" + view.counts.total + " agents", formatWorkflowDuration(view.timing.activeMs ?? view.timing.elapsedMs),
		view.state === "completed" ? "done" : view.state];
	if (view.timing.pausedMs !== undefined && view.timing.pausedMs > 0) stats.push("paused " + formatWorkflowDuration(view.timing.pausedMs));
	const left: WorkflowCardLine = options.showToolTitle
		? [{ text: glyphs.pointer + " ", color: "toolTitle" }, { text: "Workflow", color: "toolTitle", bold: true }, { text: "  " }, { text: view.name, color: "muted" }]
		: [{ text: "  " }, { text: view.name, color: "toolTitle", bold: true }];
	const right = stats.join(separator);
	if (visibleWidth(right) + 4 <= width) {
		const title = clampLine(left, width - visibleWidth(right) - 1, ascii);
		const titleWidth = title.reduce((sum, part) => sum + visibleWidth(part.text), 0);
		add([...title, { text: " ".repeat(Math.max(1, width - titleWidth - visibleWidth(right))) }, dim(right)]);
	} else {
		add(left);
		add([dim("  " + right)]);
	}
	if (view.description) add([dim("  " + view.description)]);
	add([dim("  " + view.toolCount + " tool calls" + separator + formatCompactTokens(view.tokenCount) + " tokens"
		+ (view.replayedTokenCount > 0 ? separator + formatCompactTokens(view.replayedTokenCount) + " from resume journal" : ""))]);

	const phases = view.phases.slice(0, expanded ? 12 : 6);
	const agentLimit = expanded ? 30 : 8;
	let shownAgents = 0;
	// Use a single label column without allocating work proportional to a huge agent list.
	const labelColumn = Math.min(28, Math.max(0, ...phases.flatMap((phase) => phase.agents.slice(0, agentLimit).map((agent) => visibleWidth(safeText(agent.label))))));
	phases.forEach((phase, phaseIndex) => {
		const lastPhase = phaseIndex === phases.length - 1;
		const group = lastPhase ? glyphs.groupBottom : phaseIndex === 0 ? glyphs.groupTop : glyphs.groupMid;
		add([{ text: "  " }, dim(group + " "), { text: phase.title }, dim(separator + phase.counts.done + "/" + phase.counts.total)]);
		const children = phase.agents.slice(0, Math.max(0, agentLimit - shownAgents));
		const rail = lastPhase ? "  " : glyphs.vertical + " ";
		children.forEach((agent, index) => {
			shownAgents++;
			const label = safeText(agent.label);
			const tail = [agent.statusLabel, ...workflowAgentStats(agent)];
			const row: WorkflowCardLine = [{ text: "  " }, dim(rail + (index === children.length - 1 ? glyphs.lastBranch : glyphs.branch) + " "), rowGlyph(agent, glyphs, frame),
				{ text: " " + label + " ".repeat(Math.max(0, labelColumn - visibleWidth(label))) }];
			let rowWidth = row.reduce((sum, part) => sum + visibleWidth(part.text), 0);
			for (const part of tail) {
				const text = separator + part;
				if (rowWidth + visibleWidth(text) > width && row.length > 1) {
					add(row.splice(0));
					row.push(dim("      " + part));
					rowWidth = visibleWidth("      " + part);
				} else {
					row.push(dim(text));
					rowWidth += visibleWidth(text);
				}
			}
			add(row);
			if (agent.blockedReason || agent.stopReason || agent.error) add([dim("      " + (agent.blockedReason ?? agent.error ?? "Reason: " + agent.stopReason))]);
			// Workspace facts are separate lines, never appended to a structured result/value.
			const badge = renderWorktreeBadge(agent.worktree);
			if (badge) add([{ text: "      " + (ascii ? badge.replaceAll(" · ", separator) : badge), color: "muted" }]);
			if (agent.worktree && agent.worktree.recordState === "retained") {
				for (const notice of renderWorktreeCompletionNotice(agent.worktree)) add([dim("      " + (ascii ? notice.replaceAll(" · ", separator) : notice))]);
			}
		});
	});
	if (shownAgents < view.agents.length || phases.length < view.phases.length) add([dim("  " + (view.agents.length - shownAgents) + " more agents"
		+ (phases.length < view.phases.length ? separator + (view.phases.length - phases.length) + " more phases" : "") + separator + "/workflows to inspect")]);

	const logLimit = expanded ? 8 : 3;
	const logLines = expanded ? 12 : 4;
	const latest = view.logs.slice(-logLimit);
	const messages: string[] = [];
	for (const entry of latest) {
		const parts = entry.text.split(/\r\n|\r|\n/, logLines + 1);
		for (const part of parts.slice(0, logLines)) messages.push(safeText(part));
	}
	if (view.logs.length > latest.length || messages.length > logLines) add([dim("  Earlier logs omitted")]);
	const shownLogs = messages.slice(-logLines);
	shownLogs.forEach((message, index) => {
		const prefix = index === shownLogs.length - 1 ? glyphs.log : glyphs.logBranch;
		add([dim("  " + prefix + "  " + message)]);
	});
	if (view.error) add([{ text: "  " + view.error, color: "error" }]);
	if (view.scale.warning) {
		add([{ text: "  " + glyphs.warning + " Large workflow" + separator + view.scale.scheduledAgents + " agents (limit " + view.scale.agentCap + ")", color: "warning" }]);
		const projection = formatCompactTokens(view.scale.projectedTokenCount) + (view.scale.basis === "recorded" ? " recorded tokens" : " projected tokens");
		add([{ text: "    " + projection + " (limit " + formatCompactTokens(view.scale.tokenCap) + ")", color: "warning" }]);
		add([{ text: "    " + (view.scale.basis === "assumed" ? "Assumed projection; not measured usage" : view.scale.basis === "observed" ? "Projection based on observed usage" : "Recorded usage; not a projection"), color: "warning" }]);
		add([dim("    /workflows to inspect" + (view.capabilities.stopWorkflow ? " or stop workflow" : ""))]);
	}
	return lines;
}
export function plainWorkflowCardLines(lines: readonly WorkflowCardLine[]): string[] {
	return lines.map((line) => line.map((segment) => segment.text).join(""));
}
export function styleWorkflowCardLines(lines: readonly WorkflowCardLine[], theme: WorkflowCardTheme): string[] {
	return lines.map((line) => line.map((segment) => {
		const text = segment.bold ? theme.bold(segment.text) : segment.text;
		if (segment.color === "running") return `${STATUS_RUNNING_ANSI}${text}\x1b[39m`;
		return segment.color ? theme.fg(segment.color, text) : text;
	}).join(""));
}
class WorkflowCardText extends Text {
	private readonly view: WorkflowView;
	private readonly theme: WorkflowCardTheme;
	private readonly options: WorkflowCardOptions;
	constructor(view: WorkflowView, theme: WorkflowCardTheme, options: WorkflowCardOptions) {
		super("", 0, 0);
		this.view = view;
		this.theme = theme;
		this.options = { ...options };
	}
	override render(width: number): readonly string[] {
		const actualWidth = this.options.width === undefined ? cardWidth(width) : Math.min(cardWidth(width), cardWidth(this.options.width));
		this.setText(styleWorkflowCardLines(layoutWorkflowCard(this.view, { ...this.options, width: actualWidth }), this.theme).join("\n"));
		return super.render(width);
	}
}
export function renderWorkflowCard(view: WorkflowView, theme: WorkflowCardTheme, options: WorkflowCardOptions = {}): Text {
	return new WorkflowCardText(view, theme, options);
}
export function renderWorkflowEntryCard(view: WorkflowView | undefined, theme: WorkflowCardTheme, options: WorkflowCardOptions = {}): Text | undefined {
	return view === undefined ? undefined : renderWorkflowCard(view, theme, { ...options, showToolTitle: true });
}
