/** Host contracts through the real Pi SDK; only the external Core CLI is replaced by a deterministic transport. */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { AssistantMessage, AssistantMessageEventStream, ToolCall } from "@earendil-works/pi-ai";
import type { AgentSession, ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { readCredentialBootstrap } from "../../../src/agents/backends/herdr/credential-bootstrap.ts";
import { readLaunch, writeArtifact, type HerdrLaunch, type HerdrOutcome } from "../../../src/agents/backends/herdr/protocol.ts";
import { createTestHarness } from "../../support/harness.mts";

type ParentCustomMessage = Extract<AgentSession["messages"][number], { role: "custom" }>;

interface TerminalRecord {
	address: string;
	name: string;
	state: "live" | "finished";
	exit_code: number;
	labels: Record<string, string>;
	parent: string | null;
}

async function waitFor(condition: () => boolean, label: string): Promise<void> {
	const deadline = Date.now() + 6000;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** `suite` selects the unified Agent tools instead of the core_* tools; both drive the same Core host. */
async function createHost(testContext: TestContext, parentLabels: Record<string, string> = {}, withUI = false, suite = false) {
	const harness = createTestHarness();
	const originalEnvironment = { ...process.env };
	const originalExecFile = childProcess.execFile;
	const socket = String.raw`\\.\pipe\core-host-fixture-` + randomUUID();
	Object.assign(process.env, { HC_TERMINAL_ID: "t1", HC_TERMINAL_SOCKET: socket, HC_SOCKET: "wrong-endpoint", HC_SESSION: "core-host-fixture", PI_CODING_AGENT_DIR: join(harness.directory, "agent") });
	if (suite) process.env.PI_COCKPIT_AGENT_SUITE = "1";
	else delete process.env.PI_COCKPIT_AGENT_SUITE;
	delete process.env.HERDR_ENV;
	delete process.env.PI_CONTEXT_METER_CORE_CHILD;
	const launches: HerdrLaunch[] = [];
	const terminals = new Map<string, TerminalRecord>();
	const parentTerminal: TerminalRecord = { address: "t1", name: "parent", state: "live", exit_code: 0, labels: parentLabels, parent: null };
	const panels = new Set<string>();
	const commands: Array<{ argumentsList: string[]; socket: string | undefined }> = [];
	let dispatch: "normal" | "bad-reply" | "unknown" = "normal";
	let inspectionCount = 0;
	let removalStarted = false;
	let removalBarrier: Promise<void> | undefined;
	let releaseRemoval: (() => void) | undefined;
	let cleanupRuntime: () => Promise<void> = async () => {};
	testContext.after(async () => {
		releaseRemoval?.();
		await cleanupRuntime();
		childProcess.execFile = originalExecFile;
		syncBuiltinESMExports();
		for (const name of Object.keys(process.env)) if (!(name in originalEnvironment)) delete process.env[name];
		Object.assign(process.env, originalEnvironment);
		harness.dispose();
	});
	const activate = (launch: HerdrLaunch): TerminalRecord => {
		const argumentsList = commands.find((command) => command.argumentsList[0] === "run" && command.argumentsList.at(-1) === join(dirname(launch.taskFile), "launch.json"))!.argumentsList;
		const labels: Record<string, string> = {};
		for (let index = 0; index < argumentsList.length; index++) {
			if (argumentsList[index] !== "--label") continue;
			const label = argumentsList[++index];
			const separator = label.indexOf("=");
			labels[label.slice(0, separator)] = label.slice(separator + 1);
		}
		const parentIndex = argumentsList.indexOf("--parent");
		const parent = argumentsList.includes("--no-parent") ? null : parentIndex >= 0 ? argumentsList[parentIndex + 1] : "t1";
		const record: TerminalRecord = { address: `t${launches.indexOf(launch) + 2}`, name: launch.resourceName!, state: "live", exit_code: 0, labels, parent };
		terminals.set(record.address, record);
		if (labels["herdr.space"] && labels["herdr.tab"]) panels.add(record.address);
		return record;
	};
	const runCommand = async (program: string, argumentsList: string[], options: childProcess.ExecFileOptions): Promise<{ stdout: string; stderr: string }> => {
		assert.ok(program === "hc" || program === "herdr-core", "the test must not execute another program");
		commands.push({ argumentsList, socket: options.env?.HC_SOCKET });
		if (argumentsList[0] === "--version") return { stdout: "fixture Core", stderr: "" };
		if (argumentsList[0] === "ls") return { stdout: JSON.stringify({ terminals: [...terminals.values()] }), stderr: "" };
		if (argumentsList[0] === "run") {
			const launch = readLaunch(argumentsList.at(-1)!);
			launches.push(launch);
			// The fake child writes only the persistent session header. Pi still owns parent persistence.
			writeFileSync(launch.sessionFile, JSON.stringify({ type: "session", version: 3, id: randomUUID(), timestamp: new Date().toISOString(), cwd: launch.cwd }) + "\n");
			if (dispatch === "unknown") throw Object.assign(new Error("Dispatch acknowledgement lost"), { stderr: "" });
			const terminal = activate(launch);
			return { stdout: dispatch === "bad-reply" ? "{broken" : JSON.stringify({ address: terminal.address }), stderr: "" };
		}
		const record = argumentsList[1] === parentTerminal.address ? parentTerminal
			: [...terminals.values()].find((terminal) => terminal.address === argumentsList[1] || terminal.name === argumentsList[1]);
		if (argumentsList[0] === "get") inspectionCount++;
		if (!record) throw Object.assign(new Error("Terminal not found"), { stderr: JSON.stringify({ error: { kind: "not_found" } }) });
		if (argumentsList[0] === "get") return { stdout: JSON.stringify(record), stderr: "" };
		if (argumentsList[0] === "kill") { record.state = "finished"; panels.delete(record.address); }
		if (argumentsList[0] === "rm") {
			assert.equal(record.state, "finished", "never remove a live terminal");
			removalStarted = true;
			await removalBarrier;
			terminals.delete(record.address);
		}
		return { stdout: "", stderr: "" };
	};
	const fixtureExecFile = (() => { throw new Error("The CLI fixture supports the promised transport only"); }) as unknown as typeof childProcess.execFile;
	Object.defineProperty(fixtureExecFile, promisify.custom, { value: runCommand });
	childProcess.execFile = fixtureExecFile;
	syncBuiltinESMExports();
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const ai: typeof import("@earendil-works/pi-ai") = await import(harness.moduleUrl("@earendil-works/pi-ai"));
	writeFileSync(join(harness.directory, "package.json"), JSON.stringify({ name: "pi-cockpit", type: "module" }));
	const extensionPath = fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"));
	let nextCalls: Array<{ name: string; parameters: ToolCall["arguments"]; id: string }> = [];
	let extensionApi: ExtensionAPI | undefined;
	const extensionErrors: string[] = [];
	const createRuntime: import("@earendil-works/pi-coding-agent").CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
		const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off", defaultProjectTrust: "never" });
		const services = await sdk.createAgentSessionServices({ cwd, agentDir: process.env.PI_CODING_AGENT_DIR, settingsManager, resourceLoaderOptions: {
			additionalExtensionPaths: [extensionPath],
			noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
			extensionFactories: [(api) => {
				extensionApi = api;
				api.registerProvider("core-host", {
					apiKey: "disposable-host-fixture", api: "openai-completions", baseUrl: "https://example.invalid",
					models: ["fixture", "alternate"].map((id) => ({ id, name: id, reasoning: false, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 })),
					streamSimple(model): AssistantMessageEventStream {
						const calls = nextCalls;
						nextCalls = [];
						const stream = ai.createAssistantMessageEventStream();
						const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id,
							content: calls.length ? calls.map((call) => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.parameters })) : [{ type: "text", text: "HOST_ACK" }],
							stopReason: calls.length ? "toolUse" : "stop", timestamp: Date.now(),
							usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
						stream.push({ type: "done", reason: calls.length ? "toolUse" : "stop", message });
						return stream;
					},
				});
				for (const name of suite ? ["core_statistics"] : ["Agent", "core_statistics"]) api.registerTool({ name, label: "Unrelated fixture", description: "Not a delegation tool", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "unrelated" }], details: {} }; } });
			}],
		} });
		assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
		const model = services.modelRuntime.getModel("core-host", "fixture");
		assert.ok(model);
		return { ...(await sdk.createAgentSessionFromServices({ services, model, thinkingLevel: "off", sessionManager, sessionStartEvent })), services, diagnostics: services.diagnostics };
	};
	const runtime = await sdk.createAgentSessionRuntime(createRuntime, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR!, sessionManager: sdk.SessionManager.create(harness.directory, join(harness.directory, "parents")) });
	const widgetUpdates: Array<{ key: string; content: unknown }> = [];
	const widgets = new Map<string, unknown>([["pi-context-meter-core-agents", ["Legacy child list"]]]);
	const uiContext = new Proxy({
		setWidget(key: string, content: unknown) {
			widgetUpdates.push({ key, content });
			if (content === undefined) widgets.delete(key);
			else widgets.set(key, content);
		},
	} as ExtensionUIContext, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
	const bind = async () => { await runtime.session.bindExtensions({ mode: withUI ? "tui" : "print",
		...(withUI ? { uiContext } : {}), onError: (error) => { extensionErrors.push(error.error); } }); };
	runtime.setRebindSession(bind);
	await bind();
	let disposed = false;
	const results = () => runtime.session.messages.filter((message): message is ParentCustomMessage => message.role === "custom" && message.customType === "pi-context-meter:core-result");
	const finish = (launch: HerdrLaunch, status: HerdrOutcome["status"] = "completed", exitCode = 0): void => {
		const terminal = [...terminals.values()].find((record) => record.name === launch.resourceName) ?? activate(launch);
		terminal.labels.pi_context_meter_owner = launch.id;
		terminal.state = "finished";
		terminal.exit_code = exitCode;
		panels.delete(terminal.address);
		writeArtifact(launch.resultFile, { version: 1, id: launch.id, status, summary: "FIXTURE_RESULT" });
	};
	cleanupRuntime = async () => {
		if (!disposed) {
			for (const launch of launches) finish(launch, "cancelled");
			await runtime.dispose();
		}
	};
	const request = async (calls: Array<{ name: string; parameters: ToolCall["arguments"] }>) => {
		await runtime.session.waitForIdle();
		nextCalls = calls.map((call) => ({ ...call, id: randomUUID() }));
		const ids = nextCalls.map((call) => call.id);
		await runtime.session.prompt("Exercise the public Core host tools");
		assert.deepEqual(extensionErrors, []);
		return ids.map((id) => {
			const result = runtime.session.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
			assert.ok(result && result.role === "toolResult", "each requested tool must produce a finalized result");
			return result;
		});
	};
	const suiteResults = () => runtime.session.messages.filter((message): message is ParentCustomMessage => message.role === "custom" && message.customType === "pi-cockpit:agent-result");
	return {
		harness, runtime, launches, terminals, panels, parentTerminal, commands, socket, results, suiteResults, finish, activate, widgets, widgetUpdates,
		request: async (name: string, parameters: ToolCall["arguments"]) => (await request([{ name, parameters }]))[0],
		requestMany: request,
		setDispatch(value: typeof dispatch) { dispatch = value; },
		get api() { assert.ok(extensionApi); return extensionApi; },
		get inspectionCount() { return inspectionCount; },
		get removalStarted() { return removalStarted; },
		holdRemoval() { removalBarrier = new Promise<void>((resolve) => { releaseRemoval = resolve; }); },
		releaseRemoval: () => releaseRemoval?.(),
		async dispose() { await runtime.dispose(); disposed = true; },
	};
}

