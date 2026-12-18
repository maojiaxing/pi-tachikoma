/** The former sequential workflow view is migrated into presentation/workflow components. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { WorkflowRecord } from "../../../src/agents/core/workflow/run-record.ts";
import type { WorkflowDialogSuite } from "../../../src/agents/presentation/workflow/dialog.ts";
import { createTestHarness } from "../../support/harness.mts";

const harness = createTestHarness(); after(() => harness.dispose()); harness.copyExtension("agents.ts", "agents.ts");
const { WorkflowDialog, WorkflowRunList }: typeof import("../../../src/agents/presentation/workflow/dialog.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/presentation/workflow/dialog.ts")).href);
const { hasUltracode }: typeof import("../../../src/agents/commands/workflow-commands.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/commands/workflow-commands.ts")).href);
const theme = { fg: (_key: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;
function record(id = "run-1", state: WorkflowRecord["state"] = "running"): WorkflowRecord {
	return { version: 1, id, taskId: "workflow-" + id, sessionId: "session", ownerPid: 1, state, directory: "/fixture", scriptPath: "/fixture/script.js", args: null, startedAt: 1000,
		meta: { name: "audit-routes", description: "Audit auth", phases: ["Discover", "Audit", "Verify"] }, logs: [{ at: 1000, text: "Found 41 routes" }],
		agents: [{ index: 7, label: "auth", prompt: "Read auth", phase: "Audit", state: "running", options: { agentType: "Explorer" }, toolCount: 4, tokenCount: 8200, startedAt: 1000, attempts: 2 }] };
}
function suite(runs: WorkflowRecord[], live = true): WorkflowDialogSuite {
	return { list: () => runs, find: () => live ? {} as NonNullable<ReturnType<WorkflowDialogSuite["find"]>> : undefined, subscribe: () => () => {}, transcriptSource: () => undefined };
}
async function settle(): Promise<void> { for (let step = 0; step < 8; step++) await Promise.resolve(); }

test("single run opens fixed two-pane phases and an agent detail with the latest log", () => {
	const view = new WorkflowDialog({ suite: suite([record()]), runId: "run-1", theme, terminalRows: () => 40, now: () => 73000, onClose() {} });
	const overview = view.render(110);
	assert.match(overview.join("\n"), /Workflow audit-routes/); assert.match(overview.join("\n"), /Found 41 routes/);
	assert.match(overview[3], /Phases.*┬.*Agents/);
	view.handleInput("\x1b[B"); view.handleInput("\r");
	const details = view.render(110);
	assert.match(details[3], /Agents.*Prompt \/ Activity \/ Outcome/);
	view.handleInput("\x1b[C"); assert.equal(view.getState().focus, "detail");
	view.dispose();
});

test("migrated keys use x stop workflow, s skip, r retry, S save and Ctrl+C close", async () => {
	const events: string[] = [];
	const view = new WorkflowDialog({ suite: suite([record()]), runId: "run-1", theme, onClose: () => events.push("close"), actions: {
		stopWorkflow: (id) => { events.push("stop " + id); }, skipAgent: (id, index) => { events.push(`skip ${id} ${index}`); },
		retryAgent: (id, index) => { events.push(`retry ${id} ${index}`); }, saveWorkflow: (id) => { events.push("save " + id); } } });
	view.handleInput("\x1b[B"); view.handleInput("\r");
	for (const key of ["x", "s", "r", "S"]) { view.handleInput(key); await settle(); }
	view.handleInput("\x03");
	assert.deepEqual(events, ["stop run-1", "skip run-1 7", "retry run-1 7", "save run-1", "close"]);
	view.dispose();
});

test("historical running journals are read-only and several runs retain picker selection", async () => {
	const runs = [record(), record("run-2", "paused")]; const events: string[] = [];
	const view = new WorkflowDialog({ suite: suite(runs, false), runId: "run-1", theme, onClose() {} });
	assert.doesNotMatch(view.render(200).slice(-2).join("\n"), /stop workflow|retry|skip|pause/);
	view.dispose();
	const list = new WorkflowRunList({ suite: suite(runs), theme, onOpen: (id) => events.push(id), onClose() {}, actions: { saveWorkflow: (id) => { events.push("save " + id); } } });
	list.handleInput("\x1b[B"); list.handleInput("\r"); list.refresh(); assert.equal(list.getSelection(), "run-2");
	list.handleInput("s"); await settle(); assert.deepEqual(events, ["run-2", "save run-2"]); list.dispose();
});

test("ultracode still matches only an explicit whole keyword outside code quotes", () => {
	assert.equal(hasUltracode("ultracode: audit routes"), true); assert.equal(hasUltracode("use ULTRACODE now"), true);
	assert.equal(hasUltracode("example `ultracode`"), false); assert.equal(hasUltracode("not-ultracode-tool"), false); assert.equal(hasUltracode("ultracodex"), false);
});
