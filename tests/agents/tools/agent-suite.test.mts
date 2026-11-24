/** The unified agent tools through the real Pi SDK, with agents running in process against a scripted local provider. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSuiteFixture, textOf, waitFor } from "../../support/suite-fixture.mts";

test("the session delegates through Agent, SendMessage, TaskStop and ListAgents, and no core_* tool remains", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	const active = fixture.activeTools();
	for (const name of ["Agent", "SendMessage", "TaskStop", "ListAgents"]) assert.ok(active.includes(name), `${name} is active`);
	assert.deepEqual(active.filter((name) => name.startsWith("core_")), []);
	await fixture.call();
	assert.match(fixture.parentSystemPrompts[0], /subagent_type[\s\S]*general-purpose[\s\S]*Explore[\s\S]*Plan/);
});

test("a foreground Agent call at the depth limit returns its result without allowing further delegation", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { environment: { PI_COCKPIT_MAX_SUBAGENT_DEPTH: "1" } });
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
	assert.match(textOf(fixture.resultMessages()[0].content), /Agent "surveyor" \([0-9a-f]{8}, general-purpose\) completed\.[\s\S]*AGENT_REPLY 1: survey the code/);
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
	assert.match(textOf(fixture.toolResults("ListAgents")[0].content), /waiter \([0-9a-f]{8}\) · general-purpose · running · long task/);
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
	const fixture = await createSuiteFixture(testContext, { environment: { PI_COCKPIT_MAX_CONCURRENT_SUBAGENTS: "1" } });
	await fixture.call({ name: "Agent", parameters: { description: "x", prompt: "y", subagent_type: "nonexistent" } });
	const [unknown] = fixture.toolResults("Agent");
	assert.equal(unknown.isError, true);
	assert.match(textOf(unknown.content), /Unknown agent type "nonexistent"\. Available types: general-purpose, Explore, Plan\./);
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release" } });
	await fixture.call({ name: "Agent", parameters: { description: "second", prompt: "second task" } });
	const refused = fixture.toolResults("Agent").at(-1);
	assert.ok(refused);
	assert.equal(refused.isError, true);
	assert.match(textOf(refused.content), /Concurrent subagent limit reached \(1\)\. Do not retry now/);
});