const windowsOnly = { skip: process.platform !== "win32" };

test("Core children stay in the sidebar without restoring editor widgets after launch, interrupt or reload", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, {}, true);
	assert.equal(host.widgets.has("pi-context-meter-core-agents"), false, "clear a widget left by an older extension");
	await host.request("core_subagent", { name: "sidebar-only", task: "fixture", tools: "read" });
	assert.equal(host.widgets.has("pi-context-meter-core-agents"), false, "launch must not render a duplicate list");
	await host.request("core_subagent_interrupt", { name: "sidebar-only" });
	await host.runtime.session.reload();
	assert.equal(host.launches.length, 1, "reload keeps the existing child");
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "sidebar-only child completion");
	assert.equal(host.widgetUpdates.some(({ content }) => content !== undefined), false,
		"launch, status monitoring, interrupt, reload and completion never write agent rows above the editor");
});

test("Core children stay background-only while the native Agents tree survives reload", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, { "herdr.space": "parent-space", "herdr.tab": "parent-tab", unrelated: "never-inherited" });
	const result = await host.request("core_subagent", { name: "panel-review", task: "fixture", tools: "read" });
	assert.equal(result.isError, false);
	const child = [...host.terminals.values()][0];
	assert.equal(child.parent, host.parentTerminal.address, "the native Agents sidebar groups this child under its parent");
	assert.equal(child.labels["herdr.space"], undefined, "launch must not ask Herdr to adopt a pane");
	assert.equal(child.labels["herdr.tab"], undefined);
	assert.equal(child.labels.unrelated, undefined);
	assert.equal(host.panels.size, 0, "a visible parent must not cause automatic child panels");
	await host.runtime.session.reload();
	assert.equal(host.panels.size, 0);
	assert.equal(host.launches.length, 1);
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "background child completion");
	assert.equal(host.panels.size, 0);
	assert.equal(host.terminals.size, 0);
	assert.equal((host.results()[0].details as { exitConfirmed: boolean }).exitConfirmed, true);
});

