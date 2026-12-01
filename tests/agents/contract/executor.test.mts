/** The AgentExecutor contract, run against the production in-process factory.
 * SDK sessions and local scripted models: no external model accounts, no delegated test agents.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentEvent, AgentExecutor, AgentRecord, AgentSpec } from "../../../src/agents/contracts.ts";
import { createSuiteFixture, waitFor } from "../../support/suite-fixture.mts";

async function fixture(t: TestContext) {
	let context: ExtensionContext | undefined;
	const parent = await createSuiteFixture(t, { otherExtension(api) {
		api.on("session_start", (_event, current) => { context = current; });
	} });
	const harness = parent.harness;
	const root = fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"));
	const source = pathToFileURL(join(root, "..", "..", "src", "agents", "backends", "in-process", "executor.ts")).href;
	const executor: AgentExecutor = (await import(source)).createInProcessExecutor();
	assert.ok(context);
	const directory = join(harness.directory, "contract-agents"); mkdirSync(directory);
	const spec: AgentSpec = { id: "a1b2c3d4", name: "contract-child", kind: "subagent", definitionName: "general-purpose", description: "Contract child", prompt: "WAIT contract first turn", model: "suite-fixture/fixture", thinkingLevel: "off", tools: ["read"], cwd: harness.directory, directory, depth: 1, maxDepth: 1, projectTrusted: false, omitContextFiles: true };
	const finish = async () => { parent.releaseWaiting(); };
	t.after(async () => { await executor.closed?.(); });
	return { executor, context, spec, parent, finish };
}

test("in-process: executor start/event/unsubscribe/completion contract", async (t) => {
	const f = await fixture(t);
	assert.equal(f.executor.backend, "in-process");
	const handle = await f.executor.start(f.spec, f.context); assert.equal(handle.id, f.spec.id);
	const events: AgentEvent[] = []; const unsubscribe = handle.onEvent((event) => events.push(event));
	await waitFor(() => events.some((event) => event.type === "session") && events.some((event) => event.type === "state"), "late subscriber sees transcript and state");
	const eventCount = events.length; unsubscribe();
	await f.finish(); const outcome = await handle.settled;
	assert.equal(outcome.status, "completed"); assert.ok(outcome.text.length > 0);
	assert.equal(events.length, eventCount, "unsubscribe removes observer");
	assert.equal(await handle.settled, outcome, "settled promise is stable");
	await assert.rejects(handle.deliver({ from: "main", text: "too late" }), /already finished/);
	await handle.stop(); await handle.stop();
});

test("in-process: delivery/interrupt/stop contract", async (t) => {
	const f = await fixture(t); const handle = await f.executor.start(f.spec, f.context);
	const events: AgentEvent[] = []; handle.onEvent((event) => events.push(event));
	await handle.deliver({ from: "contract-peer", text: "WAIT peer payload", summary: "Peer delivery" });
	await waitFor(() => f.parent.agentRequests.length > 0, "SDK child provider starts");
	await handle.interrupt();
	await waitFor(() => events.some((event) => event.type === "state" && event.state === "interrupted"), "interrupted session remains open");
	let settled = false; void handle.settled.then(() => { settled = true; }); await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(settled, false, "interrupt does not dispose the agent");
	await handle.stop(); assert.equal((await handle.settled).status, "stopped");
	await handle.stop(); await assert.rejects(handle.deliver({ from: "main", text: "after stop" }), /already finished/);
});

test("in-process: resume preserves id and prior transcript; missing transcript fails closed", async (t) => {
	const f = await fixture(t); const handle = await f.executor.start(f.spec, f.context);
	let sessionFile: string | undefined; handle.onEvent((event) => { if (event.type === "session") sessionFile = event.sessionFile; });
	await f.finish(); await handle.settled; assert.ok(sessionFile);
	const record: AgentRecord = { ...f.spec, version: 1, backend: "in-process", state: "completed", startedAt: Date.now(), foreground: false, toolCount: 0, tokenCount: 0, sessionFile, outputFile: join(f.spec.directory, "result.md") };
	await assert.rejects(f.executor.resume({ ...record, sessionFile: undefined }, { from: "main", text: "resume" }, f.context), /no saved conversation/);
	const resumed = await f.executor.resume(record, { from: "peer", text: "contract resumed turn" }, f.context);
	assert.equal(resumed.id, handle.id);
	const outcome = await resumed.settled; assert.equal(outcome.status, "completed");
	const texts = f.parent.agentRequests.at(-1)!.userTexts.join("\n"); assert.match(texts, /WAIT contract first turn/); assert.match(texts, /contract resumed turn/);
});
