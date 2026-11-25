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
import { readLaunch, writeArtifact, type HerdrLaunch, type HerdrOutcome, type HerdrStartup } from "../../../src/agents/backends/herdr/protocol.ts";
import { createTestHarness } from "../../support/harness.mts";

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
async function createHost(testContext: TestContext, parentLabels: Record<string, string> = {}, withUI = true, flags?: Record<string, string>) {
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
	let detectionError: unknown;
	let slowDetection = false;
	let dispatch: "normal" | "bad-reply" | "unknown" | "timeout" | "slow-timeout" = "normal";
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
	const slowCommand = (options: childProcess.ExecFileOptions) => promisify(originalExecFile)(process.execPath,
		["-e", "process.stderr.write('PRIVATE_TASK_TEXT Bearer fixture-secret'); setTimeout(() => {}, 20000)"],
		{ env: options.env, timeout: options.timeout, windowsHide: true });
	const runCommand = async (program: string, argumentsList: string[], options: childProcess.ExecFileOptions): Promise<{ stdout: string; stderr: string }> => {
		assert.ok(program === "hc" || program === "herdr-core", "the test must not execute another program");
		commands.push({ argumentsList, socket: options.env?.HC_SOCKET });
		if (argumentsList[0] === "--version") {
			assert.equal(options.timeout, 3000);
			if (slowDetection) await slowCommand(options);
			if (detectionError) throw detectionError;
			return { stdout: "fixture Core", stderr: "" };
		}
		assert.equal(options.timeout, 10_000);
		if (argumentsList[0] === "ls") return { stdout: JSON.stringify({ terminals: [...terminals.values()] }), stderr: "" };
		if (argumentsList[0] === "run") {
			const launch = readLaunch(argumentsList.at(-1)!);
			launches.push(launch);
			// The fake child writes only the persistent session header. Pi still owns parent persistence.
			writeFileSync(launch.sessionFile, JSON.stringify({ type: "session", version: 3, id: randomUUID(), timestamp: new Date().toISOString(), cwd: launch.cwd }) + "\n");
			if (dispatch === "slow-timeout") await slowCommand(options);
			if (dispatch === "unknown" || dispatch === "timeout") throw Object.assign(new Error("Dispatch acknowledgement lost PRIVATE_TASK_TEXT"),
				dispatch === "timeout" ? { killed: true, signal: "SIGTERM", code: null, stderr: "PRIVATE_TASK_TEXT Bearer fixture-secret" } : { stderr: "" });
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
		const services = await sdk.createAgentSessionServices({ cwd, agentDir: process.env.PI_CODING_AGENT_DIR, settingsManager,
			...(flags ? { extensionFlagValues: new Map(Object.entries(flags)) } : {}), resourceLoaderOptions: {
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
		harness, runtime, launches, terminals, panels, parentTerminal, commands, socket, results, legacyResults, finish, activate, widgets, widgetUpdates, agent,
		startup: (launch: HerdrLaunch): HerdrStartup => JSON.parse(readFileSync(join(dirname(launch.taskFile), "startup.json"), "utf8")),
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
		setDetectionError(value: unknown) { detectionError = value; },
		setSlowDetection(value: boolean) { slowDetection = value; },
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

for (const [kind, fields, expected] of [
	["timeout", { killed: true, signal: "SIGTERM", code: null }, /Core CLI detection failed.*timeout/],
	["not_found", { code: "ENOENT" }, /Core CLI not found on PATH/],
	["other", { code: "EACCES" }, /Core CLI detection failed.*EACCES/],
] as const) {
	test(`Core CLI detection classifies ${kind} without leaking command or stderr`, windowsOnly, async (testContext) => {
		const host = await createHost(testContext);
		host.setDetectionError(Object.assign(new Error("PRIVATE_TASK_TEXT api-key=fixture-secret"), fields,
			{ stderr: "PRIVATE_TASK_TEXT Bearer fixture-secret" }));
		const result = await host.launch(`detection-${kind}`);
		assert.equal(result.isError, true);
		assert.match(JSON.stringify(result.content), expected);
		assert.doesNotMatch(JSON.stringify(result), /PRIVATE_TASK_TEXT|fixture-secret/);
		assert.equal(host.commands.filter((command) => command.argumentsList[0] === "--version").length, 2);
		assert.equal(host.launches.length, 0, "detection errors never dispatch a child");
	});
}

test("real process deadlines retain the 3 s detection and 10 s dispatch classifications", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.setSlowDetection(true);
	const detection = await host.launch("slow-detection");
	assert.equal(detection.isError, true);
	assert.match(JSON.stringify(detection.content), /Core CLI detection failed.*timeout/);
	assert.doesNotMatch(JSON.stringify(detection), /not found on PATH|PRIVATE_TASK_TEXT|fixture-secret/);
	assert.equal(host.launches.length, 0);
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "--version").length, 2);
	host.setSlowDetection(false);
	host.setDispatch("slow-timeout");
	const dispatched = await host.launch("slow-dispatch");
	assert.equal(dispatched.isError, false);
	const launch = host.launches[0];
	assert.equal(host.startup(launch).dispatch?.failure?.kind, "timeout");
	assert.equal(host.startup(launch).dispatch?.outcome, "unconfirmed");
	assert.ok(host.startup(launch).dispatch!.elapsedMs >= 10_000);
	assert.equal(host.agent("slow-dispatch").state, "starting");
	assert.doesNotMatch(JSON.stringify(host.startup(launch)), /PRIVATE_TASK_TEXT|fixture-secret/);
	const inspections = host.inspectionCount;
	await waitFor(() => host.inspectionCount >= inspections + 2, "late acquisition inspection");
	assert.equal(host.launches.length, 1, "a real timed-out dispatch is never automatically retried");
	host.activate(launch);
	await waitFor(() => host.startup(launch).ownedMatchAt !== undefined, "late owned terminal");
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "late timed-out child result");
});

test("delayed Core initialization stays starting until a valid child heartbeat", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("delayed-init");
	const launch = host.launches[0];
	// A partial/stale artifact must not turn terminal liveness into agent readiness.
	writeFileSync(launch.activityFile, JSON.stringify({ version: 1, id: "other-run", phase: "active", updatedAt: Date.now() }));
	const inspections = host.inspectionCount;
	await waitFor(() => host.inspectionCount >= inspections + 2, "multiple inspections during delayed initialization");
	assert.equal(host.agent("delayed-init").state, "starting");
	const heartbeatAt = Date.now();
	writeArtifact(launch.activityFile, { version: 1, id: launch.id, phase: "starting", updatedAt: heartbeatAt });
	await new Promise((resolve) => setTimeout(resolve, 1200));
	assert.equal(host.agent("delayed-init").state, "starting");
	const activeAt = Date.now();
	writeArtifact(launch.activityFile, { version: 1, id: launch.id, phase: "active", updatedAt: activeAt });
	await waitFor(() => host.agent("delayed-init").state === "running", "first child activity");
	const startup = host.startup(launch);
	assert.equal(startup.cliCached, false);
	assert.equal(startup.cliDetection?.attempts[0].candidate, "hc");
	assert.equal(startup.dispatch?.outcome, "acknowledged");
	assert.ok(startup.dispatch!.elapsedMs >= 0);
	assert.ok(startup.ownedMatchAt! >= startup.dispatch!.startedAt);
	assert.equal(startup.heartbeatAt, heartbeatAt);
	assert.ok(startup.heartbeatObservedAt! >= heartbeatAt);
	assert.equal(startup.firstActiveAt, activeAt);
	assert.ok(startup.firstActiveObservedAt! >= activeAt);
	assert.doesNotMatch(JSON.stringify(startup), /fixture-secret|PRIVATE_TASK_TEXT|api-key|prompt/);
	assert.equal(host.launches.length, 1);
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "delayed child completion");
});

