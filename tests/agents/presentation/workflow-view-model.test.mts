import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentRecord, SpawnRequest, SpawnResult, WorktreeRecord } from "../../../src/agents/contracts.ts";
import type { AgentSuite } from "../../../src/agents/suite.ts";
import { WorkflowEngine } from "../../../src/agents/core/workflow/engine.ts";
import { readWorkflowRecord, saveWorkflowRecord } from "../../../src/agents/core/workflow/journal.ts";
import type { WorkflowAgentRecord, WorkflowRecord } from "../../../src/agents/core/workflow/run-record.ts";
import { WorkflowSuite } from "../../../src/agents/workflow-suite.ts";
import { buildWorkflowView, WORKFLOW_FILTERS } from "../../../src/agents/presentation/workflow/view-model.ts";
import { createSuiteFixture, waitFor } from "../../support/suite-fixture.mts";

function agent(index: number, patch: Partial<WorkflowAgentRecord> = {}): WorkflowAgentRecord {
	return { index, prompt: "check-" + index, options: {}, label: "agent-" + index, phase: "Check", state: "queued", toolCount: 0, tokenCount: 0, ...patch };
}
function record(agents: WorkflowAgentRecord[], patch: Partial<WorkflowRecord> = {}): WorkflowRecord {
	return { version: 1, id: randomUUID(), taskId: "workflow-fixture", sessionId: "fixture", ownerPid: process.pid,
		meta: { name: "fixture", description: "Inspection fixture", phases: ["Check", "Report"] }, state: "running", directory: "/fixture", scriptPath: "/fixture/script.js",
		args: null, startedAt: 1000, agents, logs: [], ...patch };
}
function temporary(t: TestContext): string {
	const directory = mkdtempSync(join(tmpdir(), "pi-workflow-presentation-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}
function workspace(directory: string): WorktreeRecord { return { path: join(directory, "worktree"), branch: "tachikoma/fixture", repository: directory, baseCommit: "abc", state: "retained" }; }

test("phase trees and eight filters keep stable indices and distinguish explicit reasons from legacy states", () => {
	const calls = [agent(10, { state: "running", startedAt: 1100 }), agent(21), agent(32, { state: "completed" }),
		agent(43, { state: "failed", error: "ordinary failure" }), agent(54, { state: "failed", blockedReason: "Dependency could not be admitted" }),
		agent(65, { state: "stopped", stopReason: "skipped" }), agent(76, { state: "stopped", stopReason: "interrupted" }),
		agent(87, { state: "stopped" }), agent(98, { state: "replayed", phase: "Observed" })];
	const source = record([...calls].reverse());
	const before = JSON.stringify(source);
	const view = buildWorkflowView(source, 2000);
	assert.deepEqual(WORKFLOW_FILTERS, ["all", "running", "queued", "done", "failed", "blocked", "skipped", "interrupted"]);
	assert.deepEqual(view.agents.map((call) => call.index), [10, 21, 32, 43, 54, 65, 76, 87, 98]);
	assert.deepEqual(view.counts.status, { all: 9, running: 1, queued: 1, done: 2, failed: 1, blocked: 1, skipped: 1, interrupted: 2 });
	assert.equal(view.counts.done, 2);
	assert.equal(view.counts.replayed, 1);
	assert.deepEqual(view.filters.failed.map((call) => call.index), [43]);
	assert.deepEqual(view.filters.skipped.map((call) => call.index), [65]);
	assert.deepEqual(view.filters.interrupted.map((call) => call.index), [76, 87]);
	assert.equal(view.agents.find((call) => call.index === 87)!.statusLabel, "Stopped");
	assert.equal(view.agents.find((call) => call.index === 76)!.statusLabel, "Interrupted");
	assert.deepEqual(view.phases.map((phase) => phase.title), ["Check", "Report", "Observed"]);
	assert.equal(view.phases[1].agents.length, 0);
	assert.equal(view.phases[0].status, "running");
	assert.equal(view.phases[2].status, "done");
	assert.equal(JSON.stringify(source), before);
});

test("missing skip/blocked reasons never fabricate those filters; explicit cancellation stays distinct from failure", () => {
	const source = record([agent(0, { state: "failed" }), agent(1, { state: "stopped" }),
		agent(2, { state: "failed", stopReason: "stopped" }), agent(3, { state: "failed", stopReason: "interrupted" }),
		agent(4, { state: "queued", blockedReason: "dependency pending" }), agent(5, { state: "completed", stopReason: "skipped" })], { state: "stopped" });
	const view = buildWorkflowView(source, 2000);
	assert.equal(view.filters.skipped.length, 0);
	assert.equal(view.filters.blocked.length, 1);
	assert.equal(view.filters.failed.length, 1);
	assert.equal(view.filters.interrupted.length, 3);
	assert.equal(view.filters.done.length, 1);
	assert.equal(view.agents[2].statusLabel, "Stopped");
});

test("stats and timing disclose pauses, requested vs actual model/effort and historical replay without estimating old usage", () => {
	const source = record([agent(0, { state: "running", startedAt: 1200, attempts: 2, toolCount: 3, tokenCount: 100,
		options: { model: "asked/model", effort: "max" }, actualModel: "used/model", actualEffort: "high", pausedMs: 100, pausedSince: 1800 }),
		agent(1, { state: "replayed", startedAt: 10, endedAt: 410, toolCount: 7, tokenCount: 500, actualModel: "historic/model", result: { ok: true } }),
		agent(2, { options: { model: "requested-only", effort: "low" } })], { state: "paused", pausedMs: 200, pausedSince: 1800,
		resumeFromRunId: "previous", logs: [{ at: 1500, text: "checking" }] });
	const before = JSON.stringify(source);
	const view = buildWorkflowView(source, 2000);
	assert.equal(view.toolCount, 10);
	assert.equal(view.tokenCount, 600);
	assert.equal(view.replayedTokenCount, 500);
	assert.deepEqual(view.timing, { elapsedMs: 1000, pausedMs: 400, activeMs: 600 });
	assert.deepEqual(view.agents[0].timing, { elapsedMs: 800, pausedMs: 300, activeMs: 500 });
	assert.equal(view.agents[0].model.label, "used/model (asked asked/model)");
	assert.equal(view.agents[0].effort.label, "high (asked max)");
	assert.equal(view.agents[0].model.mismatch, true);
	assert.equal(view.agents[2].model.actual, undefined);
	assert.equal(view.agents[2].model.mismatch, false);
	assert.equal(view.agents[2].model.label, "unknown (requested requested-only)");
	assert.equal(view.agents[1].replayNotice, "from resume journal");
	assert.equal(view.agents[1].timing.elapsedMs, 400);
	assert.equal(view.agents[1].timing.activeMs, undefined);
	assert.equal(view.scale.tokenCount, 100);
	assert.equal(view.scale.projectedTokenCount, 200);
	assert.equal(view.scale.basis, "observed");
	assert.equal(JSON.stringify(source), before);
	const same = buildWorkflowView(record([agent(0, { options: { model: "same", effort: "low" }, actualModel: "same", actualEffort: "low" })]), 2000);
	assert.equal(same.agents[0].model.label, "same");
	assert.equal(same.agents[0].effort.mismatch, false);
});

test("scale warnings separate assumed projection from measured tokens and stop projecting completed history", () => {
	const queued = Array.from({ length: 30 }, (_unused, index) => agent(index));
	let view = buildWorkflowView(record(queued), 2000);
	assert.equal(view.scale.warning, "both");
	assert.equal(view.scale.projectedTokenCount, 2_100_000);
	assert.equal(view.scale.basis, "assumed");
	assert.match(view.scale.hint!, /not measured usage/);
	queued[0] = agent(0, { state: "running", startedAt: 1200, tokenCount: 100_000 });
	view = buildWorkflowView(record(queued), 2000);
	assert.equal(view.scale.projectedTokenCount, 3_000_000);
	assert.equal(view.scale.basis, "observed");
	const finished = buildWorkflowView(record([agent(0, { state: "completed", tokenCount: 12 })], { state: "completed", endedAt: 1400 }), 999999);
	assert.equal(finished.scale.projectedTokenCount, 12);
	assert.equal(finished.scale.basis, "recorded");
	assert.equal(finished.timing.elapsedMs, 400);
	assert.equal(finished.scale.warning, undefined);
});

test("capability availability requires a live engine and refreshed transcript facts, not a path or historical running state", () => {
	const source = record([agent(0, { state: "running", attempts: 1, transcriptFile: "/not-verified", worktree: workspace("/fixture") }),
		agent(1, { state: "running", attempts: 6 }), agent(2, { state: "completed" })]);
	const journal = buildWorkflowView(source, 2000);
	assert.deepEqual(journal.capabilities, { pause: false, resume: false, stopWorkflow: false, saveWorkflow: false });
	assert.equal(journal.agents[0].capabilities.openConversation, false);
	assert.equal(journal.agents[0].capabilities.retryAgent, false);
	assert.equal(journal.agents[0].worktree!.availability, "unknown");
	const live = buildWorkflowView(source, 2000, { live: true, canSave: true, readableTranscripts: [0] });
	assert.equal(live.capabilities.pause, true);
	assert.equal(live.capabilities.resume, false);
	assert.equal(live.agents[0].capabilities.openConversation, true);
	assert.equal(live.agents[0].capabilities.skipAgent, true);
	assert.equal(live.agents[0].capabilities.retryAgent, true);
	assert.equal(live.agents[1].capabilities.retryAgent, false);
	assert.equal(live.agents[2].capabilities.skipAgent, false);
	source.state = "completed";
	const completed = buildWorkflowView(source, 2000, { live: true, canSave: true });
	assert.equal(completed.capabilities.stopWorkflow, false);
	assert.equal(completed.capabilities.saveWorkflow, true);
	assert.equal(completed.agents[0].capabilities.retryAgent, false);
});

test("workflow views are isolated immutable snapshots and keep workspaces separate from structured outcomes", () => {
	const source = record([agent(0, { state: "completed", result: { items: [{ text: "ok" }] }, worktree: workspace("/original") })], { result: { answer: 42 }, logs: [{ at: 1, text: "log" }] });
	const view = buildWorkflowView(source, 2000);
	assert.ok(Object.isFrozen(view));
	assert.ok(Object.isFrozen(view.agents));
	assert.ok(Object.isFrozen(view.phases[0].agents));
	assert.throws(() => Object.assign(view.agents[0].result as object, { injected: true }), TypeError);
	assert.doesNotMatch(JSON.stringify(view.agents[0].result), /worktree|tachikoma|retained/);
	source.agents[0].worktree!.state = "removed";
	(source.agents[0].result as { items: Array<{ text: string }> }).items[0].text = "changed";
	source.logs[0].text = "changed";
	assert.equal(view.agents[0].worktree!.recordState, "retained");
	assert.equal((view.agents[0].result as { items: Array<{ text: string }> }).items[0].text, "ok");
	assert.equal(view.logs[0].text, "log");
});

test("old version-1 journals load without fabricating metadata, changing historical stats or rewriting files", (t) => {
	const directory = temporary(t);
	const old = record([agent(0, { state: "completed", startedAt: 10, endedAt: 40, toolCount: 4, tokenCount: 99, result: { answer: 42 } })], {
		state: "stopped", directory, scriptPath: join(directory, "script.js"), endedAt: 1300 });
	const bytes = JSON.stringify(old, undefined, 2);
	writeFileSync(join(directory, "run.json"), bytes);
	const loaded = readWorkflowRecord(directory, "fixture");
	assert.equal(readFileSync(join(directory, "run.json"), "utf8"), bytes);
	for (const field of ["actualModel", "actualEffort", "stopReason", "attempts", "pausedMs", "pausedSince", "worktree"]) assert.equal(Object.hasOwn(loaded.agents[0], field), false, field);
	assert.equal(Object.hasOwn(loaded, "pausedMs"), false);
	assert.equal(Object.hasOwn(loaded, "stopReason"), false);
	const view = buildWorkflowView(loaded, 999999);
	assert.equal(view.tokenCount, 99);
	assert.equal(view.toolCount, 4);
	assert.equal(view.agents[0].timing.elapsedMs, 30);
	assert.equal(view.agents[0].attempts, undefined);
	assert.equal(view.agents[0].timing.pausedMs, undefined);
	assert.equal(view.timing.activeMs, undefined);
	assert.equal(view.agents[0].model.actual, undefined);
});

test("new run pause/resume/stop cannot rewrite replayed pause metadata", async (t) => {
	const directory = temporary(t);
	const prior = record([agent(0, { prompt: "cached", options: { phase: "" }, state: "completed", result: "CACHED", startedAt: 10, endedAt: 30, pausedSince: 20 })], { state: "stopped" });
	const engine = new WorkflowEngine({ sessionId: "fixture", directory, previous: prior,
		script: 'export const meta={name:"fixture",description:"fixture"}; await agent("cached"); return await agent("wait");',
		launch: async (_prompt, _options, signal) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }); }) });
	t.after(async () => { await engine.stop(); });
	await waitFor(() => engine.record.agents.length === 2 && engine.record.agents[1].state === "running", "live stage after replay");
	assert.equal(engine.record.agents[0].state, "replayed");
	engine.pause(); engine.resume(); engine.pause();
	await engine.stop();
	assert.equal(engine.record.agents[0].pausedSince, 20);
	assert.equal(Object.hasOwn(engine.record.agents[0], "pausedMs"), false);
	assert.equal(prior.agents[0].pausedSince, 20);
});

