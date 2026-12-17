import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { type TestContext } from "node:test";

import { createTestHarness, resolvePiRoot } from "../support/harness.mts";

type RegisteredTool = {
	name: string;
	label: string;
	description: string;
	parameters: { properties: Record<string, unknown>; required?: string[] };
	promptSnippet?: string;
	promptGuidelines?: string[];
	outputSchema?: unknown;
	prepareArguments?: (args: unknown) => unknown;
	constrainedSampling?: unknown;
	exposure?: unknown;
	renderShell?: unknown;
	execute: (...args: unknown[]) => Promise<{ content: Array<{ type: string; text?: string }>; details?: Record<string, unknown> }>;
};

type ExecutionModule = typeof import("../../src/transcript/tools/execution.ts");

type PiRoot = { version: string; root: string };

interface RuntimeFixture {
	readonly registrationCwd: string;
	readonly runtimeCwd: string;
	dispose(): void;
}

function makeFixture(t: TestContext): RuntimeFixture {
	const root = mkdtempSync(join(tmpdir(), "pi-tool-execution-"));
	const registrationCwd = join(root, "registered-cwd");
	const runtimeCwd = join(root, "运行 中文 cwd");
	for (const directory of [registrationCwd, runtimeCwd]) mkdirSync(directory, { recursive: true });
	const dispose = (): void => rmSync(root, { recursive: true, force: true });
	t.after(dispose);
	return { registrationCwd, runtimeCwd, dispose };
}

function packageVersion(root: string): string {
	const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
	assert.equal(typeof version, "string", `Pi package at ${root} has no version`);
	return version;
}

function discoverPiRoots(): PiRoot[] {
	const roots = new Map<string, string>();
	const add = (root: string): void => {
		if (!existsSync(join(root, "dist", "index.js"))) return;
		const version = packageVersion(root);
		if (!roots.has(version)) roots.set(version, root);
	};
	add(resolvePiRoot());
	const releases = join(homedir(), ".pi", "agent", "install", "releases");
	if (existsSync(releases)) {
		for (const version of ["1.6.1", "1.7.0", "1.8.0", "1.9.0"]) {
			add(join(releases, version, "node_modules", "@earendil-works", "pi-coding-agent"));
		}
	}
	return [...roots.entries()].map(([version, root]) => ({ version, root }));
}

const PI_ROOTS = discoverPiRoots();
const PRIMARY_PI = PI_ROOTS[0];

async function loadExecution(root: PiRoot): Promise<{ execution: ExecutionModule; harness: ReturnType<typeof createTestHarness> }> {
	const previous = process.env.PI_PKG_ROOT;
	process.env.PI_PKG_ROOT = root.root;
	try {
		const harness = createTestHarness();
		const executionUrl = pathToFileURL(join(harness.directory, "src", "transcript", "tools", "execution.ts"));
		const execution = await import(`${executionUrl.href}?pi=${root.version}-${Date.now()}-${Math.random()}`) as ExecutionModule;
		return { execution, harness };
	} finally {
		if (previous === undefined) delete process.env.PI_PKG_ROOT;
		else process.env.PI_PKG_ROOT = previous;
	}
}

function fakeContext(cwd: string): Record<string, unknown> {
	return {
		cwd,
		model: { provider: "test", id: "test-model" },
		thinkingLevel: "off",
		sessionManager: {
			getSessionId: () => "tool-execution-test",
			getSessionFile: () => undefined,
		},
	};
}

function register(execution: ExecutionModule, options: {
	cwd: string;
	bashIntent?: "off" | "model" | "local";
	allow?: (name: string) => boolean;
}): RegisteredTool[] {
	const tools: RegisteredTool[] = [];
	const api = {
		getSettings: () => ({ images: { autoResize: false }, shellCommandPrefix: undefined, shellPath: undefined }),
		registerTool: (tool: RegisteredTool) => tools.push(tool),
	};
	execution.registerToolExecutors(api as never, {
		cwd: options.cwd,
		bashIntent: options.bashIntent ?? "off",
		allow: options.allow,
	});
	return tools;
}