test("Core children without a complete GUI binding remain background children", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, { "herdr.space": "orphan-space" });
	const result = await host.request("core_subagent", { name: "background-review", task: "fixture", tools: "read" });
	assert.equal(result.isError, false);
	const child = [...host.terminals.values()][0];
	assert.equal(child.parent, host.parentTerminal.address);
	assert.equal(child.labels["herdr.space"], undefined, "a partial GUI binding must not invent a tab or space");
	assert.equal(child.labels["herdr.tab"], undefined);
	assert.equal(host.panels.size, 0);
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "background child completion");
});

test("Core launch uses installed Node/Pi, the caller binding and a bounded child policy", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	const directory = join(host.harness.directory, "space 中文");
	mkdirSync(directory);
	const result = await host.request("core_subagent", { name: "child 中文", task: "PRIVATE_TASK_TEXT", cwd: directory, tools: "read" });
	assert.equal(result.isError, false);
	const launch = host.launches[0];
	assert.deepEqual(launch.tools, ["read", "core_subagent_done", "core_caller_ping"]);
	assert.equal(launch.cwd, directory);
	assert.equal(launch.projectTrusted, false);
	assert.ok(isAbsolute(launch.cliPath));
	const command = host.commands.find((command) => command.argumentsList[0] === "run")!;
	assert.equal(command.socket, host.socket, "use HC_TERMINAL_SOCKET, not a stale service endpoint");
	assert.equal(command.argumentsList[command.argumentsList.indexOf("--") + 1], process.execPath);
	assert.equal(command.argumentsList[command.argumentsList.indexOf("--") + 2], "--single-threaded", "avoid Node's Windows V8 shutdown race in the child, not in the parent");
	assert.ok(!command.argumentsList.includes("bash"));
	assert.ok(!JSON.stringify(command.argumentsList).includes("PRIVATE_TASK_TEXT"));
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "child result");
});