test("real SDK progress reports effective child model and clamped effort without rewriting the requested value", async (t) => {
	const fixture = await createSuiteFixture(t);
	await fixture.call({ name: "Workflow", parameters: { script: 'export const meta={name:"actual-config",description:"fixture"}; return await agent("inspect configuration",{effort:"high"});' } });
	const launched = fixture.toolResults("Workflow").at(-1)!;
	assert.equal(launched.isError, false);
	const details = launched.details as { transcriptDir: string };
	await waitFor(() => fixture.session.messages.some((message) => message.role === "custom" && message.customType === "pi-tachikoma:workflow-result"), "effective configuration persisted", 30000);
	const run = JSON.parse(readFileSync(join(details.transcriptDir, "run.json"), "utf8")) as WorkflowRecord;
	assert.equal(run.agents[0].options.effort, "high");
	assert.equal(run.agents[0].actualModel, "suite-fixture/fixture");
	assert.equal(run.agents[0].actualEffort, "off");
	const view = buildWorkflowView(run, Date.now());
	assert.equal(view.agents[0].effort.mismatch, true);
	assert.equal(view.agents[0].effort.label, "off (asked high)");
	assert.deepEqual(fixture.extensionErrors, []);
});

test("new optional metadata round-trips and malformed facts fail validation without affecting old journals", (t) => {
	const directory = temporary(t);
	const source = record([agent(0, { actualModel: "used/model", actualEffort: "low", stopReason: "skipped", attempts: 2, pausedMs: 30, worktree: workspace(directory) })],
		{ directory, scriptPath: join(directory, "script.js"), pausedMs: 45, pausedSince: 1200, stopReason: "stopped" });
	saveWorkflowRecord(source);
	const loaded = readWorkflowRecord(directory, "fixture");
	assert.deepEqual(loaded.agents, source.agents);
	assert.equal(loaded.pausedMs, 45);
	for (const patch of [{ actualModel: 42 }, { attempts: -1 }, { pausedMs: "unknown" }, { stopReason: "invented" }, { worktree: { path: "missing-fields" } }]) {
		writeFileSync(join(directory, "run.json"), JSON.stringify({ ...source, agents: [{ ...source.agents[0], ...patch }] }));
		assert.throws(() => readWorkflowRecord(directory, "fixture"), /malformed/);
	}
});