function getTool(tools: RegisteredTool[], name: string): RegisteredTool {
	const found = tools.find((candidate) => candidate.name === name);
	assert.ok(found, `registered ${name}`);
	return found;
}


for (const piRoot of PI_ROOTS) {
	test(`Pi ${piRoot.version}: write/edit use runtime ctx.cwd and preserve native result content`, async (t) => {
		const { execution, harness } = await loadExecution(piRoot);
		t.after(() => harness.dispose());
		const fixture = makeFixture(t);
		const tools = register(execution, { cwd: fixture.registrationCwd, allow: (name) => name === "write" || name === "edit" });
		assert.deepEqual(tools.map(({ name }) => name), ["write", "edit"]);

		const writeTool = getTool(tools, "write");
		const writeUpdates: unknown[] = [];
		const writeResult = await writeTool.execute(
			"write-runtime-cwd",
			{ path: "nested/写入.txt", content: "运行时目录\n" },
			undefined,
			(update: unknown) => writeUpdates.push(update),
			fakeContext(fixture.runtimeCwd),
		);
		assert.equal(writeUpdates.length, 0);
		assert.equal(writeResult.content[0].text, "Successfully wrote to nested/写入.txt");
		assert.equal(readFileSync(join(fixture.runtimeCwd, "nested", "写入.txt"), "utf8"), "运行时目录\n");
		assert.equal(existsSync(join(fixture.registrationCwd, "nested", "写入.txt")), false);
		assert.equal(writeResult.details?._type, "new");
		assert.equal(writeResult.details?.filePath, "nested/写入.txt");

		const target = join(fixture.runtimeCwd, "待编辑 中文.txt");
		writeFileSync(target, "before\nkeep\n", "utf8");
		const editTool = getTool(tools, "edit");
		assert.equal(typeof editTool.prepareArguments, "function");
		const prepared = editTool.prepareArguments?.({ path: "待编辑 中文.txt", oldText: "before", newText: "after" }) as { edits: Array<{ oldText: string; newText: string }> };
		assert.deepEqual(prepared.edits, [{ oldText: "before", newText: "after" }]);
		const editResult = await editTool.execute(
			"edit-runtime-cwd",
			{ path: "待编辑 中文.txt", edits: [{ oldText: "before", newText: "after" }] },
			undefined,
			undefined,
			fakeContext(fixture.runtimeCwd),
		);
		assert.equal(editResult.content[0].text, "Successfully replaced 1 block(s) in 待编辑 中文.txt.");
		assert.equal(readFileSync(target, "utf8"), "after\nkeep\n");
		assert.equal(existsSync(join(fixture.registrationCwd, "待编辑 中文.txt")), false);
		assert.equal(editResult.details?._type, "editInfo");
		assert.equal((editResult.details?.preview as Array<{ oldLine: number; newLine: number }>)[0].oldLine, 1);
		assert.equal((editResult.details?.preview as Array<{ oldLine: number; newLine: number }>)[0].newLine, 1);
		assert.equal(editResult.details?.summary, "+1 -1");
	});

	test(`Pi ${piRoot.version}: bash forwards signal, updates, fifth context, and runtime cwd`, async (t) => {
		const { execution, harness } = await loadExecution(piRoot);
		t.after(() => harness.dispose());
		const fixture = makeFixture(t);
		const tools = register(execution, { cwd: fixture.registrationCwd, bashIntent: "off", allow: (name) => name === "bash" });
		const bashTool = getTool(tools, "bash");
		const updates: Array<{ content?: Array<{ text?: string }> }> = [];
		const result = await bashTool.execute(
			"bash-runtime-cwd",
			{ command: "printf '%s\\n' \"$PWD\"" },
			undefined,
			(update: unknown) => updates.push(update as { content?: Array<{ text?: string }> }),
			fakeContext(fixture.runtimeCwd),
		);
		const output = result.content[0].text ?? "";
		assert.equal(output.trim().split(/[\\/]/).at(-1), "运行 中文 cwd");
		assert.doesNotMatch(output, /registered-cwd/);
		assert.ok(updates.length >= 1);
		assert.equal(bashTool.parameters.properties.displaySummary, undefined);
	});

	test(`Pi ${piRoot.version}: model intent adds only optional displaySummary and preserves native metadata`, async (t) => {
		const { execution, harness } = await loadExecution(piRoot);
		t.after(() => harness.dispose());
		const fixture = makeFixture(t);
		const tools = register(execution, { cwd: fixture.registrationCwd, bashIntent: "model", allow: (name) => name === "bash" || name === "edit" });
		const bashTool = getTool(tools, "bash");
		const properties = bashTool.parameters.properties;
		assert.ok(properties.command);
		assert.ok(properties.displaySummary);
		assert.equal((properties.displaySummary as { type?: string }).type, "string");
		assert.ok(!bashTool.parameters.required?.includes("displaySummary"), "displaySummary remains optional");
		assert.equal(typeof bashTool.promptSnippet, "string");
		assert.ok(bashTool.promptGuidelines?.some((line) => line.includes("displaySummary")));
		assert.ok(bashTool.outputSchema);
		assert.ok(bashTool.constrainedSampling);

		const editTool = getTool(tools, "edit");
		assert.equal(editTool.renderShell, "self");
		assert.equal(typeof editTool.prepareArguments, "function");
		assert.equal(typeof editTool.execute, "function");
	});

	test(`Pi ${piRoot.version}: model intent wraps codemode cleanly and forwards lifecycle hooks without leaking listeners`, async (t) => {
		const { execution, harness } = await loadExecution(piRoot);
		t.after(() => harness.dispose());
		const fixture = makeFixture(t);
		const tools: RegisteredTool[] = [];
		const handlers = new Map<string, Array<(event: unknown) => unknown>>();
		const api = {
			appendEntry: () => {},
			getActiveTools: () => ["codemode", "read"],
			getPendingNamespaces: () => [],
			getAllTools: () => [
				{ name: "codemode", description: "Run JS", parameters: { type: "object", properties: { code: { type: "string" } } }, exposure: "model-only" },
				{ name: "read", description: "Read file", parameters: { type: "object", properties: { path: { type: "string" } } }, exposure: "direct" },
				{ name: "mcp__docs__search", description: "Search docs", parameters: { type: "object", properties: { q: { type: "string" } } }, exposure: "codemode" },
			],
			getSettings: () => ({ images: { autoResize: false } }),
			on: (event: string, handler: (event: unknown) => unknown) => {
				const list = handlers.get(event) ?? [];
				list.push(handler);
				handlers.set(event, list);
				return () => {
					const current = handlers.get(event);
					if (!current) return;
					const index = current.indexOf(handler);
					if (index !== -1) current.splice(index, 1);
				};
			},
			registerTool: (tool: RegisteredTool) => tools.push(tool),
		};

		execution.registerToolExecutors(api as never, { cwd: fixture.registrationCwd, bashIntent: "model", allow: (name) => name === "codemode" });
		const codemode = getTool(tools, "codemode");
		assert.ok(codemode.parameters.properties.code);
		assert.ok(codemode.parameters.properties.displaySummary);
		assert.equal((codemode.parameters.properties.displaySummary as { type?: string }).type, "string");
		assert.ok(!codemode.parameters.required?.includes("displaySummary"), "displaySummary remains optional");
		assert.ok(codemode.promptGuidelines?.some((line) => line.includes("displaySummary")));

		const beforeHandlers = handlers.get("before_agent_start") ?? [];
		if (beforeHandlers.length > 0) {
			assert.equal(beforeHandlers.length, 1);
			const sections: Record<string, string> = {};
			beforeHandlers[0]({ systemPromptOptions: { sections } });
			assert.equal(typeof sections.codemode, "string");
			execution.registerToolExecutors(api as never, { cwd: fixture.registrationCwd, bashIntent: "model", allow: (name) => name === "codemode" });
			assert.equal((handlers.get("before_agent_start") ?? []).length, 1, "re-registration unsubscribes prior codemode listeners");
		}

		// Minimal ExtensionAPI mocks without pi.on must also not throw.
		const minimalTools = register(execution, { cwd: fixture.registrationCwd, bashIntent: "model", allow: (name) => name === "codemode" });
		assert.ok(getTool(minimalTools, "codemode").parameters.properties.displaySummary);
	});

	test(`Pi ${piRoot.version}: allow filters registration without changing host active tools`, async (t) => {
		const { execution, harness } = await loadExecution(piRoot);
		t.after(() => harness.dispose());
		const fixture = makeFixture(t);
		let activeToolsCalled = false;
		const tools: RegisteredTool[] = [];
		const api = {
			getSettings: () => ({}),
			registerTool: (registered: RegisteredTool) => tools.push(registered),
			setActiveTools: () => { activeToolsCalled = true; },
		};
		execution.registerToolExecutors(api as never, { cwd: fixture.registrationCwd, bashIntent: "off", allow: () => false });
		assert.deepEqual(tools, []);
		assert.equal(activeToolsCalled, false);
	});
}


