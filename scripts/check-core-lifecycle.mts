/** Opt-in Windows system check: disposable Core, real Pi CLI, local deterministic provider, no account calls. */
import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
type ParentCustomMessage = Extract<import("@earendil-works/pi-coding-agent").AgentSession["messages"][number], { role: "custom" }>;
import { createTestHarness } from "../tests/support/harness.mts";

if (process.platform !== "win32" || !process.argv.includes("--run")) {
	console.log("SKIP: use --run on Windows to create an isolated Core instance; no real provider is contacted.");
	process.exit(0);
}
const executeFile = promisify(execFile);
const harness = createTestHarness();
const originalEnvironment = { ...process.env };
const sessionName = `picm-check-${randomUUID().slice(0, 8)}`;
const socket = String.raw`\\.\pipe` + "\\" + sessionName + ".sock";
const directory = join(harness.directory, "Windows space 中文");
const agentDirectory = join(directory, "agent config 中文");
const workspace = join(directory, "workspace 中文");
for (const path of [directory, agentDirectory, workspace]) mkdirSync(path, { recursive: true });
const environment: NodeJS.ProcessEnv = { ...process.env, HC_SESSION: sessionName, HC_SOCKET: socket };
for (const name of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SCOPE", "HC_RUNTIME"]) delete environment[name];
for (const name of ["APPDATA", "LOCALAPPDATA", "XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"]) {
	environment[name] = join(directory, name.toLowerCase());
	mkdirSync(environment[name]!, { recursive: true });
}
const command = async (argumentsList: string[], selectedEnvironment = environment): Promise<string> => (await executeFile("hc", argumentsList, {
	env: selectedEnvironment, timeout: 15_000, encoding: "utf8", windowsHide: true,
})).stdout;
const commandJson = async (argumentsList: string[], selectedEnvironment = environment) => JSON.parse(await command(argumentsList, selectedEnvironment));
const originalStatus = await commandJson(["server", "status", "--json"], originalEnvironment);
let isolatedPid: number | undefined;
let parent: import("@earendil-works/pi-coding-agent").AgentSession | undefined;
let parentRuntime: import("@earendil-works/pi-coding-agent").AgentSessionRuntime | undefined;
let cliParent: ChildProcess | undefined;
let cliExit: Promise<number | null> | undefined;
const cliRecords: Array<Record<string, unknown>> = [];
let cliOutput = "";
let cliError = "";
let cliChildRequests = 0;
const literalHeader = "!" + randomUUID() + "$literal";
let headersRequired = false;
const credentials: string[] = [];
const outputFile = join(directory, "child output 中文.txt");
const parallelFiles = [join(directory, "parallel one 中文.txt"), join(directory, "parallel two 中文.txt")];
const keyVariable = "PI_CONTEXT_METER_CHECK_KEY";
let providerKey: string = randomUUID();
credentials.push(providerKey);
let providerRequests = 0;
let childRequests = 0;
const requestErrors: string[] = [];
let heldSessionPath: string | undefined;
let heldId: string | undefined;
let busyId: string | undefined;
let busyReady = false;
let busySessionPath: string | undefined;
let holdReady = false;
let reloadReady = false;
let releaseReload: (() => void) | undefined;
const parallelSeen = new Set<number>();
let releaseParallel: (() => void) | undefined;
const parallelBarrier = new Promise<void>((resolve) => { releaseParallel = resolve; });
const httpServer = createServer(async (request, response) => {
	try {
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const requestLimit = setTimeout(() => response.destroy(new Error("Fixture request timed out")), 20_000);
		requestLimit.unref();
		response.on("close", () => clearTimeout(requestLimit));
		if (request.headers.authorization !== `Bearer ${providerKey}`) throw new Error("Caller-only authentication mismatch (credential redacted)");
		const payload = JSON.parse(body);
		if (headersRequired && request.headers["x-core-literal"] !== literalHeader) throw new Error("Literal runtime header mismatch (credential redacted)");
		if (headersRequired && request.headers["x-stainless-lang"] !== undefined) throw new Error("Nullable runtime header was not removed");
		providerRequests++;
		const latestUser = payload.messages.findLast((message: { role: string }) => message.role === "user");
		const userText = typeof latestUser?.content === "string" ? latestUser.content : JSON.stringify(latestUser?.content) ?? "";
		const hasToolResult = payload.messages.at(-1)?.role === "tool";
		const toolCall = (name: string, parameters: object, id = randomUUID()) => ({ id, type: "function" as const, function: { name, arguments: JSON.stringify(parameters) } });
		let message: { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> };
		if (userText.includes("START_CLI_AUTH") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [toolCall("core_subagent", { name: "cli-auth", task: "FIXTURE_JOB:cli-auth", tools: "read" })] };
		} else if (userText.includes("FIXTURE_JOB:cli-auth")) {
			cliChildRequests++;
			message = { role: "assistant", content: "CLI_PARENT_AUTH_OK" };
		} else if (userText.includes("START_SINGLE") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [{ id: "launch-single", type: "function", function: {
				name: "core_subagent", arguments: JSON.stringify({ name: "single 中文", task: "FIXTURE_JOB:single", cwd: workspace, tools: "read,write" }),
			} }] };
		} else if (userText.includes("FIXTURE_JOB:single")) {
			childRequests++;
			message = hasToolResult
				? { role: "assistant", content: "CHILD_SINGLE_OK" }
				: { role: "assistant", content: null, tool_calls: [{ id: "child-write", type: "function", function: {
					name: "write", arguments: JSON.stringify({ path: outputFile, content: "real Pi child 中文" }),
				} }] };
		} else if (userText.includes("START_PARALLEL") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [1, 2].map((number) => toolCall("core_subagent", { name: `parallel-${number}`, task: `FIXTURE_JOB:parallel-${number}`, tools: "read,write" })) };
		} else if (userText.includes("FIXTURE_JOB:parallel-")) {
			const number = userText.includes("parallel-1") ? 1 : 2;
			if (!hasToolResult) {
				parallelSeen.add(number);
				if (parallelSeen.size === 2) releaseParallel?.();
				await parallelBarrier;
			}
			message = hasToolResult
				? { role: "assistant", content: `PARALLEL_${number}_OK` }
				: { role: "assistant", content: null, tool_calls: [toolCall("write", { path: parallelFiles[number - 1], content: `parallel ${number} 中文` })] };
		} else if (userText.includes("START_BUSY") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [toolCall("core_subagent", { name: "busy", task: "FIXTURE_JOB:busy", tools: "read" })] };
		} else if (userText.includes("INTERRUPT_BUSY") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [toolCall("core_subagent_interrupt", { id: busyId })] };
		} else if (userText.includes("CANCEL_BUSY") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [toolCall("core_subagent_cancel", { id: busyId })] };
		} else if (userText.includes("RESUME_AFTER_EXIT") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [1, 2].map((number) => toolCall("core_subagent_resume", { name: `resumed-${number}`, sessionPath: busySessionPath, message: "FIXTURE_JOB:resumed" })) };
		} else if (userText.includes("FIXTURE_JOB:resumed")) {
			message = { role: "assistant", content: "RESUMED_OK" };
		} else if (userText.includes("START_FAILURES") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: ["length", "done", "ping"].map((task) => toolCall("core_subagent", { name: task, task: `FIXTURE_JOB:${task}`, tools: "read", interactive: task !== "length" })) };
		} else if (userText.includes("FIXTURE_JOB:length")) {
			message = { role: "assistant", content: "TRUNCATED_FIXTURE" };
		} else if (userText.includes("FIXTURE_JOB:done")) {
			message = { role: "assistant", content: null, tool_calls: [toolCall("core_subagent_done", { summary: "EXPLICIT_DONE_OK" })] };
		} else if (userText.includes("FIXTURE_JOB:ping")) {
			message = { role: "assistant", content: null, tool_calls: [toolCall("core_caller_ping", { message: "HELP_REQUIRED_OK" })] };
		} else if (userText.includes("START_RELOAD") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [toolCall("core_subagent", { name: "reload-child", task: "FIXTURE_JOB:reload", tools: "read" })] };
		} else if (userText.includes("FIXTURE_JOB:reload")) {
			reloadReady = true;
			await new Promise<void>((resolve) => { releaseReload = resolve; });
			message = { role: "assistant", content: "RELOAD_OK" };
		} else if (userText.includes("FIXTURE_JOB:busy")) {
			busyReady = true;
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(`data: ${JSON.stringify({ id: randomUUID(), object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: "WORK_IN_PROGRESS" }, finish_reason: null }] })}\n\n`);
			return;
		} else if (userText.includes("START_HOLD") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [{ id: "launch-hold", type: "function", function: {
				name: "core_subagent", arguments: JSON.stringify({ name: "held", task: "FIXTURE_JOB:hold", tools: "read", interactive: true }),
			} }] };
		} else if (userText.includes("TRY_LIVE_RESUME") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [{ id: "resume-held", type: "function", function: {
				name: "core_subagent_resume", arguments: JSON.stringify({ sessionPath: heldSessionPath, message: "FIXTURE_JOB:resume" }),
			} }] };
		} else if (userText.includes("CANCEL_HOLD") && !hasToolResult) {
			message = { role: "assistant", content: null, tool_calls: [{ id: "cancel-held", type: "function", function: {
				name: "core_subagent_cancel", arguments: JSON.stringify({ id: heldId }),
			} }] };
		} else if (userText.includes("FIXTURE_JOB:hold")) {
			holdReady = true;
			message = { role: "assistant", content: "HOLD_READY" };
		} else if (userText.includes("FIXTURE_JOB:resume")) {
			message = { role: "assistant", content: "RESUME_OK" };
		} else {
			message = { role: "assistant", content: userText.includes("Core subagent") ? "PARENT_ACK" : "PARENT_IDLE" };
		}
		const finishReason = userText.includes("FIXTURE_JOB:length") ? "length" : message.tool_calls ? "tool_calls" : "stop";
		const completion = { id: randomUUID(), object: "chat.completion", created: Math.floor(Date.now() / 1000), model: "fixture", choices: [{ index: 0, message, finish_reason: finishReason }], usage: { prompt_tokens: 16, completion_tokens: 8, total_tokens: 24 } };
		if (payload.stream) {
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(`data: ${JSON.stringify({ ...completion, object: "chat.completion.chunk", choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
			response.write(`data: ${JSON.stringify({ ...completion, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\n`);
			response.end("data: [DONE]\n\n");
		} else {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify(completion));
		}
	} catch (error) {
		requestErrors.push(error instanceof Error ? error.message : String(error));
		response.writeHead(500); response.end("fixture failed");
	}
});
await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
const port = httpServer.address();
assert.ok(port && typeof port === "object");
const provider = { api: "openai-completions", apiKey: "$" + keyVariable, baseUrl: `http://127.0.0.1:${port.port}/v1`, models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 }] };
const pluginPath = join(directory, "pi-cockpit");
for (const part of ["extensions", "src"]) cpSync(fileURLToPath(new URL(`../${part}`, import.meta.url)), join(pluginPath, part), { recursive: true });
cpSync(fileURLToPath(new URL("../package.json", import.meta.url)), join(pluginPath, "package.json"));
cpSync(fileURLToPath(new URL("../compat", import.meta.url)), join(pluginPath, "compat"), { recursive: true });
const installedPackages = join(homedir(), ".pi", "agent", "npm", "node_modules");
const herdrPackage = join(installedPackages, "pi-herdr-agents");
const subagentsPackage = join(installedPackages, "@tintinweb", "pi-subagents");
for (const packageDirectory of [herdrPackage, subagentsPackage]) assert.ok(existsSync(join(packageDirectory, "package.json")), "both external backends must already be installed");
writeFileSync(join(agentDirectory, "models.json"), JSON.stringify({ providers: { "core-check": provider } }));
writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({
	packages: [{ source: herdrPackage, extensions: [] }, subagentsPackage],
	extensions: [pluginPath, join(pluginPath, "compat", "herdr")], defaultProvider: "core-check", defaultModel: "fixture", quietStartup: true,
	defaultProjectTrust: "never", cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false }, lastChangelogVersion: "1.6.0",
}));
const ownershipFile = join(harness.directory, "core-ownership.json");
writeFileSync(ownershipFile, JSON.stringify({ directory, session: sessionName, socket, originalPid: originalStatus.pid }, null, 2));
const waitFor = async (condition: () => boolean, label: string, timeout = 45_000): Promise<void> => {
	const deadline = Date.now() + timeout;
	while (!condition()) {
		assert.equal(requestErrors.length, 0, requestErrors.join("\n"));
		if (Date.now() > deadline) throw new Error(`Timed out: ${label}. Evidence: ${directory}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
};
try {
	await assert.rejects(command(["server", "status", "--json"]), "isolated endpoint must initially be unavailable");
	const started = await commandJson(["server", "start", "--json"]);
	isolatedPid = started.pid;
	assert.notEqual(isolatedPid, originalStatus.pid);
	const anchor = await commandJson(["run", "--json", "--bg", "--no-parent", "--no-notify", "--label", `picm_check_owner=${sessionName}`, "--", process.execPath, "-e", "setInterval(()=>{},1000)"]);
	Object.assign(process.env, environment, { HC_TERMINAL_ID: anchor.address, HC_TERMINAL_SOCKET: socket, PI_CODING_AGENT_DIR: agentDirectory, PI_SKIP_VERSION_CHECK: "1", PI_OFFLINE: "1", [keyVariable]: providerKey });
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const services = await sdk.createAgentSessionServices({ cwd: workspace, agentDir: agentDirectory });
	assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
	const model = services.modelRuntime.getModel("core-check", "fixture");
	assert.ok(model);
	const created = await sdk.createAgentSessionFromServices({ services, model, thinkingLevel: "off", sessionManager: sdk.SessionManager.create(workspace, join(directory, "parent sessions")) });
	parent = created.session;
	parentRuntime = new sdk.AgentSessionRuntime(parent, services, async () => { throw new Error("replacement not used by this check"); });
	await parent.bindExtensions({ mode: "print", onError: (error) => { requestErrors.push(error.error); } });
	assert.ok(parent.getAllTools().some((tool) => tool.name === "Agent"), "the external non-Herdr backend must remain loaded");
	assert.ok(!parent.getActiveToolNames().includes("Agent"));
	await parent.prompt("START_SINGLE");
	await waitFor(() => parent!.messages.some((message) => message.role === "custom" && message.customType === "pi-context-meter:core-result"), "automatic result");
	await parent.waitForIdle();
	const outcome = parent.messages.find((message) => message.role === "custom" && message.customType === "pi-context-meter:core-result");
	assert.ok(outcome && outcome.role === "custom");
	assert.equal((outcome.details as { status: string }).status, "completed", JSON.stringify(outcome));
	assert.equal(readFileSync(outputFile, "utf8"), "real Pi child 中文");
	assert.equal(parent.getLastAssistantText(), "PARENT_ACK");
	assert.equal(childRequests, 2);
	const results = () => parent!.messages.filter((message): message is ParentCustomMessage => message.role === "custom" && message.customType === "pi-context-meter:core-result");
	const lastTool = (name: string) => {
		const message = parent!.messages.findLast((message) => message.role === "toolResult" && message.toolName === name);
		assert.ok(message && message.role === "toolResult", `missing ${name} result`);
		return message;
	};
	await parent.prompt("START_PARALLEL");
	await waitFor(() => results().length === 3, "parallel child results");
	await parent.waitForIdle();
	assert.equal(parallelSeen.size, 2, "both children must reach the provider concurrently");
	for (const [index, file] of parallelFiles.entries()) assert.equal(readFileSync(file, "utf8"), `parallel ${index + 1} 中文`);
	await parent.prompt("START_HOLD");
	const heldLaunch = lastTool("core_subagent");
	heldSessionPath = (heldLaunch.details as { sessionFile: string }).sessionFile;
	heldId = (heldLaunch.details as { id: string }).id;
	await waitFor(() => holdReady, "interactive held child");
	await parent.prompt("TRY_LIVE_RESUME");
	const liveResume = parent.messages.findLast((message) => message.role === "toolResult" && message.toolName === "core_subagent_resume");
	assert.ok(liveResume && liveResume.role === "toolResult");
	const liveResumeBlocked = liveResume.isError === true;
	await parent.prompt("CANCEL_HOLD");
	await waitFor(() => results().length >= (liveResumeBlocked ? 4 : 5), "held child cleanup");
	await parent.waitForIdle();
	assert.equal(liveResumeBlocked, true, "resume must reject a session whose previous child is still live");
	await parent.prompt("START_BUSY");
	const busyLaunch = lastTool("core_subagent");
	busyId = (busyLaunch.details as { id: string }).id;
	busySessionPath = (busyLaunch.details as { sessionFile: string }).sessionFile;
	const busyMetadata = JSON.parse(readFileSync(`${busySessionPath}.core.json`, "utf8"));
	await waitFor(() => busyReady, "busy streaming child");
	await parent.prompt("INTERRUPT_BUSY");
	assert.equal(lastTool("core_subagent_interrupt").isError, false);
	await waitFor(() => existsSync(busyMetadata.activityFile) && JSON.parse(readFileSync(busyMetadata.activityFile, "utf8")).phase === "interrupted", "Escape must abort the turn, not the process");
	assert.equal((await commandJson(["get", (busyLaunch.details as { terminal: string }).terminal, "--json"])).state, "live");
	assert.equal(results().length, 4, "interrupt must not publish a result");
	await parent.prompt("CANCEL_BUSY");
	await waitFor(() => results().length === 5, "cancelled busy child");
	await parent.waitForIdle();
	assert.ok(results().some((message) => (message.details as { id: string; status: string }).id === busyId && (message.details as { status: string }).status === "cancelled"));
	const runtimeKey = "!" + randomUUID() + "$literal";
	providerKey = runtimeKey;
	credentials.push(runtimeKey);
	delete process.env[keyVariable];
	await services.modelRuntime.setRuntimeApiKey("core-check", providerKey);
	await parent.prompt("RESUME_AFTER_EXIT");
	const resumes = parent.messages.filter((message) => message.role === "toolResult" && message.toolName === "core_subagent_resume" && message.toolCallId !== "resume-held");
	assert.equal(resumes.length, 2);
	assert.equal(resumes.filter((message) => message.role === "toolResult" && message.isError).length, 1, "only one concurrent resume may acquire the saved session");
	await waitFor(() => results().length === 6, "resumed child completion");
	await parent.waitForIdle();
	assert.ok(results().some((message) => typeof message.content === "string" && message.content.includes("RESUMED_OK")));
	assert.equal(readFileSync(join(agentDirectory, "auth.json"), "utf8").includes(providerKey), false, "runtime-only credential must not be persisted");
	await parent.prompt("START_RELOAD");
	await waitFor(() => reloadReady, "reload child readiness");
	await parent.reload();
	releaseReload?.();
	await waitFor(() => results().length === 7, "result delivery after reload");
	await parent.waitForIdle();
	await parent.prompt("START_FAILURES");
	await waitFor(() => results().length === 10, "failed, explicit done and parent-help child outcomes");
	await parent.waitForIdle();
	for (const [name, status] of [["length", "failed"], ["done", "completed"], ["ping", "ping"]]) {
		assert.ok(results().some((message) => (message.details as { name: string; status: string }).name === name && (message.details as { status: string }).status === status), `${name} must deliver ${status}`);
	}
	assert.equal(new Set(results().map((message) => (message.details as { id: string }).id)).size, 10, "each owned child must deliver exactly one result");
	for (const result of results()) {
		assert.equal((result.details as { exitConfirmed: boolean }).exitConfirmed, true, "system checks require owned terminal exit evidence");
		if (["completed", "ping"].includes((result.details as { status: string }).status)) assert.equal((result.details as { exitCode: number }).exitCode, 0, "successful child exit must be clean");
	}
	const inspectArtifacts = (path: string): void => {
		for (const entry of readdirSync(path, { withFileTypes: true })) {
			const file = join(path, entry.name);
			if (entry.isDirectory()) inspectArtifacts(file);
			else if (/\.(?:json|jsonl|md|lock|txt)$/.test(entry.name)) assert.equal(credentials.some((credential) => readFileSync(file, "utf8").includes(credential)), false, "runtime credentials must not enter any launch artifact or transcript");
		}
	};
	inspectArtifacts(join(directory, "parent sessions"));
	writeFileSync(join(directory, "parent.jsonl"), readFileSync(parent.sessionFile!, "utf8"));
	await parentRuntime.dispose();
	parentRuntime = undefined;
	providerKey = "!" + randomUUID() + "$literal";
	credentials.push(providerKey, literalHeader);
	headersRequired = true;
	writeFileSync(join(agentDirectory, "auth.json"), JSON.stringify({ "core-check": { type: "api_key", key: "different-stored-fixture" } }));
	const headerExtension = join(directory, "caller headers.ts");
	writeFileSync(headerExtension, `export default function (api) {
		api.on("session_start", async (_event, context) => {
			const provider = context.modelRegistry.getProvider("core-check");
			const inherited = provider?.auth.apiKey;
			if (!provider || !inherited) throw new Error("Fixture provider missing");
			context.modelRegistry.registerProvider({ ...provider, auth: { ...provider.auth, apiKey: { ...inherited,
				resolve: async (input) => {
					const resolved = await inherited.resolve(input);
					if (!resolved) return resolved;
					return { ...resolved, auth: { ...resolved.auth, headers: { ...resolved.auth.headers, "x-core-literal": process.env.PICM_CHECK_LITERAL_HEADER, "x-stainless-lang": null } } };
				}
			} } });
			await context.modelRegistry.refresh({ allowNetwork: false });
		});
	}`);
	const manifest: { bin: { pi: string } } = JSON.parse(readFileSync(join(sdk.getPackageDir(), "package.json"), "utf8"));
	const cliPath = join(sdk.getPackageDir(), manifest.bin.pi);
	cliParent = spawn(process.execPath, [cliPath, "--mode", "rpc", "--model", "core-check/fixture", "--api-key", providerKey, "--session-dir", join(directory, "CLI parent sessions"), "--no-approve", "-e", headerExtension], {
		cwd: workspace, env: { ...process.env, PICM_CHECK_LITERAL_HEADER: literalHeader }, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
	});
	cliExit = new Promise<number | null>((resolve, reject) => { cliParent!.once("error", () => reject(new Error("CLI parent startup failed (credential redacted)"))); cliParent!.once("close", resolve); });
	cliParent.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
		cliOutput += chunk;
		let newline: number;
		while ((newline = cliOutput.indexOf("\n")) >= 0) {
			const line = cliOutput.slice(0, newline).replace(/\r$/, "");
			cliOutput = cliOutput.slice(newline + 1);
			if (!line.trim()) continue;
			try { cliRecords.push(JSON.parse(line)); } catch { requestErrors.push("Invalid CLI parent protocol record"); }
		}
	});
	cliParent.stderr!.setEncoding("utf8").on("data", (chunk: string) => { cliError += chunk; });
	cliParent.stdin!.write(JSON.stringify({ id: "cli-auth", type: "prompt", message: "START_CLI_AUTH" }) + "\n");
	await waitFor(() => cliRecords.some((record) => record.type === "message_end" && (record.message as { customType?: string } | undefined)?.customType === "pi-context-meter:core-result"), "literal CLI --api-key and resolved headers", 60_000);
	const cliResult = cliRecords.find((record) => record.type === "message_end" && (record.message as { customType?: string } | undefined)?.customType === "pi-context-meter:core-result")!.message as { details: { status: string; exitConfirmed: boolean; exitCode: number }; content: string };
	assert.equal(cliResult.details.status, "completed");
	assert.equal(cliResult.details.exitConfirmed, true);
	assert.equal(cliResult.details.exitCode, 0);
	assert.ok(cliResult.content.includes("CLI_PARENT_AUTH_OK"));
	assert.equal(cliChildRequests, 1);
	await waitFor(() => cliRecords.some((record) => {
		if (record.type !== "message_end") return false;
		const message = record.message as { role?: string; content?: Array<{ text?: string }> } | undefined;
		return message?.role === "assistant" && message.content?.some((block) => block.text === "PARENT_ACK") === true;
	}), "CLI parent automatic wakeup");
	cliParent.stdin!.end();
	assert.equal(await cliExit, 0, "the unmodified CLI parent must exit cleanly");
	cliParent = undefined;
	assert.equal(cliRecords.filter((record) => record.type === "message_end" && (record.message as { customType?: string } | undefined)?.customType === "pi-context-meter:core-result").length, 1);
	assert.equal(credentials.some((credential) => (JSON.stringify(cliRecords) + cliError + cliOutput).includes(credential)), false, "credentials must not appear in CLI output");
	inspectArtifacts(join(directory, "CLI parent sessions"));
	assert.equal(credentials.some((credential) => readFileSync(join(agentDirectory, "auth.json"), "utf8").includes(credential)), false);
	const passedEvidence = { compatibilityConfiguration: true, externalSubagentsRetained: true, single: true, parallel: true, parentWakeup: true, callerEnvironmentAuth: true, runtimeOnlyAuth: true, literalParentCliApiKey: true, storedAuthOverride: true, resolvedLiteralHeaders: true, nullableHeaders: true, interrupt: true, cancel: true, resume: true, resumeExclusivity: true, reload: true, failedOutcome: true, explicitDone: true, callerPing: true, credentialArtifactsClean: true, windowsChinesePaths: true, isolatedOriginalExitCodesChecked: true, uniqueSdkResults: 10, uniqueCliResults: 1, childRequests, cliChildRequests, providerRequests, piVersion: "1.6.0", coreVersion: started.version };
	writeFileSync(join(directory, "passed.json"), JSON.stringify(passedEvidence, null, 2));
	console.log("PASS: single/parallel Pi children, automatic results, env/runtime/CLI auth, literal/nullable headers, interrupt/cancel/resume, reload, failure/done/ping, Windows space/Chinese paths");
} finally {
	if (cliParent && cliParent.exitCode === null && cliParent.signalCode === null) {
		cliParent.stdin?.end();
		const cleanExit = await Promise.race([cliExit!.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000))]);
		if (!cleanExit) { cliParent.kill(); await cliExit; }
	}
	await parentRuntime?.dispose();
	if (isolatedPid) {
		const current = await commandJson(["server", "status", "--json"]);
		assert.equal(current.pid, isolatedPid, "refuse cleanup when the isolated service identity changes");
		assert.notEqual(current.pid, originalStatus.pid);
		const records = (await commandJson(["ls", "--all", "--json"])).terminals;
		for (const item of records) {
			const record = await commandJson(["get", item.address, "--json"]);
			assert.ok(record.labels.picm_check_owner === sessionName || typeof record.labels.pi_context_meter_owner === "string", "refuse an unrelated terminal");
			if (record.state === "live") await command(["kill", record.address]);
			await command(["rm", record.address]);
		}
		assert.equal((await commandJson(["ls", "--all", "--json"])).terminals.length, 0);
		await command(["server", "stop", "--json"]);
	}
	assert.equal((await commandJson(["server", "status", "--json"], originalEnvironment)).pid, originalStatus.pid, "the user's Core must not change");
	for (const name of Object.keys(process.env)) if (!(name in originalEnvironment)) delete process.env[name];
	Object.assign(process.env, originalEnvironment);
	httpServer.closeAllConnections();
	await new Promise<void>((resolve) => httpServer.close(() => resolve()));
	console.log(`Evidence retained: ${directory}`);
	console.log(`Original Core PID unchanged: ${originalStatus.pid}`);
}