test("resume copies recorded replay stats and timing but never invents optional fields for old successful calls", async (t) => {
	const directory = temporary(t);
	const prior = record([agent(0, { prompt: "check", options: { phase: "" }, state: "completed", startedAt: 100, endedAt: 800, tokenCount: 123, toolCount: 4, result: { answer: 42 } })], { state: "stopped" });
	let launches = 0;
	const engine = new WorkflowEngine({ sessionId: "fixture", directory, previous: prior,
		script: 'export const meta={name:"fixture",description:"fixture"}; return await agent("check");', launch: async () => { launches++; return { value: "unexpected" }; } });
	t.after(async () => { await engine.stop(); });
	const settled = await engine.settled;
	assert.equal(launches, 0);
	assert.equal(settled.agents[0].state, "replayed");
	assert.equal(settled.agents[0].startedAt, 100);
	assert.equal(settled.agents[0].endedAt, 800);
	assert.equal(settled.agents[0].tokenCount, 123);
	assert.equal(settled.agents[0].toolCount, 4);
	assert.equal(Object.hasOwn(settled.agents[0], "attempts"), false);
	assert.equal(Object.hasOwn(settled.agents[0], "actualModel"), false);
	assert.equal(Object.hasOwn(settled.agents[0], "pausedMs"), false);
	assert.equal(buildWorkflowView(settled, Date.now()).agents[0].timing.elapsedMs, 700);
	assert.deepEqual(settled.result, { answer: 42 });
	assert.equal(prior.agents[0].state, "completed");
});

