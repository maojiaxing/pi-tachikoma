import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	createHerdrStateReporter,
	resolveHerdrSessionRef,
	type HerdrConnection,
	type HerdrScheduler,
	type HerdrStateReporter,
	type HerdrStateReporterOptions,
	type HerdrTransport,
	type HerdrTransportHandlers,
} from "../../src/activity/herdr-state.ts";

const env = { HERDR_ENV: "1", HERDR_SOCKET_PATH: "herdr-test", HERDR_PANE_ID: "pane-42" };
const manager = { getSessionFile: () => "/sessions/root.jsonl", getSessionId: () => "root-id" };

interface Report {
	id: string;
	method: string;
	params: {
		pane_id: string;
		source: string;
		agent: string;
		seq: number;
		state?: string;
		session_start_source?: string;
		agent_session_path?: string;
		agent_session_id?: string;
	};
}

class ManualScheduler implements HerdrScheduler {
	readonly tasks = new Map<number, { delay: number; callback: () => void }>();
	readonly delays: number[] = [];
	private nextId = 0;

	schedule(delay: number, callback: () => void): () => void {
		const id = ++this.nextId;
		this.delays.push(delay);
		this.tasks.set(id, { delay, callback });
		return () => { this.tasks.delete(id); };
	}

	fire(): void {
		const entry = this.tasks.entries().next().value;
		assert.ok(entry, "expected a pending timeout");
		const [id, task] = entry;
		this.tasks.delete(id);
		task.callback();
	}
}

class ManualConnection implements HerdrConnection {
	readonly writes: string[] = [];
	disposals = 0;
	readonly endpoint: string;
	readonly handlers: HerdrTransportHandlers;
	constructor(endpoint: string, handlers: HerdrTransportHandlers) {
		this.endpoint = endpoint;
		this.handlers = handlers;
	}
	write(payload: string): void { this.writes.push(payload); }
	dispose(): void { this.disposals += 1; }
}

class ManualTransport implements HerdrTransport {
	readonly connections: ManualConnection[] = [];
	connect(endpoint: string, handlers: HerdrTransportHandlers): HerdrConnection {
		const connection = new ManualConnection(endpoint, handlers);
		this.connections.push(connection);
		return connection;
	}
}

function fixture(options: HerdrStateReporterOptions = {}) {
	const transport = new ManualTransport();
	const scheduler = new ManualScheduler();
	const reporter = createHerdrStateReporter({
		env, platform: "linux", transport, scheduler, now: () => 1234,
		hasOfficialIntegration: () => false, ...options,
	});
	return { transport, scheduler, reporter };
}

async function tick(): Promise<void> {
	for (let i = 0; i < 8; i++) await Promise.resolve();
}

function deliver(connection: ManualConnection): Report {
	connection.handlers.connect();
	assert.equal(connection.writes.length, 1);
	const payload = connection.writes[0];
	assert.ok(payload.endsWith("\n"), "upstream protocol is newline-delimited JSON");
	const report = JSON.parse(payload) as Report;
	connection.handlers.data();
	return report;
}

async function drain(transport: ManualTransport, reporter: HerdrStateReporter): Promise<Report[]> {
	const reports: Report[] = [];
	for (let i = 0; i < 100; i++) {
		await tick();
		const connection = transport.connections.find((candidate) => candidate.disposals === 0);
		if (!connection) {
			await reporter.flush();
			return reports;
		}
		reports.push(deliver(connection));
	}
	assert.fail("reporter did not settle in 100 deliveries");
}

const states = (reports: Report[]) => reports.filter((report) => report.method === "pane.report_agent").map((report) => report.params.state);

test("session references prefer absolute paths, including Windows and UNC paths", () => {
	for (const path of ["/sessions/中文 root.jsonl", "C:\\Users\\root.jsonl", "D:/sessions/root.jsonl", "\\\\server\\share\\root.jsonl"]) {
		assert.deepEqual(resolveHerdrSessionRef({ getSessionFile: () => path, getSessionId: () => "fallback" }), { agent_session_path: path });
	}
});