test("a matching child artifact does not complete a live Core process", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.request("core_subagent", { name: "live", task: "fixture", tools: "read" });
	const launch = host.launches[0];
	writeArtifact(launch.resultFile, { version: 1, id: launch.id, status: "completed", summary: "not exited" });
	const initialInspections = host.inspectionCount;
	await waitFor(() => host.inspectionCount > initialInspections, "live inspection");
	assert.equal(host.results().length, 0, "task artifacts alone are not exit evidence");
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "confirmed completion");
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "rm").length, 1);
});

test("nonzero Core exit cannot be reported as successful child completion", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.request("core_subagent", { name: "bad exit", task: "fixture", tools: "read" });
	host.finish(host.launches[0], "completed", 7);
	await waitFor(() => host.results().length === 1, "nonzero exit outcome");
	assert.equal((host.results()[0].details as { status: string }).status, "failed");
});

test("foreign and unknown terminal identities refuse all control effects", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.request("core_subagent", { name: "owned", task: "fixture", tools: "read" });
	const launch = host.launches[0];
	const terminal = [...host.terminals.values()][0];
	terminal.labels.pi_context_meter_owner = randomUUID();
	const foreign = await host.request("core_subagent_cancel", { id: launch.id });
	const unknown = await host.request("core_subagent_interrupt", { id: randomUUID() });
	assert.equal(foreign.isError, true);
	assert.equal(unknown.isError, true);
	assert.equal(terminal.state, "live");
	assert.equal(host.commands.filter((command) => ["kill", "keys", "rm"].includes(command.argumentsList[0])).length, 0);
});

