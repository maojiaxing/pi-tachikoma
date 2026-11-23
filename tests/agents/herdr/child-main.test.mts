/** Direct bootstrap-to-CLI execution, with real Node children and no account-backed provider calls. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { createCredentialBootstrap } from "../../../src/agents/backends/herdr/credential-bootstrap.ts";
import { type HerdrLaunch } from "../../../src/agents/backends/herdr/protocol.ts";
import { createTestHarness } from "../../support/harness.mts";

async function createFixture(testContext: TestContext) {
	const harness = createTestHarness();
	const directory = join(harness.directory, "CLI space 中文");
	mkdirSync(directory);
	harness.copyExtension("agents.ts", "agents.ts");
	const metadataPath = join(directory, "launch.json");
	const childPath = join(harness.directory, "src", "agents", "backends", "herdr", "child", "main.ts");
	const literalKey = "!" + randomUUID() + "$literal";
	const launch: HerdrLaunch = {
		version: 1, id: randomUUID(), name: "CLI fixture", cwd: directory,
		agentDir: directory, cliPath: join(directory, "fixture.mjs"), childExtensionPath: join(directory, "controls.ts"),
		sessionFile: join(directory, "session.jsonl"), taskFile: join(directory, "task.md"),
		resultFile: join(directory, "result.json"), activityFile: join(directory, "activity.json"), model: "core-child-fixture/fixture", thinking: "off",
		tools: ["read", "core_subagent_done", "core_caller_ping"], autoExit: true, projectTrusted: false,
	};
	const channel = await createCredentialBootstrap(launch.id, { CORE_CALLER_FIXTURE: "caller 中文", PI_SESSION_ID: "must-not-copy" }, { provider: "core-child-fixture", apiKey: literalKey });
	launch.bootstrapSocket = channel.socket;
	let child: ChildProcess | undefined;
	testContext.after(async () => {
		channel.close();
		if (child && child.exitCode === null && child.signalCode === null) {
			child.kill();
			await new Promise<void>(resolve => child!.once("exit", () => resolve()));
		}
		harness.dispose();
	});
	const run = async (): Promise<{ code: number | null; stdout: string; stderr: string }> => {
		writeFileSync(metadataPath, JSON.stringify(launch));
		child = spawn(process.execPath, ["--single-threaded", "--experimental-strip-types", childPath, metadataPath], { env: { ...process.env, HC_TERMINAL_ID: "t-fixture", HC_TERMINAL_SOCKET: "owned-fixture", PI_SESSION_ID: "stale-parent", PI_SUBAGENT_ID: "stale-service-agent", PI_HERDR_AGENTS_SESSION: "stale-service-session", HERDR_ENV: "1", PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" }, shell: false, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
		child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
		const code = await new Promise<number | null>((resolve, reject) => { child!.once("error", reject); child!.once("close", resolve); });
		assert.equal((stdout + stderr).includes(literalKey), false, "runtime credential must not appear in diagnostics");
		return { code, stdout, stderr };
	};
	return { launch, metadataPath, literalKey, run, harness, wrapperPath: childPath };
}

test("Core bootstrap runs the installed CLI in its owned Node process without shell quoting", async testContext => {
	const fixture = await createFixture(testContext);
	const proofFile = join(fixture.launch.cwd, "proof.json");
	writeFileSync(fixture.launch.cliPath, `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(proofFile)}, JSON.stringify({ entry: process.argv[1], arguments: process.argv.slice(2).map((argument, index, argumentsList) => argumentsList[index - 1] === "--api-key" ? "<REDACTED>" : argument), hasBootstrapParent: process.ppid !== ${process.pid}, nodeArguments: process.execArgv, cwd: process.cwd(), caller: process.env.CORE_CALLER_FIXTURE, coreTerminal: process.env.HC_TERMINAL_ID, staleSession: process.env.PI_SESSION_ID, foreignAgent: process.env.PI_SUBAGENT_ID, foreignHerdrSession: process.env.PI_HERDR_AGENTS_SESSION, legacyHerdr: process.env.HERDR_ENV, launch: process.env.PI_CONTEXT_METER_CORE_CHILD, hasRuntimeAuth: Boolean(process.env.PI_CONTEXT_METER_CORE_RUNTIME_AUTH) }));
process.exit(0);
`);
	const result = await fixture.run();
	assert.equal(result.code, 0);
	const proof: { entry: string; arguments: string[]; hasBootstrapParent: boolean; nodeArguments: string[]; cwd: string; caller: string; coreTerminal: string; staleSession?: string; foreignAgent?: string; foreignHerdrSession?: string; legacyHerdr?: string; launch: string; hasRuntimeAuth: boolean } = JSON.parse(readFileSync(proofFile, "utf8"));
	assert.equal(proof.hasBootstrapParent, false, "the Core-owned process must be the actual Pi child, not a separate wrapper parent");
	assert.ok(proof.nodeArguments.includes("--single-threaded"), "the V8 shutdown mitigation must be present before Pi starts");
	assert.equal(proof.entry, fixture.launch.cliPath);
	assert.equal(proof.cwd, fixture.launch.cwd);
	assert.equal(proof.caller, "caller 中文");
	assert.equal(proof.coreTerminal, "t-fixture");
	assert.equal(proof.staleSession, undefined);
	assert.equal(proof.foreignAgent, undefined, "Core service environment must not confer another agent host's identity");
	assert.equal(proof.foreignHerdrSession, undefined);
	assert.equal(proof.legacyHerdr, undefined);
	assert.equal(proof.launch, fixture.metadataPath);
	assert.equal(proof.hasRuntimeAuth, true);
	assert.equal(proof.arguments.includes(fixture.literalKey), false);
	assert.equal(proof.arguments[proof.arguments.indexOf("--api-key") + 1], "<REDACTED>", "pass runtime auth only to Pi's in-memory CLI parser, not the OS/Core launch argv");
	assert.equal(proof.arguments[proof.arguments.indexOf("--name") + 1], fixture.launch.name, "the visible pane and program status must carry the delegated task name");
	assert.ok(proof.arguments.includes(`@${fixture.launch.taskFile}`));
	assert.ok(proof.arguments.includes("--no-approve"));
	assert.equal(existsSync(fixture.launch.resultFile), false, "wrapper exit alone must never invent a task outcome");
});

test("Core bootstrap preserves a failing CLI exit code instead of accepting a result artifact", async testContext => {
	const fixture = await createFixture(testContext);
	writeFileSync(fixture.launch.cliPath, `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(fixture.launch.resultFile)}, JSON.stringify({ version: 1, id: ${JSON.stringify(fixture.launch.id)}, status: "completed", summary: "must not override exit evidence" }));
process.exit(7);
`);
	assert.equal((await fixture.run()).code, 7);
});

test("Core runtime authentication overrides a stored credential without persisting the caller key", { timeout: 35_000 }, async testContext => {
	const fixture = await createFixture(testContext);
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(fixture.harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const manifest: { bin: { pi: string } } = JSON.parse(readFileSync(join(sdk.getPackageDir(), "package.json"), "utf8"));
	fixture.launch.cliPath = resolve(sdk.getPackageDir(), manifest.bin.pi);
	fixture.launch.childExtensionPath = join(fixture.harness.directory, "src", "agents", "backends", "herdr", "child", "extension.ts");
	const authFile = join(fixture.launch.agentDir, "auth.json");
	const storedAuth = JSON.stringify({ "core-child-fixture": { type: "api_key", key: "unrelated-stored-fixture" } });
	writeFileSync(authFile, storedAuth);
	writeFileSync(fixture.launch.taskFile, "Verify authentication with the local deterministic provider.");
	let requests = 0;
	let authenticated = true;
	const server = createServer(async (request, response) => {
		for await (const _chunk of request) { /* Drain only; never log provider payloads or headers. */ }
		requests++;
		authenticated &&= request.headers.authorization === `Bearer ${fixture.literalKey}`;
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: "CHILD_AUTH_OK" }, finish_reason: null }] })}\n\n`);
		response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
		response.end("data: [DONE]\n\n");
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	testContext.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
	const address = server.address();
	assert.ok(address && typeof address === "object");
	writeFileSync(join(fixture.launch.agentDir, "models.json"), JSON.stringify({ providers: { "core-child-fixture": {
		api: "openai-completions", apiKey: "unrelated-config-fixture", baseUrl: `http://127.0.0.1:${address.port}/v1`,
		models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 }],
	} } }));
	writeFileSync(join(fixture.launch.agentDir, "settings.json"), JSON.stringify({ quietStartup: true, defaultProjectTrust: "never", cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false }, lastChangelogVersion: "1.6.0" }));
	const result = await fixture.run();
	assert.equal(result.code, 0);
	assert.equal(requests, 1);
	assert.equal(authenticated, true, "the caller runtime key must win over stored credentials (credential redacted)");
	assert.equal(readFileSync(authFile, "utf8"), storedAuth);
	assert.equal(JSON.parse(readFileSync(fixture.launch.resultFile, "utf8")).status, "completed");
	assert.equal(readFileSync(fixture.metadataPath, "utf8").includes(fixture.literalKey), false);
});

test("a missing CLI entry publishes one bootstrap failure without retrying", async testContext => {
	const fixture = await createFixture(testContext);
	const result = await fixture.run();
	assert.equal(result.code, 1);
	const outcome = JSON.parse(readFileSync(fixture.launch.resultFile, "utf8"));
	assert.equal(outcome.id, fixture.launch.id);
	assert.equal(outcome.status, "failed");
	assert.ok(outcome.summary.includes("Cannot find module"));
});