test("Core startup retains first heartbeat and activity across rapid completion", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("rapid-init");
	const launch = host.launches[0];
	const heartbeatAt = Date.now();
	writeArtifact(launch.activityFile, { version: 1, id: launch.id, phase: "starting", updatedAt: heartbeatAt });
	writeArtifact(launch.activityFile, { version: 1, id: launch.id, phase: "active", updatedAt: heartbeatAt + 1 });
	writeArtifact(launch.activityFile, { version: 1, id: launch.id, phase: "finalizing", updatedAt: heartbeatAt + 2 });
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "fast child completion");
	assert.equal(host.startup(launch).heartbeatAt, heartbeatAt);
	assert.equal(host.startup(launch).firstActiveAt, heartbeatAt + 1);
});

test("Core dispatch timeout stays unconfirmed and retains safe evidence without retry", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.setDispatch("timeout");
	const result = await host.launch("timeout-dispatch");
	const launch = host.launches[0];
	assert.equal(result.isError, false, "unknown acquisition is still tracked, not a confirmed failure");
	assert.equal(host.agent("timeout-dispatch").activity, "launch unconfirmed");
	assert.equal(host.startup(launch).dispatch?.failure?.kind, "timeout");
	assert.equal(host.startup(launch).dispatch?.outcome, "unconfirmed");
	assert.doesNotMatch(JSON.stringify(host.startup(launch)), /PRIVATE_TASK_TEXT|fixture-secret/);
	await host.runtime.session.reload();
	assert.equal(host.agent("timeout-dispatch").state, "starting");
	assert.equal(host.launches.length, 1);
	host.activate(launch);
	await waitFor(() => host.startup(launch).ownedMatchAt !== undefined, "late owned match");
	assert.equal(host.agent("timeout-dispatch").state, "starting", "a live terminal does not prove child initialization");
	assert.equal(host.launches.length, 1);
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "late timed-out child completion");
});

