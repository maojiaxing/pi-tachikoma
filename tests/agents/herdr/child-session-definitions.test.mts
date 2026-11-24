/** A Core child that may delegate resolves the agent types its parent session was given with `--agents`. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createTestHarness } from "../../support/harness.mts";

const CHILD_LAUNCH_ENV = "PI_CONTEXT_METER_CORE_CHILD";

/** Runs one turn of a child launched with the given artifact fields and returns the system prompt its model saw. */
async function childSystemPrompt(testContext: TestContext, fields: Record<string, unknown>): Promise<string> {
	const harness = createTestHarness();
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const ai: typeof import("@earendil-works/pi-ai") = await import(harness.moduleUrl("@earendil-works/pi-ai"));
	const sessionManager = sdk.SessionManager.create(harness.directory, harness.directory);
	const previousMarker = process.env[CHILD_LAUNCH_ENV];
	const metadataPath = join(harness.directory, "launch.json");
	const launch = {
		version: 2, kind: "subagent", depth: 1, maxDepth: 2, agentId: randomUUID().slice(0, 8), id: randomUUID(), name: "delegating child", cwd: harness.directory,
		agentDir: join(harness.directory, "agent-dir"), cliPath: process.execPath,
		childExtensionPath: join(harness.directory, "src", "agents", "backends", "herdr", "child", "extension.ts"),
		sessionFile: sessionManager.getSessionFile(), taskFile: join(harness.directory, "task.md"), resultFile: join(harness.directory, "result.json"),
		activityFile: join(harness.directory, "activity.json"), model: "child-fixture/fixture", thinking: "off",
		tools: ["read", "Agent", "core_subagent_done"], autoExit: false, projectTrusted: false, ...fields,
	};
	mkdirSync(launch.agentDir, { recursive: true });
	writeFileSync(metadataPath, JSON.stringify(launch));
	process.env[CHILD_LAUNCH_ENV] = metadataPath;
	harness.copyExtension("agents.ts", "agents.ts");
	const systemPrompts: string[] = [];
	const model = { id: "fixture", name: "Fixture", reasoning: false, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 };
	const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
	const resourceLoader = new sdk.DefaultResourceLoader({
		cwd: harness.directory, agentDir: launch.agentDir, settingsManager, additionalExtensionPaths: [launch.childExtensionPath],
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [(extensionApi) => {
			extensionApi.registerProvider("child-fixture", {
				apiKey: "disposable-child-fixture", baseUrl: "https://example.invalid", api: "openai-completions", models: [model],
				streamSimple(selected, context): AssistantMessageEventStream {
					systemPrompts.push(JSON.stringify(context.messages.find((message) => (message as { role: string }).role === "system") ?? ""));
					const stream = ai.createAssistantMessageEventStream();
					stream.push({ type: "done", reason: "stop", message: {
						role: "assistant", api: selected.api, provider: selected.provider, model: selected.id, content: [{ type: "text", text: "CHILD_OK" }], stopReason: "stop", timestamp: Date.now(),
						usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					} });
					return stream;
				},
			});
		}],
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	const { session } = await sdk.createAgentSession({
		cwd: harness.directory, agentDir: launch.agentDir, resourceLoader, settingsManager, sessionManager,
		model: { ...model, provider: "child-fixture", api: "openai-completions", baseUrl: "https://example.invalid" }, tools: launch.tools, thinkingLevel: "off",
	});
	testContext.after(() => {
		session.dispose(); harness.dispose();
		if (previousMarker === undefined) delete process.env[CHILD_LAUNCH_ENV];
		else process.env[CHILD_LAUNCH_ENV] = previousMarker;
	});
	await session.bindExtensions({ mode: "print", shutdownHandler: () => {}, onError: (error) => assert.fail(error.error) });
	await session.prompt("go");
	await session.waitForIdle();
	assert.equal(systemPrompts.length, 1);
	return systemPrompts[0];
}

test("a delegating Core child offers the agent types of its parent's --agents", async (testContext) => {
	const sessionDefinitions = JSON.stringify({ "session-only": { description: "Only in the parent's session", prompt: "" } });
	assert.match(await childSystemPrompt(testContext, { sessionDefinitions }), /- session-only: Only in the parent's session/);
});

test("a delegating Core child launched without --agents offers the built-in types only", async (testContext) => {
	const systemPrompt = await childSystemPrompt(testContext, {});
	assert.match(systemPrompt, /- general-purpose: /);
	assert.doesNotMatch(systemPrompt, /session-only/);
});
