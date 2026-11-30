/** Pure keyboard transitions. The dispatcher, not this module, touches the workflow engine. */
import { matchesKey, type KeyId } from "@earendil-works/pi-tui";
import { WORKFLOW_FILTERS } from "./view-model.ts";
import { buildWorkflowDialog } from "./dialog-layout.ts";
import { resolveWorkflowDialog, workflowDialogActionAvailable, workflowWindow, type WorkflowDialogInput, type WorkflowDialogState } from "./dialog-state.ts";

export type WorkflowDialogAction =
	| { readonly kind: "close" }
	| { readonly kind: "pause" | "resume" | "stopWorkflow" | "saveWorkflow"; readonly runId: string }
	| { readonly kind: "skipAgent" | "retryAgent" | "openConversation"; readonly runId: string; readonly agentIndex: number };
export interface WorkflowDialogKeyResult { readonly state: WorkflowDialogState; readonly action?: WorkflowDialogAction; }

function isKey(data: string, name: KeyId): boolean { return data.toLowerCase() === name.toLowerCase() || matchesKey(data, name); }

export function handleWorkflowDialogKey(input: WorkflowDialogInput, key: string): WorkflowDialogKeyResult {
	const resolved = resolveWorkflowDialog(input);
	const layout = buildWorkflowDialog(input);
	const state = layout.state;
	const detail = state.level === "agent";
	const close = (): WorkflowDialogKeyResult => ({ state, action: { kind: "close" } });
	if (isKey(key, "ctrl+c")) return close();
	if (isKey(key, "escape") || key === "q") {
		if (detail && state.focus === "detail") return { state: { ...state, focus: "agents", expanded: false, detailScroll: 0 } };
		if (detail) return { state: { ...state, level: "phases", focus: "phases", expanded: false, detailScroll: 0 } };
		if (state.focus !== "phases") return { state: { ...state, focus: "phases" } };
		return close();
	}
	if (isKey(key, "left")) return { state: { ...state, focus: detail ? "agents" : "phases" } };
	if (isKey(key, "right")) return { state: { ...state, focus: detail ? "detail" : "agents", ...(detail ? { expanded: true } : {}) } };

	if (key === "f") {
		const filter = WORKFLOW_FILTERS[(WORKFLOW_FILTERS.indexOf(state.filter) + 1) % WORKFLOW_FILTERS.length];
		const next = { ...state, filter, agentScroll: 0, detailScroll: 0 };
		return { state: resolveWorkflowDialog({ ...input, state: next }).state };
	}
	const enter = isKey(key, "enter") || key === "e";
	if (enter) {
		if (!detail) return resolved.agent ? { state: { ...state, level: "agent", focus: "agents", expanded: false, detailScroll: 0 } } : { state };
		return { state: { ...state, expanded: !state.expanded, detailScroll: 0, focus: "agents" } };
	}

	const down = isKey(key, "down") || key === "j";
	const up = isKey(key, "up") || key === "k";
	const pageDown = isKey(key, "pageDown") || isKey(key, "shift+down");
	const pageUp = isKey(key, "pageUp") || isKey(key, "shift+up");
	const home = isKey(key, "home");
	const end = isKey(key, "end");
	if (down || up || pageDown || pageUp || home || end) {
		const delta = down ? 1 : up ? -1 : pageDown ? layout.detailPageRows : -layout.detailPageRows;
		if (detail && state.focus === "detail") {
			const position = home ? 0 : end ? layout.maxDetailScroll : state.detailScroll + delta;
			return { state: { ...state, detailScroll: Math.min(layout.maxDetailScroll, Math.max(0, position)) } };
		}
		const phases = !detail && state.focus === "phases";
		const total = phases ? input.view.phases.length : resolved.visibleAgents.length;
		const current = phases ? resolved.phasePosition : resolved.agentPosition;
		const position = Math.max(0, Math.min(Math.max(0, total - 1), home ? 0 : end ? total - 1 : current + delta));
		if (phases) {
			const phase = input.view.phases[position];
			if (phase?.id === state.selectedPhase) return { state };
			return { state: { ...state, selectedPhase: phase?.id, selectedAgent: phase?.agents.find((agent) => state.filter === "all" || agent.status === state.filter)?.index,
				phaseScroll: workflowWindow(total, position, layout.bodyRows, state.phaseScroll).start,
				agentScroll: 0, detailScroll: 0, expanded: false } };
		}
		const agent = resolved.visibleAgents[position];
		if (agent?.index === state.selectedAgent) return { state };
		return { state: { ...state, selectedAgent: agent?.index, agentScroll: workflowWindow(total, position, layout.bodyRows, state.agentScroll).start,
			detailScroll: 0, expanded: false } };
	}

	const runId = input.view.id;
	if (key === "p") {
		if (workflowDialogActionAvailable(input, "resume")) return { state, action: { kind: "resume", runId } };
		if (workflowDialogActionAvailable(input, "pause")) return { state, action: { kind: "pause", runId } };
	}
	if (key === "x" && workflowDialogActionAvailable(input, "stopWorkflow")) return { state, action: { kind: "stopWorkflow", runId } };
	if (key === "S" && workflowDialogActionAvailable(input, "saveWorkflow")) return { state, action: { kind: "saveWorkflow", runId } };
	const agentIndex = resolved.agent?.index;
	if (agentIndex !== undefined) {
		if (key === "s" && workflowDialogActionAvailable(input, "skipAgent")) return { state, action: { kind: "skipAgent", runId, agentIndex } };
		if (key === "r" && workflowDialogActionAvailable(input, "retryAgent")) return { state, action: { kind: "retryAgent", runId, agentIndex } };
		if (key === "c" && workflowDialogActionAvailable(input, "openConversation")) return { state, action: { kind: "openConversation", runId, agentIndex } };
	}
	return { state };
}
