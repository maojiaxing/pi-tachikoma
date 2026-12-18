/** End-to-end HerdrAgentBridge tests: diff/throttle, reload preservation vs quit cleanup, and full inbound command dispatch. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentRecord } from "../../../src/agents/contracts.ts";
import type { WorkflowRecord } from "../../../src/agents/core/workflow/run-record.ts";
import { HerdrAgentBridge, type HerdrBridgeHost } from "../../../src/agents/herdr/bridge.ts";
import { ACK_PREFIX, CMD_PREFIX, META_KEY, NODE_PREFIX, workflowNodeId } from "../../../src/agents/herdr/protocol.ts";
import type { HerdrLabelsListener, HerdrTransport } from "../../../src/agents/herdr/transport.ts";

function fakeTransport(initial: Record<string, string> = {}) {
	const labels: Record<string, string> = { ...initial };
	const writes: Array<Record<string, string>> = [];
	let listener: HerdrLabelsListener | undefined;

	const transport: HerdrTransport = {
		terminalId: "t1",
		async getLabels() { return { ...labels }; },
		async setLabels(patch) {
			writes.push({ ...patch });
			for (const [key, value] of Object.entries(patch)) {
				if (value === "") delete labels[key];
				else labels[key] = value;
			}
			return true;
		},
		subscribeLabels(onLabels) {
			listener = onLabels;
			queueMicrotask(() => onLabels({ ...labels }, "snapshot"));
			return () => { if (listener === onLabels) listener = undefined; };
		},
		dispose() { listener = undefined; },
	};

	return {
		transport,
		labels,
		writes,
		injectCommand(reqId: string, payload: Record<string, unknown>) {
			labels[`${CMD_PREFIX}${reqId}`] = JSON.stringify(payload);
			listener?.({ ...labels }, "event");
		},
	};
}

function makeAgent(overrides: Partial<AgentRecord> = {}): AgentRecord {
	return {
		version: 1, id: "ag111111", name: "scout", kind: "subagent", backend: "in-process",
		definitionName: "Explorer", description: "Search repo", model: "local/fixture",
		thinkingLevel: "off", tools: ["read"], cwd: "/repo", depth: 1, projectTrusted: true,
		directory: "/tmp/sub", outputFile: "/tmp/sub/agent-ag111111.output.md",
		state: "running", startedAt: 1000, foreground: false, toolCount: 1, tokenCount: 100,
		...overrides,
	};
}

function makeWorkflow(overrides: Partial<WorkflowRecord> = {}): WorkflowRecord {
	return {
		version: 1, id: "wf-run-1", taskId: "wf-1", sessionId: "sess-1", ownerPid: 123,
		meta: { name: "audit", description: "Audit", phases: ["scan"] },
		state: "running", directory: "/tmp/wf", scriptPath: "/tmp/wf/s.js",
		args: {}, startedAt: 2000,
		agents: [{ index: 0, prompt: "scan", options: {}, label: "scan-0", phase: "scan", state: "running", startedAt: 2100, toolCount: 1, tokenCount: 200 }],
		logs: [],
		...overrides,
	};
}

async function waitFor(predicate: () => boolean, description: string, timeoutMs = 2_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${description}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

test("bridge reconciles stale labels on bind, throttles metric updates, preserves on reload, and cleans on quit", async () => {
	const fake = fakeTransport({ [`${NODE_PREFIX}stale99`]: "{\"v\":1,\"s\":\"old\"}", "herdr.space": "keep-me" });
	const agents: AgentRecord[] = [makeAgent()];
	const workflows: WorkflowRecord[] = [];
	const host: HerdrBridgeHost = {
		sessionId: () => "sess-1",
		agents: () => agents,
		workflows: () => workflows,
		openAgent: async () => true,
		openWorkflow: async () => true,
		stopAgent: async () => {},
		interruptAgent: async () => {},
		messageAgent: async () => {},
		dismissAgent: () => {},
		pauseWorkflow: () => ({ status: "applied" }),
		resumeWorkflow: () => ({ status: "applied" }),
		stopWorkflow: async () => ({ status: "applied" }),
		skipWorkflowAgent: () => ({ status: "applied" }),
		retryWorkflowAgent: () => ({ status: "applied" }),
	};

	const bridge = new HerdrAgentBridge({ transport: fake.transport, structuralFlushMs: 10, metricsFlushMs: 120, ackTtlMs: 5_000 });
	assert.equal(bridge.isActive(), false, "inactive before bind");
	bridge.bind(host);
	assert.equal(bridge.isActive(), true, "active once bound to a transport");
	await waitFor(() => Boolean(fake.labels[META_KEY]) && !fake.labels[`${NODE_PREFIX}stale99`], "initial reconcile & meta");
	assert.equal(fake.labels["herdr.space"], "keep-me", "non-tachikoma labels are untouched");
	assert.ok(fake.labels[`${NODE_PREFIX}ag111111`]);

	// Burst of metric-only updates coalesces into a single throttled write.
	const writesBefore = fake.writes.length;
	agents[0] = makeAgent({ activity: "read a.ts", toolCount: 2, tokenCount: 200 });
	bridge.sync();
	agents[0] = makeAgent({ activity: "read b.ts", toolCount: 3, tokenCount: 350 });
	bridge.sync();
	agents[0] = makeAgent({ activity: "read c.ts", toolCount: 4, tokenCount: 500 });
	bridge.sync();
	await waitFor(() => JSON.parse(fake.labels[`${NODE_PREFIX}ag111111`]).tools === 4, "throttled metrics flush");
	assert.equal(fake.writes.length - writesBefore, 1, "burst metric updates coalesce into one write");

	// Reload keeps active labels intact on the terminal.
	await bridge.unbind("reload");
	assert.ok(fake.labels[META_KEY], "reload preserves tachikoma.meta");
	assert.ok(fake.labels[`${NODE_PREFIX}ag111111`], "reload preserves live node label");

	// Re-bind after reload, then quit cleans every tachikoma.* key.
	const bridge2 = new HerdrAgentBridge({ transport: fake.transport, structuralFlushMs: 10, metricsFlushMs: 120 });
	bridge2.bind(host);
	await bridge2.flushNow();
	await bridge2.unbind("quit");
	assert.equal(fake.labels[META_KEY], undefined);
	assert.equal(fake.labels[`${NODE_PREFIX}ag111111`], undefined);
	assert.equal(fake.labels["herdr.space"], "keep-me");
});

test("bridge executes full inbound command action set, clears cmd labels, and writes acks", async () => {
	const fake = fakeTransport();
	const actions: string[] = [];
	const agents: AgentRecord[] = [makeAgent()];
	const workflows: WorkflowRecord[] = [makeWorkflow()];
	const host: HerdrBridgeHost = {
		sessionId: () => "sess-1",
		agents: () => agents,
		workflows: () => workflows,
		openAgent: async (id) => { actions.push(`open:agent:${id}`); return true; },
		openWorkflow: async (runId, idx) => { actions.push(`open:workflow:${runId}:${idx ?? ""}`); return true; },
		stopAgent: async (id) => { actions.push(`stop:${id}`); },
		interruptAgent: async (id) => { actions.push(`interrupt:${id}`); },
		messageAgent: async (id, text) => { actions.push(`message:${id}:${text}`); },
		dismissAgent: (id) => { actions.push(`dismiss:${id}`); },
		pauseWorkflow: (runId) => { actions.push(`wf.pause:${runId}`); return { status: "applied" }; },
		resumeWorkflow: (runId) => { actions.push(`wf.resume:${runId}`); return { status: "applied" }; },
		stopWorkflow: async (runId) => { actions.push(`wf.stop:${runId}`); return { status: "applied" }; },
		skipWorkflowAgent: (runId, idx) => { actions.push(`wf.skip:${runId}:${idx}`); return { status: "applied" }; },
		retryWorkflowAgent: (runId, idx) => { actions.push(`wf.retry:${runId}:${idx}`); return { status: "non-retryable", message: "Retry limit reached" }; },
	};

	const bridge = new HerdrAgentBridge({ transport: fake.transport, structuralFlushMs: 5, metricsFlushMs: 50, ackTtlMs: 10_000 });
	bridge.bind(host);
	await waitFor(() => Boolean(fake.labels[`${NODE_PREFIX}${workflowNodeId("wf-run-1")}`]), "initial nodes");

	const cmds: Array<[string, Record<string, unknown>]> = [
		["c1", { v: 1, s: "sess-1", action: "open", target: { kind: "agent", id: "ag111111" } }],
		["c2", { v: 1, s: "sess-1", action: "open", target: { kind: "workflow", runId: "wf-run-1", agentIndex: 0 } }],
		["c3", { v: 1, s: "sess-1", action: "interrupt", target: { kind: "agent", id: "ag111111" } }],
		["c4", { v: 1, s: "sess-1", action: "message", target: { kind: "agent", id: "ag111111" }, text: "focus on tests" }],
		["c5", { v: 1, s: "sess-1", action: "stop", target: { kind: "agent", id: "ag111111" } }],
		["c6", { v: 1, s: "sess-1", action: "dismiss", target: { kind: "agent", id: "ag111111" } }],
		["c7", { v: 1, s: "sess-1", action: "workflow.pause", target: { kind: "workflow", runId: "wf-run-1" } }],
		["c8", { v: 1, s: "sess-1", action: "workflow.resume", target: { kind: "workflow", runId: "wf-run-1" } }],
		["c9", { v: 1, s: "sess-1", action: "workflow.skip", target: { kind: "workflow", runId: "wf-run-1", agentIndex: 0 } }],
		["c10", { v: 1, s: "sess-1", action: "workflow.retry", target: { kind: "workflow", runId: "wf-run-1", agentIndex: 0 } }],
		["c11", { v: 1, s: "sess-1", action: "workflow.stop", target: { kind: "workflow", runId: "wf-run-1" } }],
		// Wrong session command must be ignored.
		["wrong", { v: 1, s: "sess-OTHER", action: "stop", target: { kind: "agent", id: "ag111111" } }],
	];

	for (const [reqId, payload] of cmds) fake.injectCommand(reqId, payload);
	await waitFor(() => Boolean(fake.labels[`${ACK_PREFIX}c11`]), "all command acks written");

	assert.deepEqual(actions, [
		"open:agent:ag111111",
		"open:workflow:wf-run-1:0",
		"interrupt:ag111111",
		"message:ag111111:focus on tests",
		"stop:ag111111",
		"dismiss:ag111111",
		"wf.pause:wf-run-1",
		"wf.resume:wf-run-1",
		"wf.skip:wf-run-1:0",
		"wf.retry:wf-run-1:0",
		"wf.stop:wf-run-1",
	]);
	for (let i = 1; i <= 11; i++) {
		assert.equal(fake.labels[`${CMD_PREFIX}c${i}`], undefined, `cmd c${i} label deleted after handling`);
	}
	assert.equal(JSON.parse(fake.labels[`${ACK_PREFIX}c1`]).ok, true);
	assert.equal(JSON.parse(fake.labels[`${ACK_PREFIX}c10`]).ok, false);
	assert.equal(JSON.parse(fake.labels[`${ACK_PREFIX}c10`]).error, "Retry limit reached");
	assert.equal(fake.labels[`${ACK_PREFIX}wrong`], undefined);

	await bridge.unbind("quit");
	assert.equal(bridge.isActive(), false, "inactive after unbind");
});
