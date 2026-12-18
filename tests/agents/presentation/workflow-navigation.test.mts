/** Workflow command launches, picker/navigation and Save retain the original model/session behavior. */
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
const path = (name: string) => pathToFileURL(join(harness.directory, "src/agents", name)).href;
const { registerWorkflowCommands }: typeof import("../../../src/agents/commands/workflow-commands.ts") = await import(path("commands/workflow-commands.ts"));
const { showWorkflowRuns, workflowNavigationActions }: typeof import("../../../src/agents/presentation/workflow/navigation.ts") = await import(path("presentation/workflow/navigation.ts"));
const theme = { fg: (_key: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;
function run(id = "r1"): WorkflowRecord { return { version: 1, id, taskId: "workflow-" + id, sessionId: "s", ownerPid: 1, state: "running", directory: "/fixture", scriptPath: "/fixture/script.js", args: null, startedAt: 1000,
	meta: { name: "review", description: "Inspect routes", phases: ["Review"] }, logs: [], agents: [] }; }
function fixture(runs: WorkflowRecord[] = [run()]) {
	const commands = new Map<string, { handler(args: string, ctx: ExtensionContext): Promise<void> }>();
	const handlers = new Map<string, Array<(...args: unknown[]) => void>>(); const notifications: string[] = [], entries: unknown[] = [], modelMessages: unknown[] = [], events: string[] = [];
	const listeners = new Set<() => void>(); let choice: string | undefined;
	const api = { registerCommand: (name: string, definition: { handler(args: string, ctx: ExtensionContext): Promise<void> }) => commands.set(name, definition),
		on: (name: string, callback: (...args: unknown[]) => void) => { const current = handlers.get(name) ?? []; current.push(callback); handlers.set(name, current); },
		getSettings: () => ({}), getActiveTools: () => ["Workflow"], getCommands: () => [], appendEntry: (customType: string, data: unknown) => entries.push({ customType, data }),
		sendMessage: (message: unknown) => modelMessages.push(message), getThinkingLevel: () => "high", setThinkingLevel() {} } as unknown as ExtensionAPI;
	const suite = { list: () => runs, summary: () => runs.length ? "runs" : "No workflow runs.", find: () => undefined, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); }, transcriptSource: () => undefined,
		start: async () => { if (!runs[0]) throw new Error("Saved workflow failed to launch"); return runs[0]; }, saved: () => [{ name: "saved-review", script: { meta: { description: "Saved review" } } }],
		pause: (id: string) => { events.push("pause " + id); return { status: "applied" }; }, resume: (id: string) => { events.push("resume " + id); return { status: "applied" }; }, stopWorkflow: async (id: string) => { events.push("stop " + id); return { status: "applied" }; },
		saveWorkflow: (id: string, source: string) => { events.push(`save ${id} ${source}`); return { status: "applied", saved: { name: "saved-review", path: "/fixture/saved-review.js" } }; } } as unknown as WorkflowSuite;
	const context = { hasUI: true, mode: "tui", ui: { notify: (message: string) => notifications.push(message), setWidget() {}, select: async () => choice },
		sessionManager: { getSessionId: () => "s" } } as unknown as ExtensionContext;
	const emit = (name: string, ctx = context) => { for (const callback of handlers.get(name) ?? []) callback({}, ctx); };
	return { api, suite, context, commands, entries, events, modelMessages, notifications, listeners, emit, choice: (next: string | undefined) => { choice = next; } };
}

test("command launches append the same durable entry without sending an extra model message", async () => {
	const f = fixture(); registerWorkflowCommands(f.api, f.suite); f.emit("session_start");
	assert.equal(f.commands.has("deep-research"), false, "there is no implicit research command");
	await f.commands.get("saved-review")!.handler("args", f.context);
	assert.equal(f.entries.length, 1); assert.equal(f.modelMessages.length, 0);
	const entry = f.entries[0] as { customType: string; data: { runId: string; record: WorkflowRecord } };
	assert.equal(entry.customType, "pi-tachikoma:workflow-entry"); assert.equal(entry.data.runId, "r1"); assert.deepEqual(entry.data.record, run());
	assert.notEqual(entry.data.record, f.suite.list()[0], "launch entry is a durable snapshot, not a mutable runtime reference");
	assert.equal(f.listeners.size, 1); f.emit("session_shutdown"); assert.equal(f.listeners.size, 0);
});

test("workflow pause/resume/stop subcommands retain stable run/task IDs and Save chooses Project/User", async () => {
	const f = fixture(); registerWorkflowCommands(f.api, f.suite); f.emit("session_start");
	for (const command of ["pause workflow-r1", "resume r1", "stop r1"]) await f.commands.get("workflows")!.handler(command, f.context);
	assert.deepEqual(f.events, ["pause r1", "resume r1", "stop r1"]);
	let saved = 0; const actions = workflowNavigationActions(f.suite, f.context, () => { saved++; });
	f.choice("Project"); await actions.saveWorkflow!("r1"); f.choice("User"); await actions.saveWorkflow!("r1"); f.choice(undefined); await actions.saveWorkflow!("r1");
	assert.equal(saved, 2); assert.deepEqual(f.events.slice(-2), ["save r1 project", "save r1 user"]); assert.match(f.notifications.at(-1)!, /Saved \/saved-review/);
	f.emit("session_shutdown");
});

test("one run opens an inspector directly; multiple runs open a picker and restore its selection on return", async () => {
	const f = fixture(); const screens: string[] = []; const cursors: string[] = []; let step = 0;
	const ui = f.context.ui as unknown as { custom: (factory: (...args: unknown[]) => Component) => Promise<void> };
	ui.custom = async (factory) => {
		const component = factory({ terminal: { rows: 40 }, requestRender() {} }, theme, {}, () => {}) as Component & { dispose?(): void; getSelection?(): string };
		screens.push(component.render(160).join("\n"));
		if (step === 1) { component.handleInput?.("\x1b[B"); step++; component.handleInput?.("\r"); for (let count = 0; count < 20; count++) await Promise.resolve(); cursors.push(component.getSelection?.() ?? ""); }
		else { step++; component.handleInput?.("\x03"); }
		component.dispose?.();
	};
	await showWorkflowRuns(f.suite, f.context);
	assert.match(screens[0], /Workflow review/); assert.doesNotMatch(screens[0], /^Workflows\n/);
	f.suite.list().push(run("r2")); await showWorkflowRuns(f.suite, f.context);
	assert.match(screens[1], /^Workflows\n/); assert.match(screens[2], /Workflow review/); assert.deepEqual(cursors, ["r2"]);
	assert.equal(f.listeners.size, 0);
});

test("empty, print/RPC status and workflow launch failures provide clear feedback without UI side effects", async () => {
	const f = fixture([]); registerWorkflowCommands(f.api, f.suite);
	const context = { ...f.context, mode: "print", hasUI: false } as ExtensionContext;
	await f.commands.get("workflows")!.handler("", context); assert.equal(f.notifications[0], "No workflow runs.");
	f.emit("session_start", context);
	await f.commands.get("saved-review")!.handler("args", context); assert.equal(f.notifications.at(-1), "Saved workflow failed to launch");
	f.emit("session_shutdown", context);
	assert.equal(f.entries.length, 0); assert.equal(f.modelMessages.length, 0); assert.equal(f.listeners.size, 0);
});