interface SuiteLaunch { request: SpawnRequest; signal?: AbortSignal; resolve(value?: unknown): void; }
function suiteFixture(t: TestContext) {
	const directory = temporary(t), id = randomUUID();
	const context = { cwd: directory, sessionManager: { getSessionId: () => id, getSessionDir: () => directory }, isProjectTrusted: () => true } as unknown as ExtensionContext;
	const messages: unknown[] = [];
	const api = { getSettings: () => ({ tachikoma: { workflows: { concurrency: 1 } } }), getActiveTools: () => ["Workflow"], events: { emit: () => {} },
		sendMessage: (value: unknown) => { messages.push(value); } } as unknown as ExtensionAPI;
	const launches: SuiteLaunch[] = [];
	const spawn = async (request: SpawnRequest, _context: ExtensionContext, signal?: AbortSignal): Promise<SpawnResult> => {
		const child: AgentRecord = { version: 1, id: randomUUID(), name: "child", kind: "workflow-agent", backend: "in-process", definitionName: "Explorer", description: request.description,
			model: "actual/model", thinkingLevel: "low", tools: [], cwd: directory, depth: 1, projectTrusted: true, directory, outputFile: join(directory, "output.md"), state: "running",
			startedAt: Date.now(), foreground: true, toolCount: 2, tokenCount: 12 };
		request.workflow?.onProgress({ agentId: child.id, actualModel: child.model, actualEffort: child.thinkingLevel, toolCount: 2, tokenCount: 12, worktree: workspace(directory) });
		return new Promise((resolve) => {
			const finish = (value?: unknown): void => { resolve({ launched: false, record: child, outcome: { status: "completed", text: typeof value === "string" ? value : "done", structuredOutput: value } }); };
			launches.push({ request, signal, resolve: finish });
			const abort = (): void => resolve({ launched: false, record: child, outcome: { status: "stopped", text: "" } });
			signal?.addEventListener("abort", abort, { once: true });
			if (signal?.aborted) abort();
		});
	};
	const agents = { spawn, wake: { send: (callback: () => void) => callback() } } as unknown as AgentSuite;
	const suite = new WorkflowSuite(api, agents);
	suite.bind(context);
	t.after(async () => { await suite.unbind("exit"); });
	return { suite, context, directory, api, agents, launches, messages };
}
const header = 'export const meta={name:"fixture",description:"fixture"};';