test("a disappeared terminal is failed and cannot authorize a new session writer", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.request("core_subagent", { name: "lost", task: "fixture", tools: "read" });
	const launch = host.launches[0];
	host.terminals.clear();
	await waitFor(() => host.results().length === 1, "missing terminal failure");
	assert.equal((host.results()[0].details as { status: string }).status, "failed");
	const resumed = await host.request("core_subagent_resume", { sessionPath: launch.sessionFile, message: "must not overlap an unconfirmed process" });
	assert.equal(resumed.isError, true, "missing ownership is not confirmed process exit");
	assert.equal(host.launches.length, 1);
});

test("uncertain dispatch is retained and never launches a replacement automatically", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, { "herdr.space": "parent-space", "herdr.tab": "parent-tab" });
	host.setDispatch("bad-reply");
	const result = await host.request("core_subagent", { name: "uncertain", task: "fixture", tools: "read" });
	assert.equal((result.details as { status: string }).status, "uncertain");
	const initialInspections = host.inspectionCount;
	await waitFor(() => host.inspectionCount > initialInspections, "uncertain ownership acquisition");
	assert.equal(host.launches.length, 1);
	assert.equal(host.panels.size, 0, "an uncertain acknowledgement must not automatically open a pane");
	assert.equal([...host.terminals.values()][0].parent, host.parentTerminal.address);
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "owned uncertain child completion");
});

test("unconfirmed acquisition keeps its reservation through reload", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.setDispatch("unknown");
	await host.request("core_subagent", { name: "not acquired", task: "fixture", tools: "read" });
	const launch = host.launches[0];
	await host.runtime.session.reload();
	const initialInspections = host.inspectionCount;
	await waitFor(() => host.inspectionCount > initialInspections, "reattached uncertain monitor");
	assert.equal(host.launches.length, 1);
	assert.equal(host.results().length, 0);
	assert.equal(existsSync(`${launch.sessionFile}.core.lock`), true);
	host.finish(launch, "failed");
	await waitFor(() => host.results().length === 1, "late owned exit");
});

test("reload across terminal cleanup delivers one cached outcome", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.holdRemoval();
	await host.request("core_subagent", { name: "reload cleanup", task: "fixture", tools: "read" });
	host.finish(host.launches[0]);
	await waitFor(() => host.removalStarted, "terminal cleanup began");
	await host.runtime.session.reload();
	host.releaseRemoval();
	await waitFor(() => host.results().length === 1, "reload outcome");
	await host.runtime.session.waitForIdle();
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "rm").length, 1);
	assert.equal(host.results().length, 1);
});

