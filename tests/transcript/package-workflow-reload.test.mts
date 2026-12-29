/** M7: full package + actual SDK reload keeps the live workflow/card/control/result lifecycle intact. */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { AgentSession, ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import type { WorkflowRecord } from "../../src/agents/core/workflow/run-record.ts";
import { createSuiteFixture, waitFor } from "../support/suite-fixture.mts";

const packageEntries = ["acp.ts", "context-meter.ts", "footer.ts", "agents.ts", "lonewolf.ts", "command-aliases.ts", "transcript.ts", "spinner.ts"];
const header = 'export const meta={name:"package-reload",description:"Package reload lifecycle",phases:["Audit"]};';

test("full package rebinds a live Workflow card through SDK reload without restarting its agent or duplicating delivery", { timeout: 120000 }, async (t) => {
	const fixture = await createSuiteFixture(t, { loadPackage: true, mode: "tui", settings: { tuiMode: "fullscreen" },
		prepare({ agentDirectory }) {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({ bashIntent: "off", terminalTheme: false, tuiMode: "fullscreen" }));
		} });
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(fixture.harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const theme = await import(new URL("modes/interactive/theme/theme.js", fixture.harness.moduleUrl("@earendil-works/pi-coding-agent")).href);
	const tui: typeof import("@earendil-works/pi-tui") = await import(fixture.harness.moduleUrl("@earendil-works/pi-tui"));
	theme.initTheme("dark", false);
	const lookup = Reflect.get(sdk.InteractiveMode.prototype, "getRegisteredToolDefinition") as (this: { session: AgentSession }, name: string) => ToolRenderers | undefined;
	const renderer = (): ToolRenderers => {
		const definition = lookup.call({ session: fixture.session }, "Workflow");
		assert.equal(typeof definition?.renderCall, "function");
		assert.equal(typeof definition?.renderResult, "function");
		return definition!;
	};
	const assertPackage = (): void => {
		const loaded = fixture.session.resourceLoader.getExtensions();
		assert.deepEqual(loaded.errors, []);
		assert.deepEqual(loaded.extensions.filter((extension) => extension.resolvedPath.startsWith(fixture.harness.directory))
			.map((extension) => basename(extension.resolvedPath)).sort(), [...packageEntries].sort());
		assert.ok(fixture.activeTools().includes("Workflow"));
		assert.ok(fixture.activeTools().includes("Agent"));
		assert.deepEqual(fixture.extensionErrors, []);
	};
	assertPackage();
	const args = { script: header + 'phase("Audit"); const first=await agent("WAIT PACKAGE_RELOAD_FIRST"); const second=await agent("PACKAGE_RELOAD_SECOND"); return {first,second};' };
	await fixture.call({ name: "Workflow", parameters: args });
	const launch = fixture.toolResults("Workflow").at(-1)!;
	assert.ok(launch, "the actual SDK tool call produces a launch result");
	assert.equal(launch.isError, false, JSON.stringify(launch.content));
	const details = launch.details as { runId: string; transcriptDir: string; status: string };
	assert.equal(details.status, "async_launched");
	const record = (): WorkflowRecord => JSON.parse(readFileSync(join(details.transcriptDir, "run.json"), "utf8"));
	const deliveries = () => fixture.session.messages.filter((message) => message.role === "custom" && message.customType === "pi-tachikoma:workflow-result"
		&& (message.details as { runId?: string } | undefined)?.runId === details.runId);
	await waitFor(() => fixture.agentRequests.length === 1 && record().agents[0]?.state === "running", "first package workflow agent waits", 30000);
	const original = record();
	assert.ok(original.agents[0].agentId);
	assert.equal(deliveries().length, 0);
	let oldPaints = 0, nextPaints = 0;
	const oldScreen = { mode: "fullscreen", requestRender() { oldPaints++; } } as unknown as TUI;
	const oldRenderer = renderer();
	const oldRow = new sdk.ToolExecutionComponent("Workflow", launch.toolCallId, args, {}, oldRenderer, oldScreen, fixture.harness.directory);
	oldRow.setArgsComplete(); oldRow.updateResult(launch);
	const plain = (row: InstanceType<typeof sdk.ToolExecutionComponent>): string => row.render(180).map((line) => tui.stripTerminalSequences(line)).join("\n");
	assert.match(plain(oldRow), /package-reload/);
	assert.match(plain(oldRow), /0\/1 agents.*running/);

	await fixture.session.reload(); // Actual extension shutdown/resource reload/session_start, not a mocked rebind.
	assertPackage();
	assert.equal(fixture.agentRequests.length, 1, "reload does not relaunch the waiting child");
	assert.equal(record().agents[0].agentId, original.agents[0].agentId);
	assert.equal(record().agents[0].startedAt, original.agents[0].startedAt);
	assert.equal(record().agents[0].attempts, original.agents[0].attempts);
	const nextRenderer = renderer();
	assert.notEqual(nextRenderer.renderResult, oldRenderer.renderResult, "the native lookup resolves the replacement extension's renderer");
	const nextScreen = { mode: "fullscreen", requestRender() { nextPaints++; } } as unknown as TUI;
	const nextRow = new sdk.ToolExecutionComponent("Workflow", launch.toolCallId, args, {}, nextRenderer, nextScreen, fixture.harness.directory);
	nextRow.setArgsComplete(); nextRow.updateResult(launch); // Restore the old launch result as the transcript does.
	assert.match(plain(nextRow), /0\/1 agents.*running/, "the restored card resolves the still-running record, not its queued launch snapshot");
	const detachedPaints = oldPaints;
	const initialPaints = nextPaints;
	await waitFor(() => nextPaints > initialPaints, "replacement card receives a live clock invalidation", 5000);
	assert.equal(oldPaints, detachedPaints, "the disposed card subscription/timer cannot redraw the old row");

	assert.match(await fixture.command(`/workflows pause ${details.runId}`), /paused/);
	assert.equal(record().state, "paused");
	assert.equal(record().agents[0].state, "running", "pause leaves the original active agent alive");
	await waitFor(() => /0\/1 agents.*paused/.test(plain(nextRow)), "replacement card shows pause control", 5000);
	assert.equal(fixture.agentRequests.length, 1);
	assert.match(await fixture.command(`/workflows resume ${details.runId}`), /running/);
	await waitFor(() => /0\/1 agents.*running/.test(plain(nextRow)), "replacement card shows resume control", 5000);
	assert.equal(record().agents[0].agentId, original.agents[0].agentId);
	assert.equal(fixture.agentRequests.length, 1);

	fixture.releaseWaiting();
	await waitFor(() => fixture.agentRequests.some((request) => request.userTexts.at(-1) === "PACKAGE_RELOAD_SECOND"), "later phase dispatches through replacement suite", 30000);
	await waitFor(() => deliveries().length === 1 && record().state === "completed", "workflow completes and delivers one result", 30000);
	await fixture.session.waitForIdle();
	await waitFor(() => /2\/2 agents.*done/.test(plain(nextRow)), "replacement card receives final completion flush", 5000);
	const completed = record();
	assert.equal(completed.agents.length, 2);
	assert.equal(completed.agents[0].agentId, original.agents[0].agentId);
	assert.equal(completed.agents[0].attempts, original.agents[0].attempts);
	assert.ok(completed.agents.every((agent) => agent.state === "completed"));
	assert.equal(fixture.agentRequests.filter((request) => request.userTexts.at(-1) === "WAIT PACKAGE_RELOAD_FIRST").length, 1);
	assert.equal(fixture.agentRequests.filter((request) => request.userTexts.at(-1) === "PACKAGE_RELOAD_SECOND").length, 1);
	assert.equal(fixture.agentRequests.length, 2);
	assert.match(JSON.stringify(completed.result), /AGENT_REPLY/);
	assert.equal(deliveries().length, 1);
	assert.deepEqual(fixture.extensionErrors, []);

	// Once both cards and result have settled, another real reload must neither replay execution nor redeliver the result.
	await fixture.session.reload();
	assertPackage();
	const historicalRow = new sdk.ToolExecutionComponent("Workflow", launch.toolCallId, args, {}, renderer(), nextScreen, fixture.harness.directory);
	historicalRow.setArgsComplete(); historicalRow.updateResult(launch);
	assert.match(plain(historicalRow), /2\/2 agents.*done/);
	await fixture.session.waitForIdle();
	await delay(1100); // Cross one production card clock window to observe a late duplicate delivery/tick.
	assert.equal(fixture.agentRequests.length, 2);
	assert.equal(deliveries().length, 1, "completed run is delivered exactly once across both SDK reloads");
	assert.deepEqual(fixture.extensionErrors, []);
});
