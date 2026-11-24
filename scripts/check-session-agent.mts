/** Opt-in system check of --agents, --agent, initialPrompt and /batch: the real Pi CLI against a loopback model. No provider account is called. */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createTestHarness, resolvePiRoot } from "../tests/support/harness.mts";

if (!process.argv.includes("--run")) {
	console.log("SKIP: use --run to start the real Pi CLI with isolated settings and a loopback model; add --screens to print the terminal screens.");
	process.exit(0);
}

interface ModelRequest { system: string; tools: string[]; users: string[]; }

const executeFile = promisify(execFile);
const harness = createTestHarness();
const originalEnvironment = { ...process.env };
const agentDirectory = join(harness.directory, "agent 中文");
const workspace = join(harness.directory, "workspace 中文");
for (const path of [join(agentDirectory, "agents"), workspace]) mkdirSync(path, { recursive: true });
const piRoot = resolvePiRoot();
const cliManifest: { bin: { pi: string }; version: string } = JSON.parse(readFileSync(join(piRoot, "package.json"), "utf8"));
const cliPath = join(piRoot, cliManifest.bin.pi);
const requests: ModelRequest[] = [];
const textOf = (content: unknown): string => typeof content === "string" ? content
	: Array.isArray(content) ? content.map((part) => typeof part?.text === "string" ? part.text : "").join("") : "";
const httpServer = createServer(async (request, response) => {
	let body = "";
	for await (const chunk of request) body += chunk.toString();
	const payload: { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }>; stream?: boolean } = JSON.parse(body);
	requests.push({
		system: payload.messages.filter((message) => message.role === "system" || message.role === "developer").map((message) => textOf(message.content)).join("\n"),
		tools: (payload.tools ?? []).map((tool) => tool.function.name),
		users: payload.messages.filter((message) => message.role === "user").map((message) => textOf(message.content)),
	});
	const completion = { id: randomUUID(), object: "chat.completion", created: Math.floor(Date.now() / 1000), model: "fixture", usage: { prompt_tokens: 16, completion_tokens: 8, total_tokens: 24 } };
	const message = { role: "assistant", content: "CHECK_ACK" };
	if (!payload.stream) { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ ...completion, choices: [{ index: 0, message, finish_reason: "stop" }] })); return; }
	response.writeHead(200, { "content-type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({ ...completion, object: "chat.completion.chunk", choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ ...completion, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
});
await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
const port = (httpServer.address() as { port: number }).port;

writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({
	extensions: [fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"))],
	defaultProvider: "session-agent-check", defaultModel: "fixture", defaultProjectTrust: "never", cacheWarming: "off", quietStartup: true, lastChangelogVersion: cliManifest.version,
}));
writeFileSync(join(agentDirectory, "models.json"), JSON.stringify({ providers: { "session-agent-check": {
	api: "openai-completions", apiKey: "unused-local-fixture", baseUrl: `http://127.0.0.1:${port}/v1`,
	models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 }],
} } }));
writeFileSync(join(agentDirectory, "agents", "greeter.md"), ["---", "name: greeter", "description: Greets first", "tools: Read", "initialPrompt: FILE_INITIAL_PROMPT", "---", "GREETER_BODY"].join("\n"));
const sessionAgents = JSON.stringify({ reviewer: { description: "Reviews 中文", prompt: "REVIEWER_BODY", tools: ["Read", "Bash", "Glob"], initialPrompt: "CLI_INITIAL_PROMPT" } });