test("parallel admission cannot exceed eight retained Core children", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	const results = await host.requestMany(Array.from({ length: 9 }, (_, index) => ({ name: "core_subagent", parameters: { name: `child-${index}`, task: "fixture", tools: "read" } })));
	assert.equal(results.filter((result) => !result.isError).length, 8);
	assert.equal(host.launches.length, 8);
});

test("child policy preserves unrelated tools even when their names resemble agents", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	const result = await host.request("core_subagent", { name: "generic tools", task: "fixture", tools: "read,Agent,core_statistics" });
	assert.equal(result.isError, false);
	assert.deepEqual(host.launches[0].tools, ["read", "Agent", "core_statistics", "core_subagent_done", "core_caller_ping"]);
});

test("resumed and cancelled Core children retain the parent tree without opening panels", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, { "herdr.space": "parent-space", "herdr.tab": "old-tab" });
	await host.request("core_subagent", { name: "original", task: "fixture", tools: "read" });
	const original = host.launches[0];
	host.finish(original);
	await waitFor(() => host.results().length === 1, "original visible child exit");
	await host.runtime.session.waitForIdle();
	host.parentTerminal.labels["herdr.tab"] = "current-tab";
	const resumed = await host.request("core_subagent_resume", { name: "resumed-review", sessionPath: original.sessionFile, message: "fixture", interactive: true });
	assert.equal(resumed.isError, false);
	const child = [...host.terminals.values()][0];
	assert.equal(child.parent, host.parentTerminal.address);
	assert.equal(child.labels["herdr.tab"], undefined, "resume must not create a GUI panel even when the parent moved tabs");
	assert.equal(host.panels.size, 0);
	assert.match(child.name, /^picm-resumed-r-[a-f0-9-]+$/);
	const cancelled = await host.request("core_subagent_cancel", { id: host.launches[1].id });
	assert.equal(cancelled.isError, false);
	await waitFor(() => host.results().length === 2, "resumed visible child cancellation");
	assert.equal(host.panels.size, 0);
	assert.equal(host.terminals.size, 0);
	assert.equal((host.results()[1].details as { status: string; exitConfirmed: boolean }).status, "cancelled");
	assert.equal((host.results()[1].details as { exitConfirmed: boolean }).exitConfirmed, true);
});

test("resume remains bound to the originating parent and its current tool policy", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.request("core_subagent", { name: "bounded", task: "fixture", tools: "read,write" });
	const launch = host.launches[0];
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "original outcome");
	await host.runtime.session.waitForIdle();
	host.api.setActiveTools(host.api.getActiveTools().filter((name) => name !== "write"));
	const narrowed = await host.request("core_subagent_resume", { sessionPath: launch.sessionFile, message: "policy remains fixed" });
	assert.equal(narrowed.isError, true);
	await host.runtime.newSession();
	const foreign = await host.request("core_subagent_resume", { sessionPath: launch.sessionFile, message: "another parent may not adopt it" });
	assert.equal(foreign.isError, true);
	assert.equal(host.launches.length, 1);
});

test("quit detaches monitoring and closes unused credential channels without killing children", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.request("core_subagent", { name: "outlive", task: "fixture", tools: "read", interactive: true });
	const launch = host.launches[0];
	await host.dispose();
	assert.equal([...host.terminals.values()][0].state, "live");
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "kill").length, 0);
	await assert.rejects(readCredentialBootstrap(launch.bootstrapSocket!, launch.id), "a disposed parent must not retain a usable credential channel");
	assert.equal(existsSync(`${launch.sessionFile}.core.lock`), true, "quit alone does not prove exit or permit resume");
	assert.equal(host.results().length, 0);
});

