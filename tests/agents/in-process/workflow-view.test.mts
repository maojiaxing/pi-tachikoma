/** `/workflows`: the run, phase, agent and detail levels, drawn with a plain theme at a fixed time. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestHarness } from "../../support/harness.mts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { WorkflowAgentRecord, WorkflowRecord } from "../../../src/agents/domain/workflow/run-record.ts";

const theme = { fg: (_color: string, text: string) => text } as unknown as Theme;
const START = 1_000_000;
/** 72 seconds into the run, on the first spinner frame. */
const NOW = START + 72_000;
const ESCAPE = "\u001b";
const ENTER = "\r";

function call(index: number, fields: Partial<WorkflowAgentRecord>): WorkflowAgentRecord {
	return { index, prompt: `prompt ${index}`, options: {}, label: `agent-${index}`, phase: "Audit", state: "queued", attempts: 0, toolCount: 0, tokenCount: 0, ...fields };
}

function auditRun(fields: Partial<WorkflowRecord> = {}): WorkflowRecord {
	return {
		version: 1, id: "run-1", taskId: "workflow-run-1", sessionId: "s", ownerPid: 1, state: "running", directory: "x", scriptPath: "x/script.js", args: null, startedAt: START,
		meta: { name: "audit-routes", description: "审计路由处理器的鉴权检查", phases: ["Discover", "Audit", "Verify"] },
		logs: [{ at: START, text: "发现 41 个路由文件" }],
		agents: [
			call(0, { label: "list routes", phase: "Discover", state: "completed", attempts: 1, toolCount: 2, tokenCount: 3000, startedAt: START, endedAt: START + 9000, result: "41 files" }),
			call(1, { label: "src/routes/user.ts", state: "completed", attempts: 1, options: { agentType: "Explore" }, toolCount: 9, tokenCount: 14_000, startedAt: START + 10_000, endedAt: START + 41_000, result: { ok: true } }),
			call(2, { label: "src/routes/admin.ts", state: "running", attempts: 2, options: { agentType: "Explore" }, toolCount: 4, startedAt: START + 60_000 }),
			call(3, { label: "src/routes/pay.ts", state: "failed", attempts: 6, error: "6 attempts stalled\nmore", startedAt: START + 10_000, endedAt: START + 50_000 }),
			call(4, { label: "src/routes/report.ts" }),
			call(5, { label: "verify", phase: "Verify" }),
		],
		...fields,
	};
}

async function createView(testContext: TestContext, runs: WorkflowRecord[]) {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const { WorkflowView, workflowSummary }: typeof import("../../../src/agents/backends/in-process/ui/workflow-view.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/backends/in-process/ui/workflow-view.ts")).href);
	const tui: typeof import("@earendil-works/pi-tui") = await import(harness.moduleUrl("@earendil-works/pi-tui"));
	const events: string[] = [];
	const view = new WorkflowView({
		theme, now: () => NOW, terminalRows: () => 40, onClose: () => events.push("close"),
		actions: {
			list: () => runs, pause: (id) => events.push(`pause ${id}`), resume: (id) => events.push(`resume ${id}`), stop: async (id) => events.push(`stop ${id}`),
			stopAgent: (id, index) => events.push(`stop-agent ${id} ${index}`), restartAgent: (id, index) => events.push(`restart ${id} ${index}`), save: async (id) => { events.push(`save ${id}`); },
		},
	});
	const keys = (...sequence: string[]): void => { for (const key of sequence) view.handleInput(key); };
	return { view, events, keys, harness, workflowSummary, visibleWidth: tui.visibleWidth };
}

test("a single run opens on its phase table, with its progress line and latest log above", async (testContext) => {
	const { view } = await createView(testContext, [auditRun()]);
	assert.deepEqual(view.render(100), [
		"audit-routes · 审计路由处理器的鉴权检查",
		"⠋ running · 2/6 agents · 17.0k tokens · 1m12s",
		"  发现 41 个路由文件",
		"",
		"    Phase        done  running  failed",
		"❯ ✔ Discover      1/1                 ",
		"  ⠋ Audit         1/4        1       1",
		"  ◌ Verify        0/1                 ",
		"",
		"↑↓ select · ⏎/→ open · p pause · x stop run · s save as command · esc close",
	]);
});

