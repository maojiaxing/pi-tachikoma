/** Inspector navigation is independent of the runtime and of terminal width. */
import { WORKFLOW_FILTERS, type WorkflowAgentView, type WorkflowFilter, type WorkflowPhaseView, type WorkflowView } from "./view-model.ts";
import type { TranscriptSnapshot } from "./transcript-source.ts";
import type { WorktreeView } from "../worktree/view.ts";

export { WORKFLOW_FILTERS as WORKFLOW_DIALOG_FILTERS };
export type WorkflowDialogLevel = "phases" | "agent";
export type WorkflowDialogFocus = "phases" | "agents" | "detail";
export type WorkflowDialogActionKind = "pause" | "resume" | "stopWorkflow" | "skipAgent" | "retryAgent" | "openConversation" | "saveWorkflow";
export type WorkflowDialogAvailable = Readonly<Partial<Record<WorkflowDialogActionKind, boolean>>>;

export interface WorkflowDialogState {
	/** Phase identity and execution index, never positions in a filtered list. */
	readonly selectedPhase: string | undefined;
	readonly selectedAgent: number | undefined;
	readonly level: WorkflowDialogLevel;
	readonly focus: WorkflowDialogFocus;
	readonly filter: WorkflowFilter;
	readonly expanded: boolean;
	readonly detailScroll: number;
	readonly phaseScroll: number;
	readonly agentScroll: number;
}

export interface WorkflowDialogInput {
	readonly view: WorkflowView;
	readonly state: WorkflowDialogState;
	/** Absent callbacks are unavailable, even if the underlying engine could perform them. */
	readonly available?: WorkflowDialogAvailable;
	readonly transcript?: TranscriptSnapshot;
	readonly workspace?: WorktreeView;
	readonly width?: number;
	readonly bodyRows?: number;
	readonly ascii?: boolean;
	readonly frame?: number;
	readonly feedback?: string;
}

export interface WorkflowWindow {
	readonly start: number;
	readonly end: number;
}
export interface ResolvedWorkflowDialog {
	readonly state: WorkflowDialogState;
	readonly phase: WorkflowPhaseView | undefined;
	readonly phasePosition: number;
	readonly visibleAgents: readonly WorkflowAgentView[];
	readonly agentPosition: number;
	readonly agent: WorkflowAgentView | undefined;
	readonly phaseWindow: WorkflowWindow;
	readonly agentWindow: WorkflowWindow;
}

export function workflowDialogActionAvailable(input: WorkflowDialogInput, action: WorkflowDialogActionKind): boolean {
	if (input.available?.[action] !== true) return false;
	const { agent } = resolveWorkflowDialog(input);
	if (action === "skipAgent" || action === "retryAgent") return input.state.level === "agent" && agent?.capabilities[action] === true;
	if (action === "openConversation") return agent?.capabilities.openConversation === true;
	return input.view.capabilities[action];
}

/** The same gates are used by both input handling and the footer. */
export function workflowDialogKeyHints(input: WorkflowDialogInput, maxDetailScroll = 0): string[] {
	const resolved = resolveWorkflowDialog(input);
	const detail = resolved.state.level === "agent";
	const hints = [resolved.state.focus === "detail" ? "↑↓ scroll" : "↑↓ select"];
	if (detail) hints.push(`enter/e ${resolved.state.expanded ? "collapse" : "expand"}`);
	else if (resolved.agent) hints.push("enter/e open");
	if (detail || resolved.agent) hints.push("←→ focus");
	if (maxDetailScroll > 0 || (detail ? resolved.visibleAgents.length : input.view.phases.length) > (input.bodyRows ?? 22)) hints.push("PgUp/PgDn · Home/End");
	hints.push("f filter");
	if (workflowDialogActionAvailable(input, "pause")) hints.push("p pause");
	if (workflowDialogActionAvailable(input, "resume")) hints.push("p resume");
	if (workflowDialogActionAvailable(input, "stopWorkflow")) hints.push("x stop workflow");
	if (workflowDialogActionAvailable(input, "skipAgent")) hints.push("s skip agent");
	if (workflowDialogActionAvailable(input, "retryAgent")) hints.push("r retry agent");
	if (workflowDialogActionAvailable(input, "openConversation")) hints.push("c conversation");
	if (workflowDialogActionAvailable(input, "saveWorkflow")) hints.push("S save command");
	hints.push(detail || resolved.state.focus !== "phases" ? "esc back" : "esc close", "Ctrl+C close");
	return hints;
}

export function initialWorkflowDialogState(selectedPhase?: string, selectedAgent?: number): WorkflowDialogState {
	return { selectedPhase, selectedAgent, level: "phases", focus: "phases", filter: "all", expanded: false,
		detailScroll: 0, phaseScroll: 0, agentScroll: 0 };
}

export function workflowWindow(total: number, selected: number, rows: number, requestedStart = 0): WorkflowWindow {
	const size = Math.max(1, Math.trunc(rows));
	let start = Math.min(Math.max(0, Math.trunc(requestedStart)), Math.max(0, total - size));
	if (selected < start) start = Math.max(0, selected);
	if (selected >= start + size) start = Math.max(0, selected - size + 1);
	return { start, end: Math.min(total, start + size) };
}

/** Resolve a missing/filtered selection without mutating the caller's state or business records. */
export function resolveWorkflowDialog(input: WorkflowDialogInput): ResolvedWorkflowDialog {
	const phasePosition = Math.max(0, input.view.phases.findIndex((phase) => phase.id === input.state.selectedPhase));
	const phase = input.view.phases[phasePosition];
	const visibleAgents = phase?.agents.filter((agent) => input.state.filter === "all" || agent.status === input.state.filter) ?? [];
	const agentPosition = Math.max(0, visibleAgents.findIndex((agent) => agent.index === input.state.selectedAgent));
	const agent = visibleAgents[agentPosition];
	const rows = Math.max(1, Math.trunc(input.bodyRows ?? 22));
	const phaseWindow = workflowWindow(input.view.phases.length, phasePosition, rows, input.state.phaseScroll);
	const agentWindow = workflowWindow(visibleAgents.length, agentPosition, rows, input.state.agentScroll);
	// Keep the stable hidden selection while a filter has no rows; clearing f restores it.
	const state: WorkflowDialogState = { ...input.state, selectedPhase: phase?.id,
		selectedAgent: agent?.index ?? input.state.selectedAgent,
		focus: input.state.level === "phases" && input.state.focus === "detail" ? "phases"
			: input.state.level === "agent" && input.state.focus === "phases" ? "agents" : input.state.focus,
		detailScroll: Math.max(0, Math.trunc(input.state.detailScroll)), phaseScroll: phaseWindow.start, agentScroll: agentWindow.start };
	return { state, phase, phasePosition, visibleAgents, agentPosition, agent, phaseWindow, agentWindow };
}
