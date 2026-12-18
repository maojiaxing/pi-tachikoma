/** WF-02/03/04/05/07/09: pure navigation, fixed panes and disposable Pi/data boundaries. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { WorkflowAgentRecord, WorkflowRecord } from "../../../src/agents/core/workflow/run-record.ts";
import type { WorkflowDialogSuite } from "../../../src/agents/presentation/workflow/dialog.ts";
import type { WorkflowDialogInput, WorkflowDialogState } from "../../../src/agents/presentation/workflow/dialog-state.ts";
import type { TranscriptSnapshot, TranscriptSource } from "../../../src/agents/presentation/workflow/transcript-source.ts";
import { createTestHarness } from "../../support/harness.mts";

const harness = createTestHarness();
after(() => harness.dispose());
const base = join(harness.directory, "src/agents/presentation/workflow");
const { buildWorkflowView, WORKFLOW_FILTERS }: typeof import("../../../src/agents/presentation/workflow/view-model.ts") = await import(pathToFileURL(join(base, "view-model.ts")).href);
const { initialWorkflowDialogState, resolveWorkflowDialog, workflowDialogKeyHints }: typeof import("../../../src/agents/presentation/workflow/dialog-state.ts") = await import(pathToFileURL(join(base, "dialog-state.ts")).href);
const { layoutWorkflowDialog, buildWorkflowDialog, plainWorkflowDialogLines, UNICODE_DIALOG_GLYPHS, ASCII_DIALOG_GLYPHS }: typeof import("../../../src/agents/presentation/workflow/dialog-layout.ts") = await import(pathToFileURL(join(base, "dialog-layout.ts")).href);
const { handleWorkflowDialogKey }: typeof import("../../../src/agents/presentation/workflow/dialog-keys.ts") = await import(pathToFileURL(join(base, "dialog-keys.ts")).href);
const { WorkflowDialog, WorkflowRunList }: typeof import("../../../src/agents/presentation/workflow/dialog.ts") = await import(pathToFileURL(join(base, "dialog.ts")).href);
const { openWorkflowAgentConversation, loadWorkflowConversation, WorkflowConversationViewer }: typeof import("../../../src/agents/presentation/workflow/conversation.ts") = await import(pathToFileURL(join(base, "conversation.ts")).href);
const { visibleWidth }: typeof import("@earendil-works/pi-tui") = await import(harness.moduleUrl("@earendil-works/pi-tui"));
const theme = { fg: (_key: string, value: string) => value, bold: (value: string) => value } as unknown as Theme;
const available = { pause: true, resume: true, stopWorkflow: true, skipAgent: true, retryAgent: true, openConversation: true, saveWorkflow: true };
const UP = "\x1b[A", DOWN = "\x1b[B", RIGHT = "\x1b[C", LEFT = "\x1b[D", ENTER = "\r", ESC = "\x1b", CTRL_C = "\x03";
function agent(index: number, patch: Partial<WorkflowAgentRecord> = {}): WorkflowAgentRecord {
	return { index, prompt: "Inspect the route", options: {}, label: "agent-" + index, phase: "Review", state: "queued", toolCount: 0, tokenCount: 0, ...patch };
}
function record(agents: WorkflowAgentRecord[] = [], patch: Partial<WorkflowRecord> = {}): WorkflowRecord {
	return { version: 1, id: "run-1", taskId: "workflow-run-1", sessionId: "session", ownerPid: 1, state: "running", directory: "/fixture", scriptPath: "/fixture/script.js",
		meta: { name: "review-changes", description: "Inspect and verify changes", phases: ["Review", "Verify"] }, args: null, startedAt: 1000, logs: [{ at: 1000, text: "Found routes" }], agents, ...patch };
}
function input(run = record([agent(7, { state: "running", startedAt: 1000, attempts: 1, transcriptFile: "/fixture/a.jsonl" }), agent(29)]), state: WorkflowDialogState = initialWorkflowDialogState()): WorkflowDialogInput {
	return { view: buildWorkflowView(run, 73000, { live: true, canSave: true, readableTranscripts: [7] }), state, available, width: 110, bodyRows: 10 };
}
function press(value: WorkflowDialogInput, ...keys: string[]): WorkflowDialogInput {
	for (const key of keys) value = { ...value, state: handleWorkflowDialogKey(value, key).state };
	return value;
}
function plain(value: WorkflowDialogInput): string[] { return plainWorkflowDialogLines(layoutWorkflowDialog(value)); }
function ready(patch: Partial<TranscriptSnapshot> = {}): TranscriptSnapshot {
	return { path: "/fixture/conversation.jsonl", status: "ready", revision: 1, promptTruncated: false, activity: [], activityCount: 0, omittedActivityCount: 0,
		toolCallCount: 0, invalidLines: 0, pendingBytes: 0, ...patch };
}
function fixture(runs: WorkflowRecord[], live = true, sources: Map<number, TranscriptSource> = new Map()) {
	const listeners = new Set<() => void>();
	let listCalls = 0;
	const suite: WorkflowDialogSuite = { list: () => { listCalls++; return runs; }, find: () => live ? {} as NonNullable<ReturnType<WorkflowDialogSuite["find"]>> : undefined,
		subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); }, transcriptSource: (_id, index) => sources.get(index) };
	return { suite, listeners, notify: () => { for (const callback of listeners) callback(); }, listCalls: () => listCalls };
}
async function settle(): Promise<void> { for (let step = 0; step < 8; step++) await Promise.resolve(); }

test("WF-02: overview and agent detail are two fixed-height panes, with windowed phases and agents", () => {
	let value = input(record(Array.from({ length: 80 }, (_, i) => agent(i)), { meta: { name: "large", description: "Many phases", phases: Array.from({ length: 40 }, (_, i) => "phase-" + i) } }));
	value = { ...value, state: { ...value.state, selectedPhase: value.view.phases.at(-1)!.id } };
	const overview = plain(value);
	assert.equal(overview.length, value.bodyRows! + 7);
	assert.match(overview[3], /Phases.*┬.*Agents/);
	assert.equal(overview.filter((line) => line.startsWith("│")).length, 10);
	assert.equal(overview[4].split("│").length, 4);
	assert.ok(overview.join("\n").includes("Review"));
	assert.ok(!overview.join("\n").includes("agent-79"), "the list is windowed, not all 80 rows");
	value = press(value, ENTER, RIGHT, "end");
	const detail = plain(value);
	assert.equal(detail.length, overview.length);
	assert.match(detail[3], /Agents.*┬.*Prompt \/ Activity \/ Outcome/);
	for (const line of detail) assert.ok(visibleWidth(line) <= 110);
});

test("WF-03: narrow fallback uses the exact same selection/focus/actions; every width stays within columns", () => {
	let value = input();
	value = press(value, ENTER, RIGHT, "pageDown");
	const original = structuredClone(value.state);
	for (let width = 1; width <= 120; width++) {
		const rendered = buildWorkflowDialog({ ...value, width });
		assert.equal(rendered.narrow, width < 64);
		assert.equal(rendered.lines.length, 17);
		for (const line of plainWorkflowDialogLines(rendered.lines)) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`);
	}
	assert.deepEqual(value.state, original, "layout does not mutate navigation on resize");
	const narrow = plain({ ...value, width: 60 });
	assert.ok(!narrow[3].includes("┬"));
	assert.ok(narrow[3].includes("Prompt"));
	assert.equal(handleWorkflowDialogKey({ ...value, width: 60 }, "x").action?.kind, "stopWorkflow");
	const left = press({ ...value, width: 60 }, LEFT);
	assert.ok(plain(left)[3].includes("Agents"));
});

test("WF-03: eight truthful filters keep execution indices and distinguish skipped, blocked and interrupted", () => {
	const run = record([agent(7, { state: "running" }), agent(29), agent(61, { state: "completed" }), agent(88, { state: "failed" }),
		agent(111, { state: "stopped", blockedReason: "dependency missing" }), agent(222, { state: "stopped", stopReason: "skipped" }), agent(333, { state: "stopped", stopReason: "interrupted" })]);
	let value = input(run);
	for (const filter of WORKFLOW_FILTERS) {
		assert.equal(value.state.filter, filter);
		const resolved = resolveWorkflowDialog(value);
		assert.deepEqual(resolved.visibleAgents.map((agent) => agent.index), filter === "all" ? [7, 29, 61, 88, 111, 222, 333] : value.view.filters[filter].map((agent) => agent.index));
		value = press(value, "f");
	}
	assert.equal(value.state.filter, "all");
	value = press(input(run, { ...initialWorkflowDialogState(), selectedAgent: 222 }), "f", "f", "f", "f", "f", "f", ENTER);
	assert.equal(resolveWorkflowDialog(value).agent!.index, 222);
	assert.equal(handleWorkflowDialogKey(value, "s").action, undefined, "already skipped agents cannot be skipped again");
});

test("WF-04/05: x always stops the workflow; s skips only an agent, r retries only running, S saves", () => {
	let value = input();
	assert.deepEqual(handleWorkflowDialogKey(value, "x").action, { kind: "stopWorkflow", runId: "run-1" });
	assert.equal(handleWorkflowDialogKey(value, "s").action, undefined);
	assert.equal(handleWorkflowDialogKey(value, "S").action?.kind, "saveWorkflow");
	assert.equal(handleWorkflowDialogKey(value, "p").action?.kind, "pause");
	value = press(value, ENTER);
	assert.deepEqual(handleWorkflowDialogKey(value, "s").action, { kind: "skipAgent", runId: "run-1", agentIndex: 7 });
	assert.deepEqual(handleWorkflowDialogKey(value, "r").action, { kind: "retryAgent", runId: "run-1", agentIndex: 7 });
	assert.equal(handleWorkflowDialogKey(value, "x").action?.kind, "stopWorkflow");
	value = press(value, DOWN);
	assert.deepEqual(handleWorkflowDialogKey(value, "s").action, { kind: "skipAgent", runId: "run-1", agentIndex: 29 });
	assert.equal(handleWorkflowDialogKey(value, "r").action, undefined);
	const paused = input(record([agent(7)], { state: "paused" }));
	assert.equal(handleWorkflowDialogKey(paused, "p").action?.kind, "resume");
	const maxRetries = press(input(record([agent(7, { state: "running", attempts: 6 })])), ENTER);
	assert.equal(handleWorkflowDialogKey(maxRetries, "r").action, undefined);
});

test("focus, scrolling, paging, Home/End, Enter/e and Esc are pure transitions; Ctrl+C closes without stopping", () => {
	let value = input(record([agent(7, { state: "running", prompt: Array.from({ length: 160 }, (_, i) => "Prompt row " + i).join("\n") })]));
	value = press(value, RIGHT);
	assert.equal(value.state.focus, "agents");
	value = press(value, ENTER, RIGHT);
	assert.equal(value.state.focus, "detail");
	assert.equal(value.state.expanded, true);
	value = press(value, DOWN, "pageDown");
	assert.equal(value.state.detailScroll, 11);
	value = press(value, "pageUp", UP);
	assert.equal(value.state.detailScroll, 0);
	value = press(value, "end");
	assert.equal(value.state.detailScroll, buildWorkflowDialog(value).maxDetailScroll);
	value = press(value, "home");
	assert.equal(value.state.detailScroll, 0);
	const snapshot = structuredClone(value);
	assert.deepEqual(handleWorkflowDialogKey(value, CTRL_C).action, { kind: "close" });
	assert.deepEqual(value, snapshot);
	value = press(value, ESC);
	assert.equal(value.state.focus, "agents");
	assert.equal(value.state.expanded, false);
	value = press(value, "e");
	assert.equal(value.state.expanded, true);
	value = press(value, ESC);
	assert.equal(value.state.level, "phases");
	assert.equal(handleWorkflowDialogKey(value, ESC).action?.kind, "close");
});

test("window paging and stable identities survive sorting, filtering, record deletion and Home/End", () => {
	const run = record(Array.from({ length: 60 }, (_, i) => agent(i * 11 + 7)));
	let value = press(input(run), ENTER, "pageDown");
	assert.equal(value.state.selectedAgent, 117);
	assert.ok(value.state.agentScroll > 0);
	value = press(value, "end");
	assert.equal(value.state.selectedAgent, 656);
	value = press(value, "home");
	assert.equal(value.state.selectedAgent, 7);
	value = press(value, DOWN, DOWN);
	const selected = value.state.selectedAgent;
	run.agents.reverse();
	value = { ...value, view: buildWorkflowView(run, 73000, { live: true }) };
	assert.equal(resolveWorkflowDialog(value).agent!.index, selected);
	run.agents = run.agents.filter((agent) => agent.index !== selected);
	value = { ...value, view: buildWorkflowView(run, 73000) };
	assert.ok(resolveWorkflowDialog(value).agent);
});

test("WF-07: historical runs remain readable and hints never advertise missing actions or unreadable conversation", () => {
	const run = record([agent(7, { state: "running", transcriptFile: "/no-file" })]);
	let value: WorkflowDialogInput = { ...input(run), view: buildWorkflowView(run, 73000), available: {} };
	value = press(value, ENTER);
	const hints = workflowDialogKeyHints(value).join(" ");
	assert.doesNotMatch(hints, /stop workflow|pause|resume|skip|retry|conversation|save/);
	for (const key of ["x", "p", "s", "r", "S", "c"]) assert.equal(handleWorkflowDialogKey(value, key).action, undefined);
	const ended = { ...input(record([agent(7, { state: "completed" })], { state: "completed", endedAt: 4000 })), available };
	assert.equal(handleWorkflowDialogKey(ended, "x").action, undefined);
	assert.ok(workflowDialogKeyHints(ended).some((hint) => hint.includes("save")));
	assert.ok(!workflowDialogKeyHints(ended).some((hint) => hint.includes("conversation")));
});

test("WF-02/06: dialog Activity pairs calls/results and separate Outcome/Workspace keep structured output pristine", () => {
	const outcome = { answer: "safe" };
	const run = record([agent(7, { state: "completed", result: outcome, worktree: { repository: "C:/项目 dir", path: "C:/项目 dir/工作 副本", branch: "tachikoma/change", baseCommit: "base", state: "retained" } })]);
	let value = press(input(run), ENTER, RIGHT);
	value = { ...value, bodyRows: 60, width: 150, transcript: ready({ activity: [{ kind: "tool", head: "read(src/auth.ts)", toolName: "read", toolCallId: "call-1", body: ["auth result"], settled: true, truncated: false }], activityCount: 1, toolCallCount: 1 }) };
	const text = plain(value).join("\n");
	assert.match(text, /Prompt/); assert.match(text, /Activity/); assert.match(text, /Outcome/); assert.match(text, /Workspace/);
	assert.match(text, /read\(src\/auth.ts\).*returned/); assert.match(text, /auth result/);
	assert.match(text, /C:\/项目 dir\/工作 副本/); assert.match(text, /"answer": "safe"/);
	assert.deepEqual(run.agents[0].result, outcome);
});

test("Unicode and ASCII dialog glyphs retain different inline/filter semantics and safe ASCII chrome", () => {
	assert.deepEqual(UNICODE_DIALOG_GLYPHS.running, ["●", " "]);
	assert.equal(UNICODE_DIALOG_GLYPHS.queued, "◌");
	assert.notEqual(UNICODE_DIALOG_GLYPHS.queued, UNICODE_DIALOG_GLYPHS.running[0]);
	assert.notEqual(UNICODE_DIALOG_GLYPHS.skipped, UNICODE_DIALOG_GLYPHS.failed);
	assert.ok(Object.values(ASCII_DIALOG_GLYPHS).flat().every((value) => /^[\x20-\x7e]+$/.test(value)));
	const value = input(record([agent(7, { label: "English", state: "stopped", stopReason: "skipped" })]));
	const ascii = plain({ ...value, ascii: true }).join("\n");
	assert.match(ascii, /\+.*Phases/);
	assert.match(ascii, /Skipped/);
	assert.match(ascii, /^[\x20-\x7e\n]*$/);
});

test("WF-09: component renders do no suite/transcript/Git I/O; refreshes cache asynchronously and dispose releases timers/listeners", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 73000 });
	let reads = 0, inspections = 0, renders = 0;
	const source: TranscriptSource = { refresh: async () => { reads++; return ready(); }, snapshot: () => ready() };
	const run = record([agent(7, { state: "running", transcriptFile: "/fixture/a.jsonl", worktree: { path: "/fixture/worktree", repository: "/fixture", branch: "tachikoma/test", baseCommit: "base", state: "active" } })]);
	const f = fixture([run], true, new Map([[7, source]]));
	const dialog = new WorkflowDialog({ suite: f.suite, runId: run.id, theme, actions: { openConversation() {} }, onClose() {}, terminalRows: () => 40,
		requestRender: () => { renders++; }, inspectWorkspace: async (worktree) => { inspections++; return { ...("recordState" in worktree ? worktree : { path: worktree.path, repository: worktree.repository, branch: worktree.branch, baseRef: worktree.baseCommit, recordState: worktree.state }), availability: "available", changeSummary: "dirty", dirtyCount: 2 }; } });
	await settle();
	assert.equal(f.listeners.size, 1);
	assert.ok(reads > 0 && inspections > 0);
	const before = [reads, inspections, f.listCalls()];
	for (let count = 0; count < 20; count++) { dialog.render(80); dialog.invalidate(); }
	assert.deepEqual([reads, inspections, f.listCalls()], before);
	t.mock.timers.tick(1000); await settle();
	assert.ok(reads > before[0]);
	assert.equal(inspections, before[1], "workspace inspections are cached/coalesced");
	dialog.dispose(); dialog.dispose();
	assert.equal(f.listeners.size, 0);
	const after = [reads, inspections, renders];
	t.mock.timers.tick(10000); await settle();
	assert.deepEqual([reads, inspections, renders], after);
});

test("historical component opens no clock, ignores late async cache responses after disposal and reports missing conversation", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 73000 });
	let resolve!: (snapshot: TranscriptSnapshot) => void;
	let reads = 0, renders = 0;
	const source: TranscriptSource = { refresh: () => { reads++; return new Promise((done) => { resolve = done; }); }, snapshot: () => ready({ status: "unloaded" }) };
	const run = record([agent(7, { transcriptFile: "/fixture/a.jsonl" })]);
	const f = fixture([run], false, new Map([[7, source]]));
	const notices: string[] = [];
	const dialog = new WorkflowDialog({ suite: f.suite, runId: run.id, theme, onClose() {}, notify: (text) => notices.push(text), requestRender: () => { renders++; } });
	const firstReads = reads;
	t.mock.timers.tick(10000);
	assert.equal(reads, firstReads);
	dialog.handleInput("c");
	assert.match(notices[0], /No readable conversation/);
	dialog.dispose();
	const count = renders;
	resolve(ready()); await settle();
	assert.equal(renders, count);
	assert.equal(f.listeners.size, 0);
});

test("WF-04/05: component dispatch uses stable indices while finished and unavailable actions return clear feedback", async () => {
	const run = record([agent(7, { state: "running" }), agent(29)]);
	const f = fixture([run]); const events: string[] = [];
	const dialog = new WorkflowDialog({ suite: f.suite, runId: run.id, theme, onClose: () => events.push("close"), actions: {
		skipAgent: (id, index) => { events.push(`skip ${id} ${index}`); }, retryAgent: (id, index) => { events.push(`retry ${id} ${index}`); },
		stopWorkflow: (id) => { events.push(`stop ${id}`); }, saveWorkflow: (id) => { events.push(`save ${id}`); }, pause: (id) => { events.push(`pause ${id}`); } } });
	dialog.handleInput(ENTER);
	for (const key of ["s", "r", "x", "S", "p"]) { dialog.handleInput(key); await settle(); }
	dialog.handleInput(CTRL_C);
	assert.deepEqual(events, ["skip run-1 7", "retry run-1 7", "stop run-1", "save run-1", "pause run-1", "close"]);
	dialog.dispose();
});

test("WF-04/07: run list preserves selection on child return and s/S save without reusing skip semantics", async () => {
	const first = record([agent(7)]), second = record([agent(9)], { id: "run-2", state: "paused" });
	const f = fixture([first, second]); const events: string[] = [];
	const list = new WorkflowRunList({ suite: f.suite, theme, onClose: () => events.push("close"), onOpen: (id) => events.push(`open ${id}`),
		actions: { saveWorkflow: (id) => { events.push(`save ${id}`); }, resume: (id) => { events.push(`resume ${id}`); } } });
	list.handleInput(DOWN); list.handleInput(ENTER);
	assert.equal(list.getSelection(), "run-2");
	list.refresh(); assert.equal(list.getSelection(), "run-2");
	list.handleInput("s"); await settle(); list.handleInput("S"); await settle(); list.handleInput("p"); await settle();
	assert.deepEqual(events, ["open run-2", "save run-2", "save run-2", "resume run-2"]);
	list.dispose(); assert.equal(f.listeners.size, 0);
});

test("WF-07: c opens the full conversation, hides/restores the inspector and exact state on close/error", async () => {
	const state = { ...initialWorkflowDialogState("phase-id", 29), level: "agent" as const, focus: "detail" as const, expanded: true, detailScroll: 55, agentScroll: 3 };
	let current = state; const order: string[] = [];
	const context = { ui: { notify: (message: string) => order.push(message) } } as unknown as Pick<ExtensionContext, "ui">;
	const source: TranscriptSource = { refresh: async () => ready(), snapshot: () => ready() };
	const raw = [JSON.stringify({ type: "session" }), JSON.stringify({ type: "message", message: { role: "user", content: "Full prompt" } }),
		JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "read", id: "t1", arguments: { path: "src/file.ts" } }, { type: "text", text: "x".repeat(20000) }] } }),
		JSON.stringify({ type: "message", message: { role: "toolResult", toolName: "read", toolCallId: "t1", content: "Full tool result" } }), "{\"unfinished\""].join("\n");
	const options = { context, runId: "run-1", agentIndex: 29, source, loadSession: async () => raw,
		inspector: { getState: () => current, setState: (value: WorkflowDialogState) => { current = value as typeof state; order.push("state restored"); } },
		overlay: { setHidden: (hidden: boolean) => order.push(hidden ? "hidden" : "shown") } };
	const opened = await openWorkflowAgentConversation({ ...options, launch: async (data) => {
		order.push("viewer"); assert.match(data.lines.join("\n"), /Full prompt/); assert.match(data.lines.join("\n"), /Full tool result/);
		assert.ok(data.lines.some((line) => line.length === 20000), "not the bounded inspector preview");
		current = { ...current, detailScroll: 0, selectedAgent: 7 };
	} });
	assert.equal(opened.status, "opened"); assert.deepEqual(current, state);
	assert.deepEqual(order, ["hidden", "viewer", "state restored", "shown"]);
	order.length = 0;
	const failed = await openWorkflowAgentConversation({ ...options, launch: async () => { throw new Error("viewer failed"); } });
	assert.equal(failed.status, "error"); assert.equal(order[0], "hidden"); assert.equal(order.at(-1), "shown"); assert.deepEqual(current, state);
});

test("WF-07/09: missing/unreadable transcripts do not hide the inspector; viewer render does no session I/O and timer dies on dispose", async (t) => {
	t.mock.timers.enable({ apis: ["setInterval"], now: 73000 });
	const messages: string[] = [], hidden: boolean[] = [];
	const context = { ui: { notify: (message: string) => messages.push(message) } } as unknown as Pick<ExtensionContext, "ui">;
	const missing = await openWorkflowAgentConversation({ context, runId: "run-1", agentIndex: 7, overlay: { setHidden: (value) => hidden.push(value) } });
	assert.equal(missing.status, "unavailable"); assert.equal(hidden.length, 0); assert.match(messages[0], /No readable conversation/);
	const source: TranscriptSource = { refresh: async () => ready({ status: "missing" }), snapshot: () => ready({ status: "missing" }) };
	assert.equal((await openWorkflowAgentConversation({ context, runId: "run-1", agentIndex: 7, source, overlay: { setHidden: (value) => hidden.push(value) } })).status, "unavailable");
	assert.deepEqual(hidden, []);
	let reads = 0, closed = 0;
	const data = { title: "agent", lines: Array.from({ length: 100 }, (_, i) => "line " + i) };
	const viewer = new WorkflowConversationViewer({ data, theme, terminalRows: () => 40, onClose: () => { closed++; }, requestRender() {}, refresh: async () => { reads++; return data; } });
	viewer.render(80); viewer.handleInput("\x1b[6~"); viewer.render(80);
	assert.equal(reads, 0); viewer.handleInput(CTRL_C); assert.equal(closed, 1);
	t.mock.timers.tick(1000); await settle(); assert.equal(reads, 1);
	viewer.dispose(); t.mock.timers.tick(10000); await settle(); assert.equal(reads, 1);
	await assert.rejects(() => loadWorkflowConversation(source, ready(), "empty", async () => JSON.stringify({ type: "session" }) + "\n"), /No conversation messages/);
});
