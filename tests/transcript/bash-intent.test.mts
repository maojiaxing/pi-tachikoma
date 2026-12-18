/** Pure and local intent cases ported from pi-claude-code-ui's bash-intent scripts (no command UI). */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import {
	BASH_INTENT_MODES, cleanIntentLabel, createLocalIntents, createMacOsIntentRunner, localIntentUnsupportedReason,
	normalizeBashIntentMode, type LocalIntentProcessEvents, type LocalIntentRunner,
} from "../../src/transcript/bash/intent.ts";

function temporaryDirectory(t: TestContext): string {
	const directory = mkdtempSync(join(tmpdir(), "tachikoma-bash-intent-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

class FakeRunner implements LocalIntentRunner {
	starts = 0;
	stops = 0;
	unsupported: string | undefined;
	events: LocalIntentProcessEvents[] = [];
	requests: Array<{ id: number; command: string; run: number }> = [];
	supportedReason(): string | undefined { return this.unsupported; }
	async start(events: LocalIntentProcessEvents) {
		this.starts++;
		const run = this.events.push(events) - 1;
		return {
			write: (data: string) => { this.requests.push({ ...JSON.parse(data), run }); },
			stop: () => { this.stops++; },
		};
	}
	ready(run = this.events.length - 1): void { this.events[run].data('{"ready":true}\n'); }
	respond(index: number, summary: unknown): void {
		const request = this.requests[index];
		this.events[request.run].data(`${JSON.stringify({ id: request.id, summary })}\n`);
	}
}

function localFixture(t: TestContext) {
	const directory = temporaryDirectory(t);
	const runner = new FakeRunner();
	const intents = createLocalIntents({ runner, cacheDirectory: directory });
	t.after(() => intents.dispose());
	return { directory, runner, intents };
}

const settle = async (): Promise<void> => { await Promise.resolve(); await Promise.resolve(); };

test("true still means model; unset/unknown means model; only explicit off disables labels", () => {
	assert.deepEqual(BASH_INTENT_MODES, ["off", "model", "local"]);
	for (const value of [undefined, "apple", {}, true, "model"]) assert.equal(normalizeBashIntentMode(value), "model");
	assert.equal(normalizeBashIntentMode("local"), "local");
	assert.equal(normalizeBashIntentMode(false), "off");
	assert.equal(normalizeBashIntentMode("off"), "off");
	assert.equal(normalizeBashIntentMode(undefined, "off"), "off");
});

test("labels retain visible words but lose quotes, terminal controls, whitespace, and a final period", () => {
	assert.equal(cleanIntentLabel('"Print a greeting."'), "Print a greeting");
	assert.equal(cleanIntentLabel("Run the \x1b[31mtest\x1b[0m\nsuite"), "Run the test suite");
	assert.equal(cleanIntentLabel("Run\n\ttests \x1b]8;;https://example.test\x1b\\first\x1b]8;;\x1b\\ \x9b31mred \x1b(Bcharset \x00 value"), "Run tests first red charset value");
	assert.equal(cleanIntentLabel("\x9dtitle\x9cShow \x1b[2Jstatus\x7f"), "Show status");
	assert.equal([...cleanIntentLabel("word ".repeat(40))].length, 96);
	assert.equal([...cleanIntentLabel("😀".repeat(100))].length, 96, "truncation counts code points, not UTF-16 units");
	assert.ok(cleanIntentLabel("😀".repeat(100)).endsWith("…"));
	assert.equal(cleanIntentLabel(42), "");
});

test("local support requires Apple silicon/macOS 26 unless a helper override is supplied", () => {
	const previous = process.env.PI_CC_UI_INTENT_HELPER;
	delete process.env.PI_CC_UI_INTENT_HELPER;
	try {
		assert.match(localIntentUnsupportedReason({ platform: "win32", arch: "x64", release: "10" }) ?? "", /Mac with Apple silicon/);
		assert.match(localIntentUnsupportedReason({ platform: "darwin", arch: "x64", release: "25" }) ?? "", /Apple silicon/);
		assert.match(localIntentUnsupportedReason({ platform: "darwin", arch: "arm64", release: "24.6.0" }) ?? "", /macOS 26/);
		assert.equal(localIntentUnsupportedReason({ platform: "darwin", arch: "arm64", release: "25.1.0" }), undefined);
		assert.equal(localIntentUnsupportedReason({ platform: "linux", helperPath: "/fake/helper" }), undefined);
	} finally {
		if (previous !== undefined) process.env.PI_CC_UI_INTENT_HELPER = previous;
	}
});

test("construction, redraw watches, and cache lookup do not start helpers or create files", (t) => {
	const fixture = localFixture(t);
	assert.equal(fixture.runner.starts, 0);
	assert.equal(existsSync(join(fixture.directory, "bash-intents.json")), false);
	fixture.intents.configure(true);
	fixture.intents.watch("echo hi", () => {});
	assert.equal(fixture.intents.labelFor("echo hi"), undefined);
	assert.equal(fixture.runner.starts, 0);
	fixture.intents.configure(false);
	fixture.intents.request("echo hi");
	assert.equal(fixture.runner.starts, 0);
});

test("executing requests a label once; cleanup and redraw happen without mutating the command", async (t) => {
	const { intents, runner } = localFixture(t);
	intents.configure(true);
	const params = { command: "echo hi" };
	let redraws = 0;
	intents.watch(params.command, () => { redraws++; });
	intents.request(params.command);
	intents.request(params.command);
	await settle();
	runner.ready();
	assert.equal(runner.requests.length, 1);
	assert.equal(runner.requests[0].command, "echo hi");
	runner.respond(0, '"Print a greeting."');
	assert.equal(intents.labelFor(params.command), "Print a greeting");
	assert.equal(redraws, 1);
	assert.deepEqual(params, { command: "echo hi" });
	intents.request(params.command);
	assert.equal(runner.requests.length, 1, "cached/duplicate requests never hit the helper");
});

test("hashed disk cache restores labels without launching a helper; plain commands are not persisted", async (t) => {
	const { intents, runner, directory } = localFixture(t);
	intents.configure(true);
	intents.request("echo hi");
	await settle();
	runner.ready();
	runner.respond(0, "Print a greeting");
	intents.flushCache();
	const source = readFileSync(join(directory, "bash-intents.json"), "utf8");
	const cached = JSON.parse(source);
	assert.deepEqual(Object.values(cached.labels), ["Print a greeting"]);
	assert.match(Object.keys(cached.labels)[0], /^[a-f0-9]{24}$/);
	assert.ok(!source.includes("echo hi"));
	const resumedRunner = new FakeRunner();
	const resumed = createLocalIntents({ runner: resumedRunner, cacheDirectory: directory });
	t.after(() => resumed.dispose());
	resumed.configure(true);
	assert.equal(resumed.labelFor("echo hi"), "Print a greeting");
	resumed.request("echo hi");
	assert.equal(resumedRunner.starts, 0);
});

test("cached labels are sanitized again, malformed caches are ignored, and disposal is idempotent", (t) => {
	const directory = temporaryDirectory(t);
	writeFileSync(join(directory, "bash-intents.json"), JSON.stringify({ version: 1, labels: { ["a".repeat(24)]: "Run \x1b[31mtests\x1b[0m", bad: "ignored" } }));
	const intents = createLocalIntents({ runner: new FakeRunner(), cacheDirectory: directory });
	intents.configure(true); // Session activation reads the cache before any row renders.
	intents.labelFor("any command");
	intents.flushCache();
	assert.deepEqual(JSON.parse(readFileSync(join(directory, "bash-intents.json"), "utf8")).labels, { ["a".repeat(24)]: "Run tests" });
	intents.dispose();
	intents.dispose();
	writeFileSync(join(directory, "bash-intents.json"), "{bad");
	const malformed = createLocalIntents({ runner: new FakeRunner(), cacheDirectory: directory });
	malformed.configure(true);
	assert.equal(malformed.labelFor("echo hi"), undefined);
	malformed.dispose();
});

test("unsubscribed watchers and throwing callbacks do not block remaining rows", async (t) => {
	const { intents, runner } = localFixture(t);
	intents.configure(true);
	let removed = 0;
	let current = 0;
	const unsubscribe = intents.watch("npm test", () => { removed++; });
	unsubscribe();
	intents.watch("npm test", () => { throw new Error("old row gone"); });
	intents.watch("npm test", () => { current++; });
	intents.request("npm test");
	await settle();
	runner.ready();
	runner.respond(0, "Run tests");
	assert.equal(removed, 0);
	assert.equal(current, 1);
});

test("startup queue and row watchers are bounded; empty/error labels do not cause redraw", async (t) => {
	const { intents, runner } = localFixture(t);
	intents.configure(true);
	let firstRedraw = 0;
	for (let index = 0; index < 201; index++) intents.watch(`command ${index}`, () => { if (index === 0) firstRedraw++; });
	for (let index = 0; index < 25; index++) intents.request(`queued ${index}`);
	await settle();
	runner.ready();
	assert.equal(runner.requests.length, 20);
	assert.equal(runner.requests[0].command, "queued 5");
	intents.request("command 0");
	runner.respond(20, "Label");
	assert.equal(firstRedraw, 0, "the oldest watched command is evicted");
	let redraws = 0;
	intents.watch("empty", () => { redraws++; });
	intents.request("empty");
	runner.respond(21, "\x1b[31m");
	assert.equal(intents.labelFor("empty"), undefined);
	assert.equal(redraws, 0);
});

test("unavailable model stops requests and reports one settings-based notice", async (t) => {
	const { intents, runner } = localFixture(t);
	const notes: string[] = [];
	intents.configure(true, (message) => notes.push(message));
	intents.request("ls -la");
	intents.request("pwd");
	await settle();
	runner.events[0].data('{"unavailable":"appleIntelligenceNotEnabled"}\n');
	runner.events[0].data('{"unavailable":"same problem"}\n');
	intents.request("whoami");
	assert.equal(notes.length, 1);
	assert.match(notes[0], /Apple's on-device model is not available \(appleIntelligenceNotEnabled\)/);
	assert.match(notes[0], /"bashIntent".*"model".*"off".*settings\.json.*\/reload/);
	assert.doesNotMatch(notes[0], /\/cc-/);
	assert.equal(runner.starts, 1);
	assert.equal(runner.stops, 1);
	assert.deepEqual(runner.requests, []);
});

test("unsupported local mode and runner errors fail once and use configuration wording", async (t) => {
	const { intents, runner } = localFixture(t);
	const notes: string[] = [];
	runner.unsupported = "local labels need a Mac with Apple silicon";
	intents.configure(true, (message) => notes.push(message));
	intents.request("ls");
	assert.equal(runner.starts, 0);
	assert.equal(notes.length, 1);
	assert.match(notes[0], /bashIntent/);
	runner.unsupported = undefined;
	intents.configure(true, (message) => notes.push(message));
	intents.request("ls");
	await settle();
	runner.events[0].error(new Error("pipe closed"));
	intents.request("pwd");
	assert.equal(notes.length, 2);
	assert.match(notes[1], /pipe closed/);
	assert.doesNotMatch(notes.join("\n"), /\/cc-/);
});

test("one crash retries on the next command; a second crash disables the helper", async (t) => {
	const { intents, runner } = localFixture(t);
	const notes: string[] = [];
	intents.configure(true, (message) => notes.push(message));
	intents.request("one");
	await settle();
	runner.ready();
	runner.events[0].exit(1, null);
	intents.request("two");
	await settle();
	runner.ready();
	assert.equal(runner.starts, 2);
	runner.events[1].exit(1, null);
	intents.request("three");
	assert.equal(runner.starts, 2);
	assert.equal(notes.length, 1);
	assert.match(notes[0], /helper stopped/);
});

test("reconfiguration/disposal reject old helper output and stop a startup that resolves late", async (t) => {
	const { intents, runner } = localFixture(t);
	intents.configure(true);
	let redraws = 0;
	intents.watch("old", () => { redraws++; });
	intents.request("old");
	await settle();
	runner.ready();
	intents.configure(true);
	runner.respond(0, "stale label");
	assert.equal(intents.labelFor("old"), undefined);
	assert.equal(redraws, 0);
	let resolveStart: ((value: { write(data: string): void; stop(): void }) => void) | undefined;
	let stops = 0;
	const delayed = createLocalIntents({ cacheDirectory: temporaryDirectory(t), runner: {
		supportedReason: () => undefined,
		start: () => new Promise((resolve) => { resolveStart = resolve; }),
	} });
	delayed.configure(true);
	delayed.request("late");
	delayed.dispose();
	resolveStart?.({ write: () => {}, stop: () => { stops++; } });
	await settle();
	assert.equal(stops, 1);
});

test("partial protocol chunks, bad JSON, and unknown ids do not corrupt a later reply", async (t) => {
	const { intents, runner } = localFixture(t);
	intents.configure(true);
	intents.request("npm test");
	await settle();
	runner.events[0].data('{"ready":');
	runner.events[0].data('true}\nnot-json\n{"id":999,"summary":"ignored"}\n');
	assert.equal(runner.requests.length, 1);
	const reply = JSON.stringify({ id: runner.requests[0].id, summary: "Run the \x1b[31mtest\x1b[0m suite" });
	runner.events[0].data(reply.slice(0, 8));
	runner.events[0].data(`${reply.slice(8)}\n`);
	assert.equal(intents.labelFor("npm test"), "Run the test suite");
});

test("actual line-protocol runner works with a deterministic Node helper on every platform", async (t) => {
	const directory = temporaryDirectory(t);
	const helper = join(directory, "fake-helper.mjs");
	writeFileSync(helper, `import { createInterface } from "node:readline";
process.stdout.write('{"ready":true}\\n');
createInterface({ input: process.stdin }).on("line", (line) => {
 const request = JSON.parse(line);
 process.stdout.write(JSON.stringify({ id: request.id, summary: '"Print a greeting."' }) + "\\n");
});`);
	// Use the same process boundary as the production runner, but run Node as the executable.
	const { spawn } = await import("node:child_process");
	const runner: LocalIntentRunner = {
		supportedReason: () => undefined,
		start: async (events) => {
			const child = spawn(process.execPath, [helper], { stdio: ["pipe", "pipe", "pipe"] });
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", events.data);
			child.on("error", events.error);
			child.on("exit", events.exit);
			return { write: (data) => { child.stdin.write(data); }, stop: () => { child.stdin.end(); child.kill(); } };
		},
	};
	const intents = createLocalIntents({ runner, cacheDirectory: directory });
	t.after(() => intents.dispose());
	intents.configure(true);
	intents.request("echo hi");
	for (let attempt = 0; attempt < 500 && intents.labelFor("echo hi") === undefined; attempt++) await delay(10);
	assert.equal(intents.labelFor("echo hi"), "Print a greeting");
	assert.equal(createMacOsIntentRunner({ helperPath: process.execPath }).supportedReason(), undefined);
});
