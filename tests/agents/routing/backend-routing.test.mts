/** Regression: native backend selection, policy preservation and nested-call gates. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "../../support/harness.mts";

const ENVIRONMENT_KEYS = ["HERDR_ENV", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET"] as const;
type Environment = Partial<Record<(typeof ENVIRONMENT_KEYS)[number], string>>;
type FixtureTool = {
	name: string;
	exposure: "direct" | "deferred" | "codemode" | "hidden";
	sourceInfo: { path: string; source: string; scope: "user"; origin: "package"; baseDir?: string };
};
type Gate = { block: boolean; reason: string } | undefined;

function installEnvironment(testContext: TestContext, environment: Environment): void {
	const previous = ENVIRONMENT_KEYS.map((name) => [name, process.env[name]] as const);
	testContext.after(() => {
		for (const [name, value] of previous) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	});
	for (const name of ENVIRONMENT_KEYS) {
		if (environment[name] === undefined) delete process.env[name];
		else process.env[name] = environment[name];
	}
}

function fixtureTool(name: string, source: string, exposure: FixtureTool["exposure"] = "direct"): FixtureTool {
	return { name, exposure, sourceInfo: { path: `/fixtures/${name}.ts`, source, scope: "user", origin: "package" } };
}

async function createFixture(testContext: TestContext, environment: Environment = {}, hasUI = true) {
	installEnvironment(testContext, environment);
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	const notifications: Array<{ message: string; level: string }> = [];
	const context = {
		hasUI,
		isProjectTrusted: () => false,
		sessionManager: { getSessionId: () => "core-routing-fixture" },
		ui: { notify(message: string, level: string) { notifications.push({ message, level }); }, setWidget() {} },
	};
	type Handler = (event: unknown, sessionContext: typeof context) => unknown;
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, { handler(argumentsText: string, sessionContext: typeof context): Promise<void> }>();
	let tools: FixtureTool[] = [
		fixtureTool("read", "builtin"),
		fixtureTool("Agent", "npm:@tintinweb/pi-subagents@0.26.2"),
		fixtureTool("get_subagent_result", "npm:@tintinweb/pi-subagents@0.26.2"),
		fixtureTool("steer_subagent", "npm:@tintinweb/pi-subagents@0.26.2"),
		fixtureTool("SubagentWorkflow", "npm:@tintinweb/pi-subagents@0.26.2"),
		fixtureTool("subagent", "npm:pi-herdr-agents@3.12.1"),
		fixtureTool("subagent_cancel", "npm:pi-herdr-agents@3.12.1"),
		fixtureTool("worktree_list", "npm:pi-herdr-agents@3.12.1"),
	];
	let active = tools.map((tool) => tool.name);
	let selections = 0;
	const { default: extension } = await import(harness.copyExtension("agents.ts", "agents.ts"));
	extension({
		on(name: string, handler: Handler) {
			const listeners = handlers.get(name) ?? [];
			listeners.push(handler);
			handlers.set(name, listeners);
			return () => handlers.set(name, listeners.filter((listener) => listener !== handler));
		},
		registerTool(tool: { name: string }) {
			tools.push(fixtureTool(tool.name, "npm:pi-cockpit"));
			active.push(tool.name);
		},
		getAllTools: () => tools,
		getActiveTools: () => [...active],
		setActiveTools(names: string[]) {
			selections++;
			active = names.filter((name) => tools.some((tool) => tool.name === name && tool.exposure !== "hidden"));
		},
		registerCommand(name: string, command: { handler(argumentsText: string, sessionContext: typeof context): Promise<void> }) {
			commands.set(name, command);
		},
	});
	const emit = (name: string, event: unknown = {}) => {
		const listeners = handlers.get(name);
		assert.ok(listeners, `missing ${name} handler`);
		let result: unknown;
		for (const listener of listeners) result = listener(event, context) ?? result;
		return result;
	};
	emit("session_start");
	testContext.after(() => emit("session_shutdown", { reason: "quit" }));
	return {
		harness, notifications, emit,
		active: () => [...active],
		selections: () => selections,
		tools: () => tools,
		setTools(next: FixtureTool[]) { tools = next; },
		setActive(names: string[]) { active = [...names]; },
		toolCall(name: string, parentToolCallId?: string): Gate {
			return emit("tool_call", { toolName: name, parentToolCallId }) as Gate;
		},
		prompt() {
			const event = { systemPromptOptions: { selectedTools: [...active], sections: { existing: "keep" } as Record<string, string> } };
			emit("before_agent_start", event);
			assert.equal(event.systemPromptOptions.sections.existing, "keep");
			return event.systemPromptOptions;
		},
		async status() {
			const command = commands.get("agent-backend");
			assert.ok(command);
			await command.handler("", context);
			return notifications.at(-1)?.message ?? "";
		},
	};
}

for (const environment of [
	{}, { HERDR_ENV: "" }, { HERDR_ENV: "0" }, { HERDR_ENV: "true" },
	{ HC_TERMINAL_ID: "t12" }, { HC_TERMINAL_SOCKET: "/core.sock" },
	{ HC_TERMINAL_ID: "", HC_TERMINAL_SOCKET: "/core.sock" },
	{ HC_TERMINAL_ID: "t12", HC_TERMINAL_SOCKET: "", HC_SOCKET: "" },
] satisfies Environment[]) {
	test(`non-Herdr context selects pi-subagents: ${JSON.stringify(environment)}`, async (testContext) => {
		const fixture = await createFixture(testContext, environment);
		assert.deepEqual(fixture.active(), ["read", "Agent", "get_subagent_result", "steer_subagent", "SubagentWorkflow"]);
		assert.match(fixture.prompt().sections.pi_context_meter_agents, /non-Herdr Pi session/);
		assert.equal(fixture.toolCall("Agent"), undefined);
		assert.equal(fixture.toolCall("subagent")?.block, true);
		assert.match(await fixture.status(), /pi-subagents.*已加载/);
	});
}

for (const environment of [
	{ HERDR_ENV: "1" },
	{ HC_TERMINAL_ID: "t12", HC_TERMINAL_SOCKET: "/core.sock" },
	{ HC_TERMINAL_ID: "t12", HC_SOCKET: "/core.sock" },
	{ HC_TERMINAL_ID: "t12", HC_TERMINAL_SOCKET: "", HC_SOCKET: "/core.sock" },
	{ HERDR_ENV: "0", HC_TERMINAL_ID: "t12", HC_TERMINAL_SOCKET: "/core.sock" },
] satisfies Environment[]) {
	test(`Herdr context selects native Herdr tools: ${JSON.stringify(environment)}`, async (testContext) => {
		const fixture = await createFixture(testContext, environment);
		const windowsCore = process.platform === "win32" && Boolean(environment.HC_TERMINAL_ID);
		assert.deepEqual(fixture.active(), windowsCore
			? ["read", "core_subagent", "core_subagent_interrupt", "core_subagent_cancel", "core_subagent_resume", "core_subagents_list"]
			: ["read", "subagent", "subagent_cancel", "worktree_list"]);
		const prompt = fixture.prompt();
		assert.match(prompt.sections.pi_context_meter_agents, windowsCore ? /Windows Herdr Core session/ : /Herdr session/);
		assert.match(prompt.sections.pi_context_meter_agents, /Results arrive automatically/);
		for (const name of ["Agent", "get_subagent_result", "steer_subagent", "SubagentWorkflow"]) {
			assert.equal(fixture.toolCall(name)?.block, true, name);
		}
		assert.equal(fixture.toolCall("subagent")?.block, windowsCore ? true : undefined);
		assert.match(await fixture.status(), windowsCore ? /内置 Windows Core.*已加载/ : /Pi Herdr Agents.*已加载/);
	});
}

test("inactive and deferred selected tools stay inactive; hidden tools are never enabled", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" });
	fixture.setTools(fixture.tools().map((tool) => ({ ...tool, exposure: tool.name === "subagent_cancel" ? "hidden" : "deferred" })));
	fixture.setActive(["read"]);
	fixture.prompt();
	assert.deepEqual(fixture.active(), ["read"]);
	assert.equal(fixture.toolCall("subagent"), undefined);
	assert.equal(fixture.notifications.length, 0);
});

test("late registrations and search activation cannot keep the other backend active", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" });
	fixture.setActive(["read", "subagent", "Agent", "SubagentWorkflow"]);
	fixture.emit("turn_start");
	assert.deepEqual(fixture.active(), ["read", "subagent"]);
	fixture.setActive(["read", "subagent", "steer_subagent"]);
	fixture.emit("tool_result");
	assert.deepEqual(fixture.active(), ["read", "subagent"]);
});

test("deferred and codemode calls to the wrong backend are gated even when inactive", async (testContext) => {
	const fixture = await createFixture(testContext);
	fixture.setTools(fixture.tools().map((tool) => ({ ...tool, exposure: tool.name === "subagent" ? "deferred" : "codemode" })));
	fixture.setActive(["read", "Agent"]);
	for (const name of ["subagent", "subagent_cancel", "worktree_list"]) {
		const gate = fixture.toolCall(name, "codemode-call");
		assert.equal(gate?.block, true);
		assert.match(gate?.reason ?? "", /No backend fallback was performed/);
	}
	assert.equal(fixture.toolCall("Agent", "codemode-call"), undefined);
});

test("generic names from unrelated packages are not mistaken for either backend", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" });
	fixture.setTools([fixtureTool("Agent", "npm:unrelated-agents"), fixtureTool("subagent", "npm:pi-herdr-agents")]);
	fixture.setActive(["Agent", "subagent"]);
	fixture.prompt();
	assert.deepEqual(fixture.active(), ["Agent", "subagent"]);
	assert.equal(fixture.toolCall("Agent"), undefined);
});

test("Git and local sources are recognized from their manifest, not their directory name", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" });
	const directory = join(fixture.harness.directory, "checkout-with-an-unrelated-name");
	mkdirSync(directory);
	writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "@tintinweb/pi-subagents" }));
	const tool = fixtureTool("Agent", "git:github.com/tintinweb/pi-subagents");
	tool.sourceInfo.baseDir = directory;
	fixture.setTools([tool, fixtureTool("subagent", "npm:pi-herdr-agents")]);
	fixture.setActive(["Agent", "subagent"]);
	fixture.emit("turn_start");
	assert.deepEqual(fixture.active(), ["subagent"]);
	assert.equal(fixture.toolCall("Agent")?.block, true);
});

test("the compatibility entry retains upstream tool ownership for routing", async (testContext) => {
	const fixture = await createFixture(testContext);
	const directory = join(fixture.harness.directory, "compatibility-entry");
	mkdirSync(directory);
	writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "pi-cockpit-herdr-compat" }));
	const tool = fixtureTool("subagent", "local");
	tool.sourceInfo.baseDir = directory;
	fixture.setTools([fixtureTool("read", "builtin"), tool]);
	fixture.setActive(["read", "subagent"]);
	fixture.emit("turn_start");
	assert.deepEqual(fixture.active(), ["read"]);
	assert.equal(fixture.toolCall("subagent")?.block, true);
});

test("nearest unrelated or malformed manifests never confer backend ownership", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" });
	const directory = join(fixture.harness.directory, "unknown-extension");
	mkdirSync(directory);
	writeFileSync(join(directory, "package.json"), "{invalid");
	const tool = fixtureTool("Agent", "local");
	tool.sourceInfo.baseDir = directory;
	fixture.setTools([tool]);
	fixture.setActive(["Agent"]);
	assert.doesNotThrow(() => fixture.prompt());
	assert.deepEqual(fixture.active(), ["Agent"]);
	assert.equal(fixture.toolCall("Agent"), undefined);
});

test("missing selected backend warns once and never activates the installed alternative", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" });
	fixture.setTools(fixture.tools().filter((tool) => !tool.sourceInfo.source.includes("pi-herdr-agents")));
	fixture.setActive(["read", "Agent"]);
	assert.match(fixture.prompt().sections.pi_context_meter_agents, /launch tool is unavailable/);
	fixture.prompt();
	assert.deepEqual(fixture.active(), ["read"]);
	assert.equal(fixture.notifications.length, 1);
	assert.match(fixture.notifications[0].message, /不会自动切换/);
	assert.equal(fixture.toolCall("Agent")?.block, true);
});

test("late selected-backend registration is checked after all session-start handlers", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" });
	fixture.setTools([fixtureTool("Agent", "npm:@tintinweb/pi-subagents")]);
	fixture.emit("session_start");
	assert.equal(fixture.notifications.length, 0);
	fixture.setTools([...fixture.tools(), fixtureTool("subagent", "npm:pi-herdr-agents")]);
	fixture.prompt();
	assert.equal(fixture.notifications.length, 0);
});

test("no-UI sessions still select and gate tools without sending notifications", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" }, false);
	fixture.setTools([fixtureTool("Agent", "npm:@tintinweb/pi-subagents")]);
	fixture.prompt();
	assert.equal(fixture.toolCall("Agent")?.block, true);
	assert.equal(fixture.notifications.length, 0);
});

test("unchanged turns do not change the tool loadout or replace existing prompt sections", async (testContext) => {
	const fixture = await createFixture(testContext);
	const selections = fixture.selections();
	for (let turn = 0; turn < 25; turn++) {
		fixture.prompt();
		fixture.emit("turn_start");
		fixture.emit("tool_result");
	}
	assert.equal(fixture.selections(), selections);
});

test("session replacement rechecks the environment without resurrecting inactive tools", async (testContext) => {
	const fixture = await createFixture(testContext);
	process.env.HERDR_ENV = "1";
	fixture.emit("session_shutdown");
	fixture.emit("session_start");
	assert.deepEqual(fixture.active(), ["read"]);
	assert.equal(fixture.toolCall("Agent")?.block, true);
	assert.equal(fixture.toolCall("subagent"), undefined);
	assert.match(fixture.prompt().sections.pi_context_meter_agents, /Pi Herdr Agents/);
});

for (const environment of [{}, { HERDR_ENV: "1" }] satisfies Environment[]) {
	test(`real Pi SDK gates nested deferred calls before any backend effect: ${JSON.stringify(environment)}`, async (testContext) => {
		installEnvironment(testContext, environment);
		const harness = createTestHarness();
		let sessionForCleanup: { dispose(): void } | undefined;
		testContext.after(() => { sessionForCleanup?.dispose(); harness.dispose(); });
		const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
		const sources: string[] = [];
		const effects = join(harness.directory, "effects.txt");
		for (const [folder, packageName, toolName] of [
			["herdr-fixture", "pi-herdr-agents", "subagent"],
			["subagents-fixture", "@tintinweb/pi-subagents", "Agent"],
		]) {
			const directory = join(harness.directory, folder);
			mkdirSync(directory);
			writeFileSync(join(directory, "package.json"), JSON.stringify({ name: packageName, type: "module" }));
			const source = join(directory, "index.ts");
			writeFileSync(source, `import { appendFileSync } from "node:fs";
export default function (extensionApi) {
 extensionApi.registerTool({ name: ${JSON.stringify(toolName)}, label: "fixture", description: "fixture", exposure: "deferred", parameters: { type: "object", properties: {} },
  async execute() { appendFileSync(${JSON.stringify(effects)}, ${JSON.stringify(toolName + "\n")}); return { content: [{ type: "text", text: "executed" }], details: {} }; }
 });
}`);
			sources.push(source);
		}
		sources.push(fileURLToPath(harness.copyExtension("agents.ts", "agents.ts")));
		const settingsManager = sdk.SettingsManager.inMemory();
		let extensionApi: ExtensionAPI | undefined;
		let target = environment.HERDR_ENV === "1" ? "Agent" : "subagent";
		const agentDirectory = join(harness.directory, "empty-agent-dir");
		const resourceLoader = new sdk.DefaultResourceLoader({
			cwd: harness.directory, agentDir: agentDirectory, settingsManager,
			additionalExtensionPaths: sources,
			noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
			extensionFactories: [(api) => {
				extensionApi = api;
				api.registerTool({
					name: "probe", label: "Probe", description: "Exercise Pi's nested tool execution",
					parameters: { type: "object", properties: {} },
					async execute(_toolCallId, _parameters, _signal, _onUpdate, context) {
						const outcome = await context.executeTool(target, {});
						return { ...outcome.result, isError: outcome.isError };
					},
				});
			}],
		});
		await resourceLoader.reload();
		const sessionManager = sdk.SessionManager.inMemory(harness.directory);
		// Nested execution requires an authoritative assistant message. Seed one
		// through SessionManager instead of forging agent.state or calling an LLM.
		sessionManager.appendMessage({
			role: "assistant", api: "openai-completions", provider: "routing-fixture", model: "routing-fixture",
			content: [1, 2].map((index) => ({ type: "toolCall", id: `codemode-fixture-${index}`, name: "probe", arguments: {} })),
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse", timestamp: 0,
		});
		const { session } = await sdk.createAgentSession({
			cwd: harness.directory, agentDir: agentDirectory, resourceLoader, settingsManager, sessionManager, noTools: "builtin",
			model: {
				id: "routing-fixture", name: "Routing fixture", provider: "routing-fixture", api: "openai-completions",
				baseUrl: "https://example.invalid", reasoning: false, input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 512,
			},
		});
		sessionForCleanup = session;
		await session.bindExtensions({});
		assert.ok(extensionApi);
		const probe = session.agent.state.tools.find((tool) => tool.name === "probe");
		assert.ok(probe);
		const wrong = await probe.execute("codemode-fixture-1", {}, undefined, undefined);
		assert.equal(wrong.isError, true);
		assert.match(wrong.content.filter((block) => block.type === "text").map((block) => block.text).join("\n"), /Agent backend is/);
		assert.equal(existsSync(effects), false, "a blocked nested call must not execute its backend");
		target = environment.HERDR_ENV === "1" ? "subagent" : "Agent";
		const correct = await probe.execute("codemode-fixture-2", {}, undefined, undefined);
		assert.notEqual(correct.isError, true);
		assert.equal(readFileSync(effects, "utf8"), `${target}\n`);
		assert.deepEqual(session.getActiveToolNames(), ["probe"], "deferred tools must not be activated by the router");
	});
}

test("a registered but inactive direct launch tool is unavailable and stays inactive", async (testContext) => {
	const fixture = await createFixture(testContext, { HERDR_ENV: "1" });
	fixture.setActive(["read"]);
	assert.match(fixture.prompt().sections.pi_context_meter_agents, /launch tool is unavailable/);
	assert.match(await fixture.status(), /启动工具不可用/);
	assert.deepEqual(fixture.active(), ["read"]);
});
