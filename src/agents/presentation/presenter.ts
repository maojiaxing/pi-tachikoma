/** Presentation of in-process agents inside the Pi terminal UI: the panel below the editor, and the views opened from it. */
import { SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import type { AgentPresenter, AgentView, SuiteActions, SuiteSnapshot, ViewTarget } from "../contracts.ts";
import { suiteStateFor } from "../core/registry.ts";
import { panelRows, renderAgentPanel } from "./agent/agent-panel.ts";
import { BackgroundList, type BackgroundListResult } from "./agent/background-list.ts";
import { TranscriptViewer } from "./agent/transcript-viewer.ts";
import { TaskList } from "./agent/task-list.ts";
import type { WorkflowSuite } from "../workflow-suite.ts";
import { buildWorkflowView } from "./workflow/view-model.ts";
import { initialWorkflowDialogState } from "./workflow/dialog-state.ts";
import { showWorkflowDialog } from "./workflow/navigation.ts";

const PANEL_WIDGET_KEY = "pi-tachikoma:agent-panel";
const CLOCK_INTERVAL_MS = 500;
const VIEW_REFRESH_INTERVAL_MS = 300;
const FINISHED_STATES = ["completed", "failed", "stopped"];

/** The live session of an agent, when its handle is this backend's. */
function liveSession(context: ExtensionContext, agentId: string): Record<string, unknown> | undefined {
	const handle: unknown = suiteStateFor(context.sessionManager.getSessionId()).handles.get(agentId);
	if (handle === null || typeof handle !== "object" || !("session" in handle)) return undefined;
	const session = handle.session;
	return session !== null && typeof session === "object" ? session as Record<string, unknown> : undefined;
}

function liveMessages(context: ExtensionContext, agentId: string): readonly unknown[] | undefined {
	const session = liveSession(context, agentId);
	if (!session || !Array.isArray(session.messages)) return undefined;
	const state = session.state !== null && typeof session.state === "object" ? session.state as Record<string, unknown> : undefined;
	const streaming = state?.streamingMessage;
	if (streaming && session.messages.at(-1) !== streaming) return [...session.messages, streaming];
	return session.messages;
}

function livePendingToolCalls(context: ExtensionContext, agentId: string): ReadonlySet<string> | undefined {
	const session = liveSession(context, agentId);
	const state = session?.state !== null && typeof session?.state === "object" ? session.state as Record<string, unknown> : undefined;
	return state?.pendingToolCalls instanceof Set ? state.pendingToolCalls as ReadonlySet<string> : undefined;
}

function savedMessages(sessionFile: string | undefined): unknown[] {
	if (!sessionFile) return [];
	try { return SessionManager.open(sessionFile).buildSessionContext().messages; }
	catch { return []; }
}

interface ActiveModal {
	close(): void;
	done: Promise<void>;
}

export interface AgentPresenterOptions {
	/** When true, hide the native below-editor agent panel widget (e.g. while Herdr bridge is active). */
	hidePanel?: () => boolean;
}

export function createAgentPresenter(
	actions: () => SuiteActions,
	workflows?: () => WorkflowSuite | undefined,
	options?: AgentPresenterOptions,
): AgentPresenter {
	let snapshot: SuiteSnapshot = { agents: [] };
	let context: ExtensionContext | undefined;
	let installed = false;
	let focused = false;
	let selectedId: string | undefined;
	let backgroundSelectedId: string | undefined;
	let frame = 0;
	let viewOpen = false;
	let activeModal: ActiveModal | undefined;
	let onSnapshotUpdate: (() => void) | undefined;
	let requestRender: (() => void) | undefined;
	let removeInputHandler: (() => void) | undefined;
	let clock: ReturnType<typeof setInterval> | undefined;

	const rows = (): AgentView[] => panelRows(snapshot, Date.now(), focused);

	const uninstall = (): void => {
		if (clock) clearInterval(clock);
		clock = undefined;
		removeInputHandler?.();
		removeInputHandler = undefined;
		requestRender = undefined;
		focused = false;
		// The session may already be gone; then there is no widget left to clear.
		try { if (installed && context?.hasUI) context.ui.setWidget(PANEL_WIDGET_KEY, undefined); }
		catch { context = undefined; }
		installed = false;
	};

	const closeActiveModal = async (): Promise<void> => {
		const modal = activeModal;
		if (!modal) return;
		try { modal.close(); } catch { /* ignore */ }
		await modal.done.catch(() => undefined);
	};

	const trackModal = async (runner: (registerClose: (close: () => void) => void) => Promise<void>): Promise<void> => {
		await closeActiveModal();
		let closeFn: () => void = () => {};
		let resolveDone!: () => void;
		const done = new Promise<void>((resolve) => { resolveDone = resolve; });
		const entry: ActiveModal = { close: () => closeFn(), done };
		activeModal = entry;
		viewOpen = true;
		try {
			await runner((close) => { closeFn = close; });
		} finally {
			if (activeModal === entry) {
				activeModal = undefined;
				viewOpen = false;
			}
			resolveDone();
		}
	};

	const handleKey = (data: string): { consume?: boolean } | undefined => {
		const current = rows();
		if (viewOpen || options?.hidePanel?.() || !current.length || !context) return undefined;
		if (!focused) {
			// Down from an empty prompt moves into the list, as in Claude Code.
			if (!matchesKey(data, "down") || context.ui.getEditorText() !== "") return undefined;
			focused = true;
			selectedId = current[0].id;
		} else {
			const index = current.findIndex((agent) => agent.id === selectedId);
			const selected = current[index];
			if (matchesKey(data, "up")) {
				if (index <= 0) focused = false;
				else selectedId = current[index - 1].id;
			} else if (matchesKey(data, "down")) selectedId = current[Math.min(current.length - 1, index + 1)].id;
			else if (matchesKey(data, "escape")) focused = false;
			else if (matchesKey(data, "enter") && selected) {
				focused = false;
				void actions().open({ agent: selected.id });
			} else if (data === "x" && selected) {
				if (FINISHED_STATES.includes(selected.state)) actions().dismiss(selected.id);
				else void actions().stop(selected.id);
			} else {
				// Anything else is meant for the prompt.
				focused = false;
				requestRender?.();
				return undefined;
			}
		}
		requestRender?.();
		return { consume: true };
	};

	const install = (current: ExtensionContext): void => {
		installed = true;
		current.ui.setWidget(PANEL_WIDGET_KEY, (tui, theme) => {
			requestRender = () => tui.requestRender();
			return {
				render: (width: number) => renderAgentPanel({ snapshot, now: Date.now(), frame, focused, selectedId, showIdle: focused }, theme, width),
				invalidate() {},
			};
		}, { placement: "belowEditor" });
		removeInputHandler = current.ui.onTerminalInput(handleKey);
		// Elapsed times and lingering rows change without any event from an agent.
		clock = setInterval(() => {
			frame++;
			if (options?.hidePanel?.() || !rows().length) uninstall();
			else requestRender?.();
		}, CLOCK_INTERVAL_MS);
		clock.unref();
	};

	const openTranscript = async (current: ExtensionContext, agentId: string): Promise<void> => {
		let cachedMessages: readonly unknown[] = [];
		let loadedSessionFile: string | undefined;
		const refreshMessages = (): void => {
			const live = liveMessages(current, agentId);
			if (live) { loadedSessionFile = undefined; cachedMessages = live; return; }
			const sessionFile = snapshot.agents.find((agent) => agent.id === agentId)?.sessionFile;
			if (sessionFile !== loadedSessionFile) { loadedSessionFile = sessionFile; cachedMessages = savedMessages(sessionFile); }
		};
		let wasCompleted = snapshot.agents.find((agent) => agent.id === agentId)?.state === "completed";
		await trackModal(async (registerClose) => {
			await current.ui.custom<void>((tui, theme, _keybindings, done) => {
				// SessionManager.open() is deliberately outside the component's render path.
				refreshMessages();
				let closed = false;
				const close = (): void => {
					if (closed) return;
					closed = true;
					if (onSnapshotUpdate === checkCompleted) onSnapshotUpdate = undefined;
					done();
				};
				const checkCompleted = (): void => {
					const state = snapshot.agents.find((agent) => agent.id === agentId)?.state;
					if (state === "completed") {
						if (!wasCompleted) close();
					} else if (state !== undefined) {
						wasCompleted = false;
					}
				};
				onSnapshotUpdate = checkCompleted;
				registerClose(close);
				const viewer = new TranscriptViewer({
					theme,
					agent: () => snapshot.agents.find((agent) => agent.id === agentId),
					messages: () => cachedMessages,
					pendingToolCalls: () => livePendingToolCalls(current, agentId),
					terminalRows: () => tui.terminal.rows,
					onMessage: (text) => { void actions().message(agentId, text).catch((error: unknown) => current.ui.notify(error instanceof Error ? error.message : String(error), "error")); },
					onInterrupt: () => { void actions().interrupt(agentId); },
					onClose: close,
					onWorkspaceChange: () => tui.requestRender(),
				});
				const refresh = setInterval(() => { checkCompleted(); if (closed) return; refreshMessages(); tui.requestRender(); }, VIEW_REFRESH_INTERVAL_MS);
				const blink = setInterval(() => { viewer.tick(); tui.requestRender(); }, CLOCK_INTERVAL_MS);
				refresh.unref();
				blink.unref();
				return Object.assign(viewer, { dispose: () => { if (onSnapshotUpdate === checkCompleted) onSnapshotUpdate = undefined; clearInterval(refresh); clearInterval(blink); } });
			}, { overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } });
		});
	};

	const openWorkflow = async (current: ExtensionContext, runId: string, agentIndex?: number): Promise<boolean> => {
		const workflowSuite = workflows?.();
		const record = workflowSuite?.list().find((run) => run.id === runId);
		if (!workflowSuite || !record) return false;
		let initialState = undefined;
		if (agentIndex !== undefined) {
			const matchedAgent = record.agents.find((agent) => agent.index === agentIndex);
			const base = initialWorkflowDialogState(matchedAgent?.phase, agentIndex);
			initialState = { ...base, level: "agent" as const, focus: "agents" as const };
		}
		await trackModal(async (registerClose) => {
			await showWorkflowDialog(workflowSuite, runId, current, { initialState, onCloseHandle: registerClose });
		});
		return true;
	};

	const openTaskList = async (current: ExtensionContext): Promise<void> => {
		await trackModal(async (registerClose) => {
			await current.ui.custom<void>((tui, theme, _keys, done) => {
				let closed = false;
				const close = (): void => {
					if (closed) return;
					closed = true;
					done();
				};
				registerClose(close);
				const view = new TaskList({ theme, snapshot: () => snapshot, onClose: close });
				const refresh = setInterval(() => tui.requestRender(), VIEW_REFRESH_INTERVAL_MS);
				refresh.unref();
				return Object.assign(view, { dispose: () => clearInterval(refresh) });
			});
		});
	};

	const openBackgroundList = async (current: ExtensionContext): Promise<void> => {
		await closeActiveModal();
		let cancelledBySwitch = false;
		let closeInner: () => void = () => {};
		let resolveDone!: () => void;
		const done = new Promise<void>((resolve) => { resolveDone = resolve; });
		const entry: ActiveModal = {
			close: () => { cancelledBySwitch = true; closeInner(); },
			done,
		};
		activeModal = entry;
		viewOpen = true;
		try {
			// A modal result reopens the same list after its child closes, preserving stable selection.
			for (;;) {
				const result = await current.ui.custom<BackgroundListResult>((tui, theme, _keybindings, doneCustom) => {
					let closed = false;
					const closeCustom = (value: BackgroundListResult): void => {
						if (closed) return;
						closed = true;
						doneCustom(value);
					};
					closeInner = () => closeCustom(undefined);
					const workflowSuite = workflows?.();
					const list = new BackgroundList({
						theme, snapshot: () => snapshot, selectedId: backgroundSelectedId,
						workflows: () => workflowSuite?.list().map((run) => buildWorkflowView(run, Date.now(), { live: !!workflowSuite.find(run.id) })) ?? [],
						onSelection: (id) => { backgroundSelectedId = id; },
						onStop: (agentId) => { void actions().stop(agentId); },
						onDismiss: (agentId) => actions().dismiss(agentId),
						onStopWorkflow: (id) => { void workflowSuite?.stopWorkflow(id); },
						onClose: (selection) => { backgroundSelectedId = list.getSelection(); closeCustom(selection); },
					});
					const unsubscribe = workflowSuite?.subscribe(() => tui.requestRender());
					const refresh = setInterval(() => { list.tick(); tui.requestRender(); }, CLOCK_INTERVAL_MS);
					refresh.unref();
					return Object.assign(list, { dispose: () => { clearInterval(refresh); unsubscribe?.(); } });
				});
				if (!result || cancelledBySwitch) break;
				// Temporarily yield activeModal ownership to the child dialog, then restore for the loop.
				if (activeModal === entry) activeModal = undefined;
				if ("workflow" in result) {
					const workflowSuite = workflows?.();
					if (workflowSuite) await showWorkflowDialog(workflowSuite, result.workflow, current, { onCloseHandle: (close) => { closeInner = close; } });
				} else await openTranscript(current, result.open);
				if (cancelledBySwitch) break;
				activeModal = entry;
			}
		} finally {
			if (activeModal === entry) {
				activeModal = undefined;
				viewOpen = false;
			}
			resolveDone();
		}
	};

	return {
		update(next: SuiteSnapshot, current: ExtensionContext): void {
			snapshot = next;
			context = current;
			onSnapshotUpdate?.();
			if (!current.hasUI) return;
			if (options?.hidePanel?.()) {
				if (current.mode !== "tui") {
					try { current.ui.setWidget(PANEL_WIDGET_KEY, undefined); } catch { context = undefined; }
				} else {
					uninstall();
				}
				return;
			}
			if (current.mode !== "tui") {
				// Other UI hosts take plain lines; component factories are ignored there.
				const lines = rows().map((agent) => `${agent.state} ${agent.name} · ${agent.activity ?? agent.description}`);
				current.ui.setWidget(PANEL_WIDGET_KEY, lines.length ? lines : undefined, { placement: "belowEditor" });
				return;
			}
			if (!rows().length) uninstall();
			else if (installed) requestRender?.();
			else install(current);
		},
		async open(target: ViewTarget, next: SuiteSnapshot, _actions: SuiteActions, current: ExtensionContext): Promise<boolean> {
			snapshot = next;
			if (current.mode !== "tui") return false;
			if ("list" in target) {
				if (target.list === "tasks") { await openTaskList(current); return true; }
				if (target.list !== "background") return false;
				await openBackgroundList(current);
				return true;
			}
			if ("workflow" in target) {
				return openWorkflow(current, target.workflow, target.agentIndex);
			}
			const agent = next.agents.find((entry) => entry.id === target.agent);
			if (!agent) return false;
			await openTranscript(current, target.agent);
			return true;
		},
		dispose(): void {
			activeModal?.close();
			activeModal = undefined;
			viewOpen = false;
			uninstall();
			context = undefined;
		},
	};
}