test("WorkflowSuite supports concurrent subscribers, duplicate registrations and error-isolated notifications", async (t) => {
	const fixture = suiteFixture(t);
	let first = 0, second = 0, legacy = 0;
	const detachFirst = fixture.suite.subscribe(() => { first++; });
	fixture.suite.subscribe(() => { throw new Error("broken UI"); });
	fixture.suite.subscribe(async () => { throw new Error("broken async UI"); });
	fixture.suite.subscribe(() => { second++; });
	fixture.suite.onChange(() => { throw new Error("superseded UI"); });
	fixture.suite.onChange(() => { legacy++; });
	const run = await fixture.suite.start({ script: header + 'return await agent("wait");' }, fixture.context);
	await waitFor(() => fixture.launches.length === 1, "first child starts");
	assert.ok(first > 0);
	assert.equal(first, second);
	assert.equal(legacy, second);
	detachFirst(); detachFirst();
	const firstAfterDetach = first, before = second;
	assert.equal(fixture.suite.pause(run.id).status, "applied");
	assert.equal(first, firstAfterDetach);
	assert.ok(second > before);
	let duplicate = 0;
	const listener = (): void => { duplicate++; };
	const detachA = fixture.suite.subscribe(listener), detachB = fixture.suite.subscribe(listener);
	fixture.suite.resume(run.id);
	assert.equal(duplicate, 2);
	detachA();
	fixture.suite.pause(run.id);
	assert.equal(duplicate, 3);
	detachB();
	fixture.suite.resume(run.id);
	fixture.launches[0].resolve("finished");
	const settled = await fixture.suite.find(run.id)!.settled;
	assert.equal(settled.state, "completed");
	assert.equal(settled.result, "finished");
	await waitFor(() => fixture.messages.length === 1, "completion delivered despite throwing listener");
});

