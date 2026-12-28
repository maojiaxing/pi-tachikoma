/** The unified agent tools through the real Pi SDK, with agents running in process against a scripted local provider. */
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { metadataFile, suiteStateFor } from "../../../src/agents/core/registry.ts";
import { createSuiteFixture, textOf, waitFor } from "../../support/suite-fixture.mts";

test("the session delegates through Agent, SendMessage, TaskStop and ListAgents, and no core_* tool remains", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	const active = fixture.activeTools();
	for (const name of ["Agent", "SendMessage", "TaskStop", "ListAgents"]) assert.ok(active.includes(name), `${name} is active`);
	assert.deepEqual(active.filter((name) => name.startsWith("core_")), []);
	await fixture.call();
	assert.match(fixture.parentSystemPrompts[0], /subagent_type[\s\S]*Generalist[\s\S]*Explorer[\s\S]*Planner/);
});

test("subagent defaults accept aliases, but explicit models and inherit take precedence", async (t) => {
	const fixture = await createSuiteFixture(t, {
		settings: { tachikoma: { agents: { defaultModel: "fast", modelAliases: { fast: "suite-fixture/small" } } } },
		flags: { agents: JSON.stringify({ reviewer: { model: "inherit" } }) },
	});
	const parameters = { description: "inspect", prompt: "inspect", run_in_background: false };
	async function check(options: Record<string, string>, expected: string) {
		await fixture.call({ name: "Agent", parameters: { ...parameters, ...options } });
		const result = fixture.toolResults("Agent").at(-1)!;
		assert.equal(result.isError, false, textOf(result.content));
		assert.equal((result.details as { resolvedModel: string }).resolvedModel, expected);
	}
	await check({}, "suite-fixture/small");
	await check({ model: "inherit" }, "suite-fixture/fixture");
	await check({ subagent_type: "reviewer" }, "suite-fixture/fixture");
	await check({ subagent_type: "reviewer", model: "fast" }, "suite-fixture/small");
	assert.equal(fixture.session.model?.id, "fixture");
});

test("an unavailable subagent default fails rather than falling back to the parent", async (t) => {
	const fixture = await createSuiteFixture(t, { environment: { PI_TACHIKOMA_SUBAGENT_MODEL: "missing/model" } });
	await fixture.call({ name: "Agent", parameters: { description: "inspect", prompt: "inspect" } });
	const [result] = fixture.toolResults("Agent");
	assert.equal(result.isError, true);
	assert.match(textOf(result.content), /Unknown model "missing\/model"/);
	assert.equal(fixture.agentRequests.length, 0);
});

test("a foreground Agent call at the depth limit returns its result without allowing further delegation", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { environment: { PI_TACHIKOMA_MAX_SUBAGENT_DEPTH: "1" } });
	await fixture.call({ name: "Agent", parameters: { description: "greet", prompt: "DELEGATE then say hello", run_in_background: false } });
	assert.deepEqual(fixture.extensionErrors, []);
	const [result] = fixture.toolResults("Agent");
	assert.equal(result.isError, false, textOf(result.content));
	assert.match(textOf(result.content), /AGENT_REPLY 2: DELEGATE then say hello/);
	assert.equal((result.details as { status: string }).status, "completed");
	assert.equal(fixture.resultMessages().length, 0, "a waited-for agent sends no separate result message");
	assert.equal(fixture.agentRequests.length, 2);
	assert.match(fixture.agentRequests[1].toolResultTexts[0], /Agent/, "the nested Agent call was answered, not executed");
	assert.equal(fixture.toolResults("Agent").length, 1, "no second agent was started from inside the agent");
});

test("a background Agent call returns at once and its result wakes the parent exactly once", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "survey", prompt: "survey the code", name: "surveyor" } });
	const [launched] = fixture.toolResults("Agent");
	assert.equal((launched.details as { status: string }).status, "async_launched");
	assert.match(textOf(launched.content), /running in the background/);
	await waitFor(() => fixture.resultMessages().length === 1, "the result message");
	await fixture.session.waitForIdle();
	assert.match(textOf(fixture.resultMessages()[0].content), /Agent "surveyor" \([0-9a-f]{8}, Generalist\) completed\.[\s\S]*AGENT_REPLY 1: survey the code/);
	assert.equal(fixture.session.getLastAssistantText(), "PARENT_ACK", "the result started a parent turn");
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(fixture.resultMessages().length, 1);
});

