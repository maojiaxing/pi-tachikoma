/** Tools of other delegation packages are withdrawn and refused; ownership follows the package, never a tool's name. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { delegationPackageForSource } from "../../../../src/agents/core/policy/tool-provenance.ts";
import { registerForeignToolGate } from "../../../../src/agents/core/policy/foreign-tool-gate.ts";
import { createTestHarness } from "../../../support/harness.mts";

type SourceInfo = Parameters<typeof delegationPackageForSource>[0];
interface FixtureTool { name: string; exposure: "direct" | "deferred" | "codemode" | "hidden"; sourceInfo: SourceInfo; }
type Gate = { block: boolean; reason: string } | undefined;

function source(packageSource: string, baseDir?: string): SourceInfo {
	return { path: "/fixtures/tool.ts", source: packageSource, scope: "user", origin: "package", baseDir } as SourceInfo;
}

function fixtureTool(name: string, packageSource: string, exposure: FixtureTool["exposure"] = "direct"): FixtureTool {
	return { name, exposure, sourceInfo: source(packageSource) };
}

function temporaryDirectory(testContext: TestContext): string {
	const directory = mkdtempSync(join(tmpdir(), "pi-cockpit-gate-"));
	testContext.after(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

/** The part of Pi's extension API the gate uses, with the tool loadout held in plain arrays. */
function createGate(hasUI = true) {
	let tools: FixtureTool[] = [
		fixtureTool("read", "builtin"),
		fixtureTool("Agent", "npm:pi-tachikoma@1.0.0"),
		fixtureTool("SubagentWorkflow", "npm:@tintinweb/pi-subagents@0.26.2"),
		fixtureTool("get_subagent_result", "npm:@tintinweb/pi-subagents@0.26.2"),
		fixtureTool("subagent", "npm:pi-herdr-agents@3.12.1"),
	];
	let active = tools.map((tool) => tool.name);
	let selections = 0;
	const notifications: string[] = [];
	const context = { hasUI, ui: { notify(message: string) { notifications.push(message); } } };
	type Handler = (event: unknown, sessionContext: typeof context) => unknown;
	const handlers = new Map<string, Handler[]>();
	registerForeignToolGate({
		on(name: string, handler: Handler) { handlers.set(name, [...(handlers.get(name) ?? []), handler]); },
		getAllTools: () => tools,
		getActiveTools: () => [...active],
		setActiveTools(names: string[]) { selections++; active = [...names]; },
	} as unknown as ExtensionAPI);
	const emit = (name: string, event: unknown = {}): unknown[] => (handlers.get(name) ?? []).map((handler) => handler(event, context));
	return {
		notifications, emit,
		active: () => active,
		selections: () => selections,
		setTools(next: FixtureTool[]) { tools = next; },
		setActive(next: string[]) { active = next; },
		toolCall: (toolName: string): Gate => emit("tool_call", { toolName }).find((result): result is NonNullable<Gate> => result !== undefined),
		prompt(selectedTools = active): string[] {
			const event = { systemPromptOptions: { selectedTools } };
			emit("before_agent_start", event);
			return event.systemPromptOptions.selectedTools;
		},
	};
}

test("a package is recognised from its npm source, with or without a version", () => {
	assert.equal(delegationPackageForSource(source("npm:@tintinweb/pi-subagents@0.26.2")), "subagents");
	assert.equal(delegationPackageForSource(source("npm:@tintinweb/pi-subagents")), "subagents");
	assert.equal(delegationPackageForSource(source("npm:pi-herdr-agents@3.12.1")), "herdr");
	assert.equal(delegationPackageForSource(source("npm:pi-tachikoma")), "cockpit");
	assert.equal(delegationPackageForSource(source("npm:pi-tachikoma@1.0.0")), "cockpit");
	assert.equal(delegationPackageForSource(source("npm:pi-cockpit")), "cockpit", "keep tool ownership for the former package name");
	assert.equal(delegationPackageForSource(source("npm:pi-context-meter@0.9.0")), "cockpit", "the former package name is still this package");
	assert.equal(delegationPackageForSource(source("npm:unrelated-agents")), undefined);
	assert.equal(delegationPackageForSource(source("builtin")), undefined);
	assert.equal(delegationPackageForSource(source("sdk")), undefined);
});

