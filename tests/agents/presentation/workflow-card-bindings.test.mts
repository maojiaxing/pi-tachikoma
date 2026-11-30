/** WF-01/08/09: cards persist, subscribe concurrently and remain quiet in regular mode. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { WorkflowSuite } from "../../../src/agents/workflow-suite.ts";
import type { WorkflowRecord } from "../../../src/agents/core/workflow/run-record.ts";
import { createTestHarness } from "../../support/harness.mts";

const harness = createTestHarness(); after(() => harness.dispose());
const base = join(harness.directory, "src/agents");
const { WorkflowCardBindings }: typeof import("../../../src/agents/presentation/workflow/card-bindings.ts") = await import(pathToFileURL(join(base, "presentation/workflow/card-bindings.ts")).href);
const { WORKFLOW_ENTRY_TYPE, renderWorkflowCard, plainWorkflowCardLines, layoutWorkflowCard }: typeof import("../../../src/agents/presentation/workflow/card.ts") = await import(pathToFileURL(join(base, "presentation/workflow/card.ts")).href);
const { buildWorkflowView }: typeof import("../../../src/agents/presentation/workflow/view-model.ts") = await import(pathToFileURL(join(base, "presentation/workflow/view-model.ts")).href);
const { registerConversationCards }: typeof import("../../../src/agents/backends/in-process/conversation-cards.ts") = await import(pathToFileURL(join(base, "backends/in-process/conversation-cards.ts")).href);
const theme = { fg: (_key: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;
function run(): WorkflowRecord { return { version: 1, id: "r1", taskId: "workflow-r1", sessionId: "s", ownerPid: 1, state: "running", directory: "/fixture", scriptPath: "/fixture/script.js", args: null, startedAt: 1000,
	meta: { name: "review", description: "Inspect routes", phases: ["Review"] }, logs: [], agents: [{ index: 7, label: "auth", prompt: "Read auth", phase: "Review", state: "running", options: {}, toolCount: 2, tokenCount: 8200, startedAt: 1000 }] }; }
function fixture(record = run(), mode: "regular" | "fullscreen" = "fullscreen") {
	const listeners = new Set<() => void>(); const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
	let entry: ((value: unknown, options: unknown, theme: Theme) => Component | undefined) | undefined;
	let toolRenderer: ((toolName: string, next: () => unknown) => unknown) | undefined;
	let renders = 0, settings = { tuiMode: mode }; const tui = { mode, requestRender: () => { renders++; } };
	const api = { getSettings: () => settings, registerEntryRenderer: (_name: string, renderer: typeof entry) => { entry = renderer; }, registerToolRenderer: (renderer: typeof toolRenderer) => { toolRenderer = renderer; }, registerMessageRenderer() {},
		on: (name: string, callback: (...args: unknown[]) => unknown) => { const current = handlers.get(name) ?? []; current.push(callback); handlers.set(name, current); } } as unknown as ExtensionAPI;
	let published = true;
	const widgets: Array<"attach" | "release"> = [];
	const suite = { list: () => published ? [record] : [], find: () => published ? { record } : undefined, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } } as unknown as WorkflowSuite;
	const context = { hasUI: true, mode: "tui", ui: { setWidget: (_key: string, content: unknown) => { widgets.push(content === undefined ? "release" : "attach"); if (typeof content === "function") content(tui, theme); } } } as unknown as ExtensionContext;
	const emit = (name: string, source = context) => { for (const callback of handlers.get(name) ?? []) callback({}, source); };
	const changed = () => { for (const callback of listeners) callback(); };
	return { api, suite, record, listeners, emit, changed, context, widgets, publish: (value: boolean) => { published = value; }, entry: () => entry!, toolRenderer: () => toolRenderer!, renders: () => renders, mode: (next: typeof mode) => { settings = { tuiMode: next }; tui.mode = next; } };
}

test("only a live Workflow in a root TUI acquires the mode widget, and the last completion releases it", () => {
	const f = fixture(); f.publish(false);
	const bindings = new WorkflowCardBindings(f.api, f.suite);
	try {
		f.emit("session_start"); f.changed(); assert.deepEqual(f.widgets, [], "a sidebar-only session needs no widget");
		f.publish(true); f.changed(); f.changed(); assert.deepEqual(f.widgets, ["attach"]);
		let paints = 0; bindings.toolResult({ runId: f.record.id }, theme, false, () => paints++);
		f.record.state = "completed"; f.changed();
		assert.equal(paints, 1, "the last visible card gets its final state before the renderer is released");
		assert.deepEqual(f.widgets, ["attach", "release"]);
		f.emit("session_start"); bindings.toolResult({ runId: f.record.id }, theme, false, () => {}); f.changed();
		assert.equal(f.widgets.length, 2, "historical cards need no mode widget on reload");
		f.record.state = "running";
		for (const mode of ["rpc", "json", "print"] as const) {
			f.emit("session_start", { ...f.context, hasUI: mode === "rpc", mode });
			bindings.toolResult({ runId: f.record.id }, theme, false, () => {}); f.changed();
			assert.equal(f.listeners.size, 0); assert.equal(f.widgets.length, 2);
		}
	} finally { bindings.dispose(); }
});

test("fullscreen tool cards receive throttled live state and clock updates; rebuilt callbacks replace old handles", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 73000 });
	const f = fixture(); const bindings = new WorkflowCardBindings(f.api, f.suite); f.emit("session_start");
	let first = 0, second = 0;
	const card = bindings.toolResult({ runId: "r1" }, theme, false, () => { first++; })!;
	assert.match(card.render(120).join("\n"), /1m12s/);
	f.record.agents[0].toolCount = 4; f.changed(); assert.equal(first, 1);
	assert.match(card.render(120).join("\n"), /4 tool calls/);
	bindings.toolResult({ runId: "r1" }, theme, false, () => { second++; });
	f.record.agents[0].toolCount = 8; f.changed(); assert.equal(second, 0);
	t.mock.timers.tick(1000); assert.equal(first, 1); assert.equal(second, 1);
	assert.match(card.render(120).join("\n"), /8 tool calls/);
	bindings.dispose(); const before = second; t.mock.timers.tick(10000); assert.equal(second, before); assert.equal(f.listeners.size, 0);
});

test("regular mode does not update old rows even on unrelated render; completion flushes exactly once and stops clock", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 73000 });
	const f = fixture(run(), "regular"); const bindings = new WorkflowCardBindings(f.api, f.suite); f.emit("session_start"); let invalidations = 0;
	const card = bindings.toolResult({ runId: "r1" }, theme, false, () => { invalidations++; })!;
	const before = card.render(180).join("\n"); f.record.agents[0].toolCount = 99; f.changed(); t.mock.timers.tick(5000);
	assert.equal(invalidations, 0); assert.equal(card.render(180).join("\n"), before, "global requestRender must not rewrite regular history");
	f.record.state = "completed"; f.record.endedAt = 75000; f.record.agents[0].state = "completed"; f.record.agents[0].endedAt = 75000;
	f.changed(); assert.equal(invalidations, 1); assert.match(card.render(180).join("\n"), /99 tool calls/); assert.match(card.render(180).join("\n"), /done/);
	f.changed(); t.mock.timers.tick(10000); assert.equal(invalidations, 1); bindings.dispose();
});

test("live mode is checked at pending tick and mode changes redraw tracked cards once", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 73000 });
	const f = fixture(); const bindings = new WorkflowCardBindings(f.api, f.suite); f.emit("session_start"); let count = 0;
	bindings.toolResult({ runId: "r1" }, theme, false, () => { count++; }); f.changed(); assert.equal(count, 1);
	f.mode("regular"); f.changed(); assert.equal(count, 2, "one redraw on explicit mode transition");
	t.mock.timers.tick(3000); assert.equal(count, 2);
	f.mode("fullscreen"); f.changed(); assert.equal(count, 3); t.mock.timers.tick(1000); assert.equal(count, 4);
	f.emit("session_shutdown"); const before = count; t.mock.timers.tick(5000); assert.equal(count, before); assert.equal(f.listeners.size, 0);
});

test("session entries render the same card with standalone title, live updates and no engine needed historically", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 73000 });
	const f = fixture(); const bindings = new WorkflowCardBindings(f.api, f.suite); f.emit("session_start");
	const persisted = structuredClone(f.record);
	const entry = f.entry()({ data: { runId: "r1", record: persisted } }, { expanded: false }, theme)!;
	assert.match(entry.render(120).join("\n"), /▸ Workflow/);
	assert.ok(entry.render(120).join("\n").includes("Review"));
	f.record.agents[0].toolCount = 12; f.changed(); assert.ok(f.renders() > 0); assert.match(entry.render(120).join("\n"), /12 tool calls/);
	bindings.dispose();
	const historical = new WorkflowCardBindings(f.api);
	f.record.state = "completed"; f.record.endedAt = 75000;
	const saved = f.entry()({ data: { runId: "r1", record: structuredClone(f.record) } }, { expanded: false }, theme)!;
	assert.match(saved.render(180).join("\n"), /done/);
	assert.equal(f.entry()({ data: undefined }, {}, theme), undefined); historical.dispose();
});

test("Workflow tool renderer stays registered alongside Agent and worktree cards and uses durable fallback", () => {
	const f = fixture(); registerConversationCards(f.api, f.suite); f.emit("session_start");
	const renderer = f.toolRenderer()("Workflow", () => undefined) as { renderResult(result: unknown, options: unknown, theme: Theme, context: unknown): Component };
	const component = renderer.renderResult({ content: [], details: { runId: "r1", record: structuredClone(f.record) } }, {}, theme, { expanded: false, invalidate() {} });
	const expected = renderWorkflowCard(buildWorkflowView(f.record, Date.now(), { live: true }), theme).render(180);
	assert.deepEqual(component.render(180), expected);
	assert.ok(f.toolRenderer()("EnterWorktree", () => undefined)); assert.ok(f.toolRenderer()("ExitWorktree", () => undefined));
	assert.ok(f.entry()); f.emit("session_shutdown");
	assert.ok(plainWorkflowCardLines(layoutWorkflowCard(buildWorkflowView(f.record, 73000))).join("\n").includes("Review"));
	assert.equal(WORKFLOW_ENTRY_TYPE, "pi-cockpit:workflow-entry");
});