const piEnvironment: NodeJS.ProcessEnv = { ...process.env, PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" };
for (const name of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET", "HC_SESSION", "HERDR_ENV"]) delete piEnvironment[name];
const baseArguments = ["--offline", "--no-approve", "--no-context-files", "--no-session"];

/** One print-mode run of the real CLI. */
async function printMode(argumentsList: string[]): Promise<{ code: number; stdout: string; stderr: string; requests: ModelRequest[] }> {
	const before = requests.length;
	const child = spawn(process.execPath, [cliPath, ...baseArguments, "-p", ...argumentsList], { cwd: workspace, env: piEnvironment, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
	child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
	const limit = setTimeout(() => child.kill(), 60_000);
	const code = await new Promise<number>((resolve) => child.on("close", (exitCode) => resolve(exitCode ?? -1)));
	clearTimeout(limit);
	return { code, stdout, stderr, requests: requests.slice(before) };
}
async function waitFor(condition: () => boolean, description: string, timeoutMs = 30_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

const passed: string[] = [];
let isolatedPid: number | undefined;
let originalCorePid: number | undefined;
const sessionName = `picm-agent-${randomUUID().slice(0, 8)}`;
const coreEnvironment: NodeJS.ProcessEnv = { ...process.env, HC_SESSION: sessionName, HC_SOCKET: String.raw`\\.\pipe` + "\\" + sessionName + ".sock" };
const hc = async (argumentsList: string[], environment = coreEnvironment): Promise<string> => (await executeFile("hc", argumentsList, { env: environment, timeout: 15_000, encoding: "utf8", windowsHide: true })).stdout;
try {
	const help = await executeFile(process.execPath, [cliPath, "--offline", "--help"], { cwd: workspace, env: piEnvironment, encoding: "utf8", timeout: 60_000, windowsHide: true });
	assert.match(help.stdout, /--agents\b[^\n]*JSON object keyed by agent name/);
	assert.match(help.stdout, /--agent\b[^\n]*Run the main conversation as this agent type/);
	passed.push("--help lists both flags");

	const unknown = await printMode(["--agent", "reviewr", "hello"]);
	assert.equal(unknown.code, 1, unknown.stderr);
	assert.match(unknown.stderr, /Unknown agent type "reviewr" for --agent\. Available types: general-purpose, Explore, Plan, greeter\./);
	assert.equal(unknown.requests.length, 0, "a session whose --agent cannot be honoured calls no model");
	const malformed = await printMode(["--agents", "{not json", "hello"]);
	assert.equal(malformed.code, 1, malformed.stderr);
	assert.match(malformed.stderr, /Invalid --agents: not valid JSON/);
	assert.equal(malformed.requests.length, 0);
	const missingValue = await printMode(["--agent", "--agents", sessionAgents, "hello"]);
	assert.notEqual(missingValue.code, 0, "Pi itself refuses a string flag without a value");
	assert.equal(missingValue.requests.length, 0);
	passed.push("unknown --agent, malformed --agents and a missing value exit nonzero without a model call");

	const reviewer = await printMode(["--agents", sessionAgents, "--agent", "reviewer", "hello 中文"]);
	assert.equal(reviewer.code, 0, reviewer.stderr);
	assert.equal(reviewer.stdout.trim(), "CHECK_ACK");
	assert.equal(reviewer.requests.length, 1);
	assert.match(reviewer.requests[0].system, /REVIEWER_BODY/);
	assert.doesNotMatch(reviewer.requests[0].system, /You are a coding assistant running inside pi/);
	assert.deepEqual(reviewer.requests[0].tools.sort(), ["bash", "read"], "names Pi does not have select nothing");
	assert.deepEqual(reviewer.requests[0].users, ["CLI_INITIAL_PROMPT\n\nhello 中文"]);
	passed.push("--agents with --agent: body as system prompt, tools narrowed, initialPrompt before the command-line prompt");

	const greeter = await printMode(["--agent", "Greeter", "task"]);
	assert.equal(greeter.code, 0, greeter.stderr);
	assert.match(greeter.requests[0].system, /GREETER_BODY/);
	assert.deepEqual(greeter.requests[0].tools, ["read"]);
	assert.deepEqual(greeter.requests[0].users, ["FILE_INITIAL_PROMPT\n\ntask"]);
	const plain = await printMode(["--agents", sessionAgents, "hello"]);
	assert.equal(plain.code, 0, plain.stderr);
	assert.match(plain.requests[0].system, /You are a coding assistant running inside pi/);
	assert.match(plain.requests[0].system, /- reviewer: Reviews 中文/);
	assert.ok(plain.requests[0].tools.includes("Agent"));
	assert.deepEqual(plain.requests[0].users, ["hello"]);
	passed.push("a definition file works with --agent; --agents alone only adds agent types");

	const before = requests.length;
	const rpc = spawn(process.execPath, [cliPath, ...baseArguments, "--mode", "rpc"], { cwd: workspace, env: piEnvironment, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
	let rpcOutput = "";
	let rpcError = "";
	rpc.stdout.on("data", (chunk) => { rpcOutput += chunk.toString(); });
	rpc.stderr.on("data", (chunk) => { rpcError += chunk.toString(); });
	const rpcExit = new Promise<number>((resolve) => rpc.on("close", (code) => resolve(code ?? -1)));
	try {
		rpc.stdin.write(JSON.stringify({ id: "batch", type: "prompt", message: "/batch rename the helpers" }) + "\n");
		await waitFor(() => requests.length > before && /"type":"agent_end"/.test(rpcOutput), "the /batch run: " + rpcError);
	} finally { rpc.stdin.end(); }
	assert.equal(await rpcExit, 0, rpcError);
	assert.equal(requests.length, before + 1);
	assert.match(requests[before].users[0], /^<skill name="batch" location="[^"]+SKILL\.md">[\s\S]*<\/skill>\n\nrename the helpers$/);
	passed.push("/batch submits the bundled skill with the instruction");

	if (process.platform !== "win32" || !(await hc(["--version"], originalEnvironment).then(() => true, () => false))) {
		console.log("SKIP: the terminal UI part needs Herdr Core's hc on Windows for a pseudo-terminal.");
	} else {
		for (const name of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SCOPE", "HC_RUNTIME"]) delete coreEnvironment[name];
		for (const name of ["APPDATA", "LOCALAPPDATA", "XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"]) {
			coreEnvironment[name] = join(harness.directory, "core", name.toLowerCase());
			mkdirSync(coreEnvironment[name]!, { recursive: true });
		}
		originalCorePid = await hc(["server", "status", "--json"], originalEnvironment).then((status) => JSON.parse(status).pid, () => undefined);
		await assert.rejects(hc(["server", "status", "--json"]), "the isolated endpoint must not exist yet");
		isolatedPid = JSON.parse(await hc(["server", "start", "--json"])).pid;
		assert.notEqual(isolatedPid, originalCorePid);
		// The CLI runs inside the pseudo-terminal with its own settings and arguments, whatever environment Core passes on.
		const launcher = join(harness.directory, "terminal-pi.mjs");
		writeFileSync(launcher, [
			`Object.assign(process.env, ${JSON.stringify({ PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" })});`,
			`for (const name of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET", "HC_SESSION", "HERDR_ENV"]) delete process.env[name];`,
			`process.argv = [process.argv[0], ${JSON.stringify(cliPath)}, ...process.argv.slice(2)];`,
			`await import(${JSON.stringify(pathToFileURL(cliPath).href)});`,
		].join("\n"));
		const terminal = async (name: string, argumentsList: string[]): Promise<void> => {
			await hc(["run", "--json", "--bg", "--no-parent", "--no-notify", "--name", name, "--cwd", workspace, "--label", `picm_check_owner=${sessionName}`,
				"--", process.execPath, launcher, ...baseArguments, ...argumentsList]);
		};
		const screen = async (name: string): Promise<string> => {
			const text = await hc(["read", name, "--lines", "200"]);
			if (process.argv.includes("--screens")) console.log(`--- ${name} ---
${text.trimEnd()}`);
			return text;
		};

		let start = requests.length;
		await terminal("initial", ["--agent", "greeter"]);
		await waitFor(() => requests.length > start, "the initial prompt to be submitted without typing").catch(async (error) => { throw new Error(`${error.message}\n${await screen("initial")}`); });
		assert.deepEqual(requests[start].users, ["FILE_INITIAL_PROMPT"]);
		assert.deepEqual(requests[start].tools, ["read"]);
		await waitFor(() => false, "the screen to settle", 1500).catch(() => undefined);
		const initialScreen = await screen("initial");
		assert.equal(initialScreen.split("FILE_INITIAL_PROMPT").length - 1, 1, "the initial prompt is shown once:\n" + initialScreen);
		assert.match(initialScreen, /CHECK_ACK/);
		await hc(["send", "initial", "typed later"]);
		await waitFor(() => requests.length > start + 1, "the typed prompt");
		assert.deepEqual(requests[start + 1].users, ["FILE_INITIAL_PROMPT", "typed later"]);
		passed.push("terminal UI: initialPrompt is submitted as the first turn, shown once, and typing continues the conversation");

		start = requests.length;
		await terminal("joined", ["--agent", "greeter", "from the command line"]);
		await waitFor(() => requests.length > start, "the command-line prompt").catch(async (error) => { throw new Error(`${error.message}\n${await screen("joined")}`); });
		await waitFor(() => false, "a second submission that must not come", 1500).catch(() => undefined);
		assert.equal(requests.length, start + 1);
		assert.deepEqual(requests[start].users, ["FILE_INITIAL_PROMPT\n\nfrom the command line"]);
		passed.push("terminal UI: initialPrompt joins a prompt given on the command line");

		start = requests.length;
		await terminal("refused", ["--agent", "reviewr"]);
		await waitFor(() => false, "the startup error to show", 4000).catch(() => undefined);
		const refusedScreen = await screen("refused");
		assert.match(refusedScreen.replace(/\s+/g, " "), /Unknown agent type "reviewr" for --agent/, refusedScreen);
		assert.doesNotMatch(refusedScreen, /session-agent-suite\.ts|processTicksAndRejections/, "the notice carries no stack trace:\n" + refusedScreen);
		await hc(["send", "refused", "run anyway"]);
		await waitFor(() => false, "a model call that must not come", 1500).catch(() => undefined);
		assert.equal(requests.length, start, "a refused session calls no model");
		await screen("refused");
		passed.push("terminal UI: an unknown --agent is shown and typed prompts reach no model");
	}
	for (const line of passed) console.log(`PASS: ${line}`);
	console.log(`Pi ${cliManifest.version}; ${requests.length} loopback model requests; no provider account was called.`);
} finally {
	if (isolatedPid) {
		const current = JSON.parse(await hc(["server", "status", "--json"]));
		assert.equal(current.pid, isolatedPid, "refuse cleanup when the isolated service identity changes");
		for (const item of JSON.parse(await hc(["ls", "--all", "--json"])).terminals) {
			const record = JSON.parse(await hc(["get", item.address, "--json"]));
			assert.equal(record.labels.picm_check_owner, sessionName, "refuse an unrelated terminal");
			if (record.state === "live") await hc(["kill", record.address]);
			await hc(["rm", record.address]);
		}
		await hc(["server", "stop", "--json"]);
		const currentOriginal = await hc(["server", "status", "--json"], originalEnvironment).then((status) => JSON.parse(status).pid, () => undefined);
		assert.equal(currentOriginal, originalCorePid, "the user's Core must not change");
		console.log(`Original Core PID unchanged: ${originalCorePid ?? "(not running)"}`);
	}
	httpServer.closeAllConnections();
	await new Promise<void>((resolve) => httpServer.close(() => resolve()));
	await new Promise((resolve) => setTimeout(resolve, 200));
	harness.dispose();
}