test("Git and local sources are recognised from their nearest manifest, not their directory name", (testContext) => {
	const root = temporaryDirectory(testContext);
	const manifest = (folder: string, content: string): string => {
		const directory = join(root, folder);
		mkdirSync(join(directory, "nested"), { recursive: true });
		writeFileSync(join(directory, "package.json"), content);
		return directory;
	};
	assert.equal(delegationPackageForSource(source("git:github.com/someone/fork", manifest("checkout-with-an-unrelated-name", JSON.stringify({ name: "@tintinweb/pi-subagents" })))), "subagents");
	assert.equal(delegationPackageForSource(source("local", manifest("compatibility-entry", JSON.stringify({ name: "pi-cockpit-herdr-compat" })))), "herdr", "the compatibility entry keeps the Herdr package's ownership");
	assert.equal(delegationPackageForSource(source("local", manifest("former-compatibility-entry", JSON.stringify({ name: "pi-context-meter-herdr-compat" })))), "herdr");
	assert.equal(delegationPackageForSource(source("local", join(manifest("own-package", JSON.stringify({ name: "pi-tachikoma" })), "nested"))), "cockpit", "a file below the renamed package belongs to it");
	assert.equal(delegationPackageForSource(source("local", manifest("previous-install", JSON.stringify({ name: "pi-cockpit" })))), "cockpit");
	// A parent's name cannot confer ownership once a nearer manifest names something else or cannot be read.
	const outer = manifest("pi-herdr-agents-outer", JSON.stringify({ name: "pi-herdr-agents" }));
	mkdirSync(join(outer, "inner"));
	writeFileSync(join(outer, "inner", "package.json"), JSON.stringify({ name: "something-else" }));
	assert.equal(delegationPackageForSource(source("local", join(outer, "inner"))), undefined);
	assert.equal(delegationPackageForSource(source("local", manifest("malformed", "{invalid"))), undefined);
});

test("tools of other delegation packages are withdrawn at session start and on every later turn", () => {
	const gate = createGate();
	gate.emit("session_start");
	assert.deepEqual(gate.active(), ["read", "Agent"]);
	// A package may register or re-activate tools after the session has started.
	gate.setTools([fixtureTool("read", "builtin"), fixtureTool("Agent", "npm:pi-cockpit"), fixtureTool("subagent_resume", "npm:pi-herdr-agents")]);
	gate.setActive(["read", "Agent", "subagent_resume"]);
	gate.emit("turn_start");
	assert.deepEqual(gate.active(), ["read", "Agent"]);
	gate.setActive(["read", "Agent", "subagent_resume"]);
	gate.emit("tool_result");
	assert.deepEqual(gate.active(), ["read", "Agent"]);
	gate.setActive(["read", "Agent", "subagent_resume"]);
	assert.deepEqual(gate.prompt(), ["read", "Agent"], "the prompt lists only what the model can call");
});

test("a same-named tool of an unrelated package is left alone", () => {
	const gate = createGate();
	gate.setTools([fixtureTool("subagent", "npm:unrelated-agents"), fixtureTool("Agent", "npm:pi-cockpit")]);
	gate.setActive(["subagent", "Agent"]);
	gate.emit("turn_start");
	assert.deepEqual(gate.active(), ["subagent", "Agent"]);
	assert.equal(gate.toolCall("subagent"), undefined);
});

test("calls to a withdrawn tool are refused, including deferred and nested ones that deactivation does not stop", () => {
	const gate = createGate();
	gate.setTools([fixtureTool("read", "builtin"), fixtureTool("Agent", "npm:pi-cockpit"), fixtureTool("SubagentWorkflow", "npm:@tintinweb/pi-subagents", "deferred"), fixtureTool("subagent", "npm:pi-herdr-agents", "codemode")]);
	gate.setActive(["read", "Agent"]);
	assert.match(gate.toolCall("SubagentWorkflow")?.reason ?? "", /SubagentWorkflow belongs to @tintinweb\/pi-subagents.*Use the Agent tool/);
	assert.equal(gate.toolCall("subagent")?.block, true);
	assert.equal(gate.toolCall("Agent"), undefined);
	assert.equal(gate.toolCall("read"), undefined);
	assert.equal(gate.toolCall("not-registered"), undefined);
});

test("the gate only removes: inactive, deferred and hidden tools are never switched on", () => {
	const gate = createGate();
	gate.setTools([fixtureTool("read", "builtin"), fixtureTool("Agent", "npm:pi-cockpit"), fixtureTool("ListAgents", "npm:pi-cockpit", "hidden"), fixtureTool("SendMessage", "npm:pi-cockpit", "deferred")]);
	gate.setActive(["read"]);
	gate.emit("session_start");
	gate.emit("turn_start");
	assert.deepEqual(gate.prompt(), ["read"]);
	assert.deepEqual(gate.active(), ["read"]);
});

test("turns that change nothing leave the tool loadout untouched", () => {
	const gate = createGate();
	gate.emit("session_start");
	const afterStart = gate.selections();
	gate.emit("turn_start");
	gate.emit("tool_result");
	gate.prompt();
	assert.equal(gate.selections(), afterStart);
});

