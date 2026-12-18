/** Pure protocol tests for tachikoma.* label generation, diff classification, command parsing, and reconciliation. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRecord } from "../../../src/agents/contracts.ts";
import type { WorkflowRecord } from "../../../src/agents/core/workflow/run-record.ts";
import {
	ACK_PREFIX,
	CMD_PREFIX,
	META_KEY,
	NODE_PREFIX,
	PROTOCOL_VERSION,
	buildDesiredLabels,
	encodeAck,
	hasStructuralDiff,
	parseCommandLabels,
	staleKeysOnReconcile,
	workflowAgentNodeId,
	workflowNodeId,
} from "../../../src/agents/herdr/protocol.ts";

function agent(overrides: Partial<AgentRecord>): AgentRecord {
	return {
		version: 1, id: "a1b2c3d4", name: "scout", kind: "subagent", backend: "in-process",
		definitionName: "Explorer", description: "Inspect routes", model: "local/fixture",
		thinkingLevel: "off", tools: ["read"], cwd: "/repo", depth: 1, projectTrusted: true,
		directory: "/tmp/subagents", outputFile: "/tmp/subagents/agent-a1b2c3d4.output.md",
		state: "running", startedAt: 1000, foreground: false, toolCount: 3, tokenCount: 1200,
		...overrides,
	};
}

function workflow(overrides: Partial<WorkflowRecord>): WorkflowRecord {
	return {
		version: 1, id: "run-1234", taskId: "wf-1", sessionId: "sess-1", ownerPid: 99,
		meta: { name: "audit", description: "Audit repo", phases: ["discover", "verify"] },
		state: "running", directory: "/tmp/wf/run-1234", scriptPath: "/tmp/wf/run-1234/script.js",
		args: {}, startedAt: 2000, agents: [], logs: [],
		...overrides,
	};
}

test("buildDesiredLabels encodes nested subagents, forks, idle teammates, and workflows with running workflow-agents", () => {
	const wfAgentLive = agent({ id: "wfa1live", name: "wf-child", kind: "workflow-agent", activity: "grep auth", toolCount: 5, tokenCount: 2400, sessionFile: "/tmp/wf/a0.jsonl" });
	const labels = buildDesiredLabels({
		sessionId: "sess-1",
		pid: 4242,
		startedAt: 500,
		agents: [
			agent({ id: "p1", name: "lead", kind: "subagent", state: "running", activity: "read src/a.ts", sessionFile: "/tmp/p1.jsonl" }),
			agent({ id: "c1", name: "nested", kind: "subagent", parentId: "p1", depth: 2, state: "running" }),
			agent({ id: "f1", name: "forked", kind: "fork", state: "running" }),
			agent({ id: "t1", name: "researcher", kind: "teammate", state: "idle", idleSince: 1500 }),
			agent({ id: "done1", name: "finished", kind: "subagent", state: "completed" }),
			agent({ id: "legacy1", name: "old", kind: "subagent", backend: "herdr", state: "running" }),
			wfAgentLive,
		],
		workflows: [
			workflow({
				id: "run-1",
				state: "running",
				agents: [
					{ index: 0, prompt: "p0", options: { agentType: "Explorer" }, label: "scan-0", phase: "discover", state: "running", agentId: "wfa1live", startedAt: 2100, toolCount: 4, tokenCount: 2000, transcriptFile: "/tmp/wf/a0.jsonl" },
					{ index: 1, prompt: "p1", options: {}, label: "scan-1", phase: "discover", state: "completed", toolCount: 2, tokenCount: 500 },
					{ index: 2, prompt: "p2", options: {}, label: "scan-2", phase: "verify", state: "queued", toolCount: 0, tokenCount: 0 },
				],
			}),
			workflow({ id: "run-done", state: "completed" }),
		],
	});

	const meta = JSON.parse(labels.get(META_KEY)!);
	assert.equal(meta.v, PROTOCOL_VERSION);
	assert.equal(meta.s, "sess-1");
	assert.equal(meta.pid, 4242);

	assert.ok(labels.has(`${NODE_PREFIX}p1`));
	assert.equal(JSON.parse(labels.get(`${NODE_PREFIX}c1`)!).parent, "p1");
	assert.equal(JSON.parse(labels.get(`${NODE_PREFIX}f1`)!).kind, "fork");
	assert.equal(JSON.parse(labels.get(`${NODE_PREFIX}t1`)!).state, "idle");
	assert.equal(JSON.parse(labels.get(`${NODE_PREFIX}t1`)!).idleAt, 1500);
	assert.equal(labels.has(`${NODE_PREFIX}done1`), false, "completed subagent is omitted");
	assert.equal(labels.has(`${NODE_PREFIX}legacy1`), false, "legacy herdr record is omitted");
	assert.equal(labels.has(`${NODE_PREFIX}wfa1live`), false, "workflow-agent is reported under its workflow, not top-level");

	const wfId = workflowNodeId("run-1");
	const wfNode = JSON.parse(labels.get(`${NODE_PREFIX}${wfId}`)!);
	assert.deepEqual({ kind: wfNode.kind, done: wfNode.done, total: wfNode.total, running: wfNode.running, stage: wfNode.stage, tokens: wfNode.tokens },
		{ kind: "workflow", done: 1, total: 3, running: 1, stage: "discover", tokens: 2500 });

	const wfaId = workflowAgentNodeId("run-1", 0);
	const wfaNode = JSON.parse(labels.get(`${NODE_PREFIX}${wfaId}`)!);
	assert.deepEqual({ kind: wfaNode.kind, parent: wfaNode.parent, act: wfaNode.act, tools: wfaNode.tools, tokens: wfaNode.tokens, file: wfaNode.file },
		{ kind: "workflow-agent", parent: wfId, act: "grep auth", tools: 5, tokens: 2400, file: "/tmp/wf/a0.jsonl" });
	assert.equal(labels.has(`${NODE_PREFIX}${workflowAgentNodeId("run-1", 1)}`), false, "completed workflow-agent is omitted");
	assert.equal(labels.has(`${NODE_PREFIX}${workflowNodeId("run-done")}`), false, "completed workflow is omitted");
});

test("hasStructuralDiff distinguishes lifecycle changes from metric-only updates", () => {
	const base = buildDesiredLabels({ sessionId: "s1", pid: 1, startedAt: 10, agents: [agent({ id: "a1", state: "running", activity: "read a.ts", toolCount: 1, tokenCount: 100 })], workflows: [] });
	const metricsOnly = buildDesiredLabels({ sessionId: "s1", pid: 1, startedAt: 10, agents: [agent({ id: "a1", state: "running", activity: "read b.ts", toolCount: 2, tokenCount: 250 })], workflows: [] });
	const stateChange = buildDesiredLabels({ sessionId: "s1", pid: 1, startedAt: 10, agents: [agent({ id: "a1", kind: "teammate", state: "idle", idleSince: 20 })], workflows: [] });
	assert.equal(hasStructuralDiff(base, metricsOnly), false);
	assert.equal(hasStructuralDiff(base, stateChange), true);
});

test("parseCommandLabels validates schema, sessionId, and target constraints", () => {
	const batch = parseCommandLabels({
		[`${CMD_PREFIX}r1`]: JSON.stringify({ v: 1, s: "sess-1", action: "open", target: { kind: "agent", id: "a1" }, at: 10 }),
		[`${CMD_PREFIX}r2`]: JSON.stringify({ v: 1, s: "sess-1", action: "message", target: { kind: "agent", id: "a1" }, text: "please check tests", at: 20 }),
		[`${CMD_PREFIX}r3`]: JSON.stringify({ v: 1, s: "sess-1", action: "workflow.skip", target: { kind: "workflow", runId: "wf1", agentIndex: 2 }, at: 30 }),
		[`${CMD_PREFIX}other-session`]: JSON.stringify({ v: 1, s: "sess-OTHER", action: "stop", target: { kind: "agent", id: "a1" } }),
		[`${CMD_PREFIX}bad-msg`]: JSON.stringify({ v: 1, s: "sess-1", action: "message", target: { kind: "agent", id: "a1" }, text: "   " }),
		[`${CMD_PREFIX}bad-skip`]: JSON.stringify({ v: 1, s: "sess-1", action: "workflow.skip", target: { kind: "workflow", runId: "wf1" } }),
		[`${CMD_PREFIX}corrupt`]: "{not json",
		"unrelated.label": "ignored",
	}, "sess-1");

	assert.deepEqual(batch.commands.map((c) => [c.reqId, c.command.action]), [["r1", "open"], ["r2", "message"], ["r3", "workflow.skip"]]);
	assert.deepEqual(batch.malformedKeys.sort(), [`${CMD_PREFIX}bad-msg`, `${CMD_PREFIX}bad-skip`, `${CMD_PREFIX}corrupt`]);
});

test("staleKeysOnReconcile removes dead session labels while preserving desired keys and current-session commands", () => {
	const desired = new Set([META_KEY, `${NODE_PREFIX}live1`]);
	const stale = staleKeysOnReconcile({
		[META_KEY]: "old",
		[`${NODE_PREFIX}live1`]: "kept",
		[`${NODE_PREFIX}dead1`]: "stale-node",
		[`${ACK_PREFIX}old-ack`]: encodeAck("old-sess", { ok: true }),
		[`${CMD_PREFIX}old-cmd`]: JSON.stringify({ v: 1, s: "old-sess", action: "stop", target: { kind: "agent", id: "x" } }),
		[`${CMD_PREFIX}fresh-cmd`]: JSON.stringify({ v: 1, s: "sess-1", action: "open", target: { kind: "agent", id: "live1" } }),
		"herdr.space": "s1",
	}, desired, "sess-1");
	assert.deepEqual(stale.sort(), [`${ACK_PREFIX}old-ack`, `${CMD_PREFIX}old-cmd`, `${NODE_PREFIX}dead1`]);
});
