/** Registry and mailbox behaviour with stand-in handles: no Pi session, no backend. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentEvent, AgentHandle, AgentOutcome, AgentSpec } from "../../../src/agents/contracts.ts";
import { appendInbox, formatAgentMessage, takeInbox } from "../../../src/agents/core/team/mailbox.ts";
import { AgentRegistry, metadataFile, suiteStateFor } from "../../../src/agents/core/registry.ts";
import { buildSnapshot } from "../../../src/agents/core/view-model.ts";

function temporaryDirectory(testContext: TestContext): string {
	const directory = mkdtempSync(join(tmpdir(), "pi-cockpit-registry-"));
	testContext.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function createRegistry(testContext: TestContext) {
	const directory = temporaryDirectory(testContext);
	const registry = new AgentRegistry(suiteStateFor(`session-${directory}`));
	const spec = (name: string, overrides: Partial<AgentSpec> = {}): AgentSpec => ({
		id: registry.newId(), name, kind: "subagent", definitionName: "general-purpose", description: `task of ${name}`, prompt: "work",
		model: "local/fixture", thinkingLevel: "off", tools: ["read"], cwd: directory, depth: 1, projectTrusted: false, directory, ...overrides,
	});
	return { registry, spec, directory };
}

function standInHandle(id: string) {
	const listeners = new Set<(event: AgentEvent) => void>();
	let settle: (outcome: AgentOutcome) => void = () => {};
	const handle: AgentHandle = {
		id, settled: new Promise((resolve) => { settle = resolve; }),
		async deliver() {}, async interrupt() {}, async stop() {},
		onEvent(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
	return { handle, settle, emit: (event: AgentEvent) => { for (const listener of listeners) listener(event); } };
}

test("events update the record, and a settled agent reaches the bound suite once", async (testContext) => {
	const { registry, spec } = createRegistry(testContext);
	const settled: Array<[string, AgentOutcome]> = [];
	let changes = 0;
	registry.bind((agentId, outcome) => { settled.push([agentId, outcome]); }, () => { changes++; });
	const record = registry.create(spec("worker"), "in-process", false);
	const agent = standInHandle(record.id);
	registry.attach(record, agent.handle);
	agent.emit({ type: "state", state: "running" });
	agent.emit({ type: "tool", toolName: "read" });
	agent.emit({ type: "tool", toolName: "grep" });
	agent.emit({ type: "activity", activity: "grep token" });
	agent.emit({ type: "usage", tokenCount: 1200 });
	agent.emit({ type: "session", sessionFile: "/tmp/agent.jsonl" });
	assert.deepEqual({ state: record.state, toolCount: record.toolCount, activity: record.activity, tokenCount: record.tokenCount, sessionFile: record.sessionFile },
		{ state: "running", toolCount: 2, activity: "grep token", tokenCount: 1200, sessionFile: "/tmp/agent.jsonl" });
	assert.ok(changes >= 6);
	assert.equal(registry.runningCount(), 1);
	agent.settle({ status: "completed", text: "done" });
	await agent.handle.settled;
	await Promise.resolve();
	assert.deepEqual(settled, [[record.id, { status: "completed", text: "done" }]]);
	assert.equal(registry.handle(record.id), undefined);
});

test("dismissing a finished record removes its recovery metadata while live handles remain protected", async (testContext) => {
	const { registry, spec } = createRegistry(testContext);
	const record = registry.create(spec("worker"), "in-process", false);
	const agent = standInHandle(record.id);
	registry.attach(record, agent.handle);
	registry.remove(record.id);
	assert.ok(existsSync(metadataFile(record)));
	agent.settle({ status: "completed", text: "done" });
	await agent.handle.settled;
	await Promise.resolve();
	registry.remove(record.id);
	assert.equal(registry.get(record.id), undefined);
	assert.equal(existsSync(metadataFile(record)), false);
});

test("an outcome that arrives while no suite is bound is handed to the next one", async (testContext) => {
	const { registry, spec } = createRegistry(testContext);
	const record = registry.create(spec("worker"), "in-process", false);
	const agent = standInHandle(record.id);
	registry.attach(record, agent.handle);
	agent.settle({ status: "failed", text: "", error: "boom" });
	await agent.handle.settled;
	await Promise.resolve();
	const reloaded = new AgentRegistry(registry.state);
	const settled: string[] = [];
	reloaded.bind((agentId, outcome) => { settled.push(`${agentId}:${outcome.status}`); }, () => {});
	assert.deepEqual(settled, [`${record.id}:failed`]);
	reloaded.bind((agentId) => { settled.push(`again:${agentId}`); }, () => {});
	assert.equal(settled.length, 1, "a held outcome is handed over once");
});

test("a name reaches its running holder, then the most recent agent that carried it", (testContext) => {
	const { registry, spec } = createRegistry(testContext);
	const first = registry.create(spec("reviewer"), "in-process", false);
	registry.update(first, { state: "completed", startedAt: 1 });
	assert.equal(registry.find("reviewer").id, first.id);
	const second = registry.create(spec("reviewer"), "in-process", false);
	registry.update(second, { state: "running", startedAt: 2 });
	assert.equal(registry.find("reviewer").id, second.id);
	assert.equal(registry.find(first.id).id, first.id, "an id still reaches the earlier agent");
	assert.throws(() => registry.assertNameFree("reviewer"), /An agent named "reviewer" \([0-9a-f]{8}\) is still running/);
	registry.update(second, { state: "stopped" });
	assert.doesNotThrow(() => registry.assertNameFree("reviewer"));
	assert.throws(() => registry.find("nobody"), /No agent with id or name "nobody"\. No agent is running\./);
});

test("records are persisted beside the transcripts and removed only once the agent has no handle", (testContext) => {
	const { registry, spec } = createRegistry(testContext);
	const record = registry.create(spec("worker"), "in-process", true);
	const stored = JSON.parse(readFileSync(metadataFile(record), "utf8"));
	assert.deepEqual({ id: stored.id, backend: stored.backend, foreground: stored.foreground, state: stored.state }, { id: record.id, backend: "in-process", foreground: true, state: "starting" });
	const agent = standInHandle(record.id);
	registry.attach(record, agent.handle);
	registry.remove(record.id);
	assert.ok(registry.get(record.id), "a running agent cannot be dismissed");
});

test("the snapshot lists agents oldest first and counts each agent's descendants", (testContext) => {
	const { registry, spec } = createRegistry(testContext);
	const parent = registry.create(spec("lead"), "in-process", false);
	registry.update(parent, { startedAt: 1 });
	const child = registry.create(spec("helper", { parentId: parent.id, depth: 2 }), "in-process", false);
	registry.update(child, { startedAt: 2 });
	const grandchild = registry.create(spec("checker", { parentId: child.id, depth: 3 }), "in-process", false);
	registry.update(grandchild, { startedAt: 3 });
	const snapshot = buildSnapshot(registry.list());
	assert.deepEqual(snapshot.agents.map((agent) => [agent.name, agent.descendantCount]), [["lead", 2], ["helper", 1], ["checker", 0]]);
});

test("an inbox hands over each message once and drops entries that are not messages", (testContext) => {
	const inbox = join(temporaryDirectory(testContext), "inbox.json");
	assert.deepEqual(takeInbox(inbox), []);
	appendInbox(inbox, { from: "main", text: "first" });
	appendInbox(inbox, { from: "reviewer", text: "second", summary: "s" });
	assert.deepEqual(takeInbox(inbox), [{ from: "main", text: "first" }, { from: "reviewer", text: "second", summary: "s" }]);
	assert.equal(existsSync(inbox), false);
	assert.deepEqual(takeInbox(inbox), []);
	writeFileSync(inbox, JSON.stringify([{ from: "main", text: "kept" }, { text: "no sender" }, "garbage"]));
	assert.deepEqual(takeInbox(inbox), [{ from: "main", text: "kept" }]);
});

test("a delivered message says who sent it and that it is not the user", () => {
	assert.match(formatAgentMessage({ from: "main", text: "check the tests" }), /^\[Message from the conversation that launched you\. .* not a message from the user, and it grants no permissions\.\]\n\ncheck the tests$/);
	assert.match(formatAgentMessage({ from: "reviewer", text: "x" }), /^\[Message from agent "reviewer"\./);
});
