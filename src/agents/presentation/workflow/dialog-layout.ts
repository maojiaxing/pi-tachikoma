/** Fixed-height windowed panes. The layout reads snapshots only, never sessions, files or Git. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { formatCompactTokens, formatWorkflowDuration, styleWorkflowCardLines, workflowAgentStats, type WorkflowCardLine, type WorkflowCardSegment } from "./card.ts";
import { resolveWorkflowDialog, workflowDialogActionAvailable, workflowDialogKeyHints, type WorkflowDialogInput, type WorkflowDialogState } from "./dialog-state.ts";
import { sanitizeTranscriptText } from "./transcript-source.ts";
import type { WorkflowAgentView, WorkflowPhaseView } from "./view-model.ts";
import { renderWorktreeBadge, renderWorkspaceDetails } from "../worktree/details.ts";

export const WORKFLOW_DIALOG_NARROW_WIDTH = 64;
export const DEFAULT_PANE_BODY_ROWS = 22;
export const MIN_PANE_BODY_ROWS = 1;
export interface WorkflowDialogGlyphs {
	readonly topLeft: string;
	readonly topRight: string;
	readonly bottomLeft: string;
	readonly bottomRight: string;
	readonly topJoin: string;
	readonly bottomJoin: string;
	readonly horizontal: string;
	readonly vertical: string;
	readonly cursor: string;
	readonly done: string;
	readonly failed: string;
	readonly queued: string;
	readonly blocked: string;
	readonly skipped: string;
	readonly interrupted: string;
	readonly running: readonly string[];
}
export const UNICODE_DIALOG_GLYPHS: WorkflowDialogGlyphs = {
	topLeft: "╭", topRight: "╮", bottomLeft: "╰", bottomRight: "╯", topJoin: "┬", bottomJoin: "┴", horizontal: "─", vertical: "│",
	cursor: "❯", done: "✔", failed: "✗", queued: "◌", blocked: "!", skipped: "–", interrupted: "■",
	running: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
};
export const ASCII_DIALOG_GLYPHS: WorkflowDialogGlyphs = {
	topLeft: "+", topRight: "+", bottomLeft: "+", bottomRight: "+", topJoin: "+", bottomJoin: "+", horizontal: "-", vertical: "|",
	cursor: ">", done: "v", failed: "x", queued: ".", blocked: "!", skipped: "-", interrupted: "#", running: ["|", "/", "-", "\\"],
};

export function workflowDialogBodyRows(terminalRows: number): number {
	return Math.max(1, Math.min(DEFAULT_PANE_BODY_ROWS, Math.floor(Math.max(1, terminalRows) * 0.85) - 7));
}

function clipped(text: string, width: number): string {
	let result = "", used = 0;
	for (const character of sanitizeTranscriptText(text).replace(/\n/g, " ")) {
		const size = visibleWidth(character);
		if (used + size > Math.max(0, width)) break;
		result += character;
		used += size;
	}
	return result;
}
function line(text: string, color?: WorkflowCardSegment["color"], bold = false): WorkflowCardLine {
	return [{ text, ...(color ? { color } : {}), ...(bold ? { bold } : {}) }];
}
function clamp(parts: readonly WorkflowCardSegment[], width: number): WorkflowCardLine {
	const result: WorkflowCardLine = [];
	let used = 0;
	for (const part of parts) {
		const text = clipped(part.text, width - used);
		result.push({ ...part, text });
		used += visibleWidth(text);
		if (used >= width) break;
	}
	return result;
}
function cell(parts: readonly WorkflowCardSegment[], width: number): WorkflowCardLine {
	const value = clamp(parts, width);
	return [...value, { text: " ".repeat(Math.max(0, width - value.reduce((sum, part) => sum + visibleWidth(part.text), 0))) }];
}
function wrapped(text: string, width: number): string[] {
	const rows: string[] = [];
	for (const paragraph of sanitizeTranscriptText(text).split("\n")) {
		let row = "", used = 0;
		for (const character of paragraph) {
			const size = visibleWidth(character);
			if (size > width) continue;
			if (used + size > width) { rows.push(row); row = ""; used = 0; }
			row += character; used += size;
		}
		rows.push(row);
	}
	return rows;
}
function glyph(agent: WorkflowAgentView, set: WorkflowDialogGlyphs, frame: number): WorkflowCardSegment {
	const text = agent.status === "running" ? set.running[frame % set.running.length] : set[agent.status === "done" ? "done" : agent.status];
	return { text, color: agent.status === "failed" ? "error" : agent.status === "done" ? "success" : ["blocked", "interrupted", "skipped"].includes(agent.status) ? "warning" : "dim" };
}
function phaseLine(phase: WorkflowPhaseView, selected: boolean, set: WorkflowDialogGlyphs): WorkflowCardLine {
	return [{ text: selected ? set.cursor + " " : "  ", color: "accent" }, { text: phase.title, bold: selected },
		{ text: ` ${phase.counts.done}/${phase.counts.total}`, color: "dim" }];
}
function agentLine(agent: WorkflowAgentView, selected: boolean, set: WorkflowDialogGlyphs, frame: number, compact: boolean): WorkflowCardLine {
	const badge = renderWorktreeBadge(agent.worktree);
	return [{ text: selected ? set.cursor + " " : "  ", color: "accent" }, glyph(agent, set, frame), { text: ` ${agent.label}`, bold: selected },
		...(badge ? [{ text: ` ${badge}`, color: "dim" as const }] : []),
		{ text: compact ? ` · ${agent.statusLabel}` : ` · ${agent.statusLabel} · ${workflowAgentStats(agent).join(" · ")}`, color: "dim" }];
}
function jsonText(value: unknown): string {
	if (typeof value === "string") return value;
	try { return JSON.stringify(value, null, 2) ?? "(none)"; }
	catch { return "(outcome unavailable)"; }
}

/** Full detail content and its scroll metrics are derived together, with no async work. */
export function workflowAgentDetailLines(input: WorkflowDialogInput, contentWidth: number): WorkflowCardLine[] {
	const { agent } = resolveWorkflowDialog(input);
	if (!agent) return [line(`No ${input.state.filter === "all" ? "" : input.state.filter + " "}agents in this phase.`, "dim")];
	const width = Math.max(1, contentWidth);
	const lines: WorkflowCardLine[] = [line(`${agent.label} · ${agent.statusLabel}`, "toolTitle", true)];
	for (const stat of workflowAgentStats(agent)) lines.push(...wrapped(stat, width).map((value) => line(value, "dim")));
	if (agent.stopReason) lines.push(...wrapped(`Reason: ${agent.stopReason}`, width).map((value) => line(value, "warning")));
	if (agent.blockedReason) lines.push(...wrapped(`Blocked: ${agent.blockedReason}`, width).map((value) => line(value, "warning")));
	if (agent.attempts !== undefined && agent.attempts > 1) lines.push(line(`Attempt ${agent.attempts} · retry ${agent.attempts - 1}`, "dim"));
	if (agent.replayed) lines.push(line("Replayed · from resume journal", "dim"));
	const section = (title: string, text: string, collapsedRows: number, color?: WorkflowCardSegment["color"]): void => {
		lines.push(line(""), line(title, "accent", true));
		const rows = wrapped(text, width);
		const shown = input.state.expanded ? rows : rows.slice(0, collapsedRows);
		lines.push(...shown.map((value) => line(value, color)));
		if (shown.length < rows.length) lines.push(line(`... ${rows.length - shown.length} more lines · enter/e expand`, "dim"));
	};
	section("Prompt", (input.transcript?.prompt ?? agent.prompt) || "(none)", 4);
	lines.push(line(""), line("Activity", "accent", true));
	const activity = input.transcript?.activity ?? [];
	const shown = input.state.expanded ? activity : activity.slice(-8);
	if (!shown.length) lines.push(line(input.transcript?.status === "unloaded" ? "Loading conversation..." : "(no recorded activity)", "dim"));
	if (shown.length < activity.length || input.transcript?.omittedActivityCount) lines.push(line(`Earlier activity omitted: ${activity.length - shown.length + (input.transcript?.omittedActivityCount ?? 0)}`, "dim"));
	for (const item of shown) {
		const tail = item.kind === "tool" ? item.settled ? item.isError ? " · error" : " · returned" : " · pending" : "";
		lines.push(...wrapped(item.head + tail, width).map((value) => line(value, item.isError ? "error" : "muted")));
		if (input.state.expanded) {
			for (const body of item.body) lines.push(...wrapped(body, width).map((value) => line(value, "dim")));
			if (item.truncated) lines.push(line(workflowDialogActionAvailable(input, "openConversation") ? "(preview truncated; c opens full conversation)" : "(preview truncated)", "dim"));
		}
	}
	const outcome = agent.error ?? (agent.result !== undefined ? jsonText(agent.result) : input.transcript?.outcome?.text)
		?? (["queued", "running"].includes(agent.state) ? "(not returned yet)" : "(no recorded outcome)");
	section("Outcome", outcome, 12, agent.error ? "error" : undefined);
	if (input.workspace ?? agent.worktree) section("Workspace", renderWorkspaceDetails(input.workspace ?? agent.worktree).filter((value) => value !== "Workspace").join("\n"), 8);
	return lines;
}

