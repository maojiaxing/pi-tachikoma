/** Teams exercised through public Pi tools with a deterministic local provider. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSuiteFixture, textOf, waitFor } from "../../support/suite-fixture.mts";

const BOARD_TOOLS = ["TaskCreate", "TaskUpdate", "TaskGet", "TaskList"];

test("team tools are opt-in and respect an explicit parent tool set", async (t) => {
	const disabled = await createSuiteFixture(t, { environment: { PI_TACHIKOMA_AGENT_TEAMS: "0" } });
	assert.ok(BOARD_TOOLS.every((name) => !disabled.activeTools().includes(name)));
	const enabled = await createSuiteFixture(t, { environment: { PI_TACHIKOMA_AGENT_TEAMS: "1" }, tools: ["Agent", "read"] });
	assert.deepEqual(enabled.activeTools().sort(), ["Agent", "read"], "Teams must not turn on tools excluded by --tools");
});

test("idle teammates keep their conversation, exchange messages, and claim dependency-unblocked tasks", async (t) => {
	const fixture = await createSuiteFixture(t, { environment: { PI_TACHIKOMA_AGENT_TEAMS: "1" } });
	assert.ok(BOARD_TOOLS.every((name) => fixture.activeTools().includes(name)));
	const handled = new Set<string>();
	fixture.setAgentResponder((request) => {
		const latest = request.userTexts.at(-1) ?? "";
		if (latest.includes("mailbox-ping")) return "MAILBOX_ACK";
		const match = latest.match(/Task (\d+) assigned:/);
		if (match && !handled.has(match[1])) {
			handled.add(match[1]);
			return [{ name: "TaskUpdate", parameters: { taskId: match[1], status: "completed" } }];
		}
		return "TEAM_IDLE";
	});
	await fixture.call({ name: "TaskCreate", parameters: { subject: "First", description: "First work" } },
		{ name: "TaskCreate", parameters: { subject: "Second", description: "Depends on first" } });
	const taskIds = fixture.toolResults("TaskCreate").map((result) => (result.details as { id: string }).id);
	await fixture.call({ name: "TaskUpdate", parameters: { taskId: taskIds[1], addBlockedBy: [taskIds[0]] } });
	await fixture.call({ name: "Agent", parameters: { description: "Team worker", prompt: "TEAM_READY", name: "worker" } });
	await waitFor(() => handled.size === 2, "both tasks processed in order");
	await fixture.call({ name: "TaskList", parameters: {} });
	const tasks = fixture.toolResults("TaskList").at(-1)!.details as Array<{ id: string; status: string; owner: string }>;
	assert.deepEqual(tasks.map((task) => [task.status, task.owner]), [["completed", "worker"], ["completed", "worker"]]);
	const messages = () => fixture.session.messages.filter((message) => message.role === "custom" && message.customType === "pi-tachikoma:teammate-idle");
	await waitFor(() => messages().length >= 3, "lead notified of teammate idle turns");
	assert.equal(fixture.resultMessages().length, 0, "idle is not terminal completion");
	await fixture.call({ name: "SendMessage", parameters: { to: "worker", message: "mailbox-ping" } });
	await waitFor(() => messages().some((message) => message.role === "custom" && textOf(message.content).includes("MAILBOX_ACK")), "idle teammate continues with message");
	assert.ok(fixture.agentRequests.some((request) => request.userTexts.length >= 4), "one live transcript spans every team turn");
	assert.ok(fixture.agentRequests.some((request) => request.tools.includes("SendMessage") && BOARD_TOOLS.every((name) => request.tools.includes(name))));
	assert.ok(fixture.agentRequests.every((request) => !request.tools.includes("Agent")), "teammates cannot create another team");
	await fixture.call({ name: "TaskStop", parameters: { task_id: "worker" } });
	assert.equal(fixture.toolResults("TaskStop").at(-1)!.isError, false);
	assert.deepEqual(fixture.extensionErrors, []);
});

test("shutdown needs the teammate's matching approval, and task files survive team cleanup", async (t) => {
	const fixture = await createSuiteFixture(t, { environment: { PI_TACHIKOMA_AGENT_TEAMS: "1" } });
	const requests = new Set<string>();
	fixture.setAgentResponder(({ userTexts }) => {
		const latest = userTexts.at(-1) ?? "";
		const id = latest.match(/Shutdown requested \(([a-f0-9-]+)\)/)?.[1];
		if (id && !requests.has(id)) {
			requests.add(id);
			return [{ name: "SendMessage", parameters: { to: "team-lead", message: { type: "shutdown_response", requestId: id, approve: true } } }];
		}
		return "READY";
	});
	await fixture.call({ name: "TaskCreate", parameters: { subject: "Preserve", description: "Task history" } });
	await fixture.call({ name: "Agent", parameters: { description: "Teammate", prompt: "TEAM_READY", name: "peer" } });
	await waitFor(() => fixture.agentRequests.length >= 1, "teammate ready");
	await fixture.call({ name: "SendMessage", parameters: { to: "peer", message: { type: "shutdown_request", reason: "Work is done" } } });
	await waitFor(() => fixture.session.messages.some((message) => message.role === "custom" && textOf(message.content).includes("Shutdown accepted")), "matching approval reaches lead");
	await fixture.call({ name: "ListAgents", parameters: {} });
	assert.match(textOf(fixture.toolResults("ListAgents").at(-1)!.content), /stopped/);
	const root = process.env.PI_CODING_AGENT_DIR!;
	const name = `session-${fixture.session.sessionManager.getSessionId().slice(0, 8)}`;
	const teamFile = join(root, "teams", name, "config.json");
	assert.equal(JSON.parse(readFileSync(teamFile, "utf8")).members.length, 1);
	await fixture.session.abort();
	await fixture.runtime.dispose();
	await waitFor(() => !existsSync(teamFile), "team config cleanup");
	assert.ok(existsSync(join(root, "tasks", name, "tasks.json")));
	assert.deepEqual(fixture.extensionErrors, []);
});

test("a teammate may message another by name with its own sender identity", async (t) => {
	const fixture = await createSuiteFixture(t, { environment: { PI_TACHIKOMA_AGENT_TEAMS: '1' } });
	let sent = false;
	fixture.setAgentResponder(({ userTexts }) => {
		const latest = userTexts.at(-1) ?? '';
		if (latest.includes('SEND_TO_BETA') && !sent) { sent = true; return [{ name: 'SendMessage', parameters: { to: 'beta', message: 'Hello from alpha' } }]; }
		return latest.includes('Hello from alpha') ? 'PEER_ACK' : 'READY';
	});
	await fixture.call({ name: 'Agent', parameters: { name: 'beta', description: 'Receiver', prompt: 'BETA_READY' } });
	await fixture.call({ name: 'Agent', parameters: { name: 'alpha', description: 'Sender', prompt: 'SEND_TO_BETA' } });
	await waitFor(() => fixture.agentRequests.some((r) => r.userTexts.some((text) => text.includes('agent "alpha"') && text.includes('Hello from alpha'))), 'named peer message delivered');
	assert.deepEqual(fixture.extensionErrors, []);
});