test("action adapters use run ID and stable execution indices, skip preserves script null results, and retries remain bounded", async (t) => {
	const fixture = suiteFixture(t);
	const run = await fixture.suite.start({ script: header + 'return await parallel(["zero","one","two"],item=>agent(item));' }, fixture.context);
	await waitFor(() => run.agents.length === 3 && fixture.launches.length === 1, "bounded queue");
	assert.equal(fixture.suite.pause(run.id).status, "applied");
	const filtered = buildWorkflowView(run, Date.now(), { live: true }).filters.queued;
	assert.deepEqual(filtered.map((call) => call.index), [1, 2]);
	assert.equal(fixture.suite.skipAgent(run.id, filtered[1].index).status, "applied");
	assert.equal(run.agents[2].stopReason, "skipped");
	assert.equal(run.agents[1].state, "queued");
	assert.equal(fixture.suite.skipAgent(run.id, 999).status, "missing-agent");
	assert.equal(fixture.suite.retryAgent(run.id, 1).status, "non-retryable");
	assert.equal(fixture.suite.retryAgent(run.taskId, 0).status, "missing-run");
	assert.equal(fixture.suite.retryAgent(run.id, 0).status, "applied");
	await waitFor(() => fixture.launches.length === 2, "running child retried");
	assert.equal(run.agents[0].attempts, 2);
	assert.equal(fixture.suite.resume(run.id).status, "applied");
	fixture.launches[1].resolve("ZERO");
	await waitFor(() => fixture.launches.length === 3, "next queued child launches");
	fixture.launches[2].resolve("ONE");
	const settled = await fixture.suite.find(run.id)!.settled;
	assert.equal(settled.state, "completed");
	assert.deepEqual(settled.result, ["ZERO", "ONE", null]);
	assert.equal(settled.agents[2].state, "stopped");
	assert.equal(settled.agents[2].stopReason, "skipped");
	assert.equal(settled.agents[0].actualModel, "actual/model");
	assert.equal(settled.agents[0].actualEffort, "low");
	assert.equal(settled.agents[0].worktree!.state, "retained");
	assert.equal(fixture.suite.retryAgent(run.id, 0).status, "finished");
	assert.equal(fixture.suite.pause(run.id).status, "finished");
	assert.equal((await fixture.suite.stopWorkflow(run.id)).status, "finished");
	assert.doesNotMatch(JSON.stringify(settled.result), /worktree|retained|tachikoma/);
});

