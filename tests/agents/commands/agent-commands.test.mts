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
	defineAgent(join(process.env.PI_CODING_AGENT_DIR!, "agents"), "Explore", ["description: A cheaper explorer", "model: suite-fixture/fixture"]);
	defineAgent(join(process.env.PI_CODING_AGENT_DIR!, "agents"), "internal", ["description: Not for the model", "disable-model-invocation: true"]);
	const output = await fixture.command("/agents");
	assert.match(output, /general-purpose · 内置\n/);
	assert.match(output, /Plan · 内置\n/);
	assert.match(output, /reviewer · 用户（~\/\.pi\/agent\/agents）\n  Reviews a change for bugs/);
	assert.match(output, /Explore · 用户（~\/\.pi\/agent\/agents）\n  A cheaper explorer/, "a user file named like a built-in type replaces it");
	assert.equal(output.match(/^Explore · /gm)?.length, 1);
	assert.doesNotMatch(output, /internal ·/, "types that disable model invocation are not offered");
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
			assert.match(output, /project-only · 项目（\.pi\/agents）\n  Defined by the project/);
			assert.match(output, /reviewer · 项目（\.pi\/agents）\n  The project's reviewer/, "the project's definition replaces the user's of the same name");
		} else {
			assert.doesNotMatch(output, /project-only/);
			assert.match(output, /reviewer · 用户（~\/\.pi\/agent\/agents）\n  The user's reviewer/);
		}
		assert.equal(output.match(/^reviewer · /gm)?.length, 1);
		await fixture.call({ name: "Agent", parameters: { description: "x", prompt: "y", subagent_type: "project-only", run_in_background: false } });
		assert.equal(fixture.toolResults("Agent")[0].isError, !projectTrusted, "the Agent tool offers exactly the types that /agents lists");
	});
}

test("/list-agents and /peers name each agent with the id, type, state and backend to address it by", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	assert.equal(await fixture.command("/list-agents"), "本会话没有 agent。");
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release", name: "waiter" } });
	await waitFor(() => fixture.agentRequests.length === 1, "the agent's first request");
	for (const name of ["/list-agents", "/peers"]) {
		assert.match(await fixture.command(name), /^可以用 id 或名字发消息的 agent：\nwaiter（[0-9a-f]{8}）· general-purpose · running · 进程内 · long task$/);
	}
});

test("/tasks prints the background entries when the UI host cannot show the interactive view", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { mode: "rpc" });
	assert.equal(await fixture.command("/tasks"), "本会话没有后台任务。");
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release", name: "waiter" } });
	await waitFor(() => fixture.agentRequests.length === 1, "the agent's first request");
	assert.match(await fixture.command("/tasks"), /^后台任务：\nwaiter（[0-9a-f]{8}）· general-purpose · running · 进程内 · long task$/);
	await waitFor(() => Array.isArray(fixture.widgets.get("pi-cockpit:agent-panel")), "the panel's plain-text lines");
	assert.deepEqual(fixture.widgets.get("pi-cockpit:agent-panel"), ["running waiter · long task"], "a host without components gets the panel as plain lines");
	fixture.releaseWaiting();
	await waitFor(() => fixture.resultMessages().length === 1, "the agent's result");
	await waitFor(() => !fixture.widgets.has("pi-cockpit:agent-panel"), "the panel to clear once nothing is running");
	assert.match(await fixture.command("/tasks"), /waiter（[0-9a-f]{8}）· general-purpose · completed · 进程内/);
});

test("/agent-backend reports where agents run and whether the Agent tool is enabled", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	assert.equal(await fixture.command("/agent-backend"), [
		"子 agent 和 teammate：进程内",
		"fork 和 workflow 内的 agent：进程内",
		"设置 agents.backend：auto；Herdr 后端不可用（不是 Windows Herdr Core 终端）",
		"Agent 工具：已启用",
	].join("\n"));
	const restricted = await createSuiteFixture(testContext, { tools: ["read"] });
	assert.deepEqual(restricted.activeTools(), ["read"], "a tool list that leaves the agent tools out is respected");
	assert.match(await restricted.command("/agent-backend"), /Agent 工具：未启用（被当前会话的工具设置排除，不会自动开启）/);
});

test("/subtask forks the active branch and returns its result to the original session", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.session.prompt("parent context marker");
	const parentId = fixture.session.sessionManager.getSessionId();
	assert.match(await fixture.command("/subtask read the inherited context"), /已从当前分支启动/);
	await waitFor(() => fixture.resultMessages().length === 1, "the fork result");
	assert.equal(fixture.session.sessionManager.getSessionId(), parentId);
	assert.ok(fixture.agentRequests.some((request) => request.userTexts.includes("parent context marker") && request.userTexts.includes("read the inherited context")));
	assert.deepEqual(fixture.extensionErrors, []);
});

test("/tasks uses the shared task board in an enabled non-terminal host", async (t) => {
	const fixture = await createSuiteFixture(t, { mode: 'rpc', environment: { PI_COCKPIT_AGENT_TEAMS: '1' } });
	assert.equal(await fixture.command('/tasks'), '暂无共享任务。');
	await fixture.call({ name: 'TaskCreate', parameters: { subject: '检查接口', description: '验证公开方法' } });
	assert.match(await fixture.command('/tasks'), /#1 · pending · 检查接口/);
});
