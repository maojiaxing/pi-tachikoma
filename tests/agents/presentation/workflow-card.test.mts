/** Bounded inline layouts and mode-aware redraws, using Pi's real Text/column helpers. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { WorkflowAgentRecord, WorkflowRecord } from "../../../src/agents/core/workflow/run-record.ts";
import type { WorkflowCardLine } from "../../../src/agents/presentation/workflow/card.ts";
import type { WorkflowView } from "../../../src/agents/presentation/workflow/view-model.ts";
import { createTestHarness } from "../../support/harness.mts";

const harness = createTestHarness();
after(() => harness.dispose());
const cards: typeof import("../../../src/agents/presentation/workflow/card.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/presentation/workflow/card.ts")).href);
const { WorkflowCardRedraws }: typeof import("../../../src/agents/presentation/workflow/card-updates.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/presentation/workflow/card-updates.ts")).href);
const { buildWorkflowView }: typeof import("../../../src/agents/presentation/workflow/view-model.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/presentation/workflow/view-model.ts")).href);
const { visibleWidth, stripTerminalSequences, Text }: typeof import("@earendil-works/pi-tui") = await import(harness.moduleUrl("@earendil-works/pi-tui"));
const theme = { fg: (_color: string, text: string): string => text, bold: (text: string): string => text };
function agent(index: number, patch: Partial<WorkflowAgentRecord> = {}): WorkflowAgentRecord {
	return { index, label: "agent-" + index, prompt: "Check file " + index, phase: "Review", state: "queued", options: {}, tokenCount: 0, toolCount: 0, ...patch };
}
function record(agents: WorkflowAgentRecord[], patch: Partial<WorkflowRecord> = {}): WorkflowRecord {
	return { version: 1, id: "run-fixture", taskId: "task-fixture", sessionId: "fixture", ownerPid: process.pid,
		meta: { name: "review-changes", description: "Review changed files and verify findings", phases: ["Review", "Verify", "Report"] },
		state: "running", directory: "/fixture", scriptPath: "/fixture/review.js", args: null, startedAt: 1000, agents, logs: [], ...patch };
}
function plain(view: WorkflowView, options: Parameters<typeof cards.layoutWorkflowCard>[1] = {}): string[] {
	return cards.plainWorkflowCardLines(cards.layoutWorkflowCard(view, options));
}

test("inline phase tree shows counts, stats and raw-state glyphs, not dialog filter glyphs", () => {
	const view = buildWorkflowView(record([
		agent(7, { state: "completed", tokenCount: 18400, toolCount: 12, startedAt: 1000, endedAt: 43000, agentId: "a", options: { agentType: "Explorer" }, actualModel: "provider/haiku", actualEffort: "low" }),
		agent(9, { state: "running", startedAt: 51000, toolCount: 3, tokenCount: 8200, phase: "Verify" }),
		agent(12, { state: "stopped", stopReason: "skipped" }),
		agent(18, { state: "failed", blockedReason: "dependency was denied" }),
		agent(21, { state: "queued", phase: "Report" }),
	]), 73000);
	const text = plain(view, { width: 180 }).join("\n");
	assert.match(text, /1\/5 agents.*1m12s.*running/);
	assert.match(text, /╭─ Review/);
	assert.match(text, /├─ Verify/);
	assert.match(text, /╰─ Report/);
	assert.match(text, /✔ agent-7.*Explorer.*model: provider\/haiku.*18\.4k tokens.*12 tool calls.*42s/);
	const styled = cards.styleWorkflowCardLines(cards.layoutWorkflowCard(view, { width: 180 }), theme).join("\n");
	assert.ok(styled.includes("\x1b[38;2;255;255;255m●\x1b[39m"));
	assert.match(text, /● agent-9.*Running/);
	assert.match(plain(view, { width: 180, frame: 1 }).join("\n"), /└─   agent-9.*Running/);
	assert.match(text, /◌ agent-21.*Queued/);
	assert.match(text, /✗ agent-12.*Skipped/);
	assert.match(text, /✗ agent-18.*Blocked/);
	assert.match(text, /dependency was denied/);
	assert.match(text, /15 tool calls.*26\.6k tokens/);
});

test("formatting helpers include zero and unknown values without NaN or invented durations", () => {
	assert.deepEqual([0, 999, 1000, 18400, 1200000].map(cards.formatCompactTokens), ["0", "999", "1.0k", "18.4k", "1.2M"]);
	assert.equal(cards.formatCompactTokens(-1), "0");
	assert.equal(cards.formatCompactTokens(NaN), "unknown");
	assert.deepEqual([undefined, -2, 0, 400, 1000, 72000].map(cards.formatWorkflowDuration), ["unknown", "0ms", "0ms", "400ms", "1s", "1m12s"]);
	assert.equal(cards.formatWorkflowDuration(Infinity), "unknown");
	const view = buildWorkflowView(record([agent(0, { state: "completed" })], { state: "completed" }), 999999);
	assert.ok(cards.workflowAgentStats(view.agents[0]).includes("time unknown"));
	assert.match(plain(view).join("\n"), /unknown.*done/);
});

test("actual selections disclose asked mismatches and unknown selections never become requested facts", () => {
	const view = buildWorkflowView(record([
		agent(0, { state: "running", startedAt: 1000, actualModel: "used/model", actualEffort: "high", options: { model: "asked/model", effort: "max" } }),
		agent(1, { options: { model: "requested-only", effort: "low" } }),
		agent(2, { actualModel: "same", actualEffort: "low", options: { model: "same", effort: "low" } }),
	]), 2000);
	const text = plain(view).join("\n");
	assert.match(text, /model: used\/model \(asked asked\/model\)/);
	assert.match(text, /effort: high \(asked max\)/);
	assert.match(text, /model: unknown \(requested requested-only\)/);
	assert.match(text, /effort: unknown \(requested low\)/);
	assert.doesNotMatch(cards.workflowAgentStats(view.agents[2]).join(" "), /asked/);
});

test("replay names the resume journal without a new or historical stopwatch; pauses use view timing", () => {
	const view = buildWorkflowView(record([
		agent(0, { state: "replayed", startedAt: 1, endedAt: 9999999, tokenCount: 12300, toolCount: 7 }),
		agent(1, { state: "running", startedAt: 1000, pausedMs: 1000 }),
	], { state: "paused", pausedMs: 2000 }), 6000);
	const stats = cards.workflowAgentStats(view.agents[0]);
	assert.equal(stats[0], "from resume journal");
	assert.doesNotMatch(stats.join(" "), /\b\d+(?:ms|s|m\d+s)\b/);
	assert.match(plain(view).join("\n"), /1\/2 agents.*3s.*paused.*2s/);
	assert.match(cards.workflowAgentStats(view.agents[1]).join(" "), /4s.*paused 1s/);
	assert.match(plain(view).join("\n"), /12\.3k from resume journal/);
});

test("ASCII decorations and truncation are genuinely ASCII; Unicode inputs remain truthful", () => {
	assert.ok(Object.values(cards.ASCII_GLYPHS).every((value) => /^[\x20-\x7e]+$/.test(value)));
	const view = buildWorkflowView(record([agent(0, { state: "completed", label: "long-".repeat(80) }), agent(1, { state: "failed" })], {
		logs: [{ at: 1200, text: "long log ".repeat(80) }],
	}), 2000);
	for (const width of [1, 2, 5, 20, 40, 80]) {
		const lines = plain(view, { ascii: true, width, showToolTitle: true });
		assert.ok(lines.every((line) => /^[\x20-\x7e]*$/.test(line)), "ASCII at width " + width);
		assert.ok(lines.every((line) => visibleWidth(line) <= width));
	}
	const unicode = buildWorkflowView(record([agent(0, { label: "检查 👩‍💻 中文" })]), 2000);
	assert.match(plain(unicode, { ascii: true, width: 80 }).join("\n"), /检查 👩‍💻 中文/);
	for (const width of [1, 3, 8, 17, 40, 80]) assert.ok(plain(unicode, { width }).every((line) => visibleWidth(line) <= width));
	assert.ok(plain(view, { width: NaN }).every((line) => visibleWidth(line) <= 80));
});

test("tree and latest multiline logs stay bounded even when expanded", () => {
	const view = buildWorkflowView(record(Array.from({ length: 500 }, (_value, index) => agent(index)), {
		logs: Array.from({ length: 500 }, (_value, index) => ({ at: index, text: "log-" + index + "\ncontinuation-" + index })),
	}), 2000);
	const collapsed = plain(view, { width: 100 });
	const expanded = plain(view, { width: 100, expanded: true });
	assert.match(collapsed.join("\n"), /492 more agents/);
	assert.match(expanded.join("\n"), /470 more agents/);
	assert.match(collapsed.join("\n"), /log-499/);
	assert.doesNotMatch(collapsed.join("\n"), /log-0\b/);
	const collapsedLogs = collapsed.filter((line) => /^  [├└]  /.test(line));
	assert.equal(collapsedLogs.length, 4);
	assert.equal(expanded.filter((line) => /^  [├└]  /.test(line)).length, 12);
	assert.ok(collapsedLogs.slice(0, -1).every((line) => line.startsWith("  ├  ")));
	assert.ok(collapsedLogs.at(-1)!.startsWith("  └  "));
	assert.ok(collapsed.length < expanded.length);
	assert.ok(expanded.length < 300);
});

test("scale warnings distinguish assumed, observed and recorded usage and only suggest available controls", () => {
	const many = Array.from({ length: 30 }, (_value, index) => agent(index));
	const assumed = buildWorkflowView(record(many), 2000);
	assert.match(plain(assumed, { width: 120 }).join("\n"), /Large workflow.*30 agents.*limit 25/);
	assert.match(plain(assumed).join("\n"), /2\.1M projected tokens/);
	assert.match(plain(assumed).join("\n"), /Assumed projection; not measured usage/);
	assert.doesNotMatch(plain(assumed).join("\n"), /or stop workflow/);
	const observed = buildWorkflowView(record([agent(0, { state: "running", startedAt: 1000, tokenCount: 100000 }), ...many.slice(1)]), 2000, { live: true });
	assert.match(plain(observed).join("\n"), /3\.0M projected tokens/);
	assert.match(plain(observed).join("\n"), /based on observed usage/);
	assert.match(plain(observed).join("\n"), /or stop workflow/);
	const finished = buildWorkflowView(record([agent(0, { state: "completed", tokenCount: 2000000 })], { state: "completed", endedAt: 2000 }), 999999);
	assert.match(plain(finished).join("\n"), /2\.0M recorded tokens/);
	assert.doesNotMatch(plain(finished).join("\n"), /projected tokens/);
});

test("workspace badges and retained/removed facts stay separate from schema results with no invented merge", () => {
	const source = record([agent(0, { state: "completed", result: { schemaSecret: "agent-result-hidden" }, worktree: {
		path: "C:/项目 space/worktree", branch: "tachikoma/fixture", repository: "C:/项目 space", baseCommit: "abc", state: "retained",
	} }), agent(1, { state: "completed", worktree: {
		path: "C:/removed", branch: "tachikoma/removed", repository: "C:/repository", baseCommit: "abc", state: "removed",
	} })], { state: "completed", endedAt: 2000, result: { schemaSecret: "workflow-result-hidden" } });
	const before = JSON.stringify(source);
	const view = buildWorkflowView(source, 999999);
	const text = plain(view, { width: 150 }).join("\n");
	assert.match(text, /\[worktree · retained\]/);
	assert.doesNotMatch(text, /availability unknown|changes unknown/);
	assert.match(text, /Worktree retained/);
	assert.match(text, /Path: C:\/项目 space\/worktree/);
	assert.doesNotMatch(text, /Worktree removed/);
	assert.doesNotMatch(text, /Merge|schemaSecret|result-hidden/);
	assert.equal(JSON.stringify(source), before);
	assert.deepEqual(view.agents[0].result, { schemaSecret: "agent-result-hidden" });
});

test("refreshed workspace facts reuse shared completion guidance without claiming dirty files are mergeable", () => {
	const view = buildWorkflowView(record([agent(0, { state: "completed", worktree: {
		path: "C:/retained space", branch: "tachikoma/retained", repository: "C:/repository", baseCommit: "abc", state: "retained",
	} })]), 2000);
	const workspace = view.agents[0].worktree!;
	function observed(changeSummary: "dirty" | "committed" | "dirty-and-committed", commitCount: number): WorkflowView {
		const changed = { ...view.agents[0], worktree: { ...workspace, availability: "available" as const, changeSummary, commitCount, dirtyCount: changeSummary === "committed" ? 0 : 2 } };
		return { ...view, agents: [changed], phases: view.phases.map((phase) => ({ ...phase, agents: phase.agents.length ? [changed] : [] })) };
	}
	const dirty = plain(observed("dirty", 0), { width: 150 }).join("\n");
	assert.match(dirty, /Worktree retained · uncommitted changes/);
	assert.doesNotMatch(dirty, /Merge/);
	const committed = plain(observed("committed", 2), { width: 150 }).join("\n");
	assert.match(committed, /Merge committed changes from tachikoma\/retained in C:\/repository/);
	const mixed = plain(observed("dirty-and-committed", 2), { width: 150 }).join("\n");
	assert.match(mixed, /Uncommitted changes remain in the worktree/);
	assert.match(mixed, /merging the branch does not include them/);
	assert.ok(plain(observed("dirty", 0), { width: 150, ascii: true }).every((line) => /^[\x20-\x7e]*$/.test(line)));
});

test("layout strips terminal controls and reads no ambient clock", (t) => {
	const source = record([agent(0, { label: "safe\x1b[31m-name\x1b[0m\nnext", actualModel: "model\x1b]8;;evil\x07" })], {
		logs: [{ at: 1200, text: "ok\x1b[2J\x1b]0;evil\x07\x00" }],
	});
	const view = buildWorkflowView(source, 2000);
	const before = JSON.stringify(view);
	t.mock.method(Date, "now", () => { throw new Error("Layout must use supplied timing"); });
	const lines = plain(view, { width: 120 });
	assert.ok(lines.every((line) => !/[\x00-\x1f\x7f-\x9f]/.test(line)));
	assert.doesNotMatch(lines.join("\n"), /evil/);
	assert.match(lines.join("\n"), /safe-name next/);
	assert.equal(JSON.stringify(view), before);
});

test("theme styling preserves layout and standalone entries use the same card with a Workflow title", () => {
	const segments: WorkflowCardLine[] = [[{ text: "A", color: "success", bold: true }, { text: "B" }]];
	assert.deepEqual(cards.plainWorkflowCardLines(segments), ["AB"]);
	assert.deepEqual(cards.styleWorkflowCardLines(segments, { fg: (color, text) => `<${color}>${text}</${color}>`, bold: (text) => `<b>${text}</b>` }), ["<success><b>A</b></success>B"]);
	assert.deepEqual(segments, [[{ text: "A", color: "success", bold: true }, { text: "B" }]]);
	const view = buildWorkflowView(record([agent(0)]), 2000);
	assert.equal(cards.WORKFLOW_ENTRY_TYPE, "pi-tachikoma:workflow-entry");
	assert.equal(cards.WORKFLOW_TICK_MS, 1000);
	assert.equal(cards.renderWorkflowEntryCard(undefined, theme), undefined);
	const tool = cards.renderWorkflowCard(view, theme);
	const entry = cards.renderWorkflowEntryCard(view, theme, { showToolTitle: false })!;
	assert.ok(tool instanceof Text);
	assert.ok(entry instanceof Text);
	assert.doesNotMatch(stripTerminalSequences(tool.render(120).join("\n")), /▸ Workflow/);
	assert.match(stripTerminalSequences(entry.render(120).join("\n")), /▸ Workflow.*review-changes/);
	const titled = cards.renderWorkflowCard(view, theme, { showToolTitle: true });
	assert.deepEqual(entry.render(120), titled.render(120));
	for (const width of [1, 4, 17, 60, 120]) assert.ok(tool.render(width).every((line) => visibleWidth(line) <= width));
});

test("fullscreen requests coalesce and a rebuilt component owns the pending callback", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
	const redraws = new WorkflowCardRedraws(() => true);
	t.after(() => redraws.dispose());
	let old = 0, current = 0;
	redraws.track("run", () => { old++; });
	redraws.request("missing");
	redraws.request("run");
	assert.equal(old, 1, "first request fires even at epoch zero");
	t.mock.timers.tick(100);
	redraws.request("run");
	redraws.request("run");
	redraws.track("run", () => { current++; });
	t.mock.timers.tick(899);
	assert.equal(current, 0);
	t.mock.timers.tick(1);
	assert.equal(current, 1);
	assert.equal(old, 1);
});

test("delayed timers re-check live mode and regular mode ignores new requests", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	let live = true, count = 0;
	const redraws = new WorkflowCardRedraws(() => live, 100);
	t.after(() => redraws.dispose());
	redraws.track("run", () => { count++; });
	redraws.request("run");
	t.mock.timers.tick(10);
	redraws.request("run");
	live = false;
	t.mock.timers.tick(1000);
	redraws.request("run");
	assert.equal(count, 1);
	live = true;
	redraws.request("run");
	assert.equal(count, 2);
});

test("finish flush cancels pending work and invalidates exactly once even in regular mode", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	let live = true, count = 0;
	const redraws = new WorkflowCardRedraws(() => live);
	t.after(() => redraws.dispose());
	redraws.track("run", () => { count++; redraws.flush("run"); });
	redraws.flush("run");
	redraws.flush("run");
	assert.equal(count, 1, "reentrant flush sees a released handle");
	redraws.track("other", () => { count++; });
	redraws.request("other");
	t.mock.timers.tick(10);
	redraws.request("other");
	live = false;
	redraws.flush("other");
	redraws.flush("other");
	redraws.request("other");
	t.mock.timers.tick(2000);
	assert.equal(count, 3);
});

test("mode transitions redraw once, clear stale timers, and disposal releases every run", (t) => {
	t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
	let live = true, a = 0, b = 0;
	const redraws = new WorkflowCardRedraws(() => live, 100);
	redraws.track("a", () => { a++; });
	redraws.track("b", () => { b++; });
	redraws.request("a");
	redraws.request("b");
	t.mock.timers.tick(10);
	redraws.request("a");
	redraws.request("b");
	live = false;
	redraws.redrawAll();
	t.mock.timers.tick(500);
	assert.deepEqual([a, b], [2, 2]);
	live = true;
	redraws.request("a");
	redraws.request("b");
	t.mock.timers.tick(10);
	redraws.request("a");
	redraws.request("b");
	redraws.dispose();
	redraws.dispose();
	redraws.track("late", () => { a++; });
	redraws.request("a");
	redraws.flush("b");
	redraws.redrawAll();
	t.mock.timers.tick(1000);
	assert.deepEqual([a, b], [3, 3]);
});