test("manual retry permits exactly five restarts and a completed agent cannot be retried within a live run", async (t) => {
	const fixture = suiteFixture(t);
	const run = await fixture.suite.start({ script: header + 'await agent("first"); return await agent("second");' }, fixture.context);
	await waitFor(() => fixture.launches.length === 1, "first attempt");
	for (let retry = 1; retry <= 5; retry++) {
		assert.equal(fixture.suite.retryAgent(run.id, 0).status, "applied");
		await waitFor(() => fixture.launches.length === retry + 1, "retry " + retry);
	}
	assert.equal(run.agents[0].attempts, 6);
	assert.equal(fixture.suite.retryAgent(run.id, 0).status, "non-retryable");
	fixture.launches[5].resolve("FIRST");
	await waitFor(() => fixture.launches.length === 7, "second agent");
	assert.equal(run.agents[0].state, "completed");
	assert.equal(fixture.suite.retryAgent(run.id, 0).status, "non-retryable");
	assert.equal(fixture.suite.skipAgent(run.id, 0).status, "invalid-state");
	fixture.launches[6].resolve("SECOND");
	assert.equal((await fixture.suite.find(run.id)!.settled).state, "completed");
});

test("pause accounting does not kill active work; skip running returns null without changing direct-agent script flow", async (t) => {
	const fixture = suiteFixture(t);
	const run = await fixture.suite.start({ script: header + 'const value=await agent("first"); log(value); return await agent("second");' }, fixture.context);
	await waitFor(() => fixture.launches.length === 1, "first child");
	fixture.suite.pause(run.id);
	assert.equal(fixture.launches[0].signal!.aborted, false);
	assert.equal(typeof run.pausedSince, "number");
	await new Promise((resolve) => setTimeout(resolve, 25));
	fixture.suite.resume(run.id);
	assert.ok(run.pausedMs! >= 20);
	assert.equal(run.pausedSince, undefined);
	assert.ok(run.agents[0].pausedMs! >= 20);
	assert.equal(fixture.suite.skipAgent(run.id, 0).status, "applied");
	await waitFor(() => fixture.launches.length === 2, "script continues after skip");
	assert.equal(run.logs[0].text, "null");
	assert.equal(run.agents[0].stopReason, "skipped");
	assert.equal(run.agents[0].state, "stopped");
	fixture.suite.pause(run.id);
	assert.equal(typeof run.agents[1].pausedSince, "number");
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal((await fixture.suite.stopWorkflow(run.id)).status, "applied");
	assert.equal(run.state, "stopped");
	assert.equal(run.stopReason, "stopped");
	assert.equal(run.agents[1].stopReason, "stopped");
	assert.equal(run.pausedSince, undefined);
	assert.equal(run.agents[1].pausedSince, undefined);
	assert.ok(run.agents[1].pausedMs! >= 15);
});

