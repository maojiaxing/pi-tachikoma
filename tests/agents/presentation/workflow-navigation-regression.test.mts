/** WF-03/05/08: actual c-key wiring through navigation and the default viewer, in a controlled UI host. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, OverlayHandle } from "@earendil-works/pi-tui";
import type { WorkflowSuite } from "../../../src/agents/workflow-suite.ts";
import type { WorkflowRecord } from "../../../src/agents/core/workflow/run-record.ts";
import type { WorkflowDialog as WorkflowDialogType } from "../../../src/agents/presentation/workflow/dialog.ts";
import type { WorkflowDialogState } from "../../../src/agents/presentation/workflow/dialog-state.ts";
import { createTestHarness } from "../../support/harness.mts";

const harness = createTestHarness();
after(() => harness.dispose());
const base = join(harness.directory, "src/agents/presentation/workflow");
const { showWorkflowDialog }: typeof import("../../../src/agents/presentation/workflow/navigation.ts") = await import(pathToFileURL(join(base, "navigation.ts")).href);
const { WorkflowTranscriptSource }: typeof import("../../../src/agents/presentation/workflow/transcript-source.ts") = await import(pathToFileURL(join(base, "transcript-source.ts")).href);
const { initialWorkflowDialogState }: typeof import("../../../src/agents/presentation/workflow/dialog-state.ts") = await import(pathToFileURL(join(base, "dialog-state.ts")).href);
const { visibleWidth }: typeof import("@earendil-works/pi-tui") = await import(harness.moduleUrl("@earendil-works/pi-tui"));
const theme = { fg: (_key: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;

async function until(predicate: () => boolean): Promise<void> {
	const deadline = Date.now() + 5000;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error("Timed out waiting for the navigation/viewer round trip");
		await delay(5);
	}
}

async function roundTrip(width: number, failViewer = false): Promise<void> {
	const transcriptPath = join(harness.directory, `conversation-${width}-${failViewer}.jsonl`);
	const prompt = Array.from({ length: 80 }, (_, index) => "Prompt row " + index).join("\n");
	writeFileSync(transcriptPath, [
		{ type: "session", version: 3, id: "fixture-session", timestamp: new Date(0).toISOString(), cwd: harness.directory },
		{ type: "message", message: { role: "user", content: prompt } },
		{ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "src/auth.ts" } }] } },
		{ type: "message", message: { role: "toolResult", toolCallId: "read-1", toolName: "read", content: [{ type: "text", text: "FULL_RESULT_END" }] } },
	].map((value) => JSON.stringify(value)).join("\n") + "\n");
	const source = new WorkflowTranscriptSource(transcriptPath);
	assert.equal((await source.refresh()).status, "ready");
	const record: WorkflowRecord = { version: 1, id: "run-navigation", taskId: "workflow-navigation", sessionId: "fixture-session", ownerPid: 1,
		meta: { name: "route-review", description: "Inspect auth", phases: ["Review"] }, directory: harness.directory, scriptPath: join(harness.directory, "script.js"),
		state: "running", startedAt: 1000, args: null, logs: [], agents: [
			{ index: 10, label: "first", prompt: "First", phase: "Review", state: "queued", options: {}, toolCount: 0, tokenCount: 0 },
			{ index: 42, label: "selected-auth", prompt, phase: "Review", state: "running", options: {}, toolCount: 1, tokenCount: 100, startedAt: 1000, transcriptFile: transcriptPath },
		] };
	const listeners = new Set<() => void>();
	const actions: string[] = [];
	const suite = { list: () => [record], find: () => ({ record }), transcriptSource: (id: string, index: number) => id === record.id && index === 42 ? source : undefined,
		subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
		pause: () => { actions.push("pause"); }, resume: () => { actions.push("resume"); }, stopWorkflow: () => { actions.push("stopWorkflow"); },
		skipAgent: () => { actions.push("skipAgent"); }, retryAgent: () => { actions.push("retryAgent"); }, saveWorkflow: () => { actions.push("saveWorkflow"); } } as unknown as WorkflowSuite;
	const externalListener = (): void => {};
	const detachExternal = suite.subscribe(externalListener);
	const order: string[] = [], notifications: string[] = [];
	let viewerOpened = false, restored = false, inspectorOpened = false;
	let inspectorState: WorkflowDialogState | undefined;
	const initialState: WorkflowDialogState = { ...initialWorkflowDialogState("run-navigation:phase:Review", 42), level: "agent", focus: "detail", expanded: true, detailScroll: 5 };
	const context = { hasUI: true, mode: "tui", ui: { notify: (message: string) => notifications.push(message), select: async () => undefined } } as unknown as ExtensionContext;
	const ui = context.ui as unknown as { custom: (factory: (...args: unknown[]) => unknown, options?: { onHandle?(handle: OverlayHandle): void }) => Promise<unknown> };
	ui.custom = async (factory, options) => {
		const nested = inspectorOpened;
		if (!nested) inspectorOpened = true;
		let finished = false;
		let result: unknown;
		const component = await factory({ terminal: { rows: 40 }, mode: "fullscreen", requestRender() {} }, theme, {}, (value: unknown) => { finished = true; result = value; }) as Component & { dispose?(): void };
		options?.onHandle?.({ setHidden(hidden: boolean) { order.push(hidden ? "hidden" : "shown"); if (!hidden) restored = true; } } as OverlayHandle);
		try {
			if (nested) {
				viewerOpened = true;
				order.push("viewer");
				if (failViewer) throw new Error("navigation viewer mount failed");
				const top = component.render(width);
				assert.ok(top.some((line) => line.includes("selected-auth")));
				for (const line of top) assert.ok(visibleWidth(line) <= width);
				component.handleInput?.("\x1b[F"); // End in the default read-only viewer.
				assert.match(component.render(width).join("\n"), /FULL_RESULT_END/);
				component.handleInput?.("\x03");
				assert.equal(finished, true, "Ctrl+C closes only the conversation");
			} else {
				const inspector = component as WorkflowDialogType;
				// File verification is async: wait for the inspector's actual capability, not an arbitrary delay.
				await until(() => inspector.render(1000).slice(-2).join(" ").includes("c conversation"));
				const before = inspector.render(width);
				for (const line of before) assert.ok(visibleWidth(line) <= width);
				inspectorState = structuredClone(inspector.getState());
				assert.equal(inspectorState.selectedAgent, 42);
				assert.equal(inspectorState.detailScroll, 5);
				assert.equal(listeners.size, 2, "the inspector and unrelated subscriber coexist");
				inspector.handleInput("c");
				await until(() => viewerOpened && restored);
				assert.deepEqual(inspector.getState(), inspectorState);
				const returned = inspector.render(width);
				assert.equal(returned[0], before[0], "the same workflow/phase returns");
				assert.equal(returned.length, before.length);
				for (const line of returned) assert.ok(visibleWidth(line) <= width);
				inspector.handleInput("\x03");
				assert.equal(finished, true, "Ctrl+C closes the inspector");
			}
			return result;
		} finally { component.dispose?.(); }
	};
	try {
		await showWorkflowDialog(suite, record.id, context, { initialState });
		assert.deepEqual(order, ["hidden", "viewer", "shown"]);
		assert.deepEqual(actions, [], "conversation and inspector close do not stop/retry/skip the workflow");
		assert.equal(listeners.size, 1, "closing the inspector releases only its own subscription");
		assert.ok(listeners.has(externalListener));
		if (failViewer) assert.ok(notifications.some((message) => message.includes("navigation viewer mount failed")));
		else assert.deepEqual(notifications, []);
	} finally { detachExternal(); }
	assert.equal(listeners.size, 0);
}

for (const width of [120, 80, 40]) {
	test(`c-key default conversation round trip preserves phase/index/focus/scroll at ${width} columns (stub UI host)`, async () => roundTrip(width));
}
test("c-key viewer mount error restores the inspector without stopping the run (stub UI host)", async () => roundTrip(80, true));