test("SendMessage continues a finished agent with its earlier conversation", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "survey", prompt: "survey the code", name: "surveyor" } });
	await waitFor(() => fixture.resultMessages().length === 1, "the first result");
	await fixture.session.waitForIdle();
	await fixture.call({ name: "SendMessage", parameters: { to: "surveyor", message: "now check the tests" } });
	const [sent] = fixture.toolResults("SendMessage");
	assert.equal(sent.isError, false, textOf(sent.content));
	assert.match(textOf(sent.content), /resumed in the background/);
	await waitFor(() => fixture.resultMessages().length === 2, "the second result");
	const resumed = fixture.agentRequests.at(-1);
	assert.ok(resumed);
	assert.equal(resumed.userTexts.length, 2, "the resumed run sees the first task and the new message");
	assert.match(resumed.userTexts[0], /survey the code/);
	assert.match(resumed.userTexts[1], /not a message from the user[\s\S]*now check the tests/);
});

test("TaskStop ends a running agent without a result message, and ListAgents reports it", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release", name: "waiter" } });
	await waitFor(() => fixture.agentRequests.length === 1, "the agent's first request");
	await fixture.call({ name: "ListAgents", parameters: {} });
	assert.match(textOf(fixture.toolResults("ListAgents")[0].content), /waiter \([0-9a-f]{8}\) · Generalist · running · long task/);
	await fixture.call({ name: "TaskStop", parameters: { task_id: "waiter" } });
	const [stopped] = fixture.toolResults("TaskStop");
	assert.equal(stopped.isError, false, textOf(stopped.content));
	assert.match(textOf(stopped.content), /Agent "waiter" \([0-9a-f]{8}\) was stopped\./);
	await fixture.call({ name: "ListAgents", parameters: {} });
	assert.match(textOf(fixture.toolResults("ListAgents")[1].content), /waiter .* · stopped · /);
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(fixture.resultMessages().length, 0);
});

test("SendMessage steers a running agent instead of starting a second run", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release", name: "waiter" } });
	await waitFor(() => fixture.agentRequests.length === 1, "the agent's first request");
	await fixture.call({ name: "SendMessage", parameters: { to: "waiter", message: "also report the count" } });
	assert.match(textOf(fixture.toolResults("SendMessage")[0].content), /Message delivered to agent "waiter"/);
	fixture.releaseWaiting();
	await waitFor(() => fixture.resultMessages().length === 1, "the steered agent's result");
	assert.equal(fixture.agentRequests.length, 2, "the queued message became a second request of the same run");
	assert.match(fixture.agentRequests[1].userTexts.at(-1) ?? "", /also report the count/);
});

test("unknown agent types and a full concurrency limit are refused with usable errors", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { environment: { PI_TACHIKOMA_MAX_CONCURRENT_SUBAGENTS: "1" } });
	await fixture.call({ name: "Agent", parameters: { description: "x", prompt: "y", subagent_type: "nonexistent" } });
	const [unknown] = fixture.toolResults("Agent");
	assert.equal(unknown.isError, true);
	assert.match(textOf(unknown.content), /Unknown agent type "nonexistent"\. Available types: Generalist, Explorer, Planner\./);
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release" } });
	await fixture.call({ name: "Agent", parameters: { description: "second", prompt: "second task" } });
	const refused = fixture.toolResults("Agent").at(-1);
	assert.ok(refused);
	assert.equal(refused.isError, true);
	assert.match(textOf(refused.content), /Concurrent subagent limit reached \(1\)\. Do not retry now/);
});

test("the delegation tools are called by the model itself, never from another tool such as a codemode script", async (testContext) => {
	let exposures: Record<string, string | undefined> = {};
	const fixture = await createSuiteFixture(testContext, {
		otherExtension(extensionApi) {
			extensionApi.on("session_start", () => { exposures = Object.fromEntries(extensionApi.getAllTools().map((tool) => [tool.name, tool.exposure])); });
			extensionApi.registerTool({
				name: "script_probe", label: "Script probe", description: "Calls Agent the way a script would", parameters: { type: "object", properties: {} },
				async execute(_toolCallId, _parameters, _signal, _onUpdate, context) {
					const outcome = await context.executeTool("Agent", { description: "from a script", prompt: "do it", run_in_background: false });
					return { ...outcome.result, isError: outcome.isError };
				},
			});
		},
	});
	for (const name of ["Agent", "SendMessage", "TaskStop", "Workflow"]) assert.equal(exposures[name], "model-only", name);
	await fixture.call({ name: "script_probe", parameters: {} });
	assert.equal(fixture.toolResults("script_probe")[0].isError, true, textOf(fixture.toolResults("script_probe")[0].content));
	assert.equal(fixture.agentRequests.length, 0, "no agent was started from inside another tool");
});

test("a waited-for Agent call reports the agent's activity and counts while it runs", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	const updates: Array<{ status?: string; activity?: string; totalToolUseCount?: number; name?: string }> = [];
	fixture.session.subscribe((event) => { if (event.type === "tool_execution_update" && event.toolName === "Agent") updates.push(event.partialResult.details); });
	fixture.setAgentResponder((request) => request.toolResultTexts.length ? "READ_DONE" : [{ name: "read", parameters: { path: "missing.txt" } }]);
	await fixture.call({ name: "Agent", parameters: { description: "inspect", prompt: "inspect the file", name: "inspector", run_in_background: false } });
	assert.deepEqual(fixture.extensionErrors, []);
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /READ_DONE/);
	assert.ok(updates.length > 0, "the call sent no update");
	assert.ok(updates.every((update) => update.status === "running" && update.name === "inspector"));
	assert.ok(updates.some((update) => update.totalToolUseCount === 1 && /read/.test(update.activity ?? "")), JSON.stringify(updates));
});