test("relative/missing session files fall back to IDs and getters fail independently", () => {
	for (const path of ["relative.jsonl", "C:relative.jsonl", "\\relative.jsonl", "", undefined, 123]) {
		assert.deepEqual(resolveHerdrSessionRef({ getSessionFile: () => path, getSessionId: () => "native-id" }), { agent_session_id: "native-id" });
	}
	assert.deepEqual(resolveHerdrSessionRef({ getSessionFile() { throw new Error("stale"); }, getSessionId: () => "native-id" }), { agent_session_id: "native-id" });
	assert.deepEqual(resolveHerdrSessionRef({ getSessionFile: () => "/root.jsonl", getSessionId() { throw new Error("stale"); } }), { agent_session_path: "/root.jsonl" });
	assert.equal(resolveHerdrSessionRef({ getSessionId: () => "" }), undefined);
	assert.equal(resolveHerdrSessionRef({ getSessionId() { throw new Error("stale"); } }), undefined);
	assert.equal(resolveHerdrSessionRef(), undefined);
});

test("factory and pre-start lifecycle calls do no discovery, I/O or scheduling", async () => {
	let probes = 0;
	let environmentReads = 0;
	const lazyEnv = new Proxy(env, { get(target, key, receiver) { environmentReads++; return Reflect.get(target, key, receiver); } });
	const f = fixture({ env: lazyEnv, hasOfficialIntegration: () => { probes++; return false; } });
	f.reporter.working(manager);
	f.reporter.settled(manager);
	await f.reporter.flush();
	assert.equal(probes, 0);
	assert.equal(environmentReads, 0);
	assert.equal(f.transport.connections.length, 0);
	assert.equal(f.scheduler.tasks.size, 0);
	f.reporter.dispose();
	f.reporter.start(manager);
	assert.equal(environmentReads, 0);
});

test("discovery requires all three upstream environment variables", async () => {
	for (const disabledEnv of [
		{}, { ...env, HERDR_ENV: "0" }, { ...env, HERDR_SOCKET_PATH: "" }, { ...env, HERDR_PANE_ID: "" },
	]) {
		let probes = 0;
		const f = fixture({ env: disabledEnv, hasOfficialIntegration: () => { probes++; return false; } });
		f.reporter.start(manager);
		f.reporter.working(manager);
		f.reporter.settled(manager);
		await f.reporter.flush();
		assert.equal(probes, 0);
		assert.equal(f.transport.connections.length, 0);
		assert.equal(f.scheduler.tasks.size, 0);
		f.reporter.dispose();
	}
});

test("official integration remains the sole reporter; probe is cached per instance", async () => {
	let probes = 0;
	const f = fixture({ hasOfficialIntegration: () => { probes++; return true; } });
	f.reporter.start(manager);
	f.reporter.start(manager);
	f.reporter.working(manager);
	f.reporter.settled(manager);
	await f.reporter.flush();
	assert.equal(probes, 1);
	assert.equal(f.transport.connections.length, 0);
	assert.equal(f.scheduler.tasks.size, 0);
	f.reporter.dispose();
});

