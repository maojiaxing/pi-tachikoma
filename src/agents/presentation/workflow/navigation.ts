/** Shared entry points for /workflows and the background list; these own the overlay lifecycle. */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { OverlayHandle } from "@earendil-works/pi-tui";
import type { WorkflowSuite } from "../../workflow-suite.ts";
import { isWorkflowFinished } from "../../core/workflow/run-record.ts";
import { WorkflowDialog, WorkflowRunList, type WorkflowDialogActions } from "./dialog.ts";
import { openWorkflowAgentConversation } from "./conversation.ts";
import type { WorkflowDialogState } from "./dialog-state.ts";

export interface WorkflowNavigationOptions {
	readonly onSaved?: () => void;
	readonly initialState?: WorkflowDialogState;
	/** Receives an idempotent close callback so external controllers can switch away smoothly. */
	readonly onCloseHandle?: (close: () => void) => void;
}

export function workflowNavigationActions(suite: WorkflowSuite, context: ExtensionContext, onSaved?: () => void): WorkflowDialogActions {
	return {
		pause: (id) => suite.pause(id), resume: (id) => suite.resume(id), stopWorkflow: (id) => suite.stopWorkflow(id),
		skipAgent: (id, index) => suite.skipAgent(id, index), retryAgent: (id, index) => suite.retryAgent(id, index),
		async saveWorkflow(id) {
			const choice = await context.ui.select("Save workflow as a command", ["Project", "User"]);
			if (!choice) return;
			const result = suite.saveWorkflow(id, choice === "Project" ? "project" : "user", context);
			if (result.status === "applied" && result.saved) {
				onSaved?.();
				context.ui.notify("Saved /" + result.saved.name + " to " + result.saved.path, "info");
			} else if (result.status !== "applied") context.ui.notify(result.message, "warning");
		},
	};
}

export async function showWorkflowDialog(suite: WorkflowSuite, runId: string, context: ExtensionContext, options: WorkflowNavigationOptions = {}): Promise<void> {
	const record = suite.list().find((run) => run.id === runId);
	if (!record) { context.ui.notify("This workflow record is no longer available.", "info"); return; }
	if (!context.hasUI || context.mode !== "tui") { context.ui.notify(suite.summary(), "info"); return; }
	let overlay: OverlayHandle | undefined;
	let inspector: WorkflowDialog | undefined;
	await context.ui.custom<void>((tui, theme, _keys, done) => {
		const actions = workflowNavigationActions(suite, context, options.onSaved);
		actions.openConversation = async (id, index) => {
			const run = suite.list().find((item) => item.id === id);
			const agent = run?.agents.find((item) => item.index === index);
			await openWorkflowAgentConversation({ context, runId: id, agentIndex: index, label: agent?.label,
				source: suite.transcriptSource(id, index), active: !!run && !isWorkflowFinished(run.state) && !!suite.find(id), inspector, overlay });
		};
		let closed = false;
		const closeDialog = (): void => {
			if (closed) return;
			closed = true;
			inspector?.dispose();
			done();
		};
		inspector = new WorkflowDialog({ suite, runId, theme, actions, initialState: options.initialState,
			terminalRows: () => tui.terminal.rows, requestRender: () => tui.requestRender(), notify: (text) => context.ui.notify(text, "info"),
			onClose: closeDialog });
		options.onCloseHandle?.(closeDialog);
		return inspector;
	}, { overlay: true, overlayOptions: { anchor: "center", width: "95%", maxHeight: "85%" }, onHandle: (handle) => { overlay = handle; } });
}

export async function showWorkflowRuns(suite: WorkflowSuite, context: ExtensionContext, options: WorkflowNavigationOptions = {}): Promise<void> {
	const records = suite.list();
	if (!records.length) { context.ui.notify("No workflow runs.", "info"); return; }
	if (records.length === 1) { await showWorkflowDialog(suite, records[0].id, context, options); return; }
	let list: WorkflowRunList | undefined;
	await context.ui.custom<void>((tui, theme, _keys, done) => {
		let opening = false;
		list = new WorkflowRunList({ suite, theme, actions: workflowNavigationActions(suite, context, options.onSaved),
			terminalRows: () => tui.terminal.rows, requestRender: () => tui.requestRender(),
			onClose: () => { list?.dispose(); done(); },
			onOpen: (id) => {
				if (opening) return;
				opening = true;
				void showWorkflowDialog(suite, id, context, options).catch((error: unknown) => context.ui.notify(error instanceof Error ? error.message : String(error), "error"))
					.finally(() => { opening = false; list?.refresh(); tui.requestRender(); });
			} });
		return list;
	}, { overlay: true, overlayOptions: { anchor: "center", width: "95%", maxHeight: "85%" } });
}
