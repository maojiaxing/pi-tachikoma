/** Presentation of in-process agents inside the Pi terminal UI: the panel below the editor, and the views opened from it. */
import { SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";
import type { AgentPresenter, AgentView, SuiteActions, SuiteSnapshot, ViewTarget } from "../../contracts.ts";
import { suiteStateFor } from "../../domain/registry.ts";
import { panelRows, renderAgentPanel } from "./ui/agent-panel.ts";
import { BackgroundList, type BackgroundListResult } from "./ui/background-list.ts";
import { stateLabel } from "./ui/glyphs.ts";
import { TranscriptViewer } from "./ui/transcript-viewer.ts";
import { TaskList } from "./ui/task-list.ts";

const PANEL_WIDGET_KEY = "pi-cockpit:agent-panel";
const CLOCK_INTERVAL_MS = 1000;
const VIEW_REFRESH_INTERVAL_MS = 300;
const FINISHED_STATES = ["completed", "failed", "stopped"];

/** The live session of an agent, when its handle is this backend's. */
function liveMessages(context: ExtensionContext, agentId: string): readonly unknown[] | undefined {
	const handle: unknown = suiteStateFor(context.sessionManager.getSessionId()).handles.get(agentId);
	if (handle === null || typeof handle !== "object" || !("session" in handle)) return undefined;
	const session = handle.session;
	return session !== null && typeof session === "object" && "messages" in session && Array.isArray(session.messages) ? session.messages : undefined;
}

function savedMessages(sessionFile: string | undefined): unknown[] {
	if (!sessionFile) return [];
	try { return SessionManager.open(sessionFile).buildSessionContext().messages; }
	catch { return []; }
}

export function createInProcessPresenter(actions: () => SuiteActions): AgentPresenter {
	let snapshot: SuiteSnapshot = { agents: [] };
	let context: ExtensionContext | undefined;
	let installed = false;
	let focused = false;
	let selectedId: string | undefined;
	let frame = 0;
	let viewOpen = false;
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

	const handleKey = (data: string): { consume?: boolean } | undefined => {
		const current = rows();
		if (viewOpen || !current.length || !context) return undefined;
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
			if (rows().length) requestRender?.();
			else uninstall();
		}, CLOCK_INTERVAL_MS);
		clock.unref();
	};

	const openTranscript = async (current: ExtensionContext, agentId: string): Promise<void> => {
		let saved: unknown[] | undefined;
		viewOpen = true;
		try {
			await current.ui.custom<void>((tui, theme, _keybindings, done) => {
				const viewer = new TranscriptViewer({
					theme,
					agent: () => snapshot.agents.find((agent) => agent.id === agentId),
					messages: () => {
						const live = liveMessages(current, agentId);
						if (live) { saved = undefined; return live; }
						return saved ??= savedMessages(snapshot.agents.find((agent) => agent.id === agentId)?.sessionFile);
					},
					terminalRows: () => tui.terminal.rows,
					onMessage: (text) => { void actions().message(agentId, text).catch((error: unknown) => current.ui.notify(error instanceof Error ? error.message : String(error), "error")); },
					onInterrupt: () => { void actions().interrupt(agentId); },
					onClose: () => done(),
				});
				const refresh = setInterval(() => tui.requestRender(), VIEW_REFRESH_INTERVAL_MS);
				refresh.unref();
				return Object.assign(viewer, { dispose: () => clearInterval(refresh) });
			});
		} finally { viewOpen = false; }
	};

	const openTaskList = async (current: ExtensionContext): Promise<void> => {
		viewOpen = true;
		try {
			await current.ui.custom<void>((tui, theme, _keys, done) => {
				const view = new TaskList({ theme, snapshot: () => snapshot, onClose: done });
				const refresh = setInterval(() => tui.requestRender(), VIEW_REFRESH_INTERVAL_MS);
				refresh.unref();
				return Object.assign(view, { dispose: () => clearInterval(refresh) });
			});
		} finally { viewOpen = false; }
	};
	const openBackgroundList = async (current: ExtensionContext): Promise<void> => {
		viewOpen = true;
		let result: BackgroundListResult;
		try {
			result = await current.ui.custom<BackgroundListResult>((tui, theme, _keybindings, done) => {
				const list = new BackgroundList({
					theme, snapshot: () => snapshot,
					onStop: (agentId) => { void actions().stop(agentId); },
					onDismiss: (agentId) => actions().dismiss(agentId),
					onClose: done,
				});
				const refresh = setInterval(() => { list.tick(); tui.requestRender(); }, CLOCK_INTERVAL_MS);
				refresh.unref();
				return Object.assign(list, { dispose: () => clearInterval(refresh) });
			});
		} finally { viewOpen = false; }
		if (result) await actions().open({ agent: result.open });
	};

	return {
		backend: "in-process",
		update(next: SuiteSnapshot, current: ExtensionContext): void {
			snapshot = next;
			context = current;
			if (!current.hasUI) return;
			if (current.mode !== "tui") {
				// Other UI hosts take plain lines; component factories are ignored there.
				const lines = rows().map((agent) => `${stateLabel(agent.state)} ${agent.name} · ${agent.activity ?? agent.description}`);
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
			if (next.agents.find((agent) => agent.id === target.agent)?.backend !== "in-process") return false;
			await openTranscript(current, target.agent);
			return true;
		},
		dispose(): void {
			uninstall();
			context = undefined;
		},
	};
}