test("Core agents stay in the sidebar without drawing agent rows above the editor", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	assert.equal(host.widgets.has("pi-context-meter-core-agents"), false, "clear a widget left by an older extension");
	await host.launch("sidebar-only");
	await host.interrupt("sidebar-only");
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "keys").length, 1, "interrupt presses Escape in the child's terminal");
	await host.runtime.session.reload();
	assert.equal(host.launches.length, 1, "reload keeps the existing child");
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "sidebar-only child completion");
	assert.equal(host.widgetUpdates.some(({ content }) => content !== undefined), false,
		"launch, status monitoring, interrupt, reload and completion never write agent rows above the editor");
});

test("a Core agent runs in an owned terminal under its parent, and its confirmed exit delivers one result", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, { "herdr.space": "parent-space", "herdr.tab": "parent-tab", unrelated: "never-inherited" });
	const launched = await host.launch("surveyor", { prompt: "survey the code" });
	assert.equal(launched.isError, false, JSON.stringify(launched.content));
	assert.deepEqual({ status: (launched.details as { status: string }).status, backend: (launched.details as { backend: string }).backend }, { status: "async_launched", backend: "herdr" });
	const [launch] = host.launches;
	assert.ok(launch.inboxFile, "the child is given an inbox");
	assert.equal(launch.name, "surveyor");
	assert.ok(launch.tools.includes("Agent"), "a general-purpose child can nest below the depth limit");
	assert.ok(!launch.tools.some((name) => ["SendMessage", "TaskStop", "ListAgents"].includes(name)), "ungranted coordination tools are not passed down");
	assert.equal(launch.maxDepth, 3);
	assert.match(launch.agentId ?? "", /^[a-f0-9]{8}$/);
	const run = host.commands.find((command) => command.argumentsList[0] === "run")!.argumentsList;
	assert.ok(run.includes(`pi_context_meter_owner=${launch.id}`), "the terminal carries the ownership label");
	const child = [...host.terminals.values()][0];
	assert.equal(child.parent, host.parentTerminal.address, "the native Agents sidebar groups this child under its parent");
	assert.equal(child.labels["herdr.space"], undefined, "launch must not ask Herdr to adopt a pane");
	assert.equal(child.labels["herdr.tab"], undefined);
	assert.equal(child.labels.unrelated, undefined);
	assert.equal(host.panels.size, 0, "a visible parent must not cause automatic child panels");
	await host.runtime.session.reload();
	assert.equal(host.panels.size, 0);
	assert.equal(host.launches.length, 1);
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "background child completion");
	assert.match(String(host.results()[0].content), /Agent "surveyor" \([0-9a-f]{8}, general-purpose\) completed\.[\s\S]*FIXTURE_RESULT/);
	assert.deepEqual({ exitConfirmed: (host.results()[0].details as { exitConfirmed: boolean }).exitConfirmed, exitCode: (host.results()[0].details as { exitCode: number }).exitCode }, { exitConfirmed: true, exitCode: 0 });
	assert.equal(host.panels.size, 0);
	assert.equal(host.terminals.size, 0);
	assert.equal(host.legacyResults().length, 0, "the earlier result message type is not used");
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(host.results().length, 1);
});

