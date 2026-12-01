/** Command aliases are shipped and registered once by the pi-tachikoma package. */
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "../support/harness.mts";

async function packageCommands(testContext: TestContext) {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	const bundle = join(harness.directory, "pi-tachikoma");
	for (const part of ["extensions", "src"]) cpSync(new URL(`../../${part}/`, import.meta.url), join(bundle, part), { recursive: true });
	const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
	writeFileSync(join(bundle, "package.json"), JSON.stringify(manifest));
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const resourceLoader = new sdk.DefaultResourceLoader({
		cwd: harness.directory, agentDir: join(harness.directory, "empty-agent-dir"),
		settingsManager: sdk.SettingsManager.inMemory(), additionalExtensionPaths: [bundle],
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	const extensions = resourceLoader.getExtensions().extensions;
	return { extensions, manifest, resourceLoader, commands: extensions.flatMap((extension) => [...extension.commands.values()]) };
}

test("package discovery registers /clear and /exit once from the shipped aliases entry, including reload", async (testContext) => {
	const fixture = await packageCommands(testContext);
	for (const part of ["extensions", "src"]) assert.ok(fixture.manifest.files.includes(part), "npm package must ship the aliases entry and its module");
	assert.ok(fixture.manifest.pi.extensions.includes("./extensions/command-aliases.ts"));
	for (const name of ["clear", "exit"]) {
		assert.equal(fixture.commands.filter((command) => command.name === name).length, 1);
		const owner = fixture.extensions.find((extension) => extension.commands.has(name));
		assert.ok(owner?.resolvedPath.endsWith("command-aliases.ts"));
	}
	await fixture.resourceLoader.reload();
	for (const name of ["clear", "exit"]) {
		assert.equal(fixture.resourceLoader.getExtensions().extensions.filter((extension) => extension.commands.has(name)).length, 1);
	}
});

test("every command the package registers is described in English", async (testContext) => {
	const fixture = await packageCommands(testContext);
	const descriptions = Object.fromEntries(fixture.commands.map((command) => [command.name, command.description]));
	assert.deepEqual(descriptions, {
		"agents": "List available agent types and where each is defined",
		"subtask": "Send a subagent off with your full context; its result comes back here",
		"tasks": "View and manage everything running in the background",
		"list-agents": "List subagents and teammates you can message",
		"peers": "List subagents and teammates you can message (alias of /list-agents)",
		"agent-backend": "Show which backend runs agents",
		"batch": "Research and plan a large-scale change, then execute it in parallel across 5–30 isolated worktree agents",
		"effort": "Set effort level for model usage (Pi's thinking level); ultracode [on|off] toggles workflow orchestration",
		"workflow-authoring": "Load the pi-tachikoma Workflow script authoring reference",
		"deep-research": "Deep research harness — fan-out web searches, fetch sources, adversarially verify claims, synthesize a cited report",
		"workflows": "Browse running and completed workflows; pause, resume, stop or save them",
		"enter-worktree": "Create an isolated worktree and switch this session into it",
		"exit-worktree": "Return to the original session, keeping or removing the worktree",
		"clear": "Start a new session with empty context (alias of /new)",
		"exit": "Exit Pi (alias of /quit)",
	});
});

test("/clear creates a new session without using the old UI after a successful replacement", async (testContext) => {
	const fixture = await packageCommands(testContext);
	const clear = fixture.commands.find((command) => command.name === "clear");
	assert.ok(clear);
	let newSessions = 0;
	const context = {
		async newSession() { newSessions++; return { cancelled: false }; },
		get ui() { throw new Error("old session UI is stale after replacement"); },
	} as unknown as ExtensionCommandContext;
	await clear.handler("", context);
	assert.equal(newSessions, 1);
});

test("/clear preserves cancellation feedback", async (testContext) => {
	const fixture = await packageCommands(testContext);
	const clear = fixture.commands.find((command) => command.name === "clear");
	assert.ok(clear);
	const notifications: Array<{ text: string; level: string }> = [];
	await clear.handler("", {
		async newSession() { return { cancelled: true }; },
		ui: { notify(text: string, level: string) { notifications.push({ text, level }); } },
	} as unknown as ExtensionCommandContext);
	assert.deepEqual(notifications, [{ text: "New session cancelled", level: "info" }]);
});

test("/exit still shuts down when farewell feedback cannot be displayed", async (testContext) => {
	const fixture = await packageCommands(testContext);
	const exit = fixture.commands.find((command) => command.name === "exit");
	assert.ok(exit);
	let shutdowns = 0;
	await exit.handler("", { shutdown() { shutdowns++; }, ui: { notify() { throw new Error("stale UI"); } } } as unknown as ExtensionCommandContext);
	assert.equal(shutdowns, 1);
});

test("/exit uses the graceful shutdown action, not process termination", async (testContext) => {
	const fixture = await packageCommands(testContext);
	const exit = fixture.commands.find((command) => command.name === "exit");
	assert.ok(exit);
	let shutdowns = 0;
	const farewells: string[] = [];
	await exit.handler("", { shutdown() { shutdowns++; }, ui: { notify(text: string) { farewells.push(text); } } } as unknown as ExtensionCommandContext);
	assert.equal(shutdowns, 1);
	assert.equal(farewells.length, 1);
	assert.match(farewells[0], /^(Goodbye!|See ya!|Bye!|Catch you later!)$/);
	const entry = readFileSync(fileURLToPath(new URL("../../src/commands/aliases.ts", import.meta.url)), "utf8");
	assert.doesNotMatch(entry, /process\.exit|sendUserMessage/);
});
