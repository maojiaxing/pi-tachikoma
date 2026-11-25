/** One AgentExecutor contract, run against both production factories.
 * SDK sessions/local scripted models on in-process; a deterministic owned-terminal transport on Herdr.
 * No external model accounts, no real Core, no delegated test agents.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentEvent, AgentExecutor, AgentHandle, AgentRecord, AgentSpec, BackendKind } from "../../../src/agents/contracts.ts";
import { createSuiteFixture, waitFor } from "../../support/suite-fixture.mts";
import { createExecutorHost } from "../../support/executor-host.mts";
import { readLaunch } from "../../../src/agents/backends/herdr/protocol.ts";

async function fixture(t: TestContext, backend: BackendKind) {
	let context: ExtensionContext | undefined;
	const host = backend === "herdr" ? await createExecutorHost(t) : undefined;
	const parent = host ?? await createSuiteFixture(t, { otherExtension(api) {
		api.on("session_start", (_event, current) => { context = current; });
	} });
	const harness = parent.harness;
	const root = fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"));
	const source = (name: string) => pathToFileURL(join(root, "..", "..", "src", "agents", "backends", name, "executor.ts")).href;
	const executor: AgentExecutor = host
		? (await import(source("herdr"))).createHerdrExecutor((await import(source("herdr"))).createHerdrHost(host.api))
		: (await import(source("in-process"))).createInProcessExecutor();
	context = host?.context ?? context;
	assert.ok(context);
	const directory = join(harness.directory, "contract-agents"); mkdirSync(directory);
	const spec: AgentSpec = { id: "a1b2c3d4", name: "contract-child", kind: "subagent", definitionName: "general-purpose", description: "Contract child", prompt: "WAIT contract first turn", model: host ? "core-host/fixture" : "suite-fixture/fixture", thinkingLevel: "off", tools: ["read"], cwd: harness.directory, directory, depth: 1, maxDepth: 1, projectTrusted: false, omitContextFiles: true };
	const latestLaunch = () => { assert.ok(host); return host.launches.at(-1)!; };
	const finish = async (status: "completed" | "failed" = "completed") => {
		if (host) host.finish(latestLaunch(), status);
		else { assert.ok("releaseWaiting" in parent); parent.releaseWaiting(); }
	};
	t.after(async () => { await executor.closed?.(); });
	return { executor, context, spec, host, parent, finish, latestLaunch };
}

for (const backend of ["in-process", "herdr"] as const) {
	const options = { skip: backend === "herdr" && process.platform !== "win32" ? "Non-Windows Herdr implementation unavailable" : false };
	test(`${backend}: executor start/event/unsubscribe/completion contract`, options, async (t) => {
		const f = await fixture(t, backend);
		assert.equal(f.executor.backend, backend);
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

	test(`${backend}: delivery/interrupt/stop contract`, options, async (t) => {
		const f = await fixture(t, backend); const handle = await f.executor.start(f.spec, f.context);
		const events: AgentEvent[] = []; handle.onEvent((event) => events.push(event));
		await handle.deliver({ from: "contract-peer", text: "WAIT peer payload", summary: "Peer delivery" });
		if (f.host) {
			const inbox = readFileSync(f.latestLaunch().inboxFile!, "utf8"); assert.match(inbox, /contract-peer/); assert.match(inbox, /WAIT peer payload/);
		} else {
			assert.ok("agentRequests" in f.parent); const parent = f.parent; await waitFor(() => parent.agentRequests.length > 0, "SDK child provider starts");
		}
		await handle.interrupt();
		if (f.host) assert.ok(f.host.commands.some((command) => command.argumentsList[0] === "keys" && command.argumentsList.at(-1) === "esc"));
		else await waitFor(() => events.some((event) => event.type === "state" && event.state === "interrupted"), "interrupted session remains open");
		let settled = false; void handle.settled.then(() => { settled = true; }); await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(settled, false, "interrupt does not dispose the agent");
		const stopped = handle.stop();
		if (f.host) { await waitFor(() => f.host!.commands.some((command) => command.argumentsList[0] === "kill"), "owned terminal stop"); f.host.finish(f.latestLaunch(), "cancelled"); }
		await stopped; assert.equal((await handle.settled).status, "stopped");
		await handle.stop(); await assert.rejects(handle.deliver({ from: "main", text: "after stop" }), /already finished/);
	});

	test(`${backend}: resume preserves id and prior transcript; missing transcript fails closed`, options, async (t) => {
		const f = await fixture(t, backend); const handle = await f.executor.start(f.spec, f.context);
		let sessionFile: string | undefined; handle.onEvent((event) => { if (event.type === "session") sessionFile = event.sessionFile; });
		await f.finish(); await handle.settled; assert.ok(sessionFile);
		const record: AgentRecord = { ...f.spec, version: 1, backend, state: "completed", startedAt: Date.now(), foreground: false, toolCount: 0, tokenCount: 0, sessionFile, outputFile: join(f.spec.directory, "result.md") };
		await assert.rejects(f.executor.resume({ ...record, sessionFile: undefined }, { from: "main", text: "resume" }, f.context), /no saved conversation/);
		const resumed = await f.executor.resume(record, { from: "peer", text: "contract resumed turn" }, f.context);
		assert.equal(resumed.id, handle.id);
		if (f.host) { assert.equal(f.latestLaunch().sessionFile, sessionFile); assert.equal(readLaunch(`${sessionFile}.core.json`).ownerSessionId, f.context.sessionManager.getSessionId()); await f.finish(); }
		const outcome = await resumed.settled; assert.equal(outcome.status, "completed");
		if (!f.host) { assert.ok("agentRequests" in f.parent); const texts = f.parent.agentRequests.at(-1)!.userTexts.join("\n"); assert.match(texts, /WAIT contract first turn/); assert.match(texts, /contract resumed turn/); }
	});
}
