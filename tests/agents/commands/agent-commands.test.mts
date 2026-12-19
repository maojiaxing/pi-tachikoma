/** The agent suite's slash commands, run through a real Pi session. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSuiteFixture, waitFor } from "../../support/suite-fixture.mts";

function defineAgent(directory: string, name: string, frontmatter: string[], body = "Fixture agent type."): void {
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, `${name}.md`), ["---", `name: ${name}`, ...frontmatter, "---", body].join("\n"));
}

test("/agents lists built-in and user agent types with where each comes from", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	defineAgent(join(process.env.PI_CODING_AGENT_DIR!, "agents"), "reviewer", ["description: Reviews a change for bugs"]);
	defineAgent(join(process.env.PI_CODING_AGENT_DIR!, "agents"), "Explorer", ["description: A cheaper explorer", "model: suite-fixture/fixture"]);
	defineAgent(join(process.env.PI_CODING_AGENT_DIR!, "agents"), "internal", ["description: Not for the model", "disable-model-invocation: true"]);
	const output = await fixture.command("/agents");
	assert.match(output, /^Agent types \(\d+\):\n(?:.*\n)*?  Generalist  ·  built-in\n/);
	assert.match(output, /^  Planner  ·  built-in\n/m);
	assert.match(output, /^  reviewer  ·  user \(~\/\.pi\/agent\/agents\)\n    Reviews a change for bugs$/m);
	assert.match(output, /^  Explorer  ·  user \(~\/\.pi\/agent\/agents\)\n    A cheaper explorer$/m, "a user file named like a built-in type replaces it");
	assert.equal(output.match(/^  Explorer  ·  /gm)?.length, 1);
	assert.doesNotMatch(output, /internal  ·/, "types that disable model invocation are not offered");
	assert.match(output, /\n\nAsk Pi to create or update agent types for you, or edit the files directly:\n  • \.pi\/agents\/ +\(this project, when trusted\)\n  • \.agents\/bots\/ +\(this project, when trusted\)\n  • ~\/\.pi\/agent\/agents\/ +\(all projects\)$/);
	assert.equal(fixture.agentRequests.length, 0, "a command does not start a model turn");
});

// Project trust is Pi's decision; the suite adds no rule of its own to it.
for (const projectTrusted of [true, false]) {
	test(`project agent definitions follow Pi's own trust decision for the project: ${projectTrusted ? "trusted" : "not trusted"}`, async (testContext) => {
		const fixture = await createSuiteFixture(testContext, { projectTrusted });
		defineAgent(join(process.env.PI_CODING_AGENT_DIR!, "agents"), "reviewer", ["description: The user's reviewer"]);
		defineAgent(join(fixture.harness.directory, ".pi", "agents"), "reviewer", ["description: The project's reviewer"]);
		defineAgent(join(fixture.harness.directory, ".pi", "agents"), "project-only", ["description: Defined by the project"]);
		const output = await fixture.command("/agents");
		if (projectTrusted) {
			assert.match(output, /^  project-only  ·  project \(\.pi\/agents\)\n    Defined by the project$/m);
			assert.match(output, /^  reviewer  ·  project \(\.pi\/agents\)\n    The project's reviewer$/m, "the project's definition replaces the user's of the same name");
		} else {
			assert.doesNotMatch(output, /project-only/);
			assert.match(output, /^  reviewer  ·  user \(~\/\.pi\/agent\/agents\)\n    The user's reviewer$/m);
		}
		assert.equal(output.match(/^  reviewer  ·  /gm)?.length, 1);
		await fixture.call({ name: "Agent", parameters: { description: "x", prompt: "y", subagent_type: "project-only", run_in_background: false } });
		assert.equal(fixture.toolResults("Agent")[0].isError, !projectTrusted, "the Agent tool offers exactly the types that /agents lists");
	});
}

for (const projectTrusted of [true, false]) {
	test(`project .agents/bots definitions follow Pi's own trust decision and override .pi/agents: ${projectTrusted ? "trusted" : "not trusted"}`, async (testContext) => {
		const fixture = await createSuiteFixture(testContext, { projectTrusted });
		defineAgent(join(fixture.harness.directory, ".pi", "agents"), "shared", ["description: From .pi/agents"]);
		defineAgent(join(fixture.harness.directory, ".agents", "bots"), "shared", ["description: From .agents/bots"]);
		defineAgent(join(fixture.harness.directory, ".agents", "bots"), "bots-only", ["description: Defined in .agents/bots"]);
		const output = await fixture.command("/agents");
		if (projectTrusted) {
			assert.match(output, /^  shared  ·  project \(\.agents\/bots\)\n    From \.agents\/bots$/m);
			assert.match(output, /^  bots-only  ·  project \(\.agents\/bots\)\n    Defined in \.agents\/bots$/m);
			assert.doesNotMatch(output, /project \(\.pi\/agents\)/);
		} else {
			assert.doesNotMatch(output, /bots-only/);
			assert.doesNotMatch(output, /shared/);
		}
		await fixture.call({ name: "Agent", parameters: { description: "x", prompt: "y", subagent_type: "bots-only", run_in_background: false } });
		assert.equal(fixture.toolResults("Agent")[0].isError, !projectTrusted, "the Agent tool offers exactly the types that /agents lists");
	});
}

test("/list-agents and /peers name each agent with the id, type, state and backend to address it by", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	assert.equal(await fixture.command("/list-agents"), "No subagents or teammates.");
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release", name: "waiter" } });
	await waitFor(() => fixture.agentRequests.length === 1, "the agent's first request");
	for (const name of ["/list-agents", "/peers"]) {
		assert.match(await fixture.command(name), /^Agents \(1\):\n  \[running\]  ·  waiter \([0-9a-f]{8}\)  ·  Generalist  ·  in-process  ·  long task$/);
	}
});

test("/tasks prints the background entries when the UI host cannot show the interactive view", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { mode: "rpc" });
	assert.equal(await fixture.command("/tasks"), "No tasks currently running");
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release", name: "waiter" } });
	await waitFor(() => fixture.agentRequests.length === 1, "the agent's first request");
	assert.match(await fixture.command("/tasks"), /^Background agents \(1\):\n  \[running\]  ·  waiter \([0-9a-f]{8}\)  ·  Generalist  ·  in-process  ·  long task$/);
	await waitFor(() => Array.isArray(fixture.widgets.get("pi-tachikoma:agent-panel")), "the panel's plain-text lines");
	assert.deepEqual(fixture.widgets.get("pi-tachikoma:agent-panel"), ["running waiter · long task"], "a host without components gets the panel as plain lines");
	fixture.releaseWaiting();
	await waitFor(() => fixture.resultMessages().length === 1, "the agent's result");
	await waitFor(() => !fixture.widgets.has("pi-tachikoma:agent-panel"), "the panel to clear once nothing is running");
	assert.match(await fixture.command("/tasks"), /^  \[completed\]  ·  waiter \([0-9a-f]{8}\)  ·  Generalist  ·  in-process/m);
});

test("agent list commands do not create UI state or model calls in print mode", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { mode: "print" });
	// Pi print mode supplies a no-op notify; these commands must not claim to print stdout.
	for (const command of ["/agents", "/list-agents", "/peers", "/tasks"]) {
		assert.equal(await fixture.command(command), "");
	}
	assert.equal(fixture.widgets.size, 0);
	assert.equal(fixture.parentSystemPrompts.length, 0);
});

test("a reopened conversation restores completed agent history and permits a fresh foreground run", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "saved history", prompt: "finish", name: "saved", run_in_background: false } });
	const state = globalThis as unknown as { __piTachikomaAgentSuites: Map<string, { records: Map<string, { id: string; sessionFile?: string }> }> };
	const sessionId = fixture.session.sessionId;
	const old = [...state.__piTachikomaAgentSuites.get(sessionId)!.records.values()][0];
	state.__piTachikomaAgentSuites.delete(sessionId);
	await fixture.session.reload();
	assert.match(await fixture.command("/list-agents"), new RegExp(`saved \\(${old.id}\\)`));
	await fixture.call({ name: "SendMessage", parameters: { to: old.id, message: "continue after restart" } });
	await waitFor(() => fixture.agentRequests.some((request) => request.userTexts.some((text) => text.includes("continue after restart"))), "restored saved conversation");
});

test("legacy persisted Herdr process records restore as read-only stopped and cannot be resumed", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	const sessionId = fixture.session.sessionId;
	const directory = join(fixture.session.sessionManager.getSessionDir(), "subagents", sessionId);
	mkdirSync(directory, { recursive: true });
	const legacyId = "deadbeef";
	writeFileSync(join(directory, `agent-${legacyId}.meta.json`), JSON.stringify({
		version: 1, id: legacyId, name: "legacy-worker", kind: "subagent", backend: "herdr",
		definitionName: "Generalist", description: "old process job", model: "suite-fixture/fixture",
		thinkingLevel: "off", tools: ["read"], cwd: fixture.harness.directory, depth: 1, projectTrusted: false,
		directory, outputFile: join(directory, `agent-${legacyId}.output.md`),
		state: "running", startedAt: 1, foreground: false, toolCount: 0, tokenCount: 0,
	}));
	const state = globalThis as unknown as { __piTachikomaAgentSuites: Map<string, unknown> };
	state.__piTachikomaAgentSuites.delete(sessionId);
	await fixture.session.reload();
	const list = await fixture.command("/list-agents");
	assert.match(list, /\[stopped\]  ·  legacy-worker \(deadbeef\)  ·  Generalist  ·  herdr \(legacy\)  ·  old process job/);
	await fixture.call({ name: "SendMessage", parameters: { to: legacyId, message: "try resume" } });
	const sendResult = fixture.toolResults("SendMessage").at(-1);
	assert.equal(sendResult?.isError, true);
	assert.match(JSON.stringify(sendResult?.content), /legacy Herdr process record and cannot be resumed/);
});

test("/subtask forks the active branch and returns its result to the original session", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { settings: { tachikoma: { agents: { defaultModel: "missing/model" } } } });
	await fixture.session.prompt("parent context marker");
	const parentId = fixture.session.sessionManager.getSessionId();
	assert.match(await fixture.command("/subtask read the inherited context"), /^⑂ forked \S+ \([0-9a-f]{8}\)$/);
	await waitFor(() => fixture.resultMessages().length === 1, "the fork result");
	assert.equal(fixture.session.sessionManager.getSessionId(), parentId);
	assert.ok(fixture.agentRequests.some((request) => request.userTexts.includes("parent context marker") && request.userTexts.includes("read the inherited context")));
	assert.deepEqual(fixture.extensionErrors, []);
});

test("/tasks uses the shared task board in an enabled non-terminal host", async (t) => {
	const fixture = await createSuiteFixture(t, { mode: 'rpc', environment: { PI_TACHIKOMA_AGENT_TEAMS: '1' } });
	assert.equal(await fixture.command('/tasks'), 'No tasks found');
	await fixture.call({ name: 'TaskCreate', parameters: { subject: '检查接口', description: '验证公开方法' } });
	assert.match(await fixture.command('/tasks'), /^Tasks \(1\):\n  \[pending\]  ·  #1 检查接口$/);
});