test("historical engine-less journals are readable but controls are explicitly unavailable; save works on finished records", async (t) => {
	const fixture = suiteFixture(t);
	const id = randomUUID(), directory = join(fixture.directory, "workflows", fixture.context.sessionManager.getSessionId(), id);
	mkdirSync(directory, { recursive: true });
	const historical = record([agent(0, { state: "running" })], { id, taskId: "workflow-" + id, directory, scriptPath: join(directory, "script.js"), sessionId: fixture.context.sessionManager.getSessionId() });
	saveWorkflowRecord(historical);
	writeFileSync(historical.scriptPath, header + 'return await agent("check");');
	fixture.suite.bind(fixture.context);
	assert.equal(fixture.suite.list().find((run) => run.id === id)!.agents[0].state, "running");
	assert.equal(fixture.suite.pause(id).status, "unavailable");
	assert.equal(fixture.suite.resume(id).status, "unavailable");
	assert.equal(fixture.suite.skipAgent(id, 0).status, "unavailable");
	assert.equal(fixture.suite.retryAgent(id, 0).status, "unavailable");
	assert.equal((await fixture.suite.stopWorkflow(id)).status, "unavailable");
	assert.equal(fixture.suite.pause("absent").status, "missing-run");
	assert.equal(fixture.suite.saveWorkflow("absent", "project").status, "missing-run");
	const live = await fixture.suite.start({ script: header + 'return "done";' }, fixture.context);
	await fixture.suite.find(live.id)!.settled;
	const saved = fixture.suite.saveWorkflow(live.id, "project");
	assert.equal(saved.status, "applied");
	if (saved.status === "applied") assert.equal(readFileSync(saved.saved!.path, "utf8"), header + 'return "done";');
	const loaded = fixture.suite.list().find((run) => run.id === id)!;
	assert.equal(loaded.agents[0].attempts, undefined);
});

test("WorkflowSuite shares transcript caches by path and stable index, and snapshot reads never observe disk changes", async (t) => {
	const fixture = suiteFixture(t);
	const run = await fixture.suite.start({ script: header + 'return await agent("wait");' }, fixture.context);
	await waitFor(() => fixture.launches.length === 1, "child transcript");
	const path = join(fixture.directory, "transcript.jsonl");
	run.agents[0].transcriptFile = path;
	writeFileSync(path, JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "first" }] } }) + "\n");
	const source = fixture.suite.transcriptSource(run.id, 0)!;
	assert.equal(fixture.suite.transcriptSource(run.id, 0), source);
	assert.equal(fixture.suite.transcriptSource(run.id, 999), undefined);
	assert.equal(fixture.suite.transcriptSource("absent", 0), undefined);
	assert.equal((await source.refresh()).outcome!.kind, "text");
	const snapshot = source.snapshot();
	rmSync(path);
	assert.equal(source.snapshot(), snapshot);
	assert.equal((await source.refresh()).status, "missing");
	run.agents[0].transcriptFile = join(fixture.directory, "replacement.jsonl");
	assert.notEqual(fixture.suite.transcriptSource(run.id, 0), source);
	await fixture.suite.stopWorkflow(run.id);
});

test("replayed calls without historical end times never acquire a fabricated live duration", () => {
	const source = record([agent(0, { state: "replayed", startedAt: 10, tokenCount: 7 })]);
	assert.deepEqual(buildWorkflowView(source, 999999).agents[0].timing, {});
	assert.equal(source.agents[0].endedAt, undefined);
	const stopped = record([agent(0, { state: "stopped", startedAt: 10 })], { state: "stopped" });
	const history = buildWorkflowView(stopped, 999999);
	assert.deepEqual(history.timing, {});
	assert.deepEqual(history.agents[0].timing, {});
});

test("reload replaces subscribers without detaching live runs and later stages bind to the replacement suite", async (t) => {
	const fixture = suiteFixture(t);
	let oldUpdates = 0, newUpdates = 0;
	fixture.suite.subscribe(() => { oldUpdates++; });
	const run = await fixture.suite.start({ script: header + 'await agent("first"); return await agent("second");' }, fixture.context);
	await waitFor(() => fixture.launches.length === 1, "first child before reload");
	await fixture.suite.unbind("reload");
	const before = oldUpdates;
	const replacement = new WorkflowSuite(fixture.api, fixture.agents);
	replacement.subscribe(() => { newUpdates++; });
	replacement.bind(fixture.context);
	t.after(async () => { await replacement.unbind("exit"); });
	fixture.launches[0].resolve("FIRST");
	await waitFor(() => fixture.launches.length === 2, "later child after reload");
	fixture.launches[1].resolve("SECOND");
	assert.equal((await replacement.find(run.id)!.settled).state, "completed");
	assert.equal(oldUpdates, before);
	assert.ok(newUpdates > 0);
});