test(`Pi ${PRIMARY_PI.version}: bash snapshot metadata follows runtime cwd`, async (t) => {
	const { execution, harness } = await loadExecution(PRIMARY_PI);
	t.after(() => harness.dispose());
	const fixture = makeFixture(t);
	const tools = register(execution, { cwd: fixture.registrationCwd, bashIntent: "off", allow: (name) => name === "bash" });
	const runtimeFile = join(fixture.runtimeCwd, "bash-created.txt");
	const result = await getTool(tools, "bash").execute(
		"bash-file-edit-runtime-cwd",
		{ command: "echo \"runtime output\" > bash-created.txt" },
		undefined,
		undefined,
		fakeContext(fixture.runtimeCwd),
	);
	assert.equal(readFileSync(runtimeFile, "utf8"), "runtime output\n");
	assert.equal(existsSync(join(fixture.registrationCwd, "bash-created.txt")), false);
	const fileEdits = result.details?.fileEdits as Array<{ path: string; created: boolean }> | undefined;
	assert.ok(fileEdits?.some((edit) => edit.path === "bash-created.txt" && edit.created));
});


test(`Pi ${PRIMARY_PI.version}: aborted bash forwards the same AbortSignal`, async (t) => {
	const { execution, harness } = await loadExecution(PRIMARY_PI);
	t.after(() => harness.dispose());
	const fixture = makeFixture(t);
	const tools = register(execution, { cwd: fixture.registrationCwd, bashIntent: "off", allow: (name) => name === "bash" });
	const controller = new AbortController();
	controller.abort();
	await assert.rejects(
		getTool(tools, "bash").execute("bash-aborted", { command: "echo should-not-run > aborted.txt" }, controller.signal, undefined, fakeContext(fixture.runtimeCwd)),
		/aborted|Command aborted/i,
	);
	assert.equal(existsSync(join(fixture.runtimeCwd, "aborted.txt")), false);
});


test(`Pi ${PRIMARY_PI.version}: built-ins preserve prompt and compatibility metadata`, async (t) => {
	const { execution, harness } = await loadExecution(PRIMARY_PI);
	t.after(() => harness.dispose());
	const fixture = makeFixture(t);
	const tools = register(execution, { cwd: fixture.registrationCwd, bashIntent: "off" });
	const piModule = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const nativeEdit = piModule.createEditToolDefinition(fixture.registrationCwd);
	const wrappedEdit = getTool(tools, "edit");
	for (const key of ["name", "label", "description", "promptSnippet", "promptGuidelines", "parameters", "constrainedSampling", "renderShell"] as const) {
		assert.deepEqual(wrappedEdit[key], nativeEdit[key], `${key} is retained`);
	}
	assert.equal(typeof wrappedEdit.prepareArguments, "function");
	assert.equal(typeof nativeEdit.prepareArguments, "function");
});
