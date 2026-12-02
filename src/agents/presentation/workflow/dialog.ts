/** Thin Pi components: subscribe and refresh outside drawing; pure modules own the UI. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { WorkflowActionResult, WorkflowSuite } from "../../workflow-suite.ts";
import { isWorkflowFinished } from "../../core/workflow/run-record.ts";
import { buildWorkflowView, type WorkflowView } from "./view-model.ts";
import { initialWorkflowDialogState, resolveWorkflowDialog, type WorkflowDialogAvailable, type WorkflowDialogInput, type WorkflowDialogState } from "./dialog-state.ts";
import { handleWorkflowDialogKey, type WorkflowDialogAction } from "./dialog-keys.ts";
import { buildWorkflowDialog, styleWorkflowDialogLines, workflowDialogBodyRows } from "./dialog-layout.ts";
import { formatCompactTokens, formatWorkflowDuration } from "./card.ts";
import type { TranscriptSnapshot, TranscriptSource } from "./transcript-source.ts";
import { inspectWorktree, type WorktreeView } from "../worktree/view.ts";

export type WorkflowDialogSuite = Pick<WorkflowSuite, "list" | "find" | "subscribe" | "transcriptSource">;
type ActionReturn = void | WorkflowActionResult | Promise<void | WorkflowActionResult>;
export interface WorkflowDialogActions {
	pause?(runId: string): ActionReturn;
	resume?(runId: string): ActionReturn;
	stopWorkflow?(runId: string): ActionReturn;
	skipAgent?(runId: string, agentIndex: number): ActionReturn;
	retryAgent?(runId: string, agentIndex: number): ActionReturn;
	openConversation?(runId: string, agentIndex: number): ActionReturn;
	saveWorkflow?(runId: string): ActionReturn;
}
export interface WorkflowDialogOptions {
	readonly suite: WorkflowDialogSuite;
	readonly runId: string;
	readonly theme: Theme;
	readonly actions?: WorkflowDialogActions;
	readonly onClose: () => void;
	readonly requestRender?: () => void;
	readonly notify?: (message: string) => void;
	readonly terminalRows?: () => number;
	readonly now?: () => number;
	readonly ascii?: boolean;
	readonly initialState?: WorkflowDialogState;
	readonly inspectWorkspace?: typeof inspectWorktree;
	readonly refreshMs?: number;
}

const EMPTY_VIEW: WorkflowView = buildWorkflowView({ version: 1, id: "unavailable", taskId: "unavailable", sessionId: "", ownerPid: 0,
	state: "stopped", directory: "", scriptPath: "", args: null, startedAt: 0, endedAt: 0,
	meta: { name: "Unavailable workflow", description: "This workflow record is no longer available.", phases: [] }, agents: [], logs: [] }, 0);

export class WorkflowDialog implements Component {
	private readonly options: WorkflowDialogOptions;
	private state: WorkflowDialogState;
	private view: WorkflowView = EMPTY_VIEW;
	private readonly transcripts = new Map<number, { source: TranscriptSource; snapshot: TranscriptSnapshot }>();
	private readonly workspaces = new Map<string, WorktreeView>();
	private readonly pendingTranscripts = new Set<TranscriptSource>();
	private readonly pendingWorkspaces = new Set<string>();
	private readonly workspaceCheckedAt = new Map<string, number>();
	private unsubscribe: (() => void) | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;
	private disposed = false;
	private frame = 0;
	private width = 80;
	private feedback: string | undefined;
	private busy = false;

	constructor(options: WorkflowDialogOptions) {
		this.options = options;
		this.state = options.initialState ?? initialWorkflowDialogState();
		this.unsubscribe = options.suite.subscribe(() => this.refresh());
		this.refresh();
	}
	getState(): WorkflowDialogState { return this.state; }
	setState(state: WorkflowDialogState): void { this.state = state; this.refresh(); }
	private now(): number { return this.options.now?.() ?? Date.now(); }
	private workspaceKey(worktree: WorktreeView): string {
		return JSON.stringify([worktree.repository, worktree.path, worktree.branch, worktree.baseRef, worktree.recordState]);
	}
	private available(): WorkflowDialogAvailable {
		const actions = this.options.actions;
		return { pause: !!actions?.pause, resume: !!actions?.resume, stopWorkflow: !!actions?.stopWorkflow, skipAgent: !!actions?.skipAgent,
			retryAgent: !!actions?.retryAgent, openConversation: !!actions?.openConversation, saveWorkflow: !!actions?.saveWorkflow };
	}
	private rebuild(): void {
		const record = this.options.suite.list().find((run) => run.id === this.options.runId);
		const readable = record?.agents.filter((agent) => {
			const cached = this.transcripts.get(agent.index);
			return cached?.snapshot.status === "ready" && cached.source === this.options.suite.transcriptSource(record.id, agent.index);
		}).map((agent) => agent.index) ?? [];
		this.view = record ? buildWorkflowView(record, this.now(), { live: !!this.options.suite.find(record.id), canSave: !!this.options.actions?.saveWorkflow,
			readableTranscripts: readable }) : EMPTY_VIEW;
		this.state = resolveWorkflowDialog({ view: this.view, state: this.state, bodyRows: workflowDialogBodyRows(this.options.terminalRows?.() ?? 40) }).state;
	}
	private syncClock(): void {
		const live = this.view !== EMPTY_VIEW && !isWorkflowFinished(this.view.state) && !!this.options.suite.find(this.view.id);
		if (!live && this.timer) { clearInterval(this.timer); this.timer = undefined; }
		if (live && !this.timer && !this.disposed) {
			const refreshMs = this.options.refreshMs ?? 1000;
			const tickMs = Math.max(100, Math.floor(refreshMs / 2));
			this.timer = setInterval(() => {
				this.frame++;
				if (this.frame % 2 === 0) this.refresh();
				else this.options.requestRender?.();
			}, tickMs);
			this.timer.unref?.();
		}
	}
	/** Can be explicitly called after a refresh; never called by render/invalidate. */
	refresh(): void {
		if (this.disposed) return;
		this.rebuild();
		this.syncClock();
		this.refreshSelection();
		this.options.requestRender?.();
	}
	private refreshSelection(): void {
		const agent = resolveWorkflowDialog({ view: this.view, state: this.state }).agent;
		if (!agent) return;
		const source = this.options.suite.transcriptSource(this.view.id, agent.index);
		const runId = this.view.id;
		if (!source) this.transcripts.delete(agent.index);
		else if (!this.pendingTranscripts.has(source)) {
			this.pendingTranscripts.add(source);
			void source.refresh().then((snapshot) => {
				if (this.disposed || this.options.suite.transcriptSource(runId, agent.index) !== source) return;
				this.transcripts.set(agent.index, { source, snapshot });
				this.rebuild();
				this.options.requestRender?.();
			}).catch((error: unknown) => {
				if (!this.disposed) { this.feedback = `Conversation unavailable: ${error instanceof Error ? error.message : String(error)}`; this.options.requestRender?.(); }
			}).finally(() => this.pendingTranscripts.delete(source));
		}
		if (agent.worktree) {
			const key = this.workspaceKey(agent.worktree);
			// Explicit refreshes observe fresh Git facts, while rapid workflow changes coalesce.
			if (!this.pendingWorkspaces.has(key) && this.now() - (this.workspaceCheckedAt.get(key) ?? -Infinity) >= 2000) {
				this.pendingWorkspaces.add(key);
				this.workspaceCheckedAt.set(key, this.now());
				void (this.options.inspectWorkspace ?? inspectWorktree)(agent.worktree).then((workspace) => {
					if (this.disposed) return;
					this.workspaces.set(key, workspace);
					this.options.requestRender?.();
				}).catch(() => { /* Unknown remains unknown; do not claim a clean workspace. */ })
					.finally(() => this.pendingWorkspaces.delete(key));
			}
		}
	}
	private input(width = this.width): WorkflowDialogInput {
		const agent = resolveWorkflowDialog({ view: this.view, state: this.state }).agent;
		return { view: this.view, state: this.state, available: this.available(), width, bodyRows: workflowDialogBodyRows(this.options.terminalRows?.() ?? 40),
			ascii: this.options.ascii, frame: this.frame, feedback: this.feedback,
			transcript: agent ? this.transcripts.get(agent.index)?.snapshot : undefined,
			workspace: agent?.worktree ? this.workspaces.get(this.workspaceKey(agent.worktree)) : undefined };
	}
	render(width: number): string[] {
		this.width = width;
		return styleWorkflowDialogLines(buildWorkflowDialog(this.input(width)).lines, this.options.theme);
	}
	handleInput(key: string): void {
		if (this.disposed) return;
		const result = handleWorkflowDialogKey(this.input(), key);
		const changedAgent = result.state.selectedAgent !== this.state.selectedAgent || result.state.selectedPhase !== this.state.selectedPhase;
		this.state = result.state;
		if (result.action?.kind === "close") { this.options.onClose(); return; }
		if (result.action) this.dispatch(result.action);
		else if (key === "c" && !resolveWorkflowDialog(this.input()).agent?.capabilities.openConversation) {
			this.feedback = "No readable conversation is available for this agent.";
			this.options.notify?.(this.feedback);
		}
		if (changedAgent) this.refreshSelection();
		this.options.requestRender?.();
	}
	private dispatch(action: Exclude<WorkflowDialogAction, { kind: "close" }>): void {
		if (this.busy) return;
		this.busy = true;
		const callback = this.options.actions?.[action.kind];
		void Promise.resolve().then(() => {
			if ("agentIndex" in action) return (callback as WorkflowDialogActions["skipAgent"])?.(action.runId, action.agentIndex);
			return (callback as WorkflowDialogActions["pause"])?.(action.runId);
		}).then((result) => {
			if (!this.disposed && result && result.status !== "applied") {
				this.feedback = result.message; this.options.notify?.(result.message);
			}
		}).catch((error: unknown) => {
			if (this.disposed) return;
			this.feedback = error instanceof Error ? error.message : String(error);
			this.options.notify?.(this.feedback);
		}).finally(() => { this.busy = false; this.refresh(); });
	}
	invalidate(): void {}
	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		this.unsubscribe?.(); this.unsubscribe = undefined;
		this.pendingTranscripts.clear(); this.pendingWorkspaces.clear(); this.workspaceCheckedAt.clear(); this.transcripts.clear(); this.workspaces.clear();
	}
}