test("Core agents without a complete GUI binding remain background children", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, { "herdr.space": "orphan-space" });
	assert.equal((await host.launch("background-review")).isError, false);
	const child = [...host.terminals.values()][0];
	assert.equal(child.parent, host.parentTerminal.address);
	assert.equal(child.labels["herdr.space"], undefined, "a partial GUI binding must not invent a tab or space");
	assert.equal(child.labels["herdr.tab"], undefined);
	assert.equal(host.panels.size, 0);
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "background child completion");
});

test("without a UI the Agent call waits for the Core child and returns its result", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, {}, false);
	const pending = host.launch("waited");
	await waitFor(() => host.launches.length === 1, "the child's launch");
	host.finish(host.launches[0]);
	const result = await pending;
	assert.equal(result.isError, false, JSON.stringify(result.content));
	assert.match(JSON.stringify(result.content), /FIXTURE_RESULT/);
	assert.deepEqual({ status: (result.details as { status: string }).status, exitConfirmed: (result.details as { exitConfirmed: boolean }).exitConfirmed }, { status: "completed", exitConfirmed: true });
	assert.equal(host.results().length, 0, "a waited-for agent sends no separate result message");
});

test("Core launch uses installed Node/Pi, the caller binding and a bounded child policy", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	const directory = join(host.harness.directory, "space 中文");
	mkdirSync(directory);
	host.defineAgent("bounded", [`tools: Read`, `cwd: ${JSON.stringify(directory)}`], "Stay inside your directory.");
	const result = await host.launch("child 中文", { prompt: "PRIVATE_TASK_TEXT", subagent_type: "bounded" });
	assert.equal(result.isError, false, JSON.stringify(result.content));
	const launch = host.launches[0];
	assert.deepEqual(launch.tools, ["read", "core_subagent_done"], "a definition written with Claude Code's tool names selects Pi's tools");
	assert.equal(launch.cwd, directory);
	assert.equal(launch.projectTrusted, false);
	assert.ok(isAbsolute(launch.cliPath));
	assert.equal(readFileSync(launch.systemPromptFile!, "utf8"), "Stay inside your directory.");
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
	await host.launch("live");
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
	await host.launch("bad exit");
	host.finish(host.launches[0], "completed", 7);
	await waitFor(() => host.results().length === 1, "nonzero exit outcome");
	assert.equal((host.results()[0].details as { status: string }).status, "failed");
	assert.match(String(host.results()[0].content), /general-purpose\) failed\.[\s\S]*Child exit code 7 did not confirm a clean completion/);
});

test("foreign and unknown identities refuse all control effects", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("owned");
	const terminal = [...host.terminals.values()][0];
	terminal.labels.pi_context_meter_owner = randomUUID();
	const foreign = await host.request("TaskStop", { task_id: "owned" });
	const unknown = await host.request("TaskStop", { task_id: randomUUID() });
	assert.equal(foreign.isError, true);
	assert.match(JSON.stringify(foreign.content), /ownership changed; refusing to control an unrelated terminal/);
	assert.equal(unknown.isError, true);
	await assert.rejects(host.interrupt("owned"), /ownership changed/);
	assert.equal(terminal.state, "live");
	assert.equal(host.commands.filter((command) => ["kill", "keys", "rm"].includes(command.argumentsList[0])).length, 0);
});

test("a disappeared terminal is failed and cannot authorize a new session writer", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("lost");
	host.terminals.clear();
	await waitFor(() => host.results().length === 1, "missing terminal failure");
	assert.deepEqual({ status: (host.results()[0].details as { status: string }).status, exitConfirmed: (host.results()[0].details as { exitConfirmed: boolean }).exitConfirmed }, { status: "failed", exitConfirmed: false });
	await host.runtime.session.waitForIdle();
	const resumed = await host.request("SendMessage", { to: "lost", message: "must not overlap an unconfirmed process" });
	assert.equal(resumed.isError, true, "missing ownership is not confirmed process exit");
	assert.equal(host.launches.length, 1);
	assert.equal(host.agent("lost").state, "failed", "a refused resume leaves the agent as it was");
});