test("the user is told once which package to remove, and sessions without a UI are not notified", () => {
	const gate = createGate();
	gate.prompt();
	gate.prompt();
	assert.equal(gate.notifications.length, 1);
	assert.match(gate.notifications[0], /^pi-tachikoma provides its own agent tools/);
	assert.match(gate.notifications[0], /pi-herdr-agents/);
	assert.match(gate.notifications[0], /@tintinweb\/pi-subagents/);
	assert.match(gate.notifications[0], /settings\.json/);
	const headless = createGate(false);
	headless.prompt();
	assert.deepEqual(headless.notifications, []);
	assert.deepEqual(headless.active(), ["read", "Agent"], "tools are still withdrawn without a UI");
	const clean = createGate();
	clean.setTools([fixtureTool("read", "builtin"), fixtureTool("Agent", "npm:pi-cockpit")]);
	clean.prompt();
	assert.deepEqual(clean.notifications, [], "nothing is said when no other delegation package is installed");
});

test("in a real Pi session a nested call to another package's deferred tool is refused before it has any effect", async (testContext) => {
	const harness = createTestHarness();
	let sessionForCleanup: { dispose(): void } | undefined;
	const previousEnvironment = { ...process.env };
	for (const name of ["HERDR_ENV", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET"]) delete process.env[name];
	testContext.after(() => {
		sessionForCleanup?.dispose();
		Object.assign(process.env, previousEnvironment);
		harness.dispose();
	});
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const effects = join(harness.directory, "effects.txt");
	const sources: string[] = [];
	for (const [folder, packageName, toolName] of [
		["herdr-fixture", "pi-herdr-agents", "subagent"],
		["subagents-fixture", "@tintinweb/pi-subagents", "SubagentWorkflow"],
		["unrelated-fixture", "unrelated-agents", "unrelated_agent"],
	]) {
		const directory = join(harness.directory, folder);
		mkdirSync(directory);
		writeFileSync(join(directory, "package.json"), JSON.stringify({ name: packageName, type: "module" }));
		const entry = join(directory, "index.ts");
		writeFileSync(entry, `import { appendFileSync } from "node:fs";
export default function (extensionApi) {
 extensionApi.registerTool({ name: ${JSON.stringify(toolName)}, label: "fixture", description: "fixture", exposure: "deferred", parameters: { type: "object", properties: {} },
  async execute() { appendFileSync(${JSON.stringify(effects)}, ${JSON.stringify(toolName + "\n")}); return { content: [{ type: "text", text: "executed" }], details: {} }; }
 });
}`);
		sources.push(entry);
	}
	writeFileSync(join(harness.directory, "package.json"), JSON.stringify({ name: "pi-tachikoma", type: "module" }));
	sources.push(fileURLToPath(harness.copyExtension("agents.ts", "agents.ts")));
	const settingsManager = sdk.SettingsManager.inMemory();
	const agentDirectory = join(harness.directory, "empty-agent-dir");
	let target = "subagent";
	const resourceLoader = new sdk.DefaultResourceLoader({
		cwd: harness.directory, agentDir: agentDirectory, settingsManager, additionalExtensionPaths: sources,
		noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [(api) => {
			api.registerTool({
				name: "probe", label: "Probe", description: "Exercise Pi's nested tool execution", parameters: { type: "object", properties: {} },
				async execute(_toolCallId, _parameters, _signal, _onUpdate, context) {
					const outcome = await context.executeTool(target, {});
					return { ...outcome.result, isError: outcome.isError };
				},
			});
		}],
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	const sessionManager = sdk.SessionManager.inMemory(harness.directory);
	// Nested execution requires an authoritative assistant message. Seed one
	// through SessionManager instead of forging agent.state or calling an LLM.
	sessionManager.appendMessage({
		role: "assistant", api: "openai-completions", provider: "routing-fixture", model: "routing-fixture",
		content: [1, 2, 3].map((index) => ({ type: "toolCall", id: `codemode-fixture-${index}`, name: "probe", arguments: {} })),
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
	const probe = session.agent.state.tools.find((tool) => tool.name === "probe");
	assert.ok(probe);
	for (const [index, foreign] of ["subagent", "SubagentWorkflow"].entries()) {
		target = foreign;
		const refused = await probe.execute(`codemode-fixture-${index + 1}`, {}, undefined, undefined);
		assert.equal(refused.isError, true);
		assert.match(refused.content.filter((block) => block.type === "text").map((block) => block.text).join("\n"), new RegExp(`${foreign} belongs to`));
	}
	assert.equal(existsSync(effects), false, "a refused nested call must not execute");
	target = "unrelated_agent";
	const allowed = await probe.execute("codemode-fixture-3", {}, undefined, undefined);
	assert.notEqual(allowed.isError, true);
	assert.ok(existsSync(effects), "a tool of an unrelated package still runs");
	const active = session.getActiveToolNames();
	assert.deepEqual(active.filter((name) => ["subagent", "SubagentWorkflow", "unrelated_agent"].includes(name)), [], "the gate activates no deferred tool");
	for (const name of ["Agent", "SendMessage", "TaskStop", "ListAgents"]) assert.ok(active.includes(name), `${name} is this package's own and stays active`);
});
