/** Exercise the published manifest through Pi's package loader; no global installation or external model. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { Type } from "typebox";
import type { AgentSession, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "../support/harness.mts";
import { createSuiteFixture, textOf } from "../support/suite-fixture.mts";

const packageEntries = ["acp.ts", "context-meter.ts", "footer.ts", "agents.ts", "lonewolf.ts", "command-aliases.ts", "transcript.ts", "spinner.ts"];

test("package discovery and reload register the eight shipped entries and just one tool-detail shortcut", async (t) => {
	const harness = createTestHarness(); t.after(() => harness.dispose());
	assert.ok(!existsSync(join(harness.directory, "extensions", "terminal-ui.ts")), "the retired entry must not be loadable by its old path");
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const resourceLoader = new sdk.DefaultResourceLoader({
		cwd: mkdtempSync(join(harness.directory, "project-")), agentDir: mkdtempSync(join(harness.directory, "agent-")),
		settingsManager: sdk.SettingsManager.inMemory(), additionalExtensionPaths: [harness.directory],
		noExtensions: true, noSkills: true, noContextFiles: true, noThemes: true, noPromptTemplates: true,
	});
	for (const stage of ["cold start", "reload"]) {
		await resourceLoader.reload();
		const { extensions, errors } = resourceLoader.getExtensions();
		assert.deepEqual(errors, [], stage);
		assert.deepEqual(extensions.map(extension => basename(extension.resolvedPath)).sort(), [...packageEntries].sort(), stage);
		const transcript = extensions.find(extension => basename(extension.resolvedPath) === "transcript.ts")!;
		const spinner = extensions.find(extension => basename(extension.resolvedPath) === "spinner.ts")!;
		assert.equal(transcript.toolRenderers?.length, 1, stage);
		assert.ok(transcript.markdownTransformer, stage);
		const shortcut = "ctrl+shift+o";
		assert.deepEqual(extensions.filter(extension => extension.shortcuts.has(shortcut)), [transcript], stage);
		assert.ok(spinner.handlers.has("session_start") && spinner.handlers.has("session_shutdown"), stage);
		assert.deepEqual([...transcript.commands.keys(), ...spinner.commands.keys()], [], "UI entries expose no slash commands");
	}
});

function settingsFile(agentDir: string, bashIntent: "off" | "model"): void {
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ bashIntent, terminalTheme: false }));
}
test("the full package preserves a print session's tool allowlist and custom executor while bash intent updates on reload", async (t) => {
	let directory = "", calls = 0;
	const f = await createSuiteFixture(t, {
		loadPackage: true, mode: "print", tools: ["read", "bash"],
		prepare({ agentDirectory }) { directory = agentDirectory; settingsFile(directory, "model"); },
		otherExtension(api) {
			api.registerTool({ name: "read", label: "Fixture read", description: "User-owned replacement", parameters: Type.Object({ key: Type.String() }),
				async execute(_id, args) { calls++; return { content: [{ type: "text", text: `custom:${args.key}` }], details: { fixture: true } }; } });
		},
	});
	const note = "§12§ provider content";
	const base: ToolRenderers = { renderShell: "default" };
	for (const [index, mode] of (["model", "off", "model"] as const).entries()) {
		if (index) { settingsFile(directory, mode); await f.session.reload(); }
		assert.deepEqual([...f.activeTools()].sort(), ["bash", "read"], "registration must not enable unrelated tools");
		const bash = f.session.getToolDefinition("bash"); assert.ok(bash);
		assert.equal(Object.hasOwn((bash.parameters as { properties: object }).properties, "displaySummary"), mode === "model", mode);
		const replacement = f.session.getToolDefinition("read"); assert.equal(replacement?.description, "User-owned replacement");
		assert.equal(f.session.extensionRunner.resolveToolRenderers("read", () => base), base, "no presentation resolver in print");
		assert.equal(f.session.extensionRunner.getMarkdownTransformers().reduce((value, transform) =>
			transform(value, { messageType: "assistant", isStreaming: false, availableWidth: 80 }), note), note);
		await f.call({ name: "read", parameters: { key: mode } });
		assert.equal(textOf(f.toolResults("read").at(-1)?.content), `custom:${mode}`, "dispatch to the selected definition, not a similarly named native tool");
		assert.deepEqual(f.extensionErrors, []);
	}
	assert.equal(calls, 3);
	assert.deepEqual(f.footers, [], "print mode never installs the package footer");
});

for (const transcriptFirst of [false, true]) test(`the real interactive lookup keeps package-owned cards (${transcriptFirst ? "transcript first" : "agents first"})`, async (t) => {
	const f = await createSuiteFixture(t, { loadPackage: true, mode: "tui", prepare({ agentDirectory, cwd }) {
		settingsFile(agentDirectory, "off");
		if (transcriptFirst) {
			const path = join(cwd, "package.json"); // only the disposable package copy
			const manifest = JSON.parse(readFileSync(path, "utf8"));
			manifest.pi.extensions.reverse(); writeFileSync(path, JSON.stringify(manifest));
		}
	} });
	const order = f.session.resourceLoader.getExtensions().extensions.map(extension => basename(extension.resolvedPath));
	assert.ok(order.includes("transcript.ts") && order.includes("agents.ts"));
	assert.equal(order.indexOf("transcript.ts") < order.indexOf("agents.ts"), transcriptFirst, "exercise the actual resolver order");
	const sdk = await import(f.harness.moduleUrl("@earendil-works/pi-coding-agent"));
	// This is the lookup called by InteractiveMode when adding a live row or restoring one from history.
	// In particular, its base returns the actual Agent ToolDefinition, not an empty sentinel or an absent renderer.
	const lookup = Reflect.get(sdk.InteractiveMode.prototype, "getRegisteredToolDefinition") as (this: { session: AgentSession }, name: string) => ToolRenderers | undefined;
	const renderer = (name: string) => lookup.call({ session: f.session }, name);
	assert.ok(f.activeTools().includes("Agent") && f.activeTools().includes("Workflow"));
	for (const name of ["Agent", "Workflow"]) {
		assert.equal(typeof renderer(name)?.renderCall, "function", `${name} keeps its specialized call card`);
		assert.equal(typeof renderer(name)?.renderResult, "function", `${name} keeps its specialized result card`);
	}
	for (const name of ["EnterWorktree", "ExitWorktree"]) assert.equal(typeof renderer(name)?.renderResult, "function", name);
	assert.equal(renderer("mcp__late__list")?.renderShell, "self");
	assert.equal(f.footers.length, 1); assert.equal(typeof f.footers[0], "function", "the original HUD footer remains registered");
	const transformers = f.session.extensionRunner.getMarkdownTransformers();
	assert.equal(transformers.reduce((value, transform) => transform(value, { messageType: "user", isStreaming: false, availableWidth: 80 }), "§12§hello"), "hello");
	assert.deepEqual(f.extensionErrors, []);
});

test("reload beforeSessionStart tool rows keep renderShell: self and repaint with the live bash renderer once session_start fires", async (t) => {
	const f = await createSuiteFixture(t, { loadPackage: true, mode: "tui", prepare({ agentDirectory }) { settingsFile(agentDirectory, "off"); } });
	const sdk = await import(f.harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const tui = await import(f.harness.moduleUrl("@earendil-works/pi-tui"));
	sdk.initTheme();
	const lookup = Reflect.get(sdk.InteractiveMode.prototype, "getRegisteredToolDefinition") as (this: { session: AgentSession }, name: string) => ToolRenderers | undefined;
	let row: InstanceType<typeof sdk.ToolExecutionComponent> | undefined;
	await f.session.reload({
		beforeSessionStart: () => {
			const definition = lookup.call({ session: f.session }, "bash");
			assert.equal(definition?.renderShell, "self", "pre-session reload lookup must still claim renderShell: self");
			row = new sdk.ToolExecutionComponent("bash", "b1", { command: "git status" }, { outputPad: 1 }, definition, { requestRender() {} } as never, f.session.sessionManager.getCwd());
			row.updateResult({ content: [{ type: "text", text: "On branch main\nclean" }], isError: false }, false);
		},
	});
	assert.ok(row);
	const rendered = row.render(100).map((line: string) => tui.stripTerminalSequences(line)).join("\n");
	assert.match(rendered, / ● Bash git status/);
	assert.match(rendered, /   └ On branch main/);
	assert.match(rendered, /     clean/);
	assert.doesNotMatch(rendered, /\$ git status|Took /);
	assert.deepEqual(f.extensionErrors, []);
});

test("the full package wraps built-in codemode with model bash intent without extension errors", async (t) => {
	const f = await createSuiteFixture(t, {
		loadPackage: true, builtins: true, mode: "print", tools: ["read", "bash", "codemode"],
		prepare({ agentDirectory }) { settingsFile(agentDirectory, "model"); },
	});
	assert.deepEqual(f.extensionErrors, []);
	const codemode = f.session.getToolDefinition("codemode");
	assert.ok(codemode);
	assert.equal(Object.hasOwn((codemode.parameters as { properties: object }).properties, "displaySummary"), true);
	await f.session.reload();
	assert.deepEqual(f.extensionErrors, []);
});

test("the full package keeps built-in tools inheritable for Explorer and Generalist subagents", async (t) => {
	const f = await createSuiteFixture(t, {
		loadPackage: true, mode: "print",
		prepare({ agentDirectory }) { settingsFile(agentDirectory, "model"); },
	});
	f.setAgentResponder(({ tools }) => `TOOLS:${[...tools].sort().join(",")}`);
	await f.call({ name: "Agent", parameters: { description: "Explorer files", prompt: "inspect", subagent_type: "Explorer", run_in_background: false } });
	assert.equal(f.toolResults("Agent")[0].isError, false, textOf(f.toolResults("Agent")[0].content));
	assert.match(textOf(f.toolResults("Agent")[0].content), /TOOLS:.*\bread\b/);
	await f.call({ name: "Agent", parameters: { description: "General task", prompt: "edit", run_in_background: false } });
	const general = textOf(f.toolResults("Agent")[1].content);
	assert.equal(f.toolResults("Agent")[1].isError, false, general);
	for (const tool of ["read", "bash", "edit", "write"]) assert.match(general, new RegExp(`\\b${tool}\\b`));
	assert.deepEqual(f.extensionErrors, []);
});