test("an ACP cancel signal file stops a running background agent and marks stoppedByUser", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for cancel", name: "cancellable" } });
	const [launched] = fixture.toolResults("Agent");
	const details = launched.details as { agentId: string; outputFile: string };
	const dir = dirname(details.outputFile);
	const metaFile = join(dir, `agent-${details.agentId}.meta.json`);
	const cancelFile = join(dir, `agent-${details.agentId}.cancel`);
	writeFileSync(cancelFile, JSON.stringify({ agentId: details.agentId }));
	await waitFor(() => {
		if (!existsSync(metaFile)) return false;
		const record = JSON.parse(readFileSync(metaFile, "utf8")) as { state?: string; stoppedByUser?: boolean };
		return record.state === "stopped" && record.stoppedByUser === true;
	}, "subagent stopped via cancel signal");
	assert.equal(existsSync(cancelFile), false);
});

test("SendMessage ignores stale and unversioned ACP cancels but honors the current run after reload", async (t) => {
	const fixture = await createSuiteFixture(t);
	await fixture.call({ name: "Agent", parameters: { description: "first", prompt: "finish", run_in_background: false } });
	const { agentId, outputFile } = fixture.toolResults("Agent")[0].details as { agentId: string; outputFile: string };
	const path = join(dirname(outputFile), `agent-${agentId}`);
	const read = () => JSON.parse(readFileSync(`${path}.meta.json`, "utf8"));
	const first = read();
	assert.match(first.runId, /^[\da-f-]{36}$/);
	const cancel = (runId?: string) => writeFileSync(`${path}.cancel`, JSON.stringify({ agentId, sessionId: agentId, runId, requestedAt: Date.now() }));
	const consumed = () => waitFor(() => !existsSync(`${path}.cancel`), "consumption of cancel file");
	cancel();
	await fixture.call({ name: "SendMessage", parameters: { to: agentId, message: "WAIT for cancel" } });
	await consumed();
	const current = read();
	assert.equal(current.state, "running");
	assert.match(current.runId, /^[\da-f-]{36}$/);
	assert.notEqual(current.runId, first.runId);
	await fixture.session.reload();
	for (const stale of [first.runId, undefined]) {
		cancel(stale);
		await consumed();
		assert.equal(read().state, "running");
	}
	cancel(current.runId);
	await waitFor(() => read().state === "stopped", "current run cancelled");
	assert.equal(read().stoppedByUser, true);
	assert.equal(read().cancelledByParent, undefined);
});

test("aborting a parent marks only its stopped foreground descendants and still permits resume", async (t) => {
	const fixture = await createSuiteFixture(t);
	const state = suiteStateFor(fixture.session.sessionId);
	await fixture.call({ name: "Agent", parameters: { description: "unrelated", prompt: "WAIT in background" } });
	fixture.setAgentResponder(({ userTexts, toolResultTexts }) => userTexts.at(-1) === "delegate" && !toolResultTexts.length
		? [{ name: "Agent", parameters: { description: "nested", prompt: "WAIT in child" } }] : undefined);
	const call = fixture.call({ name: "Agent", parameters: { description: "parent", prompt: "delegate", run_in_background: false } });
	await waitFor(() => fixture.agentRequests.some((request) => request.userTexts.includes("WAIT in child")), "nested foreground child");
	await fixture.session.abort();
	await call;
	const [background, parent, child] = [...state.records.values()];
	const read = (record: typeof parent) => JSON.parse(readFileSync(metadataFile(record), "utf8"));
	assert.equal(read(background).state, "running");
	assert.equal(read(background).cancelledByParent, undefined);
	for (const record of [parent, child]) {
		assert.equal(read(record).state, "stopped");
		assert.equal(read(record).cancelledByParent, true);
		assert.equal(read(record).stoppedByUser, undefined);
	}
	const { runId, sessionFile } = parent;
	const resume = () => fixture.call({ name: "SendMessage", parameters: { to: parent.id, message: "continue" } });
	parent.sessionFile = undefined;
	await resume();
	assert.equal(fixture.toolResults("SendMessage")[0].isError, true);
	assert.equal(read(parent).runId, runId);
	assert.equal(read(parent).cancelledByParent, true);
	parent.sessionFile = sessionFile;
	await resume();
	assert.equal(fixture.toolResults("SendMessage")[1].isError, false);
	assert.notEqual(read(parent).runId, runId);
	assert.equal(read(parent).cancelledByParent, undefined);
});