export interface WorkflowRunListOptions {
	readonly suite: Pick<WorkflowDialogSuite, "list" | "find" | "subscribe">;
	readonly theme: Theme;
	readonly onClose: () => void;
	readonly onOpen: (runId: string) => void;
	readonly actions?: WorkflowDialogActions;
	readonly requestRender?: () => void;
	readonly terminalRows?: () => number;
	readonly now?: () => number;
	readonly selectedId?: string;
}

export class WorkflowRunList implements Component {
	private readonly options: WorkflowRunListOptions;
	private views: readonly WorkflowView[] = [];
	private selectedId: string | undefined;
	private unsubscribe: (() => void) | undefined;
	private disposed = false;
	constructor(options: WorkflowRunListOptions) {
		this.options = options; this.selectedId = options.selectedId;
		this.unsubscribe = options.suite.subscribe(() => this.refresh()); this.refresh();
	}
	getSelection(): string | undefined { return this.selectedId; }
	refresh(): void {
		if (this.disposed) return;
		this.views = this.options.suite.list().map((run) => buildWorkflowView(run, this.options.now?.() ?? Date.now(), {
			live: !!this.options.suite.find(run.id), canSave: !!this.options.actions?.saveWorkflow }));
		if (!this.views.some((run) => run.id === this.selectedId)) this.selectedId = this.views[0]?.id;
		this.options.requestRender?.();
	}
	private hints(): string[] {
		const view = this.views.find((run) => run.id === this.selectedId);
		const hints = ["↑↓ select", ...(view ? ["enter open"] : [])];
		if (view?.capabilities.pause && this.options.actions?.pause) hints.push("p pause");
		if (view?.capabilities.resume && this.options.actions?.resume) hints.push("p resume");
		if (view?.capabilities.stopWorkflow && this.options.actions?.stopWorkflow) hints.push("x stop workflow");
		if (view?.capabilities.saveWorkflow && this.options.actions?.saveWorkflow) hints.push("s/S save command");
		return [...hints, "esc/Ctrl+C close"];
	}
	render(width: number): string[] {
		const rows = workflowDialogBodyRows(this.options.terminalRows?.() ?? 40);
		const index = Math.max(0, this.views.findIndex((run) => run.id === this.selectedId));
		const start = Math.max(0, Math.min(index - Math.floor(rows / 2), this.views.length - rows));
		const lines = ["Workflows", ...this.views.slice(start, start + rows).map((run) => `${run.id === this.selectedId ? "❯" : " "} ${run.name} · ${run.state} · ${run.counts.done}/${run.counts.total} agents · ${formatCompactTokens(run.tokenCount)} tokens · ${formatWorkflowDuration(run.timing.activeMs ?? run.timing.elapsedMs)}${run.scale.warning ? " · Large workflow" : ""}`)];
		if (!this.views.length) lines.push("No workflow runs.");
		lines.push("", this.hints().join(" · "));
		return styleWorkflowDialogLines(lines.map((text) => [{ text }]), this.options.theme).map((text) => {
			// Layout functions, not filesystem lookups, constrain each row.
			return buildPlainRow(text, width);
		});
	}
	handleInput(key: string): void {
		if (this.disposed) return;
		const index = Math.max(0, this.views.findIndex((run) => run.id === this.selectedId));
		if (matchesKey(key, "escape") || matchesKey(key, "ctrl+c")) { this.options.onClose(); return; }
		if (matchesKey(key, "up")) this.selectedId = this.views[Math.max(0, index - 1)]?.id;
		else if (matchesKey(key, "down")) this.selectedId = this.views[Math.min(this.views.length - 1, index + 1)]?.id;
		else if (matchesKey(key, "home")) this.selectedId = this.views[0]?.id;
		else if (matchesKey(key, "end")) this.selectedId = this.views.at(-1)?.id;
		else {
			const view = this.views[index]; if (!view) return;
			if (matchesKey(key, "enter") || matchesKey(key, "right")) this.options.onOpen(view.id);
			else {
				const action = key === "p" ? view.capabilities.resume ? "resume" : view.capabilities.pause ? "pause" : undefined
					: key === "x" && view.capabilities.stopWorkflow ? "stopWorkflow"
					: (key === "s" || key === "S") && view.capabilities.saveWorkflow ? "saveWorkflow" : undefined;
				if (action) void Promise.resolve().then(() => this.options.actions?.[action]?.(view.id)).catch(() => {})
					.finally(() => this.refresh());
			}
		}
		this.options.requestRender?.();
	}
	invalidate(): void {}
	dispose(): void { this.disposed = true; this.unsubscribe?.(); this.unsubscribe = undefined; }
}

function buildPlainRow(text: string, width: number): string { return truncateToWidth(text, Math.max(1, width)); }
