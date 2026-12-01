/** Transport tests against a real local JSON-RPC fake Herdr Core server (Unix socket / Windows named pipe) plus CLI fallback. */
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createHerdrTransport, resolveHerdrEndpoint } from "../../../src/agents/herdr/transport.ts";

function fakeHerdrCore(t: TestContext, terminalId = "t7") {
	const labels: Record<string, string> = {};
	const allSockets = new Set<Socket>();
	const subscribers = new Set<Socket>();
	let seq = 1;
	const calls: Array<{ method: string; params: unknown }> = [];
	const endpoint = process.platform === "win32"
		? `\\\\.\\pipe\\pi-tachikoma-herdr-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
		: join(tmpdir(), `pi-tachikoma-herdr-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.sock`);

	const emitLabels = (): void => {
		seq++;
		const line = `${JSON.stringify({ jsonrpc: "2.0", method: "event", params: { type: "labels", terminal: terminalId, seq, data: { labels: { ...labels } } } })}\n`;
		for (const sub of subscribers) sub.write(line);
	};

	const server = createServer((socket) => {
		let buffer = "";
		allSockets.add(socket);
		socket.on("close", () => {
			allSockets.delete(socket);
			subscribers.delete(socket);
		});
		socket.on("data", (chunk) => {
			buffer += chunk.toString("utf8");
			let idx = buffer.indexOf("\n");
			while (idx !== -1) {
				const line = buffer.slice(0, idx).trim();
				buffer = buffer.slice(idx + 1);
				if (line) {
					const req = JSON.parse(line) as { id: number; method: string; params?: Record<string, unknown> };
					calls.push({ method: req.method, params: req.params });
					if (req.method === "hello") {
						socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { generation: 1, version: "0.1.22", framed: false } })}\n`);
					} else if (req.method === "terminal.get") {
						socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { address: terminalId, labels: { ...labels } } })}\n`);
					} else if (req.method === "terminal.label") {
						const patch = (req.params?.labels ?? {}) as Record<string, string>;
						for (const [key, value] of Object.entries(patch)) {
							if (value === "") delete labels[key];
							else labels[key] = value;
						}
						socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { address: terminalId, labels: { ...labels } } })}\n`);
						emitLabels();
					} else if (req.method === "events.subscribe") {
						subscribers.add(socket);
						socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { seq, terminals: [{ address: terminalId, labels: { ...labels } }], channel: null } })}\n`);
					}
				}
				idx = buffer.indexOf("\n");
			}
		});
	});

	t.after(async () => {
		for (const socket of allSockets) socket.destroy();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		if (process.platform !== "win32") rmSync(endpoint, { force: true });
	});

	const listening = new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(endpoint, () => resolve());
	});

	return {
		endpoint,
		labels,
		calls,
		listening,
		setExternalLabel(key: string, value: string) {
			if (value === "") delete labels[key];
			else labels[key] = value;
			emitLabels();
		},
		sendMissed() {
			seq++;
			const line = `${JSON.stringify({ jsonrpc: "2.0", method: "missed", params: { seq, terminals: [{ address: terminalId, labels: { ...labels } }] } })}\n`;
			for (const sub of subscribers) sub.write(line);
		},
	};
}

async function waitFor(predicate: () => boolean, description: string, timeoutMs = 3_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${description}`);
		await new Promise((resolve) => setTimeout(resolve, 15));
	}
}

test("resolveHerdrEndpoint activates on any platform when HC_TERMINAL_ID is set", () => {
	assert.equal(resolveHerdrEndpoint({}), undefined);
	assert.deepEqual(resolveHerdrEndpoint({ HC_TERMINAL_ID: "t3", HC_TERMINAL_SOCKET: "/tmp/hc.sock" }), { terminalId: "t3", socketPath: "/tmp/hc.sock" });
	assert.deepEqual(resolveHerdrEndpoint({ HC_TERMINAL_ID: "t3", HC_SOCKET: "\\\\.\\pipe\\hc" }), { terminalId: "t3", socketPath: "\\\\.\\pipe\\hc" });
});

test("JSON-RPC transport reads/writes labels and receives live events.subscribe notifications on a separate connection", async (t) => {
	const core = fakeHerdrCore(t, "t7");
	await core.listening;
	core.labels["tachikoma.stale"] = "1";

	let cliInvocations = 0;
	const transport = createHerdrTransport({
		env: { HC_TERMINAL_ID: "t7", HC_TERMINAL_SOCKET: core.endpoint },
		execHc: async () => { cliInvocations++; return "{}"; },
	});
	assert.ok(transport);
	t.after(() => transport.dispose());

	const received: Array<{ source: string; labels: Record<string, string> }> = [];
	const unsubscribe = transport.subscribeLabels((labels, source) => received.push({ source, labels }));
	t.after(unsubscribe);

	await waitFor(() => received.length >= 1, "initial subscribe snapshot");
	assert.equal(received[0].source, "snapshot");
	assert.equal(received[0].labels["tachikoma.stale"], "1");

	// Write & delete via RPC connection (no CLI subprocesses).
	assert.equal(await transport.setLabels({ "tachikoma.meta": "{\"v\":1}", "tachikoma.stale": "" }), true);
	assert.equal(cliInvocations, 0);
	assert.deepEqual(await transport.getLabels(), { "tachikoma.meta": "{\"v\":1}" });

	// External mod writes a command label -> delivered via events.subscribe.
	core.setExternalLabel("tachikoma.cmd.req1", "{\"v\":1}");
	await waitFor(() => received.some((item) => item.source === "event" && item.labels["tachikoma.cmd.req1"] === "{\"v\":1}"), "live labels event");

	// Missed event delivers fresh snapshot.
	core.sendMissed();
	await waitFor(() => received.filter((item) => item.source === "snapshot").length >= 2, "missed snapshot");
});

test("transport falls back to hc CLI when socket is unavailable", async (t) => {
	const cliCalls: string[][] = [];
	const transport = createHerdrTransport({
		env: { HC_TERMINAL_ID: "t9" },
		execHc: async (args) => {
			cliCalls.push(args);
			if (args[0] === "get") return JSON.stringify({ address: "t9", labels: { "tachikoma.old": "x" } });
			return "";
		},
	});
	assert.ok(transport);
	t.after(() => transport.dispose());

	assert.deepEqual(await transport.getLabels(), { "tachikoma.old": "x" });
	assert.equal(await transport.setLabels({ "tachikoma.meta": "{\"v\":1}", "tachikoma.old": "" }), true);
	assert.deepEqual(cliCalls, [
		["get", "t9", "--json"],
		["label", "t9", "tachikoma.meta={\"v\":1}", "tachikoma.old="],
	]);
});