test("uncertain dispatch is retained and never launches a replacement automatically", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, { "herdr.space": "parent-space", "herdr.tab": "parent-tab" });
	host.setDispatch("bad-reply");
	const result = await host.launch("uncertain");
	assert.equal(result.isError, false);
	assert.match(JSON.stringify(result.content), /do not launch a replacement for it/);
	assert.equal(host.agent("uncertain").activity, "launch unconfirmed", "the unconfirmed acquisition is visible on the agent");
	const initialInspections = host.inspectionCount;
	await waitFor(() => host.inspectionCount > initialInspections, "uncertain ownership acquisition");
	assert.equal(host.launches.length, 1);
	assert.equal(host.panels.size, 0, "an uncertain acknowledgement must not automatically open a pane");
	assert.equal([...host.terminals.values()][0].parent, host.parentTerminal.address);
	await waitFor(() => host.agent("uncertain").activity === undefined, "the notice clears once the child is acquired");
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "owned uncertain child completion");
});

test("losing the parent suite cache restores a saved Core agent without dispatching again", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("survivor");
	const before = host.agent("survivor");
	const parentId = host.runtime.session.sessionId;
	const state = globalThis as unknown as { __piCockpitAgentSuites: Map<string, unknown> };
	// Remove only the suite cache; the executor must use the persisted record, not the lost handle.
	state.__piCockpitAgentSuites.delete(parentId);
	await host.runtime.session.reload();
	assert.equal(host.agent("survivor").id, before.id);
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "run").length, 1);
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "recovered child outcome");
	assert.equal(host.agent("survivor").state, "completed");
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "run").length, 1);
});

test("a saved agent from another terminal stays listed but cannot claim a confirmed stop", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("different-terminal");
	const before = host.agent("different-terminal");
	const launch = host.launches[0];
	writeFileSync(`${launch.sessionFile}.core.json`, JSON.stringify({ ...launch, binding: `${launch.binding}-other` }));
	(globalThis as unknown as { __piCockpitAgentSuites: Map<string, unknown> }).__piCockpitAgentSuites.delete(host.runtime.session.sessionId);
	await host.runtime.session.reload();
	assert.equal(host.agent("different-terminal").state, "interrupted");
	assert.equal(host.agent("different-terminal").activity, "monitor unavailable");
	const result = await host.request("TaskStop", { task_id: before.id });
	assert.equal(result.isError, true);
	assert.match(JSON.stringify(result.content), /no attached monitor/);
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "run").length, 1);
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "kill").length, 0);
});

test("unconfirmed acquisition keeps its reservation through reload", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.setDispatch("unknown");
	await host.launch("not acquired");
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
	await host.launch("reload cleanup");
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
	const results = await host.requestMany(Array.from({ length: 9 }, (_, index) => ({ name: "Agent", parameters: { description: `child-${index}`, prompt: "fixture", name: `child-${index}` } })));
	assert.equal(results.filter((result) => !result.isError).length, 8);
	assert.equal(host.launches.length, 8);
	assert.equal(host.agents().length, 8, "the refused launch leaves no agent behind");
});

test("child policy preserves unrelated tools even when their names resemble agents", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.defineAgent("generic", ["tools: read, agent_statistics, core_statistics"]);
	const result = await host.launch("generic tools", { subagent_type: "generic" });
	assert.equal(result.isError, false, JSON.stringify(result.content));
	assert.deepEqual(host.launches[0].tools, ["read", "agent_statistics", "core_statistics", "core_subagent_done"]);
});