test("cancellation requested during uncertain acquisition stops only the later owned child", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.setDispatch("unknown");
	await host.request("core_subagent", { name: "late owned", task: "fixture", tools: "read" });
	const launch = host.launches[0];
	const cancellation = await host.request("core_subagent_cancel", { id: launch.id });
	assert.equal(cancellation.isError, false);
	assert.equal((cancellation.details as { status: string }).status, "requested");
	const terminal = host.activate(launch);
	await waitFor(() => host.results().length === 1, "late cancellation outcome");
	assert.equal(terminal.state, "finished");
	assert.equal((host.results()[0].details as { status: string }).status, "cancelled");
	assert.equal(host.launches.length, 1);
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "kill").length, 1);
});

test("Core launch and resume cannot escape the parent's scoped model policy", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	const model = host.runtime.session.model;
	assert.ok(model);
	host.runtime.session.setScopedModels([{ model }]);
	const agentDirectory = join(process.env.PI_CODING_AGENT_DIR!, "agents");
	mkdirSync(agentDirectory, { recursive: true });
	writeFileSync(join(agentDirectory, "outside-scope.md"), "---\nname: outside-scope\nmodel: core-host/alternate\n---\nUse an authenticated model outside the parent scope.");
	const outsideSelections: ToolCall["arguments"][] = [{ model: "core-host/alternate" }, { agent: "outside-scope" }];
	for (const selection of outsideSelections) {
		const rejected = await host.request("core_subagent", { name: "outside", task: "fixture", tools: "read", ...selection });
		assert.equal(rejected.isError, true);
		assert.ok(rejected.content.some((block) => block.type === "text" && block.text.includes("outside the parent's scoped model policy")));
	}
	assert.equal(host.launches.length, 0, "scope refusal must happen before any Core child is created");
	const allowed = await host.request("core_subagent", { name: "scoped", task: "fixture", tools: "read" });
	assert.equal(allowed.isError, false);
	assert.equal(host.launches[0].model, "core-host/fixture");
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "scoped child exit");
	await host.runtime.session.waitForIdle();
	const alternate = host.runtime.services.modelRuntime.getModel("core-host", "alternate");
	assert.ok(alternate);
	host.runtime.session.setScopedModels([{ model: alternate }]);
	const resumed = await host.request("core_subagent_resume", { sessionPath: host.launches[0].sessionFile, message: "stored model must remain in scope" });
	assert.equal(resumed.isError, true);
	assert.equal(host.launches.length, 1, "resume must not silently change its stored model");
});

test("Core launch refuses fuzzy or missing models without fallback", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	for (const model of ["fixture", "core-host/missing", "unconfigured/fixture"]) {
		const result = await host.request("core_subagent", { name: "invalid model", task: "fixture", model, tools: "read" });
		assert.equal(result.isError, true);
		assert.ok(result.content.some((block) => block.type === "text" && block.text.includes("exact authenticated provider/model-id")));
	}
	assert.equal(host.launches.length, 0);
});

test("hidden named agents cannot be launched by the model", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	const agentDirectory = join(process.env.PI_CODING_AGENT_DIR!, "agents");
	mkdirSync(agentDirectory, { recursive: true });
	writeFileSync(join(agentDirectory, "hidden.md"), "---\nname: hidden\ndisable-model-invocation: true\n---\nDo not run from the model.");
	const result = await host.request("core_subagent", { name: "forbidden role", agent: "hidden", task: "fixture", tools: "read" });
	assert.equal(result.isError, true);
	assert.equal(host.launches.length, 0);
});

test("a suite agent runs in an owned Core terminal, and its confirmed exit delivers one result", async (testContext) => {
	const host = await createHost(testContext, {}, true, true);
	const launched = await host.request("Agent", { description: "survey", prompt: "survey the code", name: "surveyor" });
	assert.equal(launched.isError, false, JSON.stringify(launched.content));
	assert.deepEqual({ status: (launched.details as { status: string }).status, backend: (launched.details as { backend: string }).backend }, { status: "async_launched", backend: "herdr" });
	assert.equal(host.launches.length, 1);
	const [launch] = host.launches;
	assert.ok(launch.inboxFile, "a suite child is given an inbox");
	assert.equal(launch.name, "surveyor");
	assert.ok(!launch.tools.some((name) => ["Agent", "SendMessage", "TaskStop", "ListAgents"].includes(name)), "delegation tools are not passed down");
	const run = host.commands.find((command) => command.argumentsList[0] === "run")!.argumentsList;
	assert.ok(run.includes(`pi_context_meter_owner=${launch.id}`), "the terminal carries the ownership label");
	host.finish(launch);
	await waitFor(() => host.suiteResults().length === 1, "suite result");
	assert.match(String(host.suiteResults()[0].content), /Agent "surveyor" \([0-9a-f]{8}, general-purpose\) completed\.[\s\S]*FIXTURE_RESULT/);
	assert.equal(host.results().length, 0, "the earlier result message type is not used for suite agents");
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(host.suiteResults().length, 1);
});

