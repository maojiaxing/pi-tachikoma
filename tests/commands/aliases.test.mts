/** Command aliases are shipped and registered once by the pi-tachikoma package. */
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerCommandAliases } from "../../src/commands/aliases.ts";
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
		"batch": "Research and plan a large-scale change, then execute it in parallel across 5–30 isolated worktree agents",
		"effort": "Set effort level for model usage (Pi's thinking level); ultracode [on|off] toggles workflow orchestration",
		"workflow-authoring": "Load the pi-tachikoma Workflow script authoring reference",
		"workflows": "Browse running and completed workflows; pause, resume, stop or save them",
		"enter-worktree": "Create an isolated worktree and switch this session into it",
		"exit-worktree": "Return to the original session, keeping or removing the worktree",
		"lonewolf": "Single-session lonewolf mode with automated context/turn handoff",
		"clear": "Start a fresh session, keeping the model, thinking level and active Lonewolf settings",
		"exit": "Exit Pi (alias of /quit)",
	});
});

test("/clear creates a new session without using the old UI after a successful replacement", async (testContext) => {
	const fixture = await packageCommands(testContext);
	const clear = fixture.commands.find((command) => command.name === "clear");
	assert.ok(clear);
	let newSessions = 0;
	const context = {
		sessionManager: {},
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
		sessionManager: {},
		async newSession() { return { cancelled: true }; },
		ui: { notify(text: string, level: string) { notifications.push({ text, level }); } },
	} as unknown as ExtensionCommandContext);
	assert.deepEqual(notifications, [{ text: "New session cancelled", level: "info" }]);
});

test("/clear preserves model and thinking level across session replacement", async () => {
	type SessionStartHandler = (event: { type: "session_start"; reason: string }, ctx: ExtensionContext) => Promise<void> | void;
	const makeSession = (initialModel: { provider: string; id: string }, initialThinking: string) => {
		const commands = new Map<string, { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }>();
		const startHandlers: SessionStartHandler[] = [];
		const events: string[] = [];
		const sessionManager = {};
		let model = initialModel;
		let thinkingLevel = initialThinking;
		const pi = {
			registerCommand(name: string, def: { handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> }) { commands.set(name, def); },
			on(event: string, handler: SessionStartHandler) { if (event === "session_start") startHandlers.push(handler); },
			getThinkingLevel: () => thinkingLevel,
			setThinkingLevel: (level: string) => { thinkingLevel = level; events.push(`thinking:${level}`); },
			setModel: async (next: { provider: string; id: string }) => {
				model = next;
				// Simulate AgentSession.setModel resetting thinkingLevel to the model default.
				thinkingLevel = "low";
				events.push(`model:${next.provider}/${next.id}`);
				return true;
			},
		} as unknown as ExtensionAPI;
		registerCommandAliases(pi);
		return {
			commands,
			sessionManager,
			events,
			get model() { return model; },
			get thinkingLevel() { return thinkingLevel; },
			async emitStart(reason: string, registryModels: Array<{ provider: string; id: string }> = []) {
				const ctx = {
					sessionManager,
					get model() { return model; },
					modelRegistry: { find: (p: string, id: string) => registryModels.find((m) => m.provider === p && m.id === id) },
				} as unknown as ExtensionContext;
				for (const handler of startHandlers) await handler({ type: "session_start", reason }, ctx);
			},
		};
	};

	const prevModel = { provider: "anthropic", id: "claude-opus-4-6" };
	const defaultModel = { provider: "openai", id: "gpt-5" };
	const previous = makeSession(prevModel, "high");
	const replacement = makeSession(defaultModel, "medium");

	const clear = previous.commands.get("clear");
	assert.ok(clear);
	await clear.handler("", {
		model: previous.model,
		sessionManager: previous.sessionManager,
		async newSession({ setup }: { setup: (manager: object) => Promise<void> }) {
			await setup(replacement.sessionManager);
			await replacement.emitStart("new", [prevModel, defaultModel]);
			return { cancelled: false };
		},
	} as unknown as ExtensionCommandContext);

	assert.deepEqual(replacement.model, prevModel);
	assert.equal(replacement.thinkingLevel, "high");
	assert.deepEqual(replacement.events, ["model:anthropic/claude-opus-4-6", "thinking:high"]);

	// A cancelled /clear must not leak state to a later /new.
	const untouched = makeSession(defaultModel, "medium");
	await clear.handler("", {
		model: prevModel,
		sessionManager: previous.sessionManager,
		async newSession() { return { cancelled: true }; },
		ui: { notify() {} },
	} as unknown as ExtensionCommandContext);
	await untouched.emitStart("new", [prevModel, defaultModel]);
	assert.deepEqual(untouched.model, defaultModel);
	assert.equal(untouched.thinkingLevel, "medium");
	assert.deepEqual(untouched.events, []);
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