test("a phase lists its agents with retries, types, counts and failures, and f cycles the filter", async (testContext) => {
	const { view, keys } = await createView(testContext, [auditRun()]);
	keys("\u001b[B", ENTER);
	assert.deepEqual(view.render(100), [
		"audit-routes › Audit  filter: all · 1/4",
		"❯ ✔ src/routes/user.ts             Explore · 9 tool uses · 14.0k tokens · 31s",
		"  ⠋ src/routes/admin.ts (retry 1)  Explore · 4 tool uses · 12s",
		"  ✗ src/routes/pay.ts (retry 5)    failed: 6 attempts stalled · 40s",
		"  ◌ src/routes/report.ts           queued",
		"",
		"↑↓ select · ⏎/→ details · f filter · x stop agent · r restart · esc/← back",
	]);
	keys("f");
	assert.deepEqual(view.render(100).slice(0, 3), ["audit-routes › Audit  filter: running · 1/4", "❯ ⠋ src/routes/admin.ts (retry 1)  Explore · 4 tool uses · 12s", "  ◌ src/routes/report.ts           queued"]);
	keys("f");
	assert.deepEqual(view.render(100).slice(0, 2), ["audit-routes › Audit  filter: failed · 1/4", "❯ ✗ src/routes/pay.ts (retry 5)  failed: 6 attempts stalled · 40s"]);
	keys("f");
	assert.deepEqual(view.render(100).slice(0, 2), ["audit-routes › Audit  filter: completed · 1/4", "❯ ✔ src/routes/user.ts  Explore · 9 tool uses · 14.0k tokens · 31s"]);
	keys("f");
	assert.match(view.render(100)[0], /filter: all/);
});

test("an agent's detail shows its prompt, its latest tool calls and its result, and Enter expands them", async (testContext) => {
	const run = auditRun();
	const { view, keys, harness } = await createView(testContext, [run]);
	const transcriptFile = join(harness.directory, "agent.jsonl");
	const toolCall = (name: string, path: string): string => JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", name, arguments: { path } }] } });
	writeFileSync(transcriptFile, [JSON.stringify({ type: "session" }), ...[1, 2, 3, 4, 5, 6].map((number) => toolCall("read", `src/file-${number}.ts`)), "{\"type\":\"mess"].join("\n"));
	Object.assign(run.agents[2], { transcriptFile, prompt: "line 1\nline 2\nline 3\nline 4" });
	keys("\u001b[B", ENTER, "\u001b[B", ENTER);
	assert.deepEqual(view.render(100), [
		"audit-routes › Audit › src/routes/admin.ts  running · attempt 2",
		"Prompt", "  line 1", "  line 2", "  line 3", "  … +1 lines",
		"Tool calls (last 5 of 6)", "  ⎿ read src/file-2.ts", "  ⎿ read src/file-3.ts", "  ⎿ read src/file-4.ts", "  ⎿ read src/file-5.ts", "  ⎿ read src/file-6.ts",
		"Result", "  (not returned yet)",
		"",
		"⏎ expand · j/k scroll · x stop · r restart · esc/← back",
	]);
	keys(ENTER);
	const expanded = view.render(100);
	assert.ok(expanded.includes("  line 4") && expanded.includes("  ⎿ read src/file-1.ts") && expanded.includes("Tool calls"));
	assert.equal(expanded.at(-1), "⏎ collapse · j/k scroll · x stop · r restart · esc/← back");
	keys("j");
	assert.equal(view.render(100)[1], "Prompt", "a detail that fits does not scroll");
	run.agents[2].prompt = Array.from({ length: 50 }, (_unused, index) => `line ${index + 1}`).join("\n");
	keys("j", "j");
	assert.equal(view.render(100)[1], "  line 2", "a longer one scrolls a line per key");
	keys("k");
	assert.equal(view.render(100)[1], "  line 1");
});

test("the keys act on the run or on the selected agent, and Esc walks back out", async (testContext) => {
	const { view, events, keys } = await createView(testContext, [auditRun()]);
	keys("p", "s", "x");
	keys("\u001b[B", ENTER, "x", "r", "\u001b[B", "r", "x", "s", "p");
	keys(ENTER, "x", "r");
	assert.match(view.render(100)[0], /admin\.ts/);
	keys(ESCAPE, ESCAPE);
	assert.match(view.render(100)[0], /^audit-routes · /);
	keys(ESCAPE);
	assert.deepEqual(events, [
		"pause run-1", "save run-1", "stop run-1",
		// In the phase: x stops the selected agent, r restarts only a running one, s is for runs, p still pauses the run.
		"stop-agent run-1 1", "restart run-1 2", "stop-agent run-1 2", "pause run-1",
		"stop-agent run-1 2", "restart run-1 2",
		"close",
	]);
});

