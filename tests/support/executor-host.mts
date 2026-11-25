/** Isolated deterministic Core transport for parameterized executor contracts.
 * Adapted from tests/agents/herdr/executor.test.mts; never invokes a real hc endpoint.
 */
/** Host contracts through the real Pi SDK; only the external Core CLI is replaced by a deterministic transport. */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { AssistantMessage, AssistantMessageEventStream, ToolCall } from "@earendil-works/pi-ai";
import type { AgentSession, ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { readCredentialBootstrap } from "../../src/agents/backends/herdr/credential-bootstrap.ts";
import { readLaunch, writeArtifact, type HerdrLaunch, type HerdrOutcome } from "../../src/agents/backends/herdr/protocol.ts";
import { createTestHarness } from "./harness.mts";

type ParentCustomMessage = Extract<AgentSession["messages"][number], { role: "custom" }>;

interface TrackedAgent { id: string; name: string; state: string; activity?: string; }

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

/** A parent session on a Core host whose `hc` transport is scripted. Without a UI the session cannot receive later results, so agents run in the foreground. */
export async function createExecutorHost(testContext: TestContext, parentLabels: Record<string, string> = {}, withUI = true, flags?: Record<string, string>) {
	const harness = createTestHarness();
	const originalEnvironment = { ...process.env };
	const originalExecFile = childProcess.execFile;
	const socket = String.raw`\\.\pipe\core-host-fixture-` + randomUUID();
	Object.assign(process.env, { HC_TERMINAL_ID: "t1", HC_TERMINAL_SOCKET: socket, HC_SOCKET: "wrong-endpoint", HC_SESSION: "core-host-fixture", PI_CODING_AGENT_DIR: join(harness.directory, "agent") });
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
	let extensionContext: import("@earendil-works/pi-coding-agent").ExtensionContext | undefined;
	const extensionErrors: string[] = [];
	const createRuntime: import("@earendil-works/pi-coding-agent").CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
		const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off", defaultProjectTrust: "never" });
		const services = await sdk.createAgentSessionServices({ cwd, agentDir: process.env.PI_CODING_AGENT_DIR, settingsManager,
			...(flags ? { extensionFlagValues: new Map(Object.entries(flags)) } : {}), resourceLoaderOptions: {
			additionalExtensionPaths: [extensionPath],
			noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
			extensionFactories: [(api) => {
				extensionApi = api;
				api.on("session_start", (_event, context) => { extensionContext = context; });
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
				for (const name of ["agent_statistics", "core_statistics"]) api.registerTool({ name, label: "Unrelated fixture", description: "Not a delegation tool", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "unrelated" }], details: {} }; } });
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
	const results = () => runtime.session.messages.filter((message): message is ParentCustomMessage => message.role === "custom" && message.customType === "pi-cockpit:agent-result");
	const legacyResults = () => runtime.session.messages.filter((message) => message.role === "custom" && message.customType === "pi-context-meter:core-result");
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
	/** The suite keeps its agents on globalThis so they survive /reload; tests read the same table for what no tool exposes. */
	const suiteState = (): { records: Map<string, TrackedAgent>; handles: Map<string, { interrupt(): Promise<void> }> } => {
		const suites = (globalThis as { __piCockpitAgentSuites?: Map<string, { records: Map<string, TrackedAgent>; handles: Map<string, { interrupt(): Promise<void> }> }> }).__piCockpitAgentSuites;
		const state = suites?.get(runtime.session.sessionId);
		assert.ok(state, "the parent session has a bound agent suite");
		return state;
	};
	const agent = (name: string): TrackedAgent => {
		const record = [...suiteState().records.values()].find((candidate) => candidate.name === name);
		assert.ok(record, `no agent named ${name}`);
		return record;
	};
	return {
		get context() { assert.ok(extensionContext); return extensionContext; },
		harness, runtime, launches, terminals, panels, parentTerminal, commands, socket, results, legacyResults, finish, activate, widgets, widgetUpdates, agent,
		agents: () => [...suiteState().records.values()],
		launch: async (name: string, parameters: ToolCall["arguments"] = {}) => (await request([{ name: "Agent", parameters: { description: name, prompt: "fixture", name, ...parameters } }]))[0],
		async interrupt(name: string) {
			const handle = suiteState().handles.get(agent(name).id);
			assert.ok(handle, `agent ${name} is not running`);
			await handle.interrupt();
		},
		/** Writes an agent definition into the user's agent directory. */
		defineAgent(name: string, frontmatter: string[], body = "Fixture agent type.") {
			const agentDirectory = join(process.env.PI_CODING_AGENT_DIR!, "agents");
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, `${name}.md`), ["---", `name: ${name}`, ...frontmatter, "---", body].join("\n"));
		},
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