test("SendMessage reaches a live Core agent through its inbox and resumes it after its exit", windowsOnly, async (testContext) => {
	const host = await createHost(testContext, { "herdr.space": "parent-space", "herdr.tab": "old-tab" });
	await host.launch("surveyor");
	const [first] = host.launches;
	const delivered = await host.request("SendMessage", { to: "surveyor", message: "also count the files" });
	assert.equal(delivered.isError, false, JSON.stringify(delivered.content));
	assert.match(JSON.stringify(delivered.content), /Message delivered to agent \\"surveyor\\"/);
	assert.deepEqual(JSON.parse(readFileSync(first.inboxFile!, "utf8")), [{ from: "main", text: "also count the files" }]);
	assert.equal(host.launches.length, 1, "a live agent is steered, not relaunched");
	rmSync(first.inboxFile!);
	host.finish(first);
	await waitFor(() => host.results().length === 1, "first result");
	await host.runtime.session.waitForIdle();
	host.parentTerminal.labels["herdr.tab"] = "current-tab";
	const resumed = await host.request("SendMessage", { to: "surveyor", message: "now check the tests" });
	assert.equal(resumed.isError, false, JSON.stringify(resumed.content));
	assert.match(JSON.stringify(resumed.content), /resumed in the background/);
	assert.equal(host.launches.length, 2);
	assert.equal(host.launches[1].sessionFile, first.sessionFile, "the resumed run continues the same conversation");
	assert.match(readFileSync(host.launches[1].taskFile, "utf8"), /not a message from the user[\s\S]*now check the tests/);
	const child = [...host.terminals.values()][0];
	assert.equal(child.parent, host.parentTerminal.address);
	assert.equal(child.labels["herdr.tab"], undefined, "resume must not create a GUI panel even when the parent moved tabs");
	assert.equal(host.panels.size, 0);
	assert.match(child.name, /^picm-surveyor-[a-f0-9-]+$/);
});

test("a message left unread when a Core agent exits starts a new run instead of being lost", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("surveyor");
	const [first] = host.launches;
	await host.request("SendMessage", { to: "surveyor", message: "late instruction" });
	host.finish(first);
	await waitFor(() => host.launches.length === 2, "the follow-up run");
	assert.match(readFileSync(host.launches[1].taskFile, "utf8"), /late instruction/);
	assert.equal(host.results().length, 0, "the interrupted result is not reported as final");
});

test("TaskStop kills the owned Core terminal, reports through the tool and still allows a later resume", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("runner");
	const stopped = await host.request("TaskStop", { task_id: "runner" });
	assert.equal(stopped.isError, false, JSON.stringify(stopped.content));
	assert.match(JSON.stringify(stopped.content), /Agent \\"runner\\" \([0-9a-f]{8}\) was stopped\./);
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "kill").length, 1);
	assert.equal(host.agent("runner").state, "stopped");
	assert.equal(host.terminals.size, 0, "the stopped child's terminal is removed after its confirmed exit");
	assert.equal(host.panels.size, 0);
	const again = await host.request("TaskStop", { task_id: "runner" });
	assert.match(JSON.stringify(again.content), /had already stopped; nothing was stopped/);
	const resumed = await host.request("SendMessage", { to: "runner", message: "continue" });
	assert.equal(resumed.isError, false, "a stop by the model does not forbid a later resume");
	assert.equal(host.launches.length, 2);
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(host.results().length, 0, "no result message follows a stop");
});

test("resume remains bound to the originating parent and its current tool policy", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.defineAgent("writer", ["tools: read, write"]);
	await host.launch("bounded", { subagent_type: "writer" });
	const agentId = host.agent("bounded").id;
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "original outcome");
	await host.runtime.session.waitForIdle();
	host.api.setActiveTools(host.api.getActiveTools().filter((name) => name !== "write"));
	const narrowed = await host.request("SendMessage", { to: agentId, message: "policy remains fixed" });
	assert.equal(narrowed.isError, true);
	assert.match(JSON.stringify(narrowed.content), /cannot widen the parent's active tool policy/);
	await host.runtime.newSession();
	const foreign = await host.request("SendMessage", { to: agentId, message: "another parent may not adopt it" });
	assert.equal(foreign.isError, true);
	assert.match(JSON.stringify(foreign.content), /No agent with id or name/);
	assert.equal(host.launches.length, 1);
});

test("quit detaches monitoring and closes unused credential channels without killing children", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	await host.launch("outlive");
	const launch = host.launches[0];
	await host.dispose();
	assert.equal([...host.terminals.values()][0].state, "live");
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "kill").length, 0);
	await assert.rejects(readCredentialBootstrap(launch.bootstrapSocket!, launch.id), "a disposed parent must not retain a usable credential channel");
	assert.equal(existsSync(`${launch.sessionFile}.core.lock`), true, "quit alone does not prove exit or permit resume");
});