test("real official marker probe honors PI_CODING_AGENT_DIR and tolerates missing files", async () => {
	const directory = mkdtempSync(join(tmpdir(), "herdr-marker-"));
	const extensionDirectory = join(directory, "extensions");
	mkdirSync(extensionDirectory);
	const integration = join(extensionDirectory, "herdr-agent-state.ts");
	try {
		for (const contents of [undefined, "// unrelated extension", "// HERDR_INTEGRATION_ID=pi"]) {
			if (contents !== undefined) writeFileSync(integration, contents);
			const f = fixture({ env: { ...env, PI_CODING_AGENT_DIR: directory }, hasOfficialIntegration: undefined });
			f.reporter.start(manager);
			const reports = await drain(f.transport, f.reporter);
			assert.equal(reports.length, contents?.includes("HERDR_INTEGRATION_ID=pi") ? 0 : 2);
			f.reporter.dispose();
		}
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test("official marker default directory is <home>/.pi/agent and probing is lazy", () => {
	const home = mkdtempSync(join(tmpdir(), "herdr-home-"));
	const extensionDirectory = join(home, ".pi", "agent", "extensions");
	try {
		const f = fixture({ homeDirectory: home, hasOfficialIntegration: undefined });
		mkdirSync(extensionDirectory, { recursive: true });
		writeFileSync(join(extensionDirectory, "herdr-agent-state.ts"), "HERDR_INTEGRATION_ID=pi");
		f.reporter.start(manager);
		assert.equal(f.transport.connections.length, 0);
		f.reporter.dispose();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("socket discovery preserves Unix endpoint and Windows named-pipe protocol", () => {
	for (const [platform, path, expected] of [
		["linux", "/tmp/herdr.sock", "/tmp/herdr.sock"],
		["darwin", "/tmp/herdr.sock", "/tmp/herdr.sock"],
		["win32", "herdr-42", "\\\\.\\pipe\\herdr-42"],
	] as const) {
		const f = fixture({ platform, env: { ...env, HERDR_SOCKET_PATH: path } });
		f.reporter.start();
		assert.equal(f.transport.connections[0].endpoint, expected);
		f.reporter.dispose();
		assert.equal(f.scheduler.tasks.size, 0);
	}
});

test("session report precedes state and preserves exact Herdr authority/protocol", async () => {
	const f = fixture();
	f.reporter.start(manager, "startup", "working");
	assert.equal(f.transport.connections.length, 1, "session and state cannot overlap");
	const reports = await drain(f.transport, f.reporter);
	assert.equal(reports.length, 2);
	assert.equal(reports[0].method, "pane.report_agent_session");
	assert.equal(reports[0].params.session_start_source, "startup");
	assert.match(reports[0].id, /^herdr:pi:session:/);
	assert.equal(reports[1].method, "pane.report_agent");
	assert.equal(reports[1].params.state, "working");
	assert.match(reports[1].id, /^herdr:pi:/);
	for (const [index, report] of reports.entries()) {
		assert.equal(report.params.pane_id, "pane-42");
		assert.equal(report.params.source, "herdr:pi");
		assert.equal(report.params.agent, "pi");
		assert.equal(report.params.seq, 1234001 + index);
		assert.equal(report.params.agent_session_path, "/sessions/root.jsonl");
		assert.equal(report.params.agent_session_id, undefined);
	}
	assert.equal(f.scheduler.tasks.size, 0);
	assert.ok(f.transport.connections.every((connection) => connection.disposals === 1));
	f.reporter.dispose();
});

test("in-memory sessions report their ID; missing references still report state", async () => {
	for (const [sessionManager, expectedCount] of [
		[{ getSessionId: () => "memory-id" }, 2], [{}, 1],
	] as const) {
		const f = fixture();
		f.reporter.start(sessionManager, "new");
		const reports = await drain(f.transport, f.reporter);
		assert.equal(reports.length, expectedCount);
		assert.deepEqual(states(reports), ["idle"]);
		for (const report of reports) {
			assert.equal(report.params.agent_session_path, undefined);
			assert.equal(report.params.agent_session_id, expectedCount === 2 ? "memory-id" : undefined);
		}
		f.reporter.dispose();
	}
});

test("working persists across turn/retry boundaries; only settled transitions to idle", async () => {
	const f = fixture();
	f.reporter.start(manager, "reload", "working");
	await drain(f.transport, f.reporter);
	// There is deliberately no turn_end API: ending a tool turn does not settle a run.
	const connectionsAfterStart = f.transport.connections.length;
	await tick();
	assert.equal(f.transport.connections.length, connectionsAfterStart);
	f.reporter.working(manager); // retry/compaction keeps the same authority
	f.reporter.working(manager);
	const duringRetry = await drain(f.transport, f.reporter);
	assert.deepEqual(states(duringRetry), []);
	f.reporter.settled(manager);
	f.reporter.settled(manager);
	const afterSettled = await drain(f.transport, f.reporter);
	assert.deepEqual(states(afterSettled), ["idle"]);
	f.reporter.working(manager);
	assert.deepEqual(states(await drain(f.transport, f.reporter)), ["working"]);
	assert.equal(f.scheduler.tasks.size, 0);
	f.reporter.dispose();
});

test("all reports serialize with monotonic sequences despite a backwards clock", async () => {
	let time = 50;
	const f = fixture({ now: () => time-- });
	f.reporter.start(manager, "startup", "working");
	f.reporter.settled();
	f.reporter.working();
	f.reporter.settled();
	assert.equal(f.transport.connections.length, 1);
	let flushed = false;
	const flushing = f.reporter.flush().then(() => { flushed = true; });
	await tick();
	assert.equal(flushed, false);
	const reports = await drain(f.transport, f.reporter);
	await flushing;
	assert.equal(flushed, true);
	assert.deepEqual(states(reports), ["working", "idle", "working", "idle"]);
	assert.deepEqual(reports.map((report) => report.params.seq), [50001, 50002, 50003, 50004, 50005, 50006]);
	assert.equal(new Set(reports.map((report) => report.id)).size, reports.length);
	f.reporter.dispose();
});

test("an injected owner sequence survives transport recreation with the same or backwards clock", async () => {
	let sequence = 99;
	const nextSequence = () => ++sequence;
	const first = fixture({ now: () => 0, nextSequence });
	first.reporter.start(manager, "first", "working");
	const firstReports = await drain(first.transport, first.reporter);
	first.reporter.dispose();
	const second = fixture({ now: () => -1, nextSequence });
	second.reporter.start({ getSessionId: () => "second" }, "new", "idle");
	const secondReports = await drain(second.transport, second.reporter);
	assert.deepEqual([...firstReports, ...secondReports].map((report) => report.params.seq), [100, 101, 102, 103]);
	second.reporter.dispose();
});

test("session switches snapshot references and remove stale paths when falling back to ID", async () => {
	const f = fixture();
	f.reporter.start(manager, "first", "working");
	const secondManager = { getSessionFile: () => "relative.jsonl", getSessionId: () => "second-id" };
	f.reporter.start(secondManager, "switch", "working");
	f.reporter.settled(secondManager);
	const reports = await drain(f.transport, f.reporter);
	assert.deepEqual(states(reports), ["working", "working", "idle"]);
	assert.ok(reports.slice(0, 2).every((report) => report.params.agent_session_path === "/sessions/root.jsonl"));
	assert.ok(reports.slice(2).every((report) => report.params.agent_session_path === undefined && report.params.agent_session_id === "second-id"));
	assert.equal(reports[2].params.session_start_source, "switch");
	f.reporter.dispose();
});

test("working refreshes session identity and clears stale reference if getters fail", async () => {
	const f = fixture();
	f.reporter.start(manager, undefined, "working");
	await drain(f.transport, f.reporter);
	f.reporter.working({ getSessionId: () => "new-id" });
	const updated = await drain(f.transport, f.reporter);
	assert.deepEqual(states(updated), ["working"]);
	assert.ok(updated.every((report) => report.params.agent_session_id === "new-id" && report.params.agent_session_path === undefined));
	f.reporter.settled({ getSessionFile() { throw new Error("closed"); }, getSessionId() { throw new Error("closed"); } });
	const idle = await drain(f.transport, f.reporter);
	assert.equal(idle[0].params.agent_session_id, undefined);
	assert.equal(idle[0].params.agent_session_path, undefined);
	f.reporter.dispose();
});

test("disconnect/error retries identical payload before any newer state can be sent", async () => {
	for (const failure of ["disconnect", "error"] as const) {
		const f = fixture();
		f.reporter.start(undefined, undefined, "working");
		f.reporter.settled();
		const first = f.transport.connections[0];
		first.handlers.connect();
		first.handlers[failure]();
		first.handlers.disconnect(); // repeated close/end must not double-dispose
		first.handlers.error();
		first.handlers.data(); // a late ACK cannot resurrect a failed request
		await tick();
		assert.equal(first.disposals, 1);
		assert.equal(f.transport.connections.length, 2);
		assert.deepEqual(f.scheduler.delays, [500, 1500]);
		const retry = f.transport.connections[1];
		deliver(retry);
		assert.equal(retry.writes[0], first.writes[0]);
		const next = await drain(f.transport, f.reporter);
		assert.deepEqual(states(next), ["idle"]);
		assert.ok(next[0].params.seq > (JSON.parse(first.writes[0]) as Report).params.seq);
		assert.equal(f.scheduler.tasks.size, 0);
		f.reporter.dispose();
	}
});

test("timeout retries once at upstream 500/1500ms limits then drains newer reports", async () => {
	const f = fixture();
	f.reporter.start(undefined, undefined, "working");
	f.reporter.settled();
	f.scheduler.fire();
	await tick();
	assert.equal(f.transport.connections.length, 2);
	assert.deepEqual(f.scheduler.delays, [500, 1500]);
	f.scheduler.fire();
	await tick();
	assert.equal(f.transport.connections.length, 3, "second failure advances queue, not a third retry");
	const reports = await drain(f.transport, f.reporter);
	assert.deepEqual(states(reports), ["idle"]);
	assert.ok(f.transport.connections.every((connection) => connection.disposals === 1));
	assert.equal(f.scheduler.tasks.size, 0);
	f.reporter.dispose();
});

test("both failed attempts permit a later lifecycle event to report the same state again", async () => {
	const f = fixture();
	f.reporter.start(undefined, undefined, "working");
	f.transport.connections[0].handlers.error();
	await tick();
	f.transport.connections[1].handlers.error();
	await f.reporter.flush();
	f.reporter.working();
	assert.deepEqual(states(await drain(f.transport, f.reporter)), ["working"]);
	f.reporter.dispose();
});

test("dispose cancels timeout, socket, pending retry and queued state; never reports idle", async () => {
	for (const afterFirstFailure of [false, true]) {
		const f = fixture();
		f.reporter.start(undefined, undefined, "working");
		f.reporter.working(manager); // queued session
		if (afterFirstFailure) {
			f.transport.connections[0].handlers.disconnect();
			await tick();
		}
		const current = f.transport.connections.at(-1)!;
		const timeoutCallback = [...f.scheduler.tasks.values()][0].callback;
		const pending = f.reporter.flush();
		f.reporter.dispose();
		f.reporter.dispose();
		assert.equal(f.scheduler.tasks.size, 0);
		assert.ok(f.transport.connections.every((connection) => connection.disposals === 1));
		current.handlers.connect();
		current.handlers.data();
		current.handlers.error();
		timeoutCallback();
		f.reporter.start(manager);
		f.reporter.working(manager);
		f.reporter.settled(manager);
		await pending;
		await tick();
		await f.reporter.flush();
		assert.equal(f.transport.connections.length, afterFirstFailure ? 2 : 1);
		assert.ok(f.transport.connections.every((connection) => connection.writes.length === 0));
	}
});

test("dispose between a failed attempt and its retry prevents the retry", async () => {
	const f = fixture();
	f.reporter.start(undefined, undefined, "working");
	f.transport.connections[0].handlers.error();
	f.reporter.dispose();
	await tick();
	assert.equal(f.transport.connections.length, 1);
	assert.equal(f.scheduler.tasks.size, 0);
});

test("synchronous transport callbacks and throwing writes clean up deterministically", async () => {
	for (const mode of ["ack", "disconnect", "write-throws", "connect-throws"] as const) {
		let attempts = 0;
		let disposals = 0;
		const scheduler = new ManualScheduler();
		const transport: HerdrTransport = {
			connect(_endpoint, handlers) {
				attempts++;
				if (mode === "connect-throws") throw new Error("unavailable");
				if (mode === "disconnect") handlers.disconnect();
				else handlers.connect();
				return {
					write() {
						if (mode === "write-throws") throw new Error("broken pipe");
						handlers.data();
					},
					dispose() { disposals++; },
				};
			},
		};
		const f = fixture({ transport, scheduler });
		f.reporter.start(undefined, undefined, "working");
		await f.reporter.flush();
		assert.equal(attempts, mode === "ack" ? 1 : 2);
		assert.equal(disposals, mode === "connect-throws" ? 0 : attempts);
		assert.equal(scheduler.tasks.size, 0);
		f.reporter.dispose();
	}
});

test("default Node transport uses one JSON-line socket per report and closes after ACK", async () => {
	const socketPath = process.platform === "win32"
		? `herdr-tachikoma-${process.pid}-${Date.now()}`
		: join(tmpdir(), `herdr-tachikoma-${process.pid}-${Date.now()}.sock`);
	const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\${socketPath}` : socketPath;
	const received: Report[] = [];
	let openConnections = 0;
	const closedConnections: Promise<void>[] = [];
	const server = createServer((socket) => {
		openConnections++;
		closedConnections.push(new Promise<void>((resolve) => socket.on("close", () => {
			openConnections--;
			resolve();
		})));
		let payload = "";
		socket.on("data", (chunk) => {
			payload += chunk.toString();
			if (!payload.endsWith("\n")) return;
			received.push(JSON.parse(payload) as Report);
			socket.write("{\"ok\":true}\n");
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(endpoint, resolve);
	});
	const reporter = createHerdrStateReporter({ env: { ...env, HERDR_SOCKET_PATH: socketPath }, hasOfficialIntegration: () => false });
	try {
		reporter.start(manager, "startup", "working");
		reporter.settled();
		await reporter.flush();
		assert.deepEqual(states(received), ["working", "idle"]);
		assert.equal(received[0].method, "pane.report_agent_session");
		assert.ok(received.every((report, index) => index === 0 || report.params.seq > received[index - 1].params.seq));
	} finally {
		reporter.dispose();
		await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
		await Promise.all(closedConnections);
		assert.equal(openConnections, 0);
	}
});
