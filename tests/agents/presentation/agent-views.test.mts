/** The in-process views are pure functions of the snapshot; they are checked against fixed input and width. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { AgentView, SuiteSnapshot } from "../../../src/agents/contracts.ts";
import { createTestHarness } from "../../support/harness.mts";

const NOW = 1_000_000;
/** A theme that leaves text unstyled, so assertions read like the screen. */
const plainTheme = { fg: (_color: string, text: string) => text } as unknown as Theme;

function agent(overrides: Partial<AgentView>): AgentView {
	return {
		id: "a1", name: "reviewer", backend: "in-process", kind: "subagent", definitionName: "code-reviewer", description: "review auth", model: "local/fixture",
		depth: 1, descendantCount: 0, state: "running", toolCount: 0, tokenCount: 0, startedAt: NOW - 42_000, ...overrides,
	};
}

async function loadViews(testContext: TestContext) {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const ui = join(harness.directory, "src", "agents", "presentation", "agent");
	const panel: typeof import("../../../src/agents/presentation/agent/agent-panel.ts") = await import(pathToFileURL(join(ui, "agent-panel.ts")).href);
	const list: typeof import("../../../src/agents/presentation/agent/background-list.ts") = await import(pathToFileURL(join(ui, "background-list.ts")).href);
	const viewer: typeof import("../../../src/agents/presentation/agent/transcript-viewer.ts") = await import(pathToFileURL(join(ui, "transcript-viewer.ts")).href);
	const glyphs: typeof import("../../../src/agents/presentation/agent/glyphs.ts") = await import(pathToFileURL(join(ui, "glyphs.ts")).href);
	const tasks: typeof import("../../../src/agents/presentation/agent/task-list.ts") = await import(pathToFileURL(join(ui, "task-list.ts")).href);
	const tui: typeof import("@earendil-works/pi-tui") = await import(harness.moduleUrl("@earendil-works/pi-tui"));
	return { panel, list, viewer, glyphs, tasks, visibleWidth: tui.visibleWidth };
}

test("the panel shows in-process agents as a tree, with activity, counts and elapsed time", async (testContext) => {
	const { panel } = await loadViews(testContext);
	const snapshot: SuiteSnapshot = { agents: [
		agent({ activity: "read src/auth/token.ts", toolCount: 12, tokenCount: 18_400 }),
		agent({ id: "a2", name: "verify-1", definitionName: "Explore", parentId: "a1", depth: 2, activity: "grep verify", toolCount: 3, startedAt: NOW - 9000 }),
		agent({ id: "a3", name: "worker", backend: "herdr", definitionName: "general-purpose" }),
	] };
	const lines = panel.renderAgentPanel({ snapshot, now: NOW, frame: 0, focused: false }, plainTheme, 100);
	assert.deepEqual(lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, "")), [
		"  ● main",
		"  ● reviewer       code-reviewer · read src/auth/token.ts · 12 tool calls · 18.4k tokens · 42s",
		"  ● └ verify-1     Explore · grep verify · 3 tool calls · 9s",
		"  ↓ select",
	]);
	assert.ok(lines[1].includes("\x1b[38;2;255;255;255m●\x1b[39m"));
	const offFrame = panel.renderAgentPanel({ snapshot, now: NOW, frame: 1, focused: false }, plainTheme, 100);
	assert.equal(offFrame[1].replace(/\x1b\[[0-9;]*m/g, ""), "    reviewer       code-reviewer · read src/auth/token.ts · 12 tool calls · 18.4k tokens · 42s");
});

