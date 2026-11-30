/** Real Pi message rows exercise the public instance binding in an isolated package copy. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { Component } from "@earendil-works/pi-tui";
import { createTestHarness } from "../support/harness.mts";

async function fixture(t: TestContext) {
	const harness = createTestHarness(); t.after(() => harness.dispose());
	const local = (path: string) => pathToFileURL(join(harness.directory, "src", "terminal-ui", path)).href;
	const piFile = (path: string) => new URL(path, harness.moduleUrl("@earendil-works/pi-coding-agent")).href;
	const [user, assistant, custom, themeModule, tui, adapter, preferencesModule, paletteModule, thinkingModule, text, child] = await Promise.all([
		import(piFile("modes/interactive/components/user-message.js")),
		import(piFile("modes/interactive/components/assistant-message.js")),
		import(piFile("modes/interactive/components/custom-message.js")),
		import(piFile("modes/interactive/theme/theme.js")),
		import(harness.moduleUrl("@earendil-works/pi-tui")),
		import(local("pi/message-row.ts")), import(local("preferences.ts")), import(local("theme/palette.ts")),
		import(local("thinking/state.ts")), import(local("render/text.ts")),
		import(pathToFileURL(join(harness.directory, "src", "shared", "child-session-context.ts")).href),
	]);
	themeModule.initTheme("dark", false);
	let preferences = preferencesModule.resolvePreferences({ terminalTheme: false, bashIntent: "off" });
	const store = paletteModule.createPaletteStore(preferences);
	const thinking = new thinkingModule.ThinkingController({ preferences: () => preferences, theme: () => ({ dimAnsi: store.snapshot(themeModule.theme).fgDim }) });
	t.after(() => { thinking.dispose(); store.dispose(); });
	const bindings: Array<{ refresh(): void; dispose(): void }> = [];
	t.after(() => { for (const binding of bindings.reverse()) binding.dispose(); });
	const options = { preferences: () => preferences, palette: () => store.snapshot(themeModule.theme, preferences), thinking };
	return {
		...user, ...assistant, ...custom, ...tui, thinking, theme: themeModule.getMarkdownTheme(), options,
		copy: text.copyTextForLines as (lines: readonly string[]) => string,
		plain: (row: Component, width = 80): string => row.render(width).map((line) => text.stripAnsi(line)).join("\n"),
		bind(row: Component, nextOptions = options) { const binding = adapter.bindMessageRow(row, nextOptions); if (binding) bindings.push(binding); return binding; },
		async rebindFromReload(row: Component) {
			const reloadedEntry = harness.copyExtension("message-row-reloaded.ts", "context-meter.ts");
			const reloaded = await import(new URL("../src/terminal-ui/pi/message-row.ts", reloadedEntry).href);
			const binding = reloaded.bindMessageRow(row, options); if (binding) bindings.push(binding); return binding;
		},
		mode(mode: "live" | "full" | "latest") { preferences = preferencesModule.resolvePreferences({ ...preferences, thinkingMode: mode }); },
		runInChildSessionContext: child.runInChildSessionContext as <Result>(run: () => Promise<Result>) => Promise<Result>,
	};
}
function message(content: readonly unknown[], stopReason = "stop") {
	return { role: "assistant", content, stopReason, api: "anthropic-messages", provider: "test", model: "test", timestamp: 1,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
}

test("user row shows a copy-safe prompt while preserving raw text, official transformers and exact release", async (t) => {
	const f = await fixture(t);
	const calls: Array<{ markdown: string; context: { messageType: string; messageId?: string } }> = [];
	const transform = (markdown: string, context: { messageType: string; messageId?: string }) => { calls.push({ markdown, context }); return markdown.replace("SOURCE", "TRANSFORMED"); };
	const row = new f.UserMessageComponent("SOURCE 用户", f.theme, 1, [transform], "user-1");
	const render = row.render;
	const descriptor = Object.getOwnPropertyDescriptor(row, "render");
	const binding = f.bind(row); assert.ok(binding);
	assert.match(f.plain(row), /❯.*TRANSFORMED 用户/);
	assert.equal(Reflect.get(row, "text"), "SOURCE 用户");
	assert.ok(calls.some((call) => call.markdown === "SOURCE 用户" && call.context.messageType === "user" && call.context.messageId === "user-1"));
	assert.doesNotMatch(f.copy(row.render(80)), /❯/);
	binding.dispose();
	assert.equal(row.render, render);
	assert.deepEqual(Object.getOwnPropertyDescriptor(row, "render"), descriptor);
	assert.doesNotMatch(f.plain(row), /❯/);
	assert.match(f.plain(row), /TRANSFORMED 用户/);
});

test("assistant row composes DottedParagraph with official Markdown transforms and keeps canonical messages", async (t) => {
	const f = await fixture(t);
	const contexts: Array<{ messageType: string; isStreaming: boolean; messageId?: string }> = [];
	const raw = message([{ type: "text", text: "SOURCE $\\alpha$" }]);
	const row = new f.AssistantMessageComponent(raw, false, f.theme, "Thinking...", 1, [(text: string, context: { messageType: string; isStreaming: boolean; messageId?: string }) => { contexts.push(context); return text.replace("SOURCE", "TRANSFORMED"); }], "assistant-1");
	const render = row.render;
	const update = row.updateContent;
	const originalChildren = [...Reflect.get(row, "contentContainer").children];
	const binding = f.bind(row); assert.ok(binding);
	assert.match(f.plain(row), /●.*TRANSFORMED .*α/);
	assert.equal(Reflect.get(row, "lastMessage"), raw);
	assert.equal(raw.content[0] && (raw.content[0] as { text: string }).text, "SOURCE $\\alpha$");
	assert.ok(contexts.some((context) => context.messageType === "assistant" && context.messageId === "assistant-1"));
	assert.doesNotMatch(f.copy(row.render(80)), /●/);
	const next = message([{ type: "text", text: "SOURCE streamed" }], "pending");
	row.updateContent(next, true);
	assert.match(f.plain(row), /●.*TRANSFORMED streamed/);
	assert.ok(contexts.some((context) => context.isStreaming));
	assert.equal(Reflect.get(row, "lastMessage"), next);
	binding.dispose();
	assert.equal(row.render, render); assert.equal(row.updateContent, update);
	assert.doesNotMatch(f.plain(row), /●/);
	assert.match(f.plain(row), /TRANSFORMED streamed/);
	assert.equal(Reflect.get(row, "lastMessage"), next);
	assert.ok(originalChildren.length > 0);
});


test("a real assistant row bound before message_start accepts its later first streaming update", async (t) => {
	const f = await fixture(t);
	const row = new f.AssistantMessageComponent(undefined, true, f.theme);
	const update = row.updateContent;
	const binding = f.bind(row); assert.ok(binding, "Pi inserts an empty assistant row before updateContent(message, true)");
	const raw = message([{ type: "text", text: "First streaming chunk" }], "pending");
	row.updateContent(raw, true);
	assert.match(f.plain(row), /●.*First streaming chunk/);
	assert.equal(Reflect.get(row, "lastMessage"), raw);
	binding.dispose();
	assert.equal(row.updateContent, update);
	assert.doesNotMatch(f.plain(row), /●/);
	assert.match(f.plain(row), /First streaming chunk/);
});

test("thinking uses the session controller while Ctrl+T, per-run clicks and raw messages stay native", async (t) => {
	const f = await fixture(t); f.mode("full");
	const raw = message([{ type: "thinking", thinking: "Private SOURCE reasoning" }, { type: "text", text: "Visible answer" }]);
	const contexts: Array<{ type: string; source: string }> = [];
	const row = new f.AssistantMessageComponent(raw, true, f.theme, "Thinking...", 1, [(source: string, ctx: { messageType: string }) => { contexts.push({ type: ctx.messageType, source }); return source.replace("SOURCE", "TRANSFORMED"); }]);
	const hide = Reflect.get(row, "hideThinkingBlock");
	const overrides = Reflect.get(row, "thinkingVisibilityOverrides");
	const binding = f.bind(row); assert.ok(binding);
	assert.match(f.plain(row), /Thought for/);
	assert.doesNotMatch(f.plain(row), /Private/);
	row.setHideThinkingBlock(false);
	assert.match(f.plain(row), /∴.*Thinking: Private TRANSFORMED reasoning/);
	assert.ok(contexts.some((value) => value.type === "assistant-thinking" && value.source === "Private SOURCE reasoning"));
	row.setHideThinkingBlock(true);
	const container = Reflect.get(row, "contentContainer");
	const region = container.children.find((child: object) => typeof Reflect.get(child, "handleMouse") === "function");
	assert.ok(region);
	assert.deepEqual(region.handleMouse({ type: "click", button: "left", x: 1, y: 0, width: 80, height: 1 }), { handled: true });
	assert.match(f.plain(row), /Private TRANSFORMED reasoning/);
	assert.equal(overrides.get(0), false);
	assert.equal(Reflect.get(row, "lastMessage"), raw);
	assert.equal((raw.content[0] as { thinking: string }).thinking, "Private SOURCE reasoning");
	binding.dispose();
	assert.equal(Reflect.get(row, "thinkingVisibilityOverrides"), overrides);
	assert.equal(Reflect.get(row, "hideThinkingBlock"), hide);
	assert.match(f.plain(row), /Private TRANSFORMED reasoning/);
	assert.doesNotMatch(f.plain(row), /∴|●/);
});

test("live mode expands thinking even while native Ctrl+T is collapsed, then summarizes after stop", async (t) => {
	const f = await fixture(t);
	const raw = message([{ type: "thinking", thinking: "Streaming reasoning" }], "pending");
	f.thinking.trackEvent({ type: "message_start", message: raw });
	f.thinking.trackEvent({ type: "message_update", message: raw, assistantMessageEvent: { type: "thinking_start" } });
	const row = new f.AssistantMessageComponent(raw, true, f.theme);
	const binding = f.bind(row); assert.ok(binding);
	assert.match(f.plain(row), /∴.*Streaming reasoning/);
	assert.equal(Reflect.get(row, "hideThinkingBlock"), true, "policy must not rewrite Ctrl+T's preference");
	f.thinking.trackEvent({ type: "agent_end" }); binding.refresh();
	assert.match(f.plain(row), /Thought for/);
	assert.doesNotMatch(f.plain(row), /Streaming reasoning/);
});

test("custom message renderers keep expand behavior and ordinary custom Markdown transforms", async (t) => {
	const f = await fixture(t);
	const raw = { role: "custom", customType: "other-extension", content: "SOURCE custom", display: true, timestamp: 1 };
	const transformed = new f.CustomMessageComponent(raw, undefined, f.theme, 1, [(source: string) => source.replace("SOURCE", "TRANSFORMED")]);
	const renderer = transformed.render;
	const binding = f.bind(transformed); assert.ok(binding);
	assert.match(f.plain(transformed), /TRANSFORMED custom/);
	assert.equal(Reflect.get(transformed, "message"), raw);
	binding.dispose(); assert.equal(transformed.render, renderer);
	const calls: boolean[] = [];
	const row = new f.CustomMessageComponent(raw, (_raw: unknown, options: { expanded: boolean }) => { calls.push(options.expanded); return new f.Text(options.expanded ? "Expanded detail" : "Collapsed preview", 0, 0); }, f.theme);
	const custom = Reflect.get(row, "customRenderer");
	const owned = f.bind(row); assert.ok(owned);
	assert.match(f.plain(row), /Collapsed preview/);
	row.setExpanded(true); assert.match(f.plain(row), /Expanded detail/);
	assert.equal(Reflect.get(row, "customRenderer"), custom);
	assert.deepEqual(calls, [false, true]);
});


test("rows are instance-scoped: old/new native instances and a later render wrapper survive release", async (t) => {
	const f = await fixture(t);
	const prototype = f.AssistantMessageComponent.prototype;
	const original = prototype.render;
	const first = new f.AssistantMessageComponent(message([{ type: "text", text: "First answer" }]), false, f.theme);
	const untouched = new f.AssistantMessageComponent(message([{ type: "text", text: "Untouched answer" }]), false, f.theme);
	const one = f.bind(first); assert.ok(one);
	assert.equal(prototype.render, original);
	assert.match(f.plain(first), /●.*First answer/);
	assert.doesNotMatch(f.plain(untouched), /●/);
	const newer = new f.AssistantMessageComponent(message([{ type: "text", text: "New answer" }]), false, f.theme);
	const two = f.bind(newer); assert.ok(two);
	const wrapped = first.render;
	const later = function (this: Component, width: number) { return wrapped.call(this, width).map((line: string) => line + " later"); };
	first.render = later;
	one.dispose();
	assert.equal(first.render, later);
	assert.match(f.plain(first), /First answer.*later/);
	assert.doesNotMatch(f.plain(first), /●/);
	assert.match(f.plain(newer), /●.*New answer/);
	two.dispose();
	assert.equal(prototype.render, original);
});

test("user, assistant and thinking output remains width-safe with long CJK at columns 1–160", async (t) => {
	const f = await fixture(t); f.mode("full");
	const rows = [new f.UserMessageComponent("中文路径/".repeat(40), f.theme, 1),
		new f.AssistantMessageComponent(message([{ type: "text", text: "中文输出/".repeat(40) }]), false, f.theme),
		new f.AssistantMessageComponent(message([{ type: "thinking", thinking: "中文思考/".repeat(40) }]), false, f.theme)];
	for (const row of rows) {
		assert.ok(f.bind(row));
		for (let width = 1; width <= 160; width++) assert.ok(row.render(width).every((line: string) => f.visibleWidth(line) <= width), `column ${width}`);
		assert.deepEqual(row.render(0), []);
	}
});

test("official transforms run on a whole source block once per width and survive throwing neighbors", async (t) => {
	const f = await fixture(t);
	const sources: string[] = [];
	const raw = message([{ type: "text", text: "First paragraph\n\nSecond paragraph" }]);
	const row = new f.AssistantMessageComponent(raw, false, f.theme, "Thinking...", 1, [() => { throw new Error("another extension failed"); }, (source: string) => { sources.push(source); return source.replace("Second", "Transformed"); }]);
	const binding = f.bind(row); assert.ok(binding);
	assert.match(f.plain(row), /Transformed paragraph/);
	assert.deepEqual(sources, ["First paragraph\n\nSecond paragraph"]);
	f.plain(row); assert.equal(sources.length, 1, "cached stable-width renders do not call transformers each frame");
	binding.refresh(); f.plain(row);
	assert.equal(sources.length, 2);
	assert.equal(Reflect.get(row, "lastMessage"), raw);
});

test("custom subagent notifications restyle display without replacing another extension's renderer", async (t) => {
	const f = await fixture(t);
	const raw = { role: "custom", customType: "subagent-notification", content: "original payload", display: true, timestamp: 1 };
	const renderer = () => new f.Text("✓ Agent done\n  ⎿ Done\n  transcript: run.jsonl", 0, 0);
	const row = new f.CustomMessageComponent(raw, renderer, f.theme);
	const binding = f.bind(row); assert.ok(binding);
	assert.match(f.plain(row), /● Agent done/);
	assert.equal(Reflect.get(row, "customRenderer"), renderer);
	assert.equal(Reflect.get(row, "message"), raw);
	assert.equal(raw.content, "original payload");
	binding.dispose();
	assert.match(f.plain(row), /✓ Agent done/);
});

test("unknown/frozen rows and in-process children retain native behavior", async (t) => {
	const f = await fixture(t);
	assert.equal(f.bind(new f.Text("ordinary tool output", 0, 0)), undefined);
	const row = new f.UserMessageComponent("User", f.theme);
	const render = row.render;
	await f.runInChildSessionContext(async () => { assert.equal(f.bind(row), undefined); });
	assert.equal(row.render, render);
	assert.doesNotMatch(f.plain(row), /❯/);
	const frozen = new f.AssistantMessageComponent(undefined, true, f.theme);
	Object.freeze(frozen);
	assert.equal(f.bind(frozen), undefined);
});


test("duplicate/reloaded bindings share one row wrapper and release only their own lease", async (t) => {
	const f = await fixture(t);
	const row = new f.AssistantMessageComponent(message([{ type: "text", text: "One answer" }]), false, f.theme);
	const original = row.render;
	const one = f.bind(row); assert.ok(one);
	const render = row.render;
	const two = await f.rebindFromReload(row); assert.ok(two);
	assert.equal(row.render, render, "independent module copies do not stack row wrappers");
	assert.equal((f.plain(row).match(/●/g) ?? []).length, 1);
	one.dispose();
	assert.equal(row.render, render); assert.match(f.plain(row), /●.*One answer/);
	two.dispose();
	assert.equal(row.render, original); assert.doesNotMatch(f.plain(row), /●/);
	assert.equal(Object.getOwnPropertyDescriptor(row, Symbol.for("pi.cockpit.messageRowBinding.v1")), undefined);
});

test("the newest lease supplies current palette and release restores the still-active owner", async (t) => {
	const f = await fixture(t); const row = new f.UserMessageComponent("User", f.theme);
	const one = f.bind(row); assert.ok(one);
	const baseline = row.render(80).join("\n");
	const two = f.bind(row, { ...f.options, palette: () => ({ ...f.options.palette(), fgSafeMuted: "\x1b[31m" }) }); assert.ok(two);
	assert.match(row.render(80).join("\n"), /\x1b\[31m❯/);
	two.dispose();
	assert.equal(row.render(80).join("\n"), baseline);
});

test("separate thinking runs retain independent per-block overrides across Ctrl+T and release", async (t) => {
	const f = await fixture(t); f.mode("full");
	const raw = message([{ type: "thinking", thinking: "First reasoning" }, { type: "text", text: "Separator" }, { type: "thinking", thinking: "Second reasoning" }]);
	const row = new f.AssistantMessageComponent(raw, true, f.theme);
	const binding = f.bind(row); assert.ok(binding);
	const regions = Reflect.get(row, "contentContainer").children.filter((child: object) => typeof Reflect.get(child, "handleMouse") === "function");
	assert.equal(regions.length, 2);
	regions[1].handleMouse({ type: "click", button: "left", x: 1, y: 0, width: 80, height: 1 });
	assert.doesNotMatch(f.plain(row), /First reasoning/); assert.match(f.plain(row), /Second reasoning/);
	assert.equal(Reflect.get(row, "thinkingVisibilityOverrides").has(0), false);
	assert.equal(Reflect.get(row, "thinkingVisibilityOverrides").get(1), false);
	binding.dispose();
	assert.doesNotMatch(f.plain(row), /First reasoning/); assert.match(f.plain(row), /Second reasoning/);
});
