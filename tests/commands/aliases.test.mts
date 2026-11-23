/** Command aliases are shipped and registered once by the pi-cockpit package. */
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
	const bundle = join(harness.directory, "pi-cockpit");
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
	assert.deepEqual(notifications, [{ text: "已取消新建会话", level: "info" }]);
});

test("/exit uses the graceful shutdown action, not process termination", async (testContext) => {
	const fixture = await packageCommands(testContext);
	const exit = fixture.commands.find((command) => command.name === "exit");
	assert.ok(exit);
	let shutdowns = 0;
	await exit.handler("", { shutdown() { shutdowns++; } } as ExtensionCommandContext);
	assert.equal(shutdowns, 1);
	const entry = readFileSync(fileURLToPath(new URL("../../src/commands/aliases.ts", import.meta.url)), "utf8");
	assert.doesNotMatch(entry, /process\.exit|sendUserMessage/);
});