test("a finished run offers and takes no pause, stop or restart", async (testContext) => {
	const run = auditRun({ state: "completed", endedAt: START + 60_000 });
	for (const agent of run.agents) Object.assign(agent, { state: "completed", endedAt: START + 50_000 });
	const { view, events, keys } = await createView(testContext, [run]);
	assert.equal(view.render(100)[1], "✔ completed · 6/6 agents · 17.0k tokens · 1m00s");
	assert.equal(view.render(100).at(-1), "↑↓ select · ⏎/→ open · s save as command · esc close");
	keys("p", "x", ENTER, "x", "r");
	assert.equal(view.render(100).at(-1), "↑↓ select · ⏎/→ details · f filter · esc/← back");
	keys(ENTER, "x", "r");
	const detail = view.render(100);
	assert.ok(detail.includes("  (none)"), "a finished agent without tool calls is not still awaited");
	assert.equal(detail.at(-1), "⏎ expand · j/k scroll · esc/← back");
	assert.deepEqual(events, []);
});

test("several runs start on a list, a paused run offers to continue, and a large run is marked", async (testContext) => {
	const large = auditRun({ id: "run-2", state: "paused", meta: { name: "migrate", description: "", phases: [] }, logs: [], agents: Array.from({ length: 26 }, (_unused, index) => call(index, { phase: "Agents" })) });
	const { view, events, keys, workflowSummary } = await createView(testContext, [auditRun(), large]);
	assert.deepEqual(view.render(100), [
		"Workflows",
		"❯ ⠋ audit-routes  running · 2/6 agents · 17.0k tokens · 1m12s",
		"  ⏸ migrate       paused · 0/26 agents · 1m12s · ⚠ Large workflow",
		"",
		"↑↓ select · ⏎/→ open · p pause/resume · x stop · s save as command · esc close",
	]);
	assert.equal(workflowSummary(large, 100, NOW), "migrate · paused · 0/26 agents · 1m12s · ⚠ Large workflow");
	assert.equal(workflowSummary(large, 100), "migrate · paused · 0/26 agents · ⚠ Large workflow", "a line that is not redrawn on a clock leaves the elapsed time out");
	keys("\u001b[B", ENTER, "p");
	assert.equal(view.render(100).at(-1), "↑↓ select · ⏎/→ open · p resume · x stop run · s save as command · esc/← back");
	keys(ESCAPE);
	assert.equal(view.render(100)[0], "Workflows");
	keys(ESCAPE);
	assert.deepEqual(events, ["resume run-2", "close"]);
});

test("every level fits any width, and no run is an empty list rather than an error", async (testContext) => {
	const { view, keys, visibleWidth } = await createView(testContext, [auditRun()]);
	const fits = (): void => { for (let width = 1; width <= 100; width++) for (const line of view.render(width)) assert.ok(visibleWidth(line) <= width, `${width}: ${line}`); };
	fits();
	keys("\u001b[B", ENTER);
	fits();
	keys(ENTER);
	fits();
	const empty = await createView(testContext, []);
	assert.deepEqual(empty.view.render(60), ["Workflows", "  No workflow runs.", "", "esc close"]);
	empty.keys(ENTER, "x", "p", ESCAPE);
	assert.deepEqual(empty.events, ["close"]);
});

test("ultracode only matches an explicit whole keyword outside code quotes", async (t) => {
	const harness = createTestHarness(); t.after(() => harness.dispose()); harness.copyExtension("agents.ts", "agents.ts");
	const { hasUltracode }: typeof import("../../../src/agents/commands/workflow-commands.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/commands/workflow-commands.ts")).href);
	assert.equal(hasUltracode("ultracode: audit routes"), true);
	assert.equal(hasUltracode("use ULTRACODE now"), true);
	assert.equal(hasUltracode("example \u0060ultracode\u0060"), false);
	assert.equal(hasUltracode("not-ultracode-tool"), false);
	assert.equal(hasUltracode("ultracodex"), false);
});
