/** Pi's official tool renderer contract, exercised with the real SDK selected by the shared harness. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { Theme, ToolRendererResolver, ToolRenderers, ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { copyTextForLines, stripAnsi } from "../../src/transcript/render/text.ts";
import type { PreferencesSnapshot } from "../../src/transcript/preferences.ts";
import { createTestHarness } from "../support/harness.mts";

type RenderCall = NonNullable<ToolRenderers["renderCall"]>;
type RenderResult = NonNullable<ToolRenderers["renderResult"]>;
type RenderContext = Parameters<RenderCall>[2];
type RenderedResult = Parameters<RenderResult>[0];
const names = ["read", "bash", "grep", "find", "ls", "write", "edit"] as const;
const ownedNames = new Set(["Agent", "Workflow", "EnterWorktree", "ExitWorktree"]);

async function fixture(t: TestContext, codeToAnsi: (source: string) => Promise<string> = async source => source, settings: Partial<PreferencesSnapshot> = {}) {
	const harness = createTestHarness();
	t.after(() => harness.dispose());
	const local = (path: string) => pathToFileURL(join(harness.directory, "src", "transcript", path)).href;
	const [sdk, themeModule, renderers, preferencesModule, paletteModule, highlightModule, blinkModule, diffModel] = await Promise.all([
		import(harness.moduleUrl("@earendil-works/pi-coding-agent")),
		import(new URL("modes/interactive/theme/theme.js", harness.moduleUrl("@earendil-works/pi-coding-agent")).href),
		import(local("tools/renderers.ts")),
		import(local("preferences.ts")),
		import(local("theme/palette.ts")),
		import(local("diff/highlight.ts")),
		import(local("render/tool-text.ts")),
		import(local("diff/model.ts")),
	]);
	themeModule.initTheme("dark", false);
	const theme = themeModule.theme as Theme;
	const preferences = preferencesModule.resolvePreferences({
		bashOutputMode: "preview", readOutputMode: "preview", searchOutputMode: "preview", mcpOutputMode: "preview",
		liveToolPreview: true, liveToolPreviewLines: 3, previewLines: 3, diffCollapsedLines: 20, ...settings,
	});
	const palettes = paletteModule.createPaletteStore(preferences);
	const palette = palettes.snapshot(theme, preferences);
	const highlights = new highlightModule.HighlightCache(32, { codeToAnsi });
	const blink = new blinkModule.BlinkController();
	const sessions: AbortController[] = [];
	let currentSession = new AbortController();
	sessions.push(currentSession);
	let environments = 0;
	const makeEnvironment = (signal: AbortSignal = currentSession.signal) => ({
		preferences, palette, blink, highlights, signal, rtkRewrite: () => undefined,
	});
	let currentEnvironment = makeEnvironment();
	const getEnvironment = (_theme: Theme) => { environments++; return currentEnvironment; };
	const owns = (name: string) => ownedNames.has(name);
	const resolver = renderers.createToolRendererResolver(getEnvironment, owns) as ToolRendererResolver;
	t.after(() => {
		for (const session of sessions) session.abort();
		blink.dispose(); highlights.clear(); palettes.dispose();
	});
	const plain = (component: Component, width = 120): string => component.render(width).map(stripAnsi).join("\n");
	function context(args: Record<string, unknown> = {}, overrides: Partial<RenderContext> = {}): RenderContext {
		return {
			args, toolCallId: `row-${++rowSequence}`, invalidate() {}, lastComponent: undefined, state: {},
			cwd: join(harness.directory, "deleted-worktree"), executionStarted: false, argsComplete: true,
			isPartial: false, expanded: true, showImages: false, isError: false, durationMs: undefined,
			outputPad: 0, keyText: () => "ctrl+o", keyHint: (_key, description) => `ctrl+o ${description}`,
			...overrides,
		} as RenderContext;
	}
	function select(name: string, next?: () => ToolRenderers | undefined): ToolRenderers {
		const renderer = resolver(name, next ?? (() => undefined));
		assert.ok(renderer, `expected a renderer for ${name}`);
		return renderer;
	}
	function renderCall(name: string, args: Record<string, unknown> = {}, ctx = context(args)): Component {
		const renderer = select(name);
		assert.ok(renderer.renderCall, `${name} should expose renderCall`);
		return renderer.renderCall(args, theme, ctx);
	}
	function renderResult(name: string, value: RenderedResult, ctx: RenderContext, options: ToolRenderResultOptions = { expanded: false, isPartial: false }): Component {
		const renderer = select(name);
		assert.ok(renderer.renderResult, `${name} should expose renderResult`);
		return renderer.renderResult(value, options, theme, ctx);
	}
	function replaceSession(): AbortSignal {
		currentSession.abort();
		currentSession = new AbortController();
		sessions.push(currentSession);
		currentEnvironment = makeEnvironment(currentSession.signal);
		return currentSession.signal;
	}
	return { harness, sdk, theme, preferences, palette, highlights, blink, resolver, select, context, renderCall, renderResult, plain, replaceSession, environments: () => environments };
}
let rowSequence = 0;

function result(content: readonly Record<string, unknown>[], details?: unknown, isError = false): RenderedResult {
	return { content, details, isError } as unknown as RenderedResult;
}
function diff(oldText: string, newText: string) {
	return { lines: [
		{ type: "del", oldNum: 1, newNum: null, content: oldText },
		{ type: "add", oldNum: null, newNum: 1, content: newText },
	], added: 1, removed: 1, chars: oldText.length + newText.length };
}
async function completeDiff(component: Component, width = 100): Promise<string> {
	let text = stripAnsi(component.render(width).join("\n"));
	for (let attempt = 0; attempt < 8 && !text.includes("recorded-new"); attempt++) {
		await new Promise<void>((resolve) => setTimeout(resolve, 0));
		text = stripAnsi(component.render(width).join("\n"));
	}
	return text;
}

test("owned semantic cards delegate exactly once to next without resolving session capabilities", async (t) => {
	const f = await fixture(t);
	for (const name of ownedNames) {
		const exact = { renderShell: "default" as const, renderCall: (() => ({ render: () => [], invalidate() {} })) as never };
		let nextCalls = 0;
		assert.equal(f.resolver(name, () => { nextCalls++; return exact; }), exact, name);
		assert.equal(nextCalls, 1, name);
	}
	assert.equal(f.environments(), 0, "a card owned by the Agent/Workflow layer must not acquire this session environment");
	assert.equal(f.resolver("", () => undefined), undefined);
});

test("the seven built-in names return display renderers through Pi's official ToolRendererResolver shape", async (t) => {
	const f = await fixture(t);
	for (const [name, args, expected] of [
		["read", { path: "src/readme.md" }, /Read.*src[\\/]readme\.md/],
		["bash", { command: "npm test", displaySummary: "run tests" }, /Bash.*run tests/],
		["grep", { pattern: "needle", path: "src" }, /Grep.*needle/],
		["find", { pattern: "\\.ts$", path: "src" }, /Find.*\.ts/],
		["ls", { path: "src" }, /List.*src/],
		["write", { path: "new.txt", content: "hello" }, /Write.*new\.txt/],
		["edit", { path: "old.txt", oldText: "old", newText: "new" }, /Edit.*old\.txt/],
	] as const) {
		const renderer = f.select(name);
		assert.equal(renderer.renderShell, "self", name);
		assert.equal(typeof renderer.renderCall, "function", name);
		assert.equal(typeof renderer.renderResult, "function", name);
		assert.equal("execute" in renderer, false, "render resolvers never register or execute tools");
		const component = f.renderCall(name, args);
		assert.match(f.plain(component), expected, name);
	}
	const bashRenderer = f.select("bash");
	const trimLines = (component: Component, width = 120): string => f.plain(component, width).split("\n").map((line) => line.trimEnd()).join("\n");
	const paddedCall = bashRenderer.renderCall!({ command: "git status", displaySummary: "查看仓库状态" }, f.theme, f.context({ command: "git status", displaySummary: "查看仓库状态" }, { outputPad: 1, expanded: false }));
	assert.match(trimLines(paddedCall), /^ ● Bash 查看仓库状态 \(git status\)$/);
	const longCommand = "git show HEAD^:src/index.ts | tail -150; rg -n 'watchDebounceMs|class ConfigWatcher' src/config.ts";
	const clippedCall = bashRenderer.renderCall!({ command: longCommand, displaySummary: "对比旧版生命周期" }, f.theme, f.context({ command: longCommand, displaySummary: "对比旧版生命周期" }, { outputPad: 1, expanded: false }));
	assert.match(trimLines(clippedCall), /^ ● Bash 对比旧版生命周期 \(git show .*\.\.\.\)$/);
	const expandedCall = bashRenderer.renderCall!({ command: longCommand, displaySummary: "对比旧版生命周期" }, f.theme, f.context({ command: longCommand, displaySummary: "对比旧版生命周期" }, { outputPad: 1, expanded: true }));
	assert.ok(trimLines(expandedCall, 200).includes(`(${longCommand})`));

	const defaultFx = await fixture(t, undefined, { bashOutputMode: "opencode" });
	const defaultBash = defaultFx.select("bash");
	const trimDefault = (component: Component, width = 120): string => defaultFx.plain(component, width).split("\n").map((line) => line.trimEnd()).join("\n");
	const paddedResult = defaultBash.renderResult!(result([{ type: "text", text: "line 1\nline 2\nline 3\nline 4\nline 5" }]), { expanded: false, isPartial: false }, defaultFx.theme, defaultFx.context({ command: "git status" }, { outputPad: 1, expanded: false }));
	assert.match(trimDefault(paddedResult), /^   └ line 1\n     line 2\n     line 3\n     … \+2 lines \(ctrl\+o to expand\)$/);
	const emptyResult = defaultBash.renderResult!(result([{ type: "text", text: "" }]), { expanded: false, isPartial: false }, defaultFx.theme, defaultFx.context({ command: "npm run typecheck" }, { outputPad: 1, expanded: false }));
	assert.match(trimDefault(emptyResult), /^   └ Done$/);
	const errResult = defaultBash.renderResult!(result([{ type: "text", text: "FAIL a.ts\nFAIL b.ts\nFAIL c.ts\nFAIL d.ts\nCommand exited with code 1" }], undefined, true),
		{ expanded: false, isPartial: false }, defaultFx.theme, defaultFx.context({ command: "npm test" }, { outputPad: 1, expanded: false, isError: true }));
	assert.match(trimDefault(errResult), /^   └ Exit 1\n     FAIL a\.ts\n     FAIL b\.ts\n     FAIL c\.ts\n     … \+1 lines \(ctrl\+o to expand\)$/);
	const dimFx = await fixture(t, undefined, { bashOutputMode: "opencode", bashCommandPreviewLines: 2 });
	const dimTheme = { fg: (color: string, text: string) => `<${color}>${text}</${color}>`, bold: (text: string) => text } as unknown as Theme;
	const dimBash = dimFx.select("bash");
	const dimBashCall = dimBash.renderCall!({ command: "echo hi\necho bye" }, dimTheme, dimFx.context({ command: "echo hi\necho bye" }, { outputPad: 1, expanded: true })).render(120).join("\n");
	assert.ok(dimBashCall.includes("<dim>echo hi</dim>"), "expanded bash command preview lines stay dimmed");
	const dimBashResult = dimBash.renderResult!(result([{ type: "text", text: "stdout 1\nstdout 2" }]), { expanded: true, isPartial: false }, dimTheme, dimFx.context({ command: "echo hi" }, { outputPad: 1, expanded: true })).render(120).join("\n");
	assert.ok(dimBashResult.includes("<dim>stdout 1</dim>") && dimBashResult.includes("<dim>stdout 2</dim>"), "expanded bash output lines stay dimmed");
	const dimGeneric = dimFx.select("late_tool").renderResult!(result([{ type: "text", text: "detail 1\ndetail 2" }]), { expanded: true, isPartial: false }, dimTheme, dimFx.context({}, { expanded: true })).render(120).join("\n");
	assert.ok(dimGeneric.includes("<dim>detail 1</dim>") && dimGeneric.includes("<dim>detail 2</dim>"), "expanded generic tool lines stay dimmed");
	const dimMcp = dimFx.select("mcp__docs__search").renderResult!(result([{ type: "text", text: "hit 1\nhit 2" }]), { expanded: true, isPartial: false }, dimTheme, dimFx.context({}, { expanded: true })).render(120).join("\n");
	assert.ok(dimMcp.includes("<dim>hit 1</dim>") && dimMcp.includes("<dim>hit 2</dim>"), "expanded MCP lines stay dimmed");
	const dimCm = dimFx.select("codemode").renderResult!(result([{ type: "text", text: "Script completed\nWall time 0.5 seconds\nOutput:\n" }, { type: "text", text: "cm line 1\ncm line 2" }], { calls: [] }),
		{ expanded: true, isPartial: false }, dimTheme, dimFx.context({}, { expanded: true })).render(120).join("\n");
	assert.ok(dimCm.includes("<dim>cm line 1</dim>") && dimCm.includes("<dim>cm line 2</dim>"), "expanded codemode output lines stay dimmed");

	const cmRenderer = f.select("codemode");
	const cmState: Record<string, unknown> = {};
	const cmCollapsedCall = cmRenderer.renderCall!({ code: "await tools.read({ path: 'a.ts' });", displaySummary: "批量读取并检索配置" }, f.theme, f.context({ code: "await tools.read({ path: 'a.ts' });", displaySummary: "批量读取并检索配置" }, { outputPad: 1, expanded: false, state: cmState }));
	assert.match(trimLines(cmCollapsedCall), /^ ● Codemode 批量读取并检索配置$/);
	const cmCommentCall = cmRenderer.renderCall!({ code: "// 检查配置改动\nawait tools.read({ path: 'a.ts' });" }, f.theme, f.context({ code: "// 检查配置改动\nawait tools.read({ path: 'a.ts' });" }, { outputPad: 1, expanded: false }));
	assert.match(trimLines(cmCommentCall), /^ ● Codemode 检查配置改动$/);
	const cmExpandedCall = cmRenderer.renderCall!({ code: "await tools.read({ path: 'a.ts' });", displaySummary: "批量读取并检索配置" }, f.theme, f.context({ code: "await tools.read({ path: 'a.ts' });", displaySummary: "批量读取并检索配置" }, { outputPad: 1, expanded: true, state: cmState }));
	assert.match(trimLines(cmExpandedCall), /await tools\.read/);
	const cmPayload = result([{ type: "text", text: "Script completed\nWall time 1.2 seconds\nOutput:\n" }, { type: "text", text: "hidden output line 1\nhidden output line 2" }], {
		calls: [
			{ name: "read", args: "src/index.ts", status: "ok", durationMs: 12 },
			{ name: "bash", args: "git status", status: "ok", durationMs: 48 },
		],
	});
	const cmCollapsedComponent = cmRenderer.renderResult!(cmPayload, { expanded: false, isPartial: false }, f.theme, f.context({}, { outputPad: 1, expanded: false, state: cmState }));
	const cmCollapsed = trimLines(cmCollapsedComponent);
	assert.match(cmCollapsed, /├ ✔ read src\/index\.ts 12ms/);
	assert.match(cmCollapsed, /├ ✔ bash git status 48ms$/m);
	assert.doesNotMatch(cmCollapsed, /├ ●/, "completed codemode command results use ✔/✗ instead of dots");
	assert.ok(cmCollapsedComponent.render(120).join("\n").includes(`${f.palette.statusSuccess}✔\x1b[39m`));
	assert.match(cmCollapsed, /└ 2 lines output \(ctrl\+o to expand\)$/);
	assert.doesNotMatch(cmCollapsed, /hidden output line|Script completed/, "collapsed codemode lists only executed calls and output line count");
	const cmHeaderWithStats = cmRenderer.renderCall!({ code: "await tools.read({ path: 'a.ts' });", displaySummary: "批量读取并检索配置" }, f.theme, f.context({ code: "await tools.read({ path: 'a.ts' });", displaySummary: "批量读取并检索配置" }, { outputPad: 1, expanded: false, state: cmState }));
	assert.match(trimLines(cmHeaderWithStats), /^ ● Codemode 批量读取并检索配置 \(2 calls · 1\.2s\)$/);
	const cmExpanded = trimLines(cmRenderer.renderResult!(cmPayload, { expanded: true, isPartial: false }, f.theme, f.context({}, { outputPad: 1, expanded: true, state: cmState })));
	assert.match(cmExpanded, /├ ✔ read src\/index\.ts 12ms/);
	assert.match(cmExpanded, /hidden output line 1/);
	assert.doesNotMatch(cmExpanded, /Script completed/);
	const cmMixedPayload = result([{ type: "text", text: "Script failed\nWall time 0.8 seconds\nOutput:\n" }, { type: "text", text: "boom" }], {
		calls: [
			{ name: "read", args: "ok.ts", status: "ok", durationMs: 5 },
			{ name: "bash", args: "false", status: "error", durationMs: 20, error: "exit 1" },
			{ name: "grep", args: "skip", status: "cancelled", durationMs: 1 },
		],
	}, true);
	const cmMixedComponent = cmRenderer.renderResult!(cmMixedPayload, { expanded: true, isPartial: false }, f.theme, f.context({}, { outputPad: 1, expanded: true, isError: true }));
	const cmMixed = trimLines(cmMixedComponent);
	assert.match(cmMixed, /├ ✔ read ok\.ts 5ms/);
	assert.match(cmMixed, /├ ✗ bash false 20ms/);
	assert.match(cmMixed, /├ ○ grep skip 1ms/);
	assert.doesNotMatch(cmMixed, /├ ●/, "settled codemode command results never use dots");
	assert.ok(cmMixedComponent.render(120).join("\n").includes(`${f.palette.statusError}✗\x1b[39m`));

	const cmJsonPayload = result([{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" }, { type: "text", text: "ok" }], {
		calls: [
			{ name: "bash", args: JSON.stringify({ command: "git show HEAD^:package.json; ls -ld node_modules", displaySummary: "查看依赖" }), status: "ok", durationMs: 22 },
			{ name: "bash", args: "{\"command\":\"git grep -n -E 'readFromCtx|runWithActiveCtx|refreshStatus' src/ && echo \\\"ok\\\"...", status: "ok", durationMs: 17 },
			{ name: "read", args: JSON.stringify({ path: "src/index.ts", offset: 1, limit: 50 }), status: "ok", durationMs: 5 },
			{ name: "write", args: "{\"path\":\"src/out.ts\",\"content\":\"very long content\\nline 2...", status: "ok", durationMs: 8 },
			{ name: "grep", args: JSON.stringify({ pattern: "paintStatusDot", path: "src/transcript" }), status: "ok", durationMs: 6 },
			{ name: "ls", args: "{}", status: "ok", durationMs: 2 },
			{ name: "mcp__docs__search", args: JSON.stringify({ query: "renderer", limit: 5 }), status: "ok", durationMs: 14 },
		],
	});
	const cmJsonCollapsed = trimLines(cmRenderer.renderResult!(cmJsonPayload, { expanded: false, isPartial: false }, f.theme, f.context({}, { outputPad: 1, expanded: false })));
	assert.match(cmJsonCollapsed, /├ ✔ bash git show HEAD\^:package\.json; ls -ld node_modules 22ms/);
	assert.match(cmJsonCollapsed, /├ ✔ bash git grep -n -E 'readFromCtx\|runWithActiveCtx\|refreshStatus' src\/ && e\.\.\. 17ms/);
	assert.match(cmJsonCollapsed, /├ ✔ read src\/index\.ts \(offset=1, limit=50\) 5ms/);
	assert.match(cmJsonCollapsed, /├ ✔ write src\/out\.ts 8ms/);
	assert.match(cmJsonCollapsed, /├ ✔ grep "paintStatusDot" in src\/transcript 6ms/);
	assert.match(cmJsonCollapsed, /├ ✔ ls \. 2ms/);
	assert.match(cmJsonCollapsed, /├ ✔ mcp__docs__search query=renderer, limit=5 14ms/);
	assert.doesNotMatch(cmJsonCollapsed, /\{"command":|\{"path":|\{"pattern":|\{"query":/, "codemode nested calls render concise args instead of raw JSON");
	const cmJsonExpanded = trimLines(cmRenderer.renderResult!(cmJsonPayload, { expanded: true, isPartial: false }, f.theme, f.context({}, { outputPad: 1, expanded: true })), 200);
	assert.match(cmJsonExpanded, /├ ✔ bash git grep -n -E 'readFromCtx\|runWithActiveCtx\|refreshStatus' src\/ && echo "ok"\.\.\. 17ms/);

	// Narrow-width hanging-indent alignment for codemode calls, expanded code, and bash headers/results.
	const cmWrapPayload = result([{ type: "text", text: "Script completed\nWall time 1.2 seconds\nOutput:\n" }, { type: "text", text: "very long output line that wraps across multiple rows cleanly" }], {
		calls: [{ name: "bash", args: "git show HEAD^:src/index.ts | rg -n watchDebounceMs", status: "ok", durationMs: 48 }],
	});
	const cmWrapped = cmRenderer.renderResult!(cmWrapPayload, { expanded: true, isPartial: false }, f.theme, f.context({}, { outputPad: 1, expanded: true, state: cmState })).render(34).map((line) => stripAnsi(line).trimEnd());
	assert.match(cmWrapped[0], /^   ├ ✔ bash /);
	const outputStart = cmWrapped.findIndex((line) => line.startsWith("   └ "));
	assert.ok(outputStart > 1, "long nested call should wrap before the output branch");
	for (const cont of cmWrapped.slice(1, outputStart)) assert.match(cont, /^   │   \S/, `nested call wrap keeps │ rail and col 7 text: ${JSON.stringify(cont)}`);
	for (const cont of cmWrapped.slice(outputStart + 1)) assert.match(cont, /^     \S/, `codemode output wrap keeps col 5 text: ${JSON.stringify(cont)}`);

	const cmEmptySummaryWrap = cmRenderer.renderCall!({ code: "await tools.read({ path: 'a.ts' });" }, f.theme, f.context({ code: "await tools.read({ path: 'a.ts' });" }, { outputPad: 1, expanded: true, state: cmState })).render(24).map((line) => stripAnsi(line).trimEnd());
	assert.match(cmEmptySummaryWrap[0], /^ ● Codemode/);
	for (const cont of cmEmptySummaryWrap.slice(1)) assert.match(cont, /^   \S/, `empty-summary header & expanded code align at col 3: ${JSON.stringify(cont)}`);
});

test("generic custom, late MCP, OpenAI-style and apply_patch tools are handled without getAllTools", async (t) => {
	const f = await fixture(t);
	const cases = [
		["late_tool", { subject: "new feature" }, /Late Tool.*subject=new feature/],
		["mcp__docs__search", { query: "renderer contract" }, /MCP.*docs:search.*query=renderer contract/],
		["web_search", { query: "pi tool renderers" }, /Web Search.*pi tool renderers/],
		["apply_patch", { patchText: "*** Begin Patch\n*** Update File: src/ghost.opaque\n@@\n-old\n+new\n*** End Patch" }, /Apply Patch.*src[\\/]ghost\.opaque/],
	] as const;
	for (const [name, args, expected] of cases) {
		const renderer = f.select(name, () => undefined);
		assert.equal(renderer.renderShell, "self", name);
		assert.match(f.plain(f.renderCall(name, args)), expected, name);
	}
	const custom = f.select("late_tool");
	const ctx = f.context({ subject: "new feature" });
	const rendered = custom.renderResult!(result([{ type: "text", text: "first\nsecond" }]), { expanded: true, isPartial: false }, f.theme, ctx);
	assert.match(f.plain(rendered).trim(), /first\s+\n\s+second/);
});

test("call and result components are reused from partial output to final output", async (t) => {
	const f = await fixture(t);
	const callState = {};
	const firstCallContext = f.context({ command: "npm test" }, { state: callState, executionStarted: true, argsComplete: false, isPartial: true });
	const renderer = f.select("bash");
	const partialCall = renderer.renderCall!({ command: "npm test" }, f.theme, firstCallContext);
	const finalCall = renderer.renderCall!({ command: "npm test" }, f.theme, { ...firstCallContext, argsComplete: true, isPartial: false, lastComponent: partialCall });
	assert.equal(finalCall, partialCall, "ToolText remains the same call-row component across argument completion");

	const resultState = {};
	const partialContext = f.context({ command: "npm test" }, { state: resultState, executionStarted: true, isPartial: true, expanded: false });
	const partialResult = renderer.renderResult!(result([{ type: "text", text: "line one\nline two" }]),
		{ expanded: false, isPartial: true }, f.theme, partialContext);
	const finalResult = renderer.renderResult!(result([{ type: "text", text: "line one\nline two" }]),
		{ expanded: false, isPartial: false }, f.theme, { ...partialContext, isPartial: false, lastComponent: partialResult });
	assert.equal(finalResult, partialResult, "partial preview and settled output keep the same result-row component identity");
	assert.match(f.plain(finalResult), /line one/);
	assert.match(f.plain(finalResult), /line two/);
});

test("raw tool errors remain visible and image results keep an explicit fallback when images are disabled", async (t) => {
	const f = await fixture(t);
	const error = f.renderResult("read", result([{ type: "text", text: "Permission denied\nprivate detail" }], undefined, true), f.context({ path: "secret.txt" }, { isError: true, expanded: false }), { expanded: false, isPartial: false });
	assert.match(f.plain(error), /Permission denied/);
	assert.doesNotMatch(f.plain(error), /private detail/);

	const image = f.renderResult("read", result([{ type: "image", data: "not-a-real-image", mimeType: "image/png" }]),
		f.context({ path: "photo.png" }, { showImages: false, expanded: true }), { expanded: true, isPartial: false });
	const imageText = f.plain(image);
	assert.match(imageText, /Image loaded \[image\/png\]/);
	assert.match(imageText, /photo\.png|image fallback|preview unavailable/i);
});

test("native search listings keep the configured preview window, tree branches and selectable paths", async t => {
	const f = await fixture(t, undefined, { showTruncationHints: true }); // A three-line window in this session.
	const show = (name: string, value: string) => f.renderResult(name, result([{ type: "text", text: value }]), f.context({}, { expanded: true }), { expanded: true, isPartial: false });
	const paths = "src/\npackage.json\n中文 file.ts\nunshown.ts";
	const ls = show("ls", paths), tree = f.plain(ls);
	assert.match(tree, /4 entries/); assert.match(tree, /├──[^\n]*src\//); assert.match(tree, /└──[^\n]*… 1 more entries/);
	assert.doesNotMatch(tree, /unshown\.ts/);
	const copied = copyTextForLines(ls.render(120));
	assert.match(copied, /中文 file\.ts/); assert.doesNotMatch(copied, /[├└]──|[\uE000-\uF8FF]/u, "tree chrome and file icons are not paths");
	assert.match(f.plain(show("ls", "one.ts\ntwo.ts")), /└──[^\n]*two\.ts/);
	const find = f.plain(show("find", paths)); assert.match(find, /4 files/); assert.match(find, /… 1 more files/); assert.doesNotMatch(find, /unshown\.ts/);
	for (const name of ["read", "grep"]) {
		const rendered = f.plain(show(name, "first\nsecond\nthird\nFOURTH_NOT_REQUESTED"));
		assert.match(rendered, /third/); assert.match(rendered, /1 more lines?/); assert.doesNotMatch(rendered, /FOURTH_NOT_REQUESTED/);
	}
});

test("a native empty search or absent read payload is never reported as one successful item", async t => {
	const f = await fixture(t);
	for (const [name, sentinel] of [["grep", "No matches found"], ["find", "No files found matching pattern"], ["ls", "(empty directory)"]]) {
		const native = result([{ type: "text", text: sentinel }]);
		const text = f.plain(f.renderResult(name, native, f.context({}, { expanded: false })));
		assert.ok(text.includes(sentinel), `keep Pi's native ${name} message`); assert.doesNotMatch(text, /1 (matches|files|entries)/);
	}
	const showRead = (value: RenderedResult) => f.plain(f.renderResult("read", value, f.context({}, { expanded: false })));
	assert.match(showRead(result([])), /No text content/);
	assert.match(showRead(result([{ type: "text", text: "" }])), /1 lines? loaded/, "an actual empty text block is still a readable file");
});

test("historical edit, write and bash file-edit previews render only persisted diffs, even with no worktree", async (t) => {
	const f = await fixture(t);
	const base = f.harness.directory;
	const cwd = join(base, "worktree-after-follow-up");
	mkdirSync(cwd);
	writeFileSync(join(cwd, "missing.opaque"), "disk-current-secret\\n");
	writeFileSync(join(cwd, "missing-write.opaque"), "disk-write-current\\n");
	writeFileSync(join(cwd, "missing-bash.opaque"), "disk-bash-current\\n");
	// The files now contain unrelated text: replay must use the recorded result, not reopen them.
	const editContext = f.context({ path: "missing.opaque", oldText: "caller-old", newText: "recorded-new" }, { cwd, expanded: true });
	const edit = f.renderResult("edit", result([{ type: "text", text: "Edit completed" }], {
		_type: "editInfo", editLine: 1, preview: [{ oldLine: 1, newLine: 1, oldText: "recorded-old" }],
	}), editContext, { expanded: true, isPartial: false });
	const editText = await completeDiff(edit);
	assert.match(editText, /recorded-old/);
	assert.match(editText, /recorded-new/);
	assert.doesNotMatch(editText, /caller-old|disk-current-secret/);

	const write = f.renderResult("write", result([{ type: "text", text: "Write completed" }], {
		_type: "diff", summary: "Saved write snapshot", filePath: "missing-write.opaque", diff: diff("write-recorded-old", "write-recorded-new"),
	}), f.context({ path: "missing-write.opaque", content: "write-recorded-new" }, { cwd, expanded: true }), { expanded: true, isPartial: false });
	const writeText = await completeDiff(write);
	assert.match(writeText, /write-recorded-old/);
	assert.match(writeText, /write-recorded-new/);
	assert.doesNotMatch(writeText, /disk-write-current/);

	const bash = f.renderResult("bash", result([{ type: "text", text: "Command completed" }], {
		fileEdits: [{ kind: "edit", via: "sed", path: "missing-bash.opaque", diff: diff("bash-recorded-old", "bash-recorded-new") }],
	}), f.context({ command: "sed -i 's/a/b/' missing-bash.opaque" }, { cwd, expanded: true }), { expanded: true, isPartial: false });
	const bashText = await completeDiff(bash);
	assert.match(bashText, /bash-recorded-old/);
	assert.match(bashText, /bash-recorded-new/);
	assert.doesNotMatch(bashText, /disk-bash-current/);
	assert.equal(f.harness.directory, base);
});

test("apply_patch result rendering replays its patch payload instead of requiring the target file", async (t) => {
	const f = await fixture(t);
	const args = { patchText: "*** Begin Patch\n*** Update File: gone.opaque\n@@\n-patch-old\n+patch-new\n*** End Patch" };
	const cwd = join(f.harness.directory, "patch-worktree");
	mkdirSync(cwd);
	writeFileSync(join(cwd, "gone.opaque"), "disk-patch-current\\n");
	const rendered = f.renderResult("apply_patch", result([{ type: "text", text: "Patch applied" }]), f.context(args, { cwd, expanded: true }), { expanded: true, isPartial: false });
	const text = await completeDiff(rendered);
	assert.match(text, /patch-old/);
	assert.match(text, /patch-new/);
	assert.match(text, /gone\.opaque/);
	assert.doesNotMatch(text, /disk-patch-current/);
});

test("row diff cache generations are isolated by row state and replaced when session signal changes", async (t) => {
	const f = await fixture(t);
	const args = { path: "history.opaque", oldText: "before", newText: "recorded-new" };
	const firstContext = f.context(args, { expanded: true });
	const first = f.renderResult("edit", result([{ type: "text", text: "done" }], { preview: [{ oldLine: 1, newLine: 1, oldText: "recorded-old" }] }), firstContext, { expanded: true, isPartial: false });
	const otherRow = f.renderResult("edit", result([{ type: "text", text: "done" }], { preview: [{ oldLine: 1, newLine: 1, oldText: "other-old" }] }),
		f.context(args, { expanded: true }), { expanded: true, isPartial: false });
	assert.notEqual(first, otherRow, "equal arguments do not share diff components across renderer row-state objects");
	const nextSignal = f.replaceSession();
	const afterSession = f.renderResult("edit", result([{ type: "text", text: "done" }], { preview: [{ oldLine: 1, newLine: 1, oldText: "recorded-old" }] }),
		{ ...firstContext, lastComponent: first }, { expanded: true, isPartial: false });
	assert.notEqual(afterSession, first, "a new session signal cannot reuse a prior session's asynchronous diff component");
	assert.equal(nextSignal.aborted, false);
});

test("a superseded diff cannot wake or redraw its tool row, even if a resize renders the retired component again", { timeout: 30_000 }, async (t) => {
	let start!: () => void, release!: () => void;
	const started = new Promise<void>(resolve => { start = resolve; });
	const delayed = new Promise<void>(resolve => { release = resolve; });
	const f = await fixture(t, async source => { start(); await delayed; return source; });
	const args = { path: "example.ts" };
	let staleRedraws = 0;
	const ctx = f.context(args, { invalidate() { staleRedraws++; } });
	const pending = f.renderResult("write", result([], { _type: "diff", diff: diff("const a = 1;", "const a = 2;") }), ctx);
	pending.render(90);
	try {
		await started;
		const current = f.renderResult("write", result([{ type: "text", text: "Save failed" }], undefined, true), { ...ctx, isError: true, lastComponent: pending });
		assert.match(f.plain(current), /Save failed/);
		pending.render(40); // a container still has the previous layout when the terminal is resized
	} finally { release(); }
	await new Promise<void>(done => setImmediate(done));
	assert.equal(staleRedraws, 0, "only a live generation may invalidate the host");
	assert.deepEqual(pending.render(70), [], "a retired component must not start a new highlight");
});
test("the SDK ToolExecutionComponent invokes the resolved call/result pair for partial and final rows", async (t) => {
	const f = await fixture(t);
	const { ToolExecutionComponent } = f.sdk;
	const screen = { children: [], requestRender() {} } as unknown as TUI;
	const renderer = f.select("read");
	const row = new ToolExecutionComponent("read", "host-row", { path: "notes.opaque" }, {}, renderer, screen, f.harness.directory);
	row.setArgsComplete();
	row.markExecutionStarted();
	row.updateResult({ content: [{ type: "text", text: "first partial line\nsecond partial line" }], isError: false }, true);
	const partial = stripAnsi(row.render(100).join("\n"));
	assert.match(partial, /first partial line/);
	assert.match(partial, /second partial line/);
	row.setExpanded(true);
	row.updateResult({ content: [{ type: "text", text: "Settled result" }], isError: false }, false);
	const final = stripAnsi(row.render(100).join("\n"));
	assert.match(final, /Settled result/);
	assert.doesNotMatch(final, /second partial line/);
});

test("the selected SDK's public resolver declaration is exactly the integration boundary", async (t) => {
	const f = await fixture(t);
	const renderer = f.resolver("late_renderer", () => undefined);
	assert.ok(renderer);
	const asOfficialResolver: ToolRendererResolver = f.resolver;
	assert.equal(asOfficialResolver("late_renderer", () => undefined)?.renderShell, "self");
	const callType: RenderCall | undefined = renderer.renderCall;
	const resultType: RenderResult | undefined = renderer.renderResult;
	assert.equal(typeof callType, "function");
	assert.equal(typeof resultType, "function");
});

test("reading SKILL.md delegates to Pi's native read renderer while ordinary reads keep custom presentation", async (t) => {
	const f = await fixture(t);
	const { ToolExecutionComponent, createReadToolDefinition } = f.sdk;
	const screen = { children: [], requestRender() {} } as unknown as TUI;
	const nativeRead = createReadToolDefinition(f.harness.directory);
	const resolved = f.select("read", () => nativeRead);
	const skillArgs = { path: join(f.harness.directory, "skills", "ponytail-audit", "SKILL.md") };
	const skillResult = { content: [{ type: "text", text: "# Ponytail Audit\nCheck everything." }], isError: false };

	const nativeRow = new ToolExecutionComponent("read", "skill-native", skillArgs, { outputPad: 1 }, nativeRead, screen, f.harness.directory);
	const resolvedRow = new ToolExecutionComponent("read", "skill-resolved", skillArgs, { outputPad: 1 }, resolved, screen, f.harness.directory);
	for (const row of [nativeRow, resolvedRow]) {
		row.setArgsComplete();
		row.markExecutionStarted();
		row.updateResult(skillResult, false);
	}
	assert.deepEqual(resolvedRow.render(100), nativeRow.render(100), "collapsed SKILL.md matches Pi's native read box exactly");
	const collapsedPlain = stripAnsi(resolvedRow.render(100).join("\n"));
	assert.match(collapsedPlain, /\[skill\] ponytail-audit/);
	assert.doesNotMatch(collapsedPlain, /●|lines loaded/);

	nativeRow.setExpanded(true);
	resolvedRow.setExpanded(true);
	assert.deepEqual(resolvedRow.render(100), nativeRow.render(100), "expanded SKILL.md matches Pi's native read box exactly");

	const errorResult = { content: [{ type: "text", text: "ENOENT: no such file" }], isError: true };
	nativeRow.setExpanded(false);
	resolvedRow.setExpanded(false);
	nativeRow.updateResult(errorResult, false);
	resolvedRow.updateResult(errorResult, false);
	assert.deepEqual(resolvedRow.render(100), nativeRow.render(100), "errored SKILL.md matches Pi's native read box exactly");

	const normalRow = new ToolExecutionComponent("read", "normal-read", { path: "notes.ts" }, { outputPad: 1 }, resolved, screen, f.harness.directory);
	normalRow.setArgsComplete();
	normalRow.markExecutionStarted();
	normalRow.updateResult({ content: [{ type: "text", text: "const x = 1;\nconst y = 2;" }], isError: false }, false);
	const normalPlain = stripAnsi(normalRow.render(100).join("\n"));
	assert.match(normalPlain, /● Read notes\.ts/);
	assert.match(normalPlain, /2 lines loaded/);
});

test("edit results omit the branch summary row and align the diff block with Edit's first letter", async (t) => {
	const f = await fixture(t);
	for (const outputPad of [0, 1]) {
		const args = { path: "src/app.ts", oldText: "const a = 1;", newText: "const a = 2;" };
		const ctx = f.context(args, { outputPad, expanded: true });
		const header = stripAnsi(f.select("edit").renderCall!(args, f.theme, ctx).render(100)[0] ?? "");
		const editColumn = header.indexOf("Edit");
		assert.equal(editColumn, outputPad + 2);
		const diffComponent = f.renderResult("edit", result([{ type: "text", text: "Updated" }], {
			_type: "editInfo", added: 1, removed: 1, editLine: 14,
			preview: [{ oldLine: 14, newLine: 14, oldText: "const a = 1;" }],
		}), ctx, { expanded: true, isPartial: false });
		const lines = (await completeDiff(diffComponent, 100)).split("\n").filter(Boolean);
		assert.ok(lines.length >= 2);
		assert.ok(lines.every((line) => !line.includes("└") && !line.includes("+1 -1") && !line.trim().startsWith("line 14")));
		const diffIndent = lines[0].match(/^ */)?.[0].length ?? 0;
		assert.equal(diffIndent, editColumn, `diff block should start at column ${editColumn} (aligned with Edit)`);
	}
});