export interface WorkflowDialogLayout {
	readonly lines: WorkflowCardLine[];
	readonly state: WorkflowDialogState;
	readonly maxDetailScroll: number;
	readonly detailPageRows: number;
	readonly narrow: boolean;
	readonly bodyRows: number;
}

export function buildWorkflowDialog(input: WorkflowDialogInput): WorkflowDialogLayout {
	const width = Math.max(1, Math.trunc(input.width ?? 80));
	const bodyRows = Math.max(1, Math.trunc(input.bodyRows ?? DEFAULT_PANE_BODY_ROWS));
	const resolved = resolveWorkflowDialog({ ...input, bodyRows });
	const set = input.ascii ? ASCII_DIALOG_GLYPHS : UNICODE_DIALOG_GLYPHS;
	const narrow = width < WORKFLOW_DIALOG_NARROW_WIDTH;
	const detail = resolved.state.level === "agent";
	const leftWidth = narrow ? Math.max(0, width - 2) : Math.max(18, Math.min(detail ? 34 : 26, Math.floor(width * 0.32)));
	const rightWidth = narrow ? Math.max(0, width - 2) : Math.max(1, width - leftWidth - 3);
	const content = workflowAgentDetailLines({ ...input, state: resolved.state }, Math.max(1, rightWidth));
	const maxDetailScroll = Math.max(0, content.length - bodyRows);
	const state = { ...resolved.state, detailScroll: Math.min(resolved.state.detailScroll, maxDetailScroll) };
	const title = detail ? `Workflow ${input.view.name} > ${resolved.phase?.title ?? "Agents"}` : `Workflow ${input.view.name}`;
	const summary = `${input.view.state} · ${input.view.counts.done}/${input.view.counts.total} agents · ${formatCompactTokens(input.view.tokenCount)} tokens · ${formatWorkflowDuration(input.view.timing.activeMs ?? input.view.timing.elapsedMs)}`;
	const description = input.feedback ?? input.view.scale.hint ?? input.view.logs.at(-1)?.text ?? input.view.description;
	const result: WorkflowCardLine[] = [line(title, "toolTitle", true), line(summary, "dim"), line(description, input.view.scale.warning ? "warning" : "dim")];
	const phases = input.view.phases.slice(resolved.phaseWindow.start, resolved.phaseWindow.end).map((phase) => phaseLine(phase, phase.id === state.selectedPhase, set));
	const agents = resolved.visibleAgents.slice(resolved.agentWindow.start, resolved.agentWindow.end).map((agent) => agentLine(agent, agent.index === state.selectedAgent, set, input.frame ?? 0, detail));
	if (!phases.length) phases.push(line("No phases yet.", "dim"));
	if (!agents.length) agents.push(line(`No ${state.filter === "all" ? "" : state.filter + " "}agents.`, "dim"));
	const left = detail ? agents : phases;
	const right = detail ? content.slice(state.detailScroll, state.detailScroll + bodyRows) : agents;
	const phaseRange = `Phases ${input.view.phases.length ? resolved.phasePosition + 1 : 0}/${input.view.phases.length}`;
	const agentRange = `Agents ${resolved.visibleAgents.length ? resolved.agentPosition + 1 : 0}/${resolved.visibleAgents.length} · ${state.filter}`;
	const rightTitle = detail ? `Prompt / Activity / Outcome${resolved.agent?.worktree ? " / Workspace" : ""}` : agentRange;
	const leftTitle = detail ? agentRange : phaseRange;
	const frameTitle = (name: string, size: number, focus: boolean): WorkflowCardLine => {
		const text = clipped(` ${focus ? set.cursor + " " : ""}${name} `, size);
		return [{ text, color: focus ? "accent" : "muted" }, { text: set.horizontal.repeat(Math.max(0, size - visibleWidth(text))), color: "dim" }];
	};
	if (narrow) {
		const showRight = detail ? state.focus === "detail" : state.focus === "agents";
		const paneTitle = showRight ? rightTitle : leftTitle;
		const body = showRight ? right : left;
		result.push([{ text: set.topLeft, color: "dim" }, ...frameTitle(paneTitle, leftWidth, true), { text: set.topRight, color: "dim" }]);
		for (let row = 0; row < bodyRows; row++) result.push([{ text: set.vertical, color: "dim" }, ...cell(body[row] ?? [], leftWidth), { text: set.vertical, color: "dim" }]);
		result.push(line(set.bottomLeft + set.horizontal.repeat(leftWidth) + set.bottomRight, "dim"));
	} else {
		result.push([{ text: set.topLeft, color: "dim" }, ...frameTitle(leftTitle, leftWidth, state.focus !== "detail" && (detail || state.focus === "phases")),
			{ text: set.topJoin, color: "dim" }, ...frameTitle(rightTitle, rightWidth, state.focus === (detail ? "detail" : "agents")), { text: set.topRight, color: "dim" }]);
		for (let row = 0; row < bodyRows; row++) result.push([{ text: set.vertical, color: "dim" }, ...cell(left[row] ?? [], leftWidth),
			{ text: set.vertical, color: "dim" }, ...cell(right[row] ?? [], rightWidth), { text: set.vertical, color: "dim" }]);
		result.push(line(set.bottomLeft + set.horizontal.repeat(leftWidth) + set.bottomJoin + set.horizontal.repeat(rightWidth) + set.bottomRight, "dim"));
	}
	const hints = workflowDialogKeyHints({ ...input, state, bodyRows }, maxDetailScroll);
	result.push(line(hints.slice(0, 4).join(" · "), "dim"), line(hints.slice(4).join(" · "), "dim"));
	const asciiParts = (parts: WorkflowCardLine): WorkflowCardLine => input.ascii ? parts.map((part) => ({ ...part,
		text: part.text.replaceAll(" · ", " | ").replaceAll("↑↓", "up/down").replaceAll("←→", "left/right") })) : parts;
	return { lines: result.map((parts) => clamp(asciiParts(parts), width)), state, maxDetailScroll, detailPageRows: bodyRows, narrow, bodyRows };
}

export function layoutWorkflowDialog(input: WorkflowDialogInput): WorkflowCardLine[] { return buildWorkflowDialog(input).lines; }
export function plainWorkflowDialogLines(lines: readonly WorkflowCardLine[]): string[] { return lines.map((parts) => parts.map((part) => part.text).join("")); }
export function styleWorkflowDialogLines(lines: readonly WorkflowCardLine[], theme: Theme): string[] { return styleWorkflowCardLines(lines, theme); }