test("a suite agent that failed its exit check is reported as failed", async (testContext) => {
	const host = await createHost(testContext, {}, true, true);
	await host.request("Agent", { description: "survey", prompt: "survey the code" });
	host.finish(host.launches[0], "completed", 3);
	await waitFor(() => host.suiteResults().length === 1, "suite failure");
	assert.match(String(host.suiteResults()[0].content), /general-purpose\) failed\.[\s\S]*Child exit code 3 did not confirm a clean completion/);
});

test("SendMessage reaches a live Core agent through its inbox and resumes it after its exit", async (testContext) => {
	const host = await createHost(testContext, {}, true, true);
	await host.request("Agent", { description: "survey", prompt: "survey the code", name: "surveyor" });
	const [first] = host.launches;
	host.activate(first);
	const delivered = await host.request("SendMessage", { to: "surveyor", message: "also count the files" });
	assert.equal(delivered.isError, false, JSON.stringify(delivered.content));
	assert.match(JSON.stringify(delivered.content), /Message delivered to agent \\"surveyor\\"/);
	assert.deepEqual(JSON.parse(readFileSync(first.inboxFile!, "utf8")), [{ from: "main", text: "also count the files" }]);
	assert.equal(host.launches.length, 1, "a live agent is steered, not relaunched");
	rmSync(first.inboxFile!);
	host.finish(first);
	await waitFor(() => host.suiteResults().length === 1, "first suite result");
	const resumed = await host.request("SendMessage", { to: "surveyor", message: "now check the tests" });
	assert.equal(resumed.isError, false, JSON.stringify(resumed.content));
	assert.match(JSON.stringify(resumed.content), /resumed in the background/);
	assert.equal(host.launches.length, 2);
	assert.equal(host.launches[1].sessionFile, first.sessionFile, "the resumed run continues the same conversation");
	assert.match(readFileSync(host.launches[1].taskFile, "utf8"), /not a message from the user[\s\S]*now check the tests/);
});

test("a message left unread when a Core agent exits starts a new run instead of being lost", async (testContext) => {
	const host = await createHost(testContext, {}, true, true);
	await host.request("Agent", { description: "survey", prompt: "survey the code", name: "surveyor" });
	const [first] = host.launches;
	host.activate(first);
	await host.request("SendMessage", { to: "surveyor", message: "late instruction" });
	host.finish(first);
	await waitFor(() => host.launches.length === 2, "the follow-up run");
	assert.match(readFileSync(host.launches[1].taskFile, "utf8"), /late instruction/);
	assert.equal(host.suiteResults().length, 0, "the interrupted result is not reported as final");
});

test("TaskStop kills the owned Core terminal and no result message follows", async (testContext) => {
	const host = await createHost(testContext, {}, true, true);
	await host.request("Agent", { description: "long", prompt: "long task", name: "runner" });
	host.activate(host.launches[0]);
	const stopped = await host.request("TaskStop", { task_id: "runner" });
	assert.equal(stopped.isError, false, JSON.stringify(stopped.content));
	assert.match(JSON.stringify(stopped.content), /was stopped/);
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "kill").length, 1);
	const refused = await host.request("SendMessage", { to: "runner", message: "continue" });
	assert.equal(refused.isError, false, "a stop by the model does not forbid a later resume");
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(host.suiteResults().length, 0);
});
