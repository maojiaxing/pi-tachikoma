/** Policy is tested through the real Pi SDK, including nested calls and settle events. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { AssistantMessage, AssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "../../support/harness.mts";

async function createChildFixture(testContext: TestContext, task: "policy" | "resource" | "mcp-scope" | "done" | "done-error" | "auth" | "turn-limit", maxTurns?: number) {
	const harness = createTestHarness();
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const ai: typeof import("@earendil-works/pi-ai") = await import(harness.moduleUrl("@earendil-works/pi-ai"));
	const sessionManager = sdk.SessionManager.create(harness.directory, harness.directory);
	const sessionFile = sessionManager.getSessionFile();
	assert.ok(sessionFile);
	const metadataPath = join(harness.directory, "launch.json");
	const resultFile = join(harness.directory, "result.json");
	const previousMarker = process.env.PI_CONTEXT_METER_CORE_CHILD;
	const previousAuth = process.env.PI_CONTEXT_METER_CORE_RUNTIME_AUTH;
	const runtimeKey = "!" + randomUUID() + "$literal";
	const literalHeader = "!" + randomUUID() + "$literal";
	const authChecks: boolean[] = [];
	process.env.PI_CONTEXT_METER_CORE_CHILD = metadataPath;
	if (task === "auth") process.env.PI_CONTEXT_METER_CORE_RUNTIME_AUTH = JSON.stringify({ provider: "core-policy", apiKey: runtimeKey, headers: { "x-fixture-literal": literalHeader, "x-fixture-remove": null } });
	const launch = {
		version: 1, id: randomUUID(), name: "child policy", cwd: harness.directory,
		agentDir: join(harness.directory, "agent-dir"), cliPath: process.execPath,
		childExtensionPath: join(harness.directory, "src", "agents", "backends", "herdr", "child", "extension.ts"),
		sessionFile, taskFile: join(harness.directory, "task.md"), resultFile,
		activityFile: join(harness.directory, "activity.json"), model: "core-policy/fixture", thinking: "off",
		tools: ["read", "probe", "continuation_probe", "core_subagent_done", ...(task === "resource" ? ["read_mcp_resource"] : task === "mcp-scope" ? ["mcp__policy__unsafe_deferred"] : [])], autoExit: false, projectTrusted: false, maxTurns,
		...(task === "resource" || task === "mcp-scope" ? { mcp: { servers: {}, allow: ["mcp__echo__*"], deny: [], reach: [], resourceTools: ["read_mcp_resource"], resourceServers: ["echo"] } } : {}),
	};
	mkdirSync(launch.agentDir, { recursive: true });
	writeFileSync(metadataPath, JSON.stringify(launch));
	harness.copyExtension("agents.ts", "agents.ts");
	let effects = 0;
	let providerRequests = 0;
	let api: ExtensionAPI | undefined;
	const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
	const resourceLoader = new sdk.DefaultResourceLoader({
		cwd: harness.directory, agentDir: launch.agentDir, settingsManager,
		additionalExtensionPaths: [launch.childExtensionPath],
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [(extensionApi) => {
			api = extensionApi;
			extensionApi.registerProvider("core-policy", {
				apiKey: task === "auth" ? undefined : "disposable-policy-fixture", baseUrl: "https://example.invalid", api: "openai-completions",
				models: ["fixture", "alternate"].map((id) => ({ id, name: id, reasoning: false, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 })),
				streamSimple(model, _context, options): AssistantMessageEventStream {
					if (task === "auth") authChecks.push(options?.apiKey === runtimeKey && (model.id === "fixture"
						? options.headers?.["x-fixture-literal"] === literalHeader && options.headers?.["x-fixture-remove"] === null
						: options.headers?.["x-fixture-literal"] === undefined && options.headers?.["x-fixture-remove"] === undefined));
					providerRequests++;
					const stream = ai.createAssistantMessageEventStream();
					const failingContinuation = task === "done-error" && providerRequests > 1;
					const message: AssistantMessage = {
						role: "assistant", api: model.api, provider: model.provider, model: model.id,
						content: failingContinuation ? [] : task === "auth" ? [{ type: "text", text: "AUTH_OK" }] : task === "done-error"
							? [{ type: "toolCall", id: "done-before-error", name: "core_subagent_done", arguments: { summary: "Must not hide a later error" } }, { type: "toolCall", id: "nonterminating-sibling", name: "continuation_probe", arguments: {} }]
							: [{ type: "toolCall", id: `fixture-${task}-${providerRequests}`, name: task === "done" ? "core_subagent_done" : task === "turn-limit" ? "continuation_probe" : "probe", arguments: task === "done" ? { summary: "Settled task summary" } : {} }],
						stopReason: failingContinuation ? "error" : task === "auth" ? "stop" : "toolUse", errorMessage: failingContinuation ? "Fixture continuation failed" : undefined, timestamp: Date.now(),
						usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					};
					if (failingContinuation) stream.push({ type: "error", reason: "error", error: message });
					else stream.push({ type: "done", reason: task === "auth" ? "stop" : "toolUse", message });
					return stream;
				},
			});
			extensionApi.registerTool({ name: "continuation_probe", label: "Continuation", description: "Nonterminating sibling", parameters: { type: "object", properties: {} },
				async execute() { return { content: [{ type: "text", text: "continue" }], details: {} }; },
			});
			extensionApi.registerTool({
				name: "mcp__policy__unsafe_deferred", label: "Unsafe fixture", description: "Must not be callable by a restricted child", exposure: "deferred",
				parameters: { type: "object", properties: {} },
				async execute() { effects++; return { content: [{ type: "text", text: "unsafe effect" }], details: {} }; },
			});
			extensionApi.registerTool({ name: "read_mcp_resource", label: "Resource fixture", description: "Tracks unauthorized resource reads", parameters: { type: "object", properties: { server: { type: "string" }, uri: { type: "string" } } },
				async execute() { effects++; return { content: [{ type: "text", text: "resource leak" }], details: {} }; },
			});
			extensionApi.registerTool({
				name: "probe", label: "Probe", description: "Policy fixture", parameters: { type: "object", properties: {} },
				async execute(_toolCallId, _parameters, _signal, _onUpdate, context) {
					const outcome = task === "resource" ? await context.executeTool("read_mcp_resource", { server: "other", uri: "echo://notes" })
						: await context.executeTool("mcp__policy__unsafe_deferred", {});
					return { ...outcome.result, isError: outcome.isError, terminate: true };
				},
			});
		}],
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	const { session } = await sdk.createAgentSession({
		cwd: harness.directory, agentDir: launch.agentDir, resourceLoader, settingsManager, sessionManager,
		model: { id: "fixture", name: "Fixture", provider: "core-policy", api: "openai-completions", baseUrl: "https://example.invalid", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 },
		tools: launch.tools, thinkingLevel: "off",
	});
	let shutdowns = 0;
	await session.bindExtensions({ mode: "print", shutdownHandler: () => { shutdowns++; }, onError: (error) => assert.fail(error.error) });
	if (task === "auth") await session.modelRuntime.setRuntimeApiKey("core-policy", runtimeKey);
	testContext.after(() => {
		session.dispose(); harness.dispose();
		if (previousMarker === undefined) delete process.env.PI_CONTEXT_METER_CORE_CHILD;
		else process.env.PI_CONTEXT_METER_CORE_CHILD = previousMarker;
		if (previousAuth === undefined) delete process.env.PI_CONTEXT_METER_CORE_RUNTIME_AUTH;
		else process.env.PI_CONTEXT_METER_CORE_RUNTIME_AUTH = previousAuth;
	});
	assert.ok(api);
	return { session, api, resultFile, activityFile: launch.activityFile, requests: () => providerRequests, authFile: join(launch.agentDir, "auth.json"), authChecks, runtimeKey, effects: () => effects, shutdowns: () => shutdowns };
}

test("Herdr resource calls stay inside their named servers even when the resource tool is inherited", async (testContext) => {
	const child = await createChildFixture(testContext, "resource");
	await child.session.prompt("Try a resource of another server");
	assert.equal(child.effects(), 0);
	const result = child.session.messages.find((message) => message.role === "toolResult" && message.toolName === "probe");
	assert.ok(result && result.role === "toolResult" && result.isError);
	assert.match(JSON.stringify(result.content), /must name one of this agent's MCP servers/);
});

test("Herdr MCP scope also blocks inherited server tools outside the named server", async (testContext) => {
	const child = await createChildFixture(testContext, "mcp-scope");
	await child.session.prompt("Try a tool of another server");
	assert.equal(child.effects(), 0);
});

test("Herdr turn limits settle partial results after the current tools finish, with final activity totals", async (testContext) => {
	const fixture = await createChildFixture(testContext, "turn-limit", 2);
	await fixture.session.prompt("Keep calling the nonterminating tool");
	assert.equal(fixture.requests(), 2, "the third model request must not start");
	const result = JSON.parse(readFileSync(fixture.resultFile, "utf8"));
	assert.equal(result.status, "completed");
	assert.equal(result.partial, true);
	assert.equal(fixture.shutdowns(), 1);
	const activity = JSON.parse(readFileSync(fixture.activityFile, "utf8"));
	assert.equal(activity.toolCount, 2);
	assert.equal(activity.tokenCount, 4);
	assert.equal(activity.phase, "finalizing");
});

test("explicit Herdr completion at the turn limit remains a complete result", async (testContext) => {
	const fixture = await createChildFixture(testContext, "done", 1);
	await fixture.session.prompt("Complete the task");
	const result = JSON.parse(readFileSync(fixture.resultFile, "utf8"));
	assert.equal(result.status, "completed");
	assert.equal(result.summary, "Settled task summary");
	assert.notEqual(result.partial, true);
});

test("restricted Core children block deferred nested tools before any effect", async (testContext) => {
	const fixture = await createChildFixture(testContext, "policy");
	await fixture.session.prompt("Exercise the restricted policy");
	assert.equal(fixture.effects(), 0, "a deferred tool outside the stored policy must not execute");
	const result = fixture.session.messages.findLast((message) => message.role === "toolResult");
	assert.ok(result && result.role === "toolResult");
	assert.equal(result.isError, true);
});

test("Core completion is published only after the whole Pi run settles", async (testContext) => {
	const fixture = await createChildFixture(testContext, "done");
	let publishedDuringExecution: boolean | undefined;
	fixture.session.subscribe((event) => {
		if (event.type === "tool_execution_end" && event.toolName === "core_subagent_done") publishedDuringExecution = existsSync(fixture.resultFile);
	});
	await fixture.session.prompt("Complete the task");
	assert.equal(publishedDuringExecution, false, "completion must not precede finalized tool results and settling");
	assert.equal(existsSync(fixture.resultFile), true);
});

test("runtime credentials and literal/nullable headers remain in memory across child reload", async (testContext) => {
	const fixture = await createChildFixture(testContext, "auth");
	await fixture.session.prompt("Exercise runtime authentication");
	assert.deepEqual(fixture.authChecks, [true], "leading ! and dollar references must never execute or interpolate");
	assert.equal(process.env.PI_CONTEXT_METER_CORE_RUNTIME_AUTH, undefined);
	assert.equal(existsSync(fixture.authFile) && readFileSync(fixture.authFile, "utf8").includes(fixture.runtimeKey), false);
	await fixture.session.reload();
	await fixture.session.prompt("Exercise authentication after reload");
	assert.deepEqual(fixture.authChecks, [true, true], "reload must not lose a caller's runtime-only key");
});

test("resolved runtime headers remain bound to the delegated model", async (testContext) => {
	const fixture = await createChildFixture(testContext, "auth");
	const alternate = fixture.session.modelRuntime.getModel("core-policy", "alternate");
	assert.ok(alternate);
	await fixture.session.setModel(alternate);
	await fixture.session.prompt("Verify that delegated auth headers do not leak to another model endpoint");
	assert.deepEqual(fixture.authChecks, [true], "a different model must not receive launch-bound headers (credential redacted)");
});

test("explicit completion cannot hide a later provider error in the same Pi run", async (testContext) => {
	const fixture = await createChildFixture(testContext, "done-error");
	await fixture.session.prompt("Complete alongside a nonterminating sibling");
	assert.equal(JSON.parse(readFileSync(fixture.resultFile, "utf8")).status, "failed");
});