test("a stop requested during uncertain acquisition ends only the later owned child", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.setDispatch("unknown");
	await host.launch("late owned");
	const launch = host.launches[0];
	const stop = await host.request("TaskStop", { task_id: "late owned" });
	assert.equal(stop.isError, false, JSON.stringify(stop.content));
	assert.equal((stop.details as { confirmed: boolean }).confirmed, false);
	assert.match(JSON.stringify(stop.content), /Stop requested for agent[\s\S]*has not been confirmed to exist yet/);
	const terminal = host.activate(launch);
	await waitFor(() => host.agent("late owned").state === "stopped", "late stop outcome");
	assert.equal(terminal.state, "finished");
	assert.equal(host.launches.length, 1);
	assert.equal(host.commands.filter((command) => command.argumentsList[0] === "kill").length, 1);
	assert.equal(host.results().length, 0);
});

test("Core launch and resume cannot escape the parent's scoped model policy", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	const model = host.runtime.session.model;
	assert.ok(model);
	host.runtime.session.setScopedModels([{ model }]);
	host.defineAgent("outside-scope", ["model: core-host/alternate"], "Use an authenticated model outside the parent scope.");
	const outsideSelections: ToolCall["arguments"][] = [{ model: "core-host/alternate" }, { subagent_type: "outside-scope" }];
	for (const selection of outsideSelections) {
		const rejected = await host.launch("outside", selection);
		assert.equal(rejected.isError, true);
		assert.match(JSON.stringify(rejected.content), /Model core-host\/alternate is outside this session's scoped models/);
	}
	assert.equal(host.launches.length, 0, "scope refusal must happen before any Core child is created");
	assert.equal(host.agents().length, 0);
	const allowed = await host.launch("scoped");
	assert.equal(allowed.isError, false);
	assert.equal(host.launches[0].model, "core-host/fixture");
	host.finish(host.launches[0]);
	await waitFor(() => host.results().length === 1, "scoped child exit");
	await host.runtime.session.waitForIdle();
	const alternate = host.runtime.services.modelRuntime.getModel("core-host", "alternate");
	assert.ok(alternate);
	host.runtime.session.setScopedModels([{ model: alternate }]);
	const resumed = await host.request("SendMessage", { to: "scoped", message: "stored model must remain in scope" });
	assert.equal(resumed.isError, true);
	assert.equal(host.launches.length, 1, "resume must not silently change its stored model");
});

test("Core launch refuses fuzzy or missing models without fallback", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	for (const model of ["fixture", "core-host/missing", "unconfigured/fixture"]) {
		const result = await host.launch("invalid model", { model });
		assert.equal(result.isError, true);
		assert.match(JSON.stringify(result.content), /Unknown model/);
	}
	assert.equal(host.launches.length, 0);
});

test("an agent type from --agents launches a Core child, which receives the session's definitions for its own Agent calls", windowsOnly, async (testContext) => {
	const agents = JSON.stringify({ "session-reviewer": { description: "Reviews for this session", prompt: "SESSION_REVIEWER_BODY", tools: "Read, Agent" } });
	const host = await createHost(testContext, {}, true, { agents });
	const result = await host.launch("reviewing", { subagent_type: "session-reviewer" });
	assert.equal(result.isError, false, JSON.stringify(result.content));
	const [launch] = host.launches;
	assert.equal(readFileSync(launch.systemPromptFile!, "utf8"), "SESSION_REVIEWER_BODY");
	assert.deepEqual(launch.tools, ["read", "Agent", "core_subagent_done"]);
	assert.equal(launch.sessionDefinitions, agents);
	host.finish(launch);
	await waitFor(() => host.results().length === 1, "child result");
});

test("hidden agent types cannot be launched by the model", windowsOnly, async (testContext) => {
	const host = await createHost(testContext);
	host.defineAgent("hidden", ["disable-model-invocation: true"], "Do not run from the model.");
	const result = await host.launch("forbidden role", { subagent_type: "hidden" });
	assert.equal(result.isError, true);
	assert.match(JSON.stringify(result.content), /disables model invocation/);
	assert.equal(host.launches.length, 0);
	const listed = await host.request("ListAgents", {});
	assert.match(JSON.stringify(listed.content), /This conversation has no agents/);
});
