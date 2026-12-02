/** M2 tool text and preview contracts, including deterministic session timer ownership. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { Text, type Component } from "@earendil-works/pi-tui";
import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import {
	agentBreatheDot, BlinkController, blinkDot, buildPersistentBashPreview, buildPreviewText,
	collectNonEmptyLines, formatElapsedSeconds, getTextContent, inlineDetailHint, lineCountLabel,
	liveLineCountTrailing, makeResponsiveDiffText, makeText, paintStatusDot, runningPreviewBlock,
	shouldRevealCallArgs, stableCallSummary, themeStatusDot, toolHeader, toolOutputDetailHint,
	toolStatusDot, ToolText, TOOL_TEXT_MARKER, type BlinkScheduler, type ToolTextContext, type ToolTheme,
} from "../../src/transcript/render/tool-text.ts";
import { CLIP_MARK, copyTextForLines, stripAnsi, TRAILING_MARK, visibleWidth, WRAP_MARK } from "../../src/transcript/render/text.ts";

const theme: ToolTheme = { fg: (_key, text) => text, bold: (text) => text };
const palette = { branchAnsi: "\x1b[90m", dimAnsi: "\x1b[90m", errorAnsi: "\x1b[31m" };
function visible(lines: readonly string[]): string[] { return lines.map((line) => stripAnsi(line).trimEnd()); }
class FakeScheduler implements BlinkScheduler {
	now = 0;
	next = 0;
	created = 0;
	cleared = 0;
	readonly timers = new Map<number, { callback: () => void; delay: number }>();
	setTimeout(callback: () => void, delay: number): unknown {
		const handle = this.next++;
		this.created++;
		this.timers.set(handle, { callback, delay });
		return handle;
	}
	clearTimeout(handle: unknown): void {
		assert.equal(typeof handle, "number");
		this.cleared++;
		this.timers.delete(handle as number);
	}
	tick(elapsed = 500): void {
		this.now += elapsed;
		const pending = [...this.timers];
		this.timers.clear();
		for (const [, timer] of pending) timer.callback();
	}
}

test("importing tool-text has no timer, I/O or prototype-installation side effects", () => {
	const url = new URL("../../src/transcript/render/tool-text.ts", import.meta.url).href;
	const script = `globalThis.setTimeout = () => { throw new Error('import armed a timer'); }; globalThis.setInterval = () => { throw new Error('import armed an interval'); }; await import(${JSON.stringify(url)}); console.log('pure import');`;
	const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /pure import/);
});

test("the renderer context and Theme interfaces accept the actual strict Pi 1.6.1 declarations", () => {
	type PiRenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
	const contextCompatible: PiRenderContext extends ToolTextContext ? true : never = true;
	const themeCompatible: Theme extends ToolTheme ? true : never = true;
	assert.equal(contextCompatible, true);
	assert.equal(themeCompatible, true);
});

test("ToolText is a strictly compatible Pi Text/Component and caches readonly output", () => {
	const text = new ToolText("hello");
	const component: Component = text;
	assert.ok(text instanceof Text);
	assert.equal(text[TOOL_TEXT_MARKER], true);
	const first = component.render(8);
	assert.deepEqual(first, ["hello   "]);
	assert.equal(component.render(8), first);
	text.setText("changed");
	assert.deepEqual(visible(component.render(8)), ["changed"]);
	assert.notEqual(component.render(8), first);
});

test("ToolText wraps branch bodies with a stable continuation gutter and removes WRAP_MARK", () => {
	const text = new ToolText(`  ├ ${WRAP_MARK}alpha beta gamma`, { palette });
	const lines = visible(text.render(12));
	assert.deepEqual(lines, ["  ├ alpha", "  │ beta", "  │ gamma"]);
	assert.ok(lines.every((line) => !line.includes(WRAP_MARK)));
	const last = new ToolText(`  └ ${WRAP_MARK}alpha beta gamma`, { palette });
	assert.deepEqual(visible(last.render(12)), ["  └ alpha", "    beta", "    gamma"]);
	const nested = new ToolText(`   ├ ● ${WRAP_MARK}alpha beta gamma`, { palette });
	assert.deepEqual(visible(nested.render(15)), ["   ├ ● alpha", "   │   beta", "   │   gamma"]);
});

test("CLIP_MARK yields a single width-bounded preview line rather than wrapping", () => {
	const text = new ToolText(`  └ ${CLIP_MARK}alpha beta gamma`, { palette });
	const lines = visible(text.render(12));
	assert.equal(lines.length, 1);
	assert.match(lines[0], /^  └ .*…$/);
	assert.equal(lines[0].includes(CLIP_MARK), false);
	assert.ok(visibleWidth(lines[0]) <= 12);
});

test("TRAILING_MARK in a clipped header aligns its right metadata at the real width", () => {
	const text = new ToolText(`${CLIP_MARK}Read a-very-long-file-name.ts${TRAILING_MARK}12 lines`);
	const [line] = text.render(24);
	assert.equal(visibleWidth(line), 24);
	assert.ok(stripAnsi(line).endsWith("12 lines"));
	assert.match(stripAnsi(line), /…\s+12 lines$/);
	assert.equal(line.includes(TRAILING_MARK), false);
});

test("wide characters, ANSI, tabs and widths 0–32 never overflow", () => {
	const text = new ToolText(`  ├ ${WRAP_MARK}\x1b[31m你好😀\twide words\x1b[0m`, { palette });
	for (let width = 0; width <= 32; width++) {
		for (const line of text.render(width)) assert.ok(visibleWidth(line) <= width, `width ${width}: ${JSON.stringify(line)}`);
	}
	assert.deepEqual(new ToolText(" \n\t").render(10), []);
	assert.deepEqual(new ToolText("x").render(NaN), [""]);
	assert.deepEqual(new ToolText("x").render(-1), [""]);
});

test("width observations use actual child widths, coalesce a frame, and avoid repeated invalidation", async () => {
	const widths: number[] = [];
	const text = new ToolText("content");
	text.setWidthObserver((width) => widths.push(width));
	text.render(13);
	text.render(7);
	assert.equal(text.getObservedWidth(), 7);
	assert.deepEqual(widths, []);
	await Promise.resolve();
	assert.deepEqual(widths, [7]);
	text.render(7);
	await Promise.resolve();
	assert.deepEqual(widths, [7]);
	text.render(2);
	text.dispose();
	await Promise.resolve();
	assert.deepEqual(widths, [7]);
	assert.deepEqual(text.render(4), []);
});

test("makeText reuses the branded row across module reloads and drops obsolete width callbacks", async () => {
	const text = new ToolText("first");
	let called = 0;
	text.setWidthObserver(() => called++);
	text.render(10);
	assert.equal(makeText(text, "second"), text);
	await Promise.resolve();
	assert.equal(called, 0);
	const reloadUrl = new URL("../../src/transcript/render/tool-text.ts?tool-text-reload=1", import.meta.url).href;
	const reloaded: typeof import("../../src/transcript/render/tool-text.ts") = await import(reloadUrl);
	assert.equal(reloaded.makeText(text, "third"), text);
	assert.equal(text.getText(), "third");
	assert.notEqual(makeText(new Text("old"), "new"), text);
});

test("responsive diff observation updates only the row's state after layout", async () => {
	let invalidated = 0;
	const ctx: ToolTextContext = { state: {}, invalidate: () => invalidated++ };
	const text = makeResponsiveDiffText(ctx, undefined, "diff");
	text.render(21);
	assert.equal(ctx.state?._diffComponentWidth, undefined);
	await Promise.resolve();
	assert.equal(ctx.state?._diffComponentWidth, 21);
	assert.equal(invalidated, 1);
	text.render(21);
	await Promise.resolve();
	assert.equal(invalidated, 1);
});

test("responsive diff rebinding before a microtask preserves the latest actual width", async () => {
	const first: ToolTextContext = { state: {} };
	const second: ToolTextContext = { state: {} };
	const text = makeResponsiveDiffText(first, undefined, "first diff");
	text.render(17);
	makeResponsiveDiffText(second, text, "second diff");
	text.render(17);
	await Promise.resolve();
	assert.equal(first.state?._diffComponentWidth, undefined, "old row callback was released");
	assert.equal(second.state?._diffComponentWidth, 17);
});

test("palette revisions invalidate ToolText without a mutable module epoch", () => {
	const text = new ToolText(`  ├ ${WRAP_MARK}one two three`, { palette });
	const first = text.render(9);
	text.setPalette({ ...palette, branchAnsi: "\x1b[35m" }, 1);
	const second = text.render(9);
	assert.notEqual(first, second);
	assert.ok(second.slice(1).some((line) => line.includes("\x1b[35m")));
	assert.equal(copyTextForLines(second).includes(WRAP_MARK), false);
});

test("BlinkController creates zero timers while idle and cancels the last timer immediately", () => {
	const scheduler = new FakeScheduler();
	const blink = new BlinkController({ scheduler, now: () => scheduler.now });
	assert.equal(scheduler.created, 0);
	assert.equal(blink.hasTimer, false);
	const ctx = { state: {} };
	blink.setup(ctx);
	assert.equal(blink.size, 1);
	assert.equal(scheduler.timers.size, 1);
	assert.equal(scheduler.timers.get(0)?.delay, 500);
	blink.clear(ctx);
	assert.equal(blink.size, 0);
	assert.equal(blink.hasTimer, false);
	assert.equal(scheduler.timers.size, 0);
	assert.equal(scheduler.cleared, 1, "a falsy numeric timer handle is cancelled too");
	blink.dispose();
});

test("call and result contexts share one blink key; refreshing updates the invalidator", () => {
	const scheduler = new FakeScheduler();
	let firstCalls = 0;
	let nextCalls = 0;
	const state = {};
	const blink = new BlinkController({ scheduler, now: () => scheduler.now });
	blink.setup({ state, invalidate: () => firstCalls++ });
	const before = firstCalls;
	blink.setup({ state, invalidate: () => nextCalls++ });
	assert.equal(blink.size, 1);
	assert.equal(scheduler.created, 1);
	assert.equal(blink.isBlinkOn({ state }), true);
	scheduler.tick();
	assert.equal(firstCalls, before);
	assert.equal(nextCalls, 1);
	assert.equal(blink.isBlinkOn({ state }), false);
	assert.equal(scheduler.timers.size, 1);
	assert.equal((state as Record<string, unknown>)._blinkActive, undefined, "animation registry does not leak state into contexts");
	blink.dispose();
});

test("only the newest capped blinkers animate and clearing one restores the earlier active row", () => {
	const scheduler = new FakeScheduler();
	const blink = new BlinkController({ scheduler, maxBlinkingTools: 1 });
	let first = 0;
	let second = 0;
	const a = { state: {}, invalidate: () => first++ };
	const b = { state: {}, invalidate: () => second++ };
	blink.setup(a);
	blink.setup(b);
	assert.equal(blink.isActive(a), false);
	assert.equal(blink.isActive(b), true);
	const before = [first, second];
	scheduler.tick();
	assert.equal(first, before[0]);
	assert.equal(second, before[1] + 1);
	blink.clear(b);
	assert.equal(blink.isActive(a), true);
	assert.equal(scheduler.timers.size, 1);
	blink.dispose();
});

test("quiet live work keeps blinking; the post-work watchdog clears stale entries and its timer", () => {
	const scheduler = new FakeScheduler();
	let working = true;
	const blink = new BlinkController({ scheduler, now: () => scheduler.now, isWorking: () => working });
	blink.setup({ state: {} });
	scheduler.tick(20_000);
	assert.equal(blink.size, 1);
	working = false;
	scheduler.tick(15_001);
	assert.equal(blink.size, 0);
	assert.equal(scheduler.timers.size, 0);
	assert.equal(blink.hasTimer, false);
	blink.dispose();
});

test("dispose clears every blink entry, timer and callback and cannot be rearmed", () => {
	const scheduler = new FakeScheduler();
	const blink = new BlinkController({ scheduler });
	let invalidated = 0;
	blink.setup({ state: {}, invalidate: () => invalidated++ });
	blink.setup({ state: {}, invalidate: () => invalidated++ });
	const callback = [...scheduler.timers.values()][0].callback;
	const before = invalidated;
	blink.dispose();
	assert.equal(blink.size, 0);
	assert.equal(blink.hasTimer, false);
	assert.equal(scheduler.timers.size, 0);
	callback();
	blink.setup({ state: {}, invalidate: () => invalidated++ });
	blink.markActivity();
	assert.equal(invalidated, before);
	assert.equal(blink.size, 0);
	assert.equal(blink.isBlinkOn(), false);
	blink.dispose();
});

test("two sessions have independent blink phases and disposal", () => {
	const scheduler = new FakeScheduler();
	const first = new BlinkController({ scheduler });
	const second = new BlinkController({ scheduler });
	first.setup({ state: {} });
	second.setup({ state: {} });
	assert.equal(scheduler.timers.size, 2);
	first.dispose();
	assert.equal(scheduler.timers.size, 1);
	assert.equal(second.size, 1);
	second.dispose();
	assert.equal(scheduler.timers.size, 0);
});

test("status helpers keep single-cell filled dots, breathing frames and no render-time timers", () => {
	const scheduler = new FakeScheduler();
	const blink = new BlinkController({ scheduler });
	const ctx: ToolTextContext = { state: { _toolStatus: "pending" } };
	assert.equal(blinkDot(ctx, theme, blink), " ");
	assert.equal(scheduler.created, 0);
	blink.setup(ctx);
	const pendingDot = toolStatusDot(ctx, theme, blink);
	assert.equal(stripAnsi(pendingDot), "● ");
	assert.ok(pendingDot.includes("\x1b[38;2;255;255;255m"));
	scheduler.tick();
	assert.equal(toolStatusDot(ctx, theme, blink), "  ");
	ctx.state!._toolStatus = "idle";
	assert.equal(stripAnsi(toolStatusDot(ctx, theme, blink)), "◌ ");
	ctx.state!._toolStatus = "success";
	assert.equal(stripAnsi(toolStatusDot(ctx, theme, blink)), "● ");
	assert.equal(stripAnsi(themeStatusDot(theme, "error")), "●");
	assert.equal(stripAnsi(paintStatusDot("\x1b[31m")), "●");
	const frames = Array.from({ length: 6 }, (_, index) => stripAnsi(agentBreatheDot(theme, index)));
	assert.deepEqual(frames, ["●", "•", "·", " ", "·", "•"]);
	assert.ok(frames.every((frame) => visibleWidth(frame) === 1));
	blink.dispose();
});

test("header, streaming line count and elapsed labels remain stable", () => {
	assert.equal(toolHeader("Read", "a.ts", theme, "● ", " (3 lines)"), `● Read ${WRAP_MARK}a.ts (3 lines)`);
	assert.equal(liveLineCountTrailing({ state: { _liveLineCount: 1 }, isPartial: true }, theme), " (1 line)");
	assert.equal(liveLineCountTrailing({ state: { _liveLineCount: 3 }, isPartial: false }, theme), "");
	assert.equal(liveLineCountTrailing({ state: { _liveLineCount: NaN }, isPartial: true }, theme), "");
	assert.deepEqual([lineCountLabel(0), lineCountLabel(1), lineCountLabel(2)], ["0 lines", "1 line", "2 lines"]);
	assert.deepEqual([-20, 499, 500, 59_500, 62_000, Infinity].map(formatElapsedSeconds), ["0s", "0s", "1s", "1m 0s", "1m 2s", "0s"]);
});

test("stableCallSummary waits for arguments and freezes the completed row's summary", () => {
	const ctx: ToolTextContext = { state: {}, args: { command: "" } };
	let builds = 0;
	const build = () => `summary-${++builds}`;
	assert.equal(shouldRevealCallArgs(ctx), false);
	assert.equal(stableCallSummary(ctx, "label", build), "");
	ctx.args = { command: "partial" };
	assert.equal(stableCallSummary(ctx, "label", build), "summary-1");
	ctx.args = { command: "complete" };
	ctx.argsComplete = true;
	assert.equal(stableCallSummary(ctx, "label", build), "summary-2");
	ctx.args = {};
	assert.equal(stableCallSummary(ctx, "label", build), "summary-2");
	assert.equal(builds, 2);
	assert.equal(shouldRevealCallArgs({ args: { count: 0 } }), true);
	assert.equal(shouldRevealCallArgs({ args: {}, executionStarted: true }), true);
});

test("detail hints have no nested parentheses and honor injected keys/detail expansion", () => {
	assert.equal(toolOutputDetailHint(undefined, false, true), " (ctrl+o to expand)");
	assert.equal(toolOutputDetailHint(theme, true, true), " (ctrl+o to collapse · ctrl+shift+o more detail)");
	assert.equal(inlineDetailHint(true, true, { extraToolOutputExpanded: true }), " · ctrl+o to collapse · ctrl+shift+o less detail");
	assert.equal(inlineDetailHint(false, false, { expandKey: "alt+o" }), " · alt+o to expand");
});

test("preview truncation styles only shown rows and accepts readonly inputs", () => {
	const lines = Object.freeze(Array.from({ length: 40 }, (_, index) => `line ${index}`));
	let styled = 0;
	const preview = buildPreviewText(lines, false, theme, 3, lines.length, (line) => { styled++; return `[${line}]`; });
	assert.equal(styled, 3);
	assert.match(preview, /^\[line 0\]\n\[line 1\]\n\[line 2\]\n\.\.\. \(37 more lines · ctrl\+o to expand\)$/);
	assert.equal(lines.length, 40);
	assert.equal(buildPreviewText([], false, theme), "(no output)");
});

test("expanded previews are capped independently from the collapsed limit and disclose extra detail", () => {
	const lines = ["a", "b", "c", "d", "e"];
	const preview = buildPreviewText(lines, true, theme, 1, 5, undefined, { expandedPreviewMaxLines: 2 });
	assert.match(preview, /^a\nb\n/);
	assert.match(preview, /3 more lines/);
	assert.match(preview, /display capped at 2 lines · ctrl\+shift\+o more detail/);
	const extra = buildPreviewText(lines, true, theme, 1, 5, undefined, { expandedPreviewMaxLines: 2, extraExpandedPreviewMaxLines: 4, extraToolOutputExpanded: true });
	assert.match(extra, /^a\nb\nc\nd\n/);
	assert.match(extra, /less detail/);
	assert.equal(buildPreviewText(lines, false, theme, 2, 5, undefined, { showTruncationHints: false }), "a\nb");
});

test("text collection handles empty/image blocks, CRLF, bounded tails and zero retained lines", () => {
	const result = { content: Object.freeze([{ type: "image", data: "x" }, { type: "text", text: "a" }, { type: "text", text: "b" }]) };
	assert.equal(getTextContent(result), "a\nb");
	assert.equal(getTextContent(undefined), "");
	assert.deepEqual(collectNonEmptyLines("a\n \nb\n\nc\nd\n", 2), { lines: ["c", "d"], total: 4 });
	assert.deepEqual(collectNonEmptyLines("a\nb\nc", 0), { lines: [], total: 3 });
	assert.deepEqual(collectNonEmptyLines("a\n \nb"), { lines: ["a", "b"], total: 2 });
});

test("live previews default off but keep line counts and never arm blink timers", () => {
	const ctx: ToolTextContext = { state: { _toolStatus: "pending" } };
	const result = { content: [{ type: "text", text: "a\r\nb\r\n\r\nc\r\n" }] };
	assert.equal(runningPreviewBlock(result, "Running", false, theme, ctx), "");
	assert.equal(ctx.state?._liveLineCount, 3);
	const preview = runningPreviewBlock(result, "Running", false, theme, ctx, { liveToolPreview: true, liveToolPreviewLines: 2, tail: true, palette });
	const plain = stripAnsi(preview).replaceAll(WRAP_MARK, "");
	assert.match(plain, /1 earlier lines/);
	assert.match(plain, /b\n/);
	assert.match(plain, /c$/);
	assert.doesNotMatch(plain, /more lines/);
});

test("persistent bash previews retain the tail and respect explicit preview settings", () => {
	const lines = Object.freeze(["a", "b", "c", "d"]);
	assert.equal(buildPersistentBashPreview(lines, theme), "");
	assert.equal(buildPersistentBashPreview(lines, theme, { liveToolPreview: true, liveToolPreviewLines: 2 }), "... (2 earlier lines)\nc\nd");
	assert.equal(buildPersistentBashPreview(lines, theme, { liveToolPreview: true, liveToolPreviewLines: 0 }), "");
	assert.equal(buildPersistentBashPreview(lines, theme, { liveToolPreview: true, liveToolPreviewLines: 2, showTruncationHints: false }), "c\nd");
});
