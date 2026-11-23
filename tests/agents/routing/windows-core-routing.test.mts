/** Windows Core is supplied by this package, not by a third-party runtime. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "../../support/harness.mts";

test("Windows Core exposes built-in delegation and excludes the two external backends", {
	skip: process.platform !== "win32",
}, async (testContext) => {
	const harness = createTestHarness();
	const environmentKeys = ["HERDR_ENV", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET"] as const;
	const previousEnvironment = environmentKeys.map((name) => [name, process.env[name]] as const);
	delete process.env.HERDR_ENV;
	process.env.HC_TERMINAL_ID = "t12";
	process.env.HC_TERMINAL_SOCKET = String.raw`\\.\pipe\core-routing-fixture`;
	delete process.env.HC_SOCKET;
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	let session: InstanceType<typeof sdk.AgentSession> | undefined;
	testContext.after(() => {
		session?.dispose();
		harness.dispose();
		for (const [name, value] of previousEnvironment) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	});
	writeFileSync(join(harness.directory, "package.json"), JSON.stringify({ name: "pi-cockpit", type: "module" }));
	const settingsManager = sdk.SettingsManager.inMemory();
	const resourceLoader = new sdk.DefaultResourceLoader({
		cwd: harness.directory,
		agentDir: join(harness.directory, "empty-agent-dir"),
		settingsManager,
		additionalExtensionPaths: [fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"))],
		noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	({ session } = await sdk.createAgentSession({
		cwd: harness.directory,
		agentDir: join(harness.directory, "empty-agent-dir"),
		settingsManager, resourceLoader,
		sessionManager: sdk.SessionManager.inMemory(harness.directory),
		model: {
			id: "routing-fixture", name: "Routing fixture", provider: "routing-fixture", api: "openai-completions",
			baseUrl: "https://example.invalid", reasoning: false, input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 512,
		},
	}));
	await session.bindExtensions({ onError: (error) => assert.fail(error.error) });
	const activeTools = session.getActiveToolNames();
	assert.ok(activeTools.includes("core_subagent"), "Windows Core must have a usable built-in launch tool");
	assert.ok(activeTools.includes("core_subagent_interrupt"));
	assert.ok(activeTools.includes("core_subagent_resume"));
	assert.ok(!activeTools.includes("Agent"));
	assert.ok(!activeTools.includes("subagent"));
});