test("the panel is empty without in-process agents, drops completed ones at once and keeps failed ones for a while", async (testContext) => {
	const { panel } = await loadViews(testContext);
	assert.deepEqual(panel.renderAgentPanel({ snapshot: { agents: [agent({ backend: "herdr" })] }, now: NOW, frame: 0, focused: false }, plainTheme, 80), []);
	const finished: SuiteSnapshot = { agents: [
		agent({ id: "done", name: "finished", state: "completed", endedAt: NOW - 1000 }),
		agent({ id: "bad", name: "broken", state: "failed", error: "model has no credentials\ndetails", endedAt: NOW - 1000 }),
		agent({ id: "old", name: "stale", state: "stopped", endedAt: NOW - panel.PANEL_LINGER_MS - 1 }),
	] };
	assert.deepEqual(panel.panelRows(finished, NOW).map((row) => row.name), ["broken"]);
	const lines = panel.renderAgentPanel({ snapshot: finished, now: NOW, frame: 0, focused: true, selectedId: "bad" }, plainTheme, 100);
	assert.equal(lines[1].replace(/\x1b\[[0-9;]*m/g, ""), "❯ ✗ broken         code-reviewer · failed: model has no credentials · 41s");
	assert.ok(lines[1].includes("\x1b[38;2;255;107;128m✗\x1b[39m"));
	assert.equal(lines.at(-1), "  ↑↓ select · ⏎ open · x stop · esc back");
});

test("the panel cuts long lists and never exceeds the terminal width", async (testContext) => {
	const { panel, visibleWidth } = await loadViews(testContext);
	const many: SuiteSnapshot = { agents: Array.from({ length: 11 }, (_unused, index) => agent({ id: `a${index}`, name: `agent-${index}`, activity: "一段很长的中文活动描述".repeat(6) })) };
	const lines = panel.renderAgentPanel({ snapshot: many, now: NOW, frame: 3, focused: false }, plainTheme, 40);
	assert.equal(lines.length, 1 + panel.PANEL_ROW_LIMIT + 2);
	assert.equal(lines.at(-2), "  … 3 more · /list-agents shows all");
	for (const line of lines) assert.ok(visibleWidth(line) <= 40, `line fits 40 columns: ${line}`);
});

test("the background list groups running and finished entries of both backends", async (testContext) => {
	const { list } = await loadViews(testContext);
	const snapshot: SuiteSnapshot = { agents: [
		agent({ id: "done", name: "explore-1", definitionName: "Explore", state: "completed", startedAt: Date.now() - 18_000, endedAt: Date.now(), tokenCount: 9000 }),
		agent({ id: "run", name: "reviewer", activity: "read a.ts", startedAt: Date.now() - 5000 }),
		agent({ id: "pane", name: "worker-3", backend: "herdr", definitionName: "general-purpose", startedAt: Date.now() - 5000 }),
	] };
	const lines = list.renderBackgroundList(snapshot, "run", 0, plainTheme, 100);
	assert.equal(lines[0], "Background tasks");
	assert.equal(lines[1], "  Running");
	assert.match(lines[2].replace(/\x1b\[[0-9;]*m/g, ""), /^❯ ● reviewer         subagent · code-reviewer · read a\.ts · \ds$/);
	assert.ok(lines[2].includes("\x1b[38;2;255;255;255m●\x1b[39m"));
	assert.match(lines[3].replace(/\x1b\[[0-9;]*m/g, ""), /^  ● worker-3         subagent · general-purpose \(legacy\) · \ds$/);
	const offLines = list.renderBackgroundList(snapshot, "run", 1, plainTheme, 100);
	assert.match(offLines[2].replace(/\x1b\[[0-9;]*m/g, ""), /^❯   reviewer         subagent · code-reviewer · read a\.ts · \ds$/);
	assert.equal(lines[4], "  Finished");
	assert.match(lines[5].replace(/\x1b\[[0-9;]*m/g, ""), /^  ✔ explore-1        subagent · Explore · completed · 9\.0k tokens · 1\ds$/);
	assert.ok(lines[5].includes("\x1b[38;2;22;163;74m✔\x1b[39m"));
	assert.equal(lines.at(-1), "↑↓ select · ⏎ open · x stop or dismiss · esc close");
	assert.deepEqual(list.renderBackgroundList({ agents: [] }, undefined, 0, plainTheme, 60).slice(0, 2), ["Background tasks", "  No background tasks in this session"]);
});

test("the transcript matches main-agent message formatting: user prompt, thinking, assistant text, paired tool calls and errors", async (testContext) => {
	const { viewer } = await loadViews(testContext);
	const strip = (value: string) => value.replace(/\x1b\[[0-9;]*m/g, "");
	const messages = [
		{ role: "user", content: "审查 src/auth 下的鉴权逻辑" },
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "先检查 token 校验入口" },
				{ type: "text", text: "先看 token 的校验入口。" },
				{ type: "toolCall", id: "c1", name: "read", arguments: { path: "src/auth/token.ts" } },
				{ type: "toolCall", id: "c2", name: "bash", arguments: { command: "npm test", displaySummary: "运行测试" } },
				{ type: "toolCall", id: "c3", name: "grep", arguments: { pattern: "verify", path: "src" } },
			],
		},
		{ role: "toolResult", toolCallId: "c1", toolName: "read", isError: true, content: [{ type: "text", text: "ENOENT" }] },
		{ role: "toolResult", toolCallId: "c2", toolName: "bash", isError: false, content: [{ type: "text", text: "pass 1\npass 2\npass 3\npass 4" }] },
		{ role: "assistant", content: [], stopReason: "error", errorMessage: "provider unavailable" },
	];
	const collapsed = viewer.transcriptLines(messages, plainTheme, 80, { active: true, frame: 0 });
	assert.deepEqual(collapsed.map(strip), [
		" ❯ 审查 src/auth 下的鉴权逻辑",
		"",
		" ∴ Thought… (ctrl+o to expand)",
		"",
		" ● 先看 token 的校验入口。",
		"",
		" ● Read src/auth/token.ts",
		"   └ ENOENT",
		"",
		" ● Bash 运行测试 (npm test)",
		"   └ pass 1",
		"     pass 2",
		"     pass 3",
		"     … +1 lines (ctrl+o to expand)",
		"",
		' ● Grep "verify" in src',
		"   └ Running…",
		"",
		" ● provider unavailable",
	]);
	assert.ok(collapsed[6].includes("\x1b[38;2;255;107;128m"), "failed tool dot uses #FF6B80");
	assert.ok(collapsed[9].includes("\x1b[38;2;22;163;74m"), "succeeded tool dot uses #16A34A");
	assert.ok(collapsed[15].includes("\x1b[38;2;255;255;255m"), "running tool dot uses #FFFFFF");
	const offBlink = viewer.transcriptLines(messages, plainTheme, 80, { active: true, frame: 1 });
	assert.equal(strip(offBlink[15]), '   Grep "verify" in src', "running tool dot blinks off on odd frame");

	const expanded = viewer.transcriptLines(messages, plainTheme, 80, { expanded: true, active: false });
	assert.ok(expanded.map(strip).includes(" ∴ 先检查 token 校验入口"), "expanded mode reveals thinking text");
	assert.ok(expanded.map(strip).includes("     pass 4"), "expanded mode reveals full bash output");
	assert.ok(expanded.map(strip).includes(' ◌ Grep "verify" in src'), "inactive unsettled tool uses hollow idle glyph ◌");

	const wrapped = viewer.transcriptLines([{ role: "assistant", content: [{ type: "text", text: "一二三四五六七八九十" }] }], plainTheme, 13);
	assert.deepEqual(wrapped.map(strip), [" ● 一二三四五", "   六七八九十"]);

	const agentCall = viewer.transcriptLines([
		{ role: "assistant", content: [{ type: "toolCall", id: "a1", name: "Agent", arguments: { subagent_type: "Explore", description: "定位理论应收明细", name: "locate-policy-receivable" } }] },
	], plainTheme, 100, { active: false });
	assert.equal(strip(agentCall[0]), " ◌ Agent 定位理论应收明细 Explore@locate-policy-receivable");
});

test("three idle teammates fold together and disappear after thirty idle seconds", async (t) => {
	const { panel } = await loadViews(t);
	const snapshot = { agents: [1, 2, 3].map((index) => agent({ id: String(index), name: 'peer-' + index, kind: 'teammate', state: 'idle', idleSince: NOW })) };
	assert.ok(panel.renderAgentPanel({ snapshot, now: NOW, frame: 0, focused: false }, plainTheme, 80).some((line) => line.includes('3 idle teammates')));
	assert.equal(panel.renderAgentPanel({ snapshot, now: NOW + 30000, frame: 0, focused: false }, plainTheme, 80).length, 0);
	assert.equal(panel.panelRows(snapshot, NOW + 30000, true).length, 3);
});

test("the task viewer shows owners, dependencies and details at narrow widths", async (t) => {
	const { tasks, visibleWidth } = await loadViews(t);
	const snapshot = { agents: [], tasks: [{ id: '1', subject: '验证依赖', description: 'First line\nSecond line', status: 'pending' as const, owner: 'reviewer', blockedBy: ['2'] }] };
	assert.match(tasks.taskLines(snapshot, 100, '1')[0], /reviewer.*blocked by #2/);
	let closed = false;
	const view = new tasks.TaskList({ theme: plainTheme, snapshot: () => snapshot, onClose: () => { closed = true; } });
	view.handleInput('\r');
	assert.ok(view.render(80).includes('First line'));
	for (const width of [1, 12, 50, 80]) assert.ok(view.render(width).every((line) => visibleWidth(line) <= width));
	view.handleInput('\u001b');
	view.handleInput('\u001b');
	assert.equal(closed, true);
});

test("in-process presenter smoothly switches away from an already-open modal on remote open", async (testContext) => {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const presenterPath = join(harness.directory, "src", "agents", "presentation", "presenter.ts");
	const { createAgentPresenter }: typeof import("../../../src/agents/presentation/presenter.ts") = await import(pathToFileURL(presenterPath).href);

	const openedModals: Array<{ index: number; done: () => void; closed: boolean }> = [];
	const context = {
		hasUI: true,
		mode: "tui",
		sessionManager: { getSessionId: () => "sess-modal-switch" },
		ui: {
			setWidget() {},
			onTerminalInput: () => () => {},
			getEditorText: () => "",
			notify() {},
			custom(factory: (tui: unknown, theme: unknown, keys: unknown, done: () => void) => { dispose?(): void }) {
				return new Promise<void>((resolve) => {
					const entry = { index: openedModals.length, done: () => {}, closed: false };
					let component: { dispose?(): void } | undefined;
					entry.done = () => {
						if (entry.closed) return;
						entry.closed = true;
						component?.dispose?.();
						resolve();
					};
					openedModals.push(entry);
					component = factory({ terminal: { rows: 30 }, requestRender() {} }, plainTheme, {}, entry.done);
				});
			},
		},
	} as unknown as import("@earendil-works/pi-coding-agent").ExtensionContext;

	const actions = { stop: async () => {}, interrupt: async () => {}, message: async () => {}, dismiss() {}, open: async () => true };
	const presenter = createAgentPresenter(() => actions);
	const snapshot: SuiteSnapshot = { agents: [agent({ id: "a1", name: "first" }), agent({ id: "a2", name: "second" })] };

	const firstOpen = presenter.open({ agent: "a1" }, snapshot, actions, context);
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(openedModals.length, 1);
	assert.equal(openedModals[0].closed, false);

	const secondOpen = presenter.open({ agent: "a2" }, snapshot, actions, context);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(openedModals[0].closed, true, "the prior modal closes cleanly before the next opens");
	assert.equal(openedModals.length, 2);
	assert.equal(openedModals[1].closed, false);

	openedModals[1].done();
	await Promise.all([firstOpen, secondOpen]);
	presenter.dispose();
});

test("transcript viewer opens as a full-screen overlay, fills terminalRows without clipping hints, and scrolls on wheel", async (testContext) => {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const presenterPath = join(harness.directory, "src", "agents", "presentation", "presenter.ts");
	const viewerPath = join(harness.directory, "src", "agents", "presentation", "agent", "transcript-viewer.ts");
	const { createAgentPresenter }: typeof import("../../../src/agents/presentation/presenter.ts") = await import(pathToFileURL(presenterPath).href);
	const { TranscriptViewer }: typeof import("../../../src/agents/presentation/agent/transcript-viewer.ts") = await import(pathToFileURL(viewerPath).href);

	const customOptions: unknown[] = [];
	const context = {
		hasUI: true,
		mode: "tui",
		sessionManager: { getSessionId: () => "sess-overlay-check" },
		ui: {
			setWidget() {},
			onTerminalInput: () => () => {},
			getEditorText: () => "",
			notify() {},
			custom(factory: (tui: unknown, theme: unknown, keys: unknown, done: () => void) => { dispose?(): void }, options?: unknown) {
				customOptions.push(options);
				return new Promise<void>((resolve) => {
					const component = factory({ terminal: { rows: 30 }, requestRender() {} }, plainTheme, {}, () => {
						component?.dispose?.();
						resolve();
					});
					setImmediate(() => { component?.dispose?.(); resolve(); });
				});
			},
		},
	} as unknown as import("@earendil-works/pi-coding-agent").ExtensionContext;

	const actions = { stop: async () => {}, interrupt: async () => {}, message: async () => {}, dismiss() {}, open: async () => true };
	const presenter = createAgentPresenter(() => actions);
	const snapshot: SuiteSnapshot = { agents: [agent({ id: "a1", name: "worker" })] };
	assert.equal(await presenter.open({ agent: "a1" }, snapshot, actions, context), true);
	assert.deepEqual(customOptions, [{ overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } }]);
	presenter.dispose();

	const messages = Array.from({ length: 40 }, (_, i) => ({ role: "assistant", content: [{ type: "text", text: `line-${i}` }] }));
	let rows = 30;
	const viewer = new TranscriptViewer({
		theme: plainTheme,
		agent: () => agent({
			worktree: { path: "/repo/.pi/worktrees/a", branch: "cockpit/a", repository: "/repo", baseRef: "deadbeef", recordState: "active" },
		}),
		messages: () => messages,
		terminalRows: () => rows,
		onMessage() {},
		onInterrupt() {},
		onClose() {},
	});
	testContext.after(() => viewer.dispose());

	for (const height of [30, 10]) {
		rows = height;
		const lines = viewer.render(100);
		assert.equal(lines.length, height, `renders exact viewport height ${height}`);
		assert.equal(lines.at(-2), "─".repeat(100), `renders input bottom border at height ${height}`);
		assert.match(lines.at(-1)!, /esc back/, `keeps bottom key hints visible at height ${height}`);
	}

	rows = 20;
	viewer.render(100);
	const wheelUp = viewer.handleMouse({
		type: "wheel", button: "none", x: 0, y: 5, screenX: 0, screenY: 5, width: 100, height: 20, shift: false, alt: false, ctrl: false, wheelDelta: -3,
	});
	assert.deepEqual(wheelUp, { handled: true, render: true });
	assert.match(viewer.render(100).at(-1)!, /scrolled up 3 lines/);
});

test("in-process presenter auto-closes transcript viewer when a running subagent completes, but keeps already-completed views open", async (testContext) => {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const presenterPath = join(harness.directory, "src", "agents", "presentation", "presenter.ts");
	const { createAgentPresenter }: typeof import("../../../src/agents/presentation/presenter.ts") = await import(pathToFileURL(presenterPath).href);

	const modals: Array<{ done: () => void; closed: boolean }> = [];
	const context = {
		hasUI: true,
		mode: "tui",
		sessionManager: { getSessionId: () => "sess-auto-close" },
		ui: {
			setWidget() {},
			onTerminalInput: () => () => {},
			getEditorText: () => "",
			notify() {},
			custom(factory: (tui: unknown, theme: unknown, keys: unknown, done: () => void) => { dispose?(): void }) {
				return new Promise<void>((resolve) => {
					const entry = { done: () => {}, closed: false };
					let component: { dispose?(): void } | undefined;
					entry.done = () => {
						if (entry.closed) return;
						entry.closed = true;
						component?.dispose?.();
						resolve();
					};
					modals.push(entry);
					component = factory({ terminal: { rows: 30 }, requestRender() {} }, plainTheme, {}, entry.done);
				});
			},
		},
	} as unknown as import("@earendil-works/pi-coding-agent").ExtensionContext;

	const actions = { stop: async () => {}, interrupt: async () => {}, message: async () => {}, dismiss() {}, open: async () => true };
	const presenter = createAgentPresenter(() => actions, undefined, { hidePanel: () => true });

	const runningSnapshot: SuiteSnapshot = { agents: [agent({ id: "a1", name: "worker", state: "running" })] };
	const runningOpen = presenter.open({ agent: "a1" }, runningSnapshot, actions, context);
	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(modals.length, 1);
	assert.equal(modals[0].closed, false);

	// Transitioning from running -> completed closes the viewer back to the main agent even when hidePanel is active.
	presenter.update({ agents: [agent({ id: "a1", name: "worker", state: "completed" })] }, context);
	await runningOpen;
	assert.equal(modals[0].closed, true);

	// Opening an already-completed subagent stays open for inspection until the user closes it.
	const completedSnapshot: SuiteSnapshot = { agents: [agent({ id: "a1", name: "worker", state: "completed" })] };
	const historyOpen = presenter.open({ agent: "a1" }, completedSnapshot, actions, context);
	await new Promise((resolve) => setTimeout(resolve, 10));
	presenter.update(completedSnapshot, context);
	assert.equal(modals.length, 2);
	assert.equal(modals[1].closed, false);
	modals[1].done();
	await historyOpen;
	presenter.dispose();
});

test("in-process presenter hides the below-editor bottom panel when hidePanel is active while keeping modal open working", async (testContext) => {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const presenterPath = join(harness.directory, "src", "agents", "presentation", "presenter.ts");
	const { createAgentPresenter }: typeof import("../../../src/agents/presentation/presenter.ts") = await import(pathToFileURL(presenterPath).href);

	const widgetCalls: Array<{ key: string; installed: boolean }> = [];
	let inputHandlers = 0;
	let opened = 0;
	let hidden = true;
	const context = {
		hasUI: true,
		mode: "tui",
		sessionManager: { getSessionId: () => "sess-herdr-hide" },
		ui: {
			setWidget(key: string, content: unknown) { widgetCalls.push({ key, installed: content !== undefined }); },
			onTerminalInput: () => { inputHandlers++; return () => { inputHandlers--; }; },
			getEditorText: () => "",
			notify() {},
			custom(factory: (tui: unknown, theme: unknown, keys: unknown, done: () => void) => { dispose?(): void }) {
				return new Promise<void>((resolve) => {
					opened++;
					const component = factory({ terminal: { rows: 30 }, requestRender() {} }, plainTheme, {}, () => {
						component?.dispose?.();
						resolve();
					});
					setImmediate(() => { component?.dispose?.(); resolve(); });
				});
			},
		},
	} as unknown as import("@earendil-works/pi-coding-agent").ExtensionContext;

	const actions = { stop: async () => {}, interrupt: async () => {}, message: async () => {}, dismiss() {}, open: async () => true };
	const presenter = createAgentPresenter(() => actions, undefined, { hidePanel: () => hidden });
	const snapshot: SuiteSnapshot = { agents: [agent({ id: "a1", name: "worker" })] };

	// While Herdr bridge owns the panel, no below-editor widget or input handler is installed.
	presenter.update(snapshot, context);
	assert.deepEqual(widgetCalls, []);
	assert.equal(inputHandlers, 0);

	// Remote/explicit modal open still works when the bottom view is hidden.
	assert.equal(await presenter.open({ agent: "a1" }, snapshot, actions, context), true);
	assert.equal(opened, 1);

	// When hidePanel turns off, the native panel installs; turning it back on uninstalls it cleanly.
	hidden = false;
	presenter.update(snapshot, context);
	assert.deepEqual(widgetCalls, [{ key: "pi-cockpit:agent-panel", installed: true }]);
	assert.equal(inputHandlers, 1);

	hidden = true;
	presenter.update(snapshot, context);
	assert.deepEqual(widgetCalls, [
		{ key: "pi-cockpit:agent-panel", installed: true },
		{ key: "pi-cockpit:agent-panel", installed: false },
	]);
	assert.equal(inputHandlers, 0);
	presenter.dispose();
});
