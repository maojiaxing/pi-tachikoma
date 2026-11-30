/** CC-05/CC-11: pure diff layouts, ANSI cell alignment, and deterministic self-healing syntax caches. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolvePreferences } from "../../src/terminal-ui/preferences.ts";
import { stripAnsi, TRANSPARENT_RESET, visibleWidth } from "../../src/terminal-ui/render/text.ts";
import { createPaletteStore, type PaletteSnapshot } from "../../src/terminal-ui/theme/palette.ts";
import {
	codeToAnsiLazy, createHighlightCache, EXT_LANG, hlBlock, langForFile, mapWithConcurrency, MAX_HL_CHARS, normalizeShikiContrast,
	type CodeToAnsi, type CodeToAnsiState,
} from "../../src/terminal-ui/diff/highlight.ts";
import {
	adaptiveWrapRows, branchDiffWidth, collapsedDiffHint, diffRule, diffSummaryWithMeta, fit, injectBg, maxLineNumber,
	plainWordDiff, renderSplit, renderUnified, shouldUseSplit, summarizeDiff, termWidth, toCells, wordDiffAnalysis, wrapAnsi,
} from "../../src/terminal-ui/diff/layout.ts";
import { parseDiff, type ParsedDiff } from "../../src/terminal-ui/diff/model.ts";

const palette = createPaletteStore(resolvePreferences({ themeAdaptive: false })).snapshot();
const plainCache = () => createHighlightCache(300, { codeToAnsi: async (code) => `${code}\n` });
const compact = (text: string): string => text.replace(/\s+/g, "");
const sampleOld = "const row30 = 30;";
const sampleNew = "const row30 = 3000;";
const sample = parseDiff(sampleOld + "\n", sampleNew + "\n");

function bodyRows(output: string): string[] { return stripAnsi(output).split("\n").filter((line) => line.includes("▌") && line.includes("│")); }
function isSplit(output: string): boolean { return stripAnsi(output).split("\n").some((line) => line.includes(sampleOld) && line.includes(sampleNew)); }
function separatorColumns(line: string): number[] {
	const columns: number[] = [];
	let column = 0;
	for (const cell of toCells(stripAnsi(line))) { if (cell.text === "│") columns.push(column); column += cell.width; }
	return columns;
}
function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
	return { promise, resolve, reject };
}

test("CC-05: auto stays unified below the threshold, splits wide short rows, and unknown layouts fall back to auto", async () => {
	for (const layout of [undefined, "auto", "sideways"]) {
		const cache = plainCache();
		const narrow = await renderSplit(sample, "typescript", palette, cache, { width: 120, layout });
		assert.equal(isSplit(narrow), false); assert.ok(bodyRows(narrow).some((row) => row.includes(sampleOld))); assert.ok(bodyRows(narrow).some((row) => row.includes(sampleNew)));
		assert.equal(isSplit(await renderSplit(sample, "typescript", palette, cache, { width: 200, layout })), true);
	}
});

test("CC-05: forced split works at 60/120, forced unified always stacks, and very narrow split falls back", async () => {
	for (const width of [60, 120, 200]) assert.ok(isSplit(await renderSplit(sample, undefined, palette, plainCache(), { width, layout: "split" })));
	assert.equal(isSplit(await renderSplit(sample, undefined, palette, plainCache(), { width: 30, layout: "split" })), false);
	for (const width of [120, 200]) assert.equal(isSplit(await renderSplit(sample, undefined, palette, plainCache(), { width, layout: "unified" })), false);
	assert.equal(shouldUseSplit(parseDiff("same", "same"), 200), false);
});

test("auto rejects wrap-heavy previews and respects code-width, number-width, and visible-row budgets", () => {
	const short = parseDiff("one\ntwo\nthree\n", "one\nTWO\nthree\n");
	assert.equal(shouldUseSplit(short, 149), false); assert.equal(shouldUseSplit(short, 150), true);
	const long = parseDiff("x".repeat(200), "y".repeat(200));
	assert.equal(shouldUseSplit(long, 200), false); assert.equal(shouldUseSplit(long, 200, 60, "split"), true);
	const many: ParsedDiff = { lines: Array.from({ length: 40 }, (_, index) => ({ type: "ctx", oldNum: index + 1, newNum: index + 1, content: index < 8 ? "x".repeat(100) : "short" })), added: 0, removed: 0, chars: 0 };
	assert.equal(shouldUseSplit(many, 200), false, "eight wrapping lines disables auto even below the ratio threshold");
	assert.equal(shouldUseSplit(many, 200, 0), true, "no visible content has no wrap penalty");
	assert.equal(shouldUseSplit({ ...short, lines: [{ type: "ctx", oldNum: 1, newNum: 1234567890, content: "short" }] }, 150), false);
	assert.equal(shouldUseSplit(short, Number.NaN), false);
});

test("forced split wraps complete long changes instead of clipping the end (#34)", async () => {
	const oldText = "const message = 'the quick brown fox jumps over the lazy dog and keeps running across the field until the end';";
	const newText = oldText.replace("lazy dog", "sleepy cat");
	for (const width of [80, 100]) {
		const rows = bodyRows(await renderSplit(parseDiff(oldText, newText), "typescript", palette, plainCache(), { width, layout: "split" }));
		assert.ok(rows.length > 1); assert.ok(rows.every((row) => !row.includes("›")));
		const oldSide = rows.map((row) => row.split("│")[1]).join("");
		const newSide = rows.map((row) => row.split("│").at(-1)).join("");
		assert.equal(compact(oldSide), compact(oldText)); assert.equal(compact(newSide), compact(newText));
		assert.ok(rows.every((row) => visibleWidth(row) === width));
	}
});

const cjkOld = "职责接管： spec 只写方向（为什么做、做成什么样、不做什么、怕什么、定了什么、怎么算完成）。";
const cjkNew = "职责接管： spec 只写方向（为什么做、做成什么样、不做什么、怕什么、定了什么、怎么算完成）以下全部由本计划承接。";
const emojiOld = "const family = '👨‍👩‍👧‍👦🚀中文é👩🏽‍💻🇺🇸' + 'abcdefghij'.repeat(2);";
const emojiNew = emojiOld.replace("abcdefghij", "klmnopqrst");

for (const [label, oldText, newText] of [["CJK", cjkOld, cjkNew], ["emoji/combining", emojiOld, emojiNew]]) {
	test(`CC-05: split ${label} text stays aligned in each column and keeps complete graphemes`, async () => {
		for (const width of [60, 80, 120]) {
			const rows = bodyRows(await renderSplit(parseDiff(oldText, newText), "typescript", palette, plainCache(), { width, layout: "split" }));
			assert.ok(rows.length > 1); assert.ok(rows.every((row) => visibleWidth(row) === width));
			assert.equal(new Set(rows.map((row) => separatorColumns(row)[1])).size, 1);
			assert.equal(separatorColumns(rows[0])[1], Math.floor((width - 1) / 2));
			assert.equal(compact(rows.map((row) => row.split("│")[1]).join("")), compact(oldText));
			assert.equal(compact(rows.map((row) => row.split("│").at(-1)).join("")), compact(newText));
		}
	});
}

test("unified CJK/emoji rows are bounded by the component width, including extremely narrow widths", async () => {
	for (const width of [1, 2, 3, 7, 20, 40, 80, 120]) {
		const output = await renderUnified(parseDiff(cjkOld + emojiOld, cjkNew + emojiNew), "typescript", palette, plainCache(), { width });
		assert.ok(output.split("\n").every((line) => visibleWidth(line) <= width), `every ${width}-cell row is bounded`);
	}
	assert.equal(await renderUnified(sample, undefined, palette, plainCache(), { width: 0 }), "");
	assert.equal(await renderUnified(parseDiff("same", "same"), undefined, palette, plainCache()), "");
});

test("toCells segments CJK, combining marks, emoji flags and ZWJ clusters while controls remain zero-width", () => {
	const source = "\x1b[31mA中é👨‍👩‍👧‍👦🇺🇸\x1b[0m\x1b]8686;s\x07";
	const cells = toCells(source);
	assert.deepEqual(cells.map((cell) => cell.text), ["\x1b[31m", "A", "中", "é", "👨‍👩‍👧‍👦", "🇺🇸", "\x1b[0m", "\x1b]8686;s\x07"]);
	assert.deepEqual(cells.map((cell) => cell.width), [0, 1, 2, 1, 2, 2, 0, 0]);
	assert.equal(cells.reduce((sum, cell) => sum + cell.width, 0), visibleWidth(source));
});

test("fit and wrapAnsi have exact cell widths, pad CJK edges, preserve ANSI styles, and cap rows safely", () => {
	for (const width of [1, 2, 3, 4, 5, 10]) {
		for (const source of ["中中中", "\x1b[1;31m👨‍👩‍👧‍👦中éabc\x1b[0m", "ascii".repeat(4)]) {
			assert.equal(visibleWidth(fit(source, width, palette)), width);
			const rows = wrapAnsi(source, width, 3, palette.bgAdd, palette);
			assert.ok(rows.length <= 3); assert.ok(rows.every((row) => visibleWidth(row) === width));
		}
	}
	assert.deepEqual(wrapAnsi("anything", 0), [""]); assert.equal(fit("anything", -1), "");
	const rows = wrapAnsi("\x1b[1;31mabcdef\x1b[0m", 3, 8, palette.bgAdd, palette);
	assert.equal(rows.length, 2); assert.match(rows[1], /\x1b\[1m/); assert.match(rows[1], /\x1b\[31m/);
	assert.equal(stripAnsi(rows.join("")), "abcdef");
	const wordRows = wrapAnsi(`${palette.bgAdd}${palette.bgAddWord}abcdefgh${TRANSPARENT_RESET}`, 4, 8, palette.bgAdd, palette);
	assert.ok(wordRows[1].indexOf(palette.bgAddWord) < wordRows[1].indexOf("efgh"), "active word background is reasserted after the continuation fill");
	const capped = wrapAnsi("中".repeat(20), 5, 2, palette.bgDel, palette);
	assert.equal(capped.length, 2); assert.ok(stripAnsi(capped.at(-1)!).endsWith("›"));
	assert.deepEqual(wrapAnsi("abc", 3, 1), [`abc${TRANSPARENT_RESET}`]);
});

test("word diff returns UTF-16 change ranges and paints only changed words on both plain and highlighted text", () => {
	const analysis = wordDiffAnalysis("const answer = 1;", "const answer = 2;");
	assert.ok(analysis.similarity > 0.5); assert.deepEqual(analysis.oldRanges.map(([start, end]) => "const answer = 1;".slice(start, end)), ["1"]);
	assert.deepEqual(analysis.newRanges.map(([start, end]) => "const answer = 2;".slice(start, end)), ["2"]);
	assert.deepEqual(wordDiffAnalysis("", ""), { similarity: 1, oldRanges: [], newRanges: [] });
	const painted = plainWordDiff("const answer = 1;", "const answer = 2;", palette);
	assert.ok(painted.old.includes(`${palette.bgDelWord}1`)); assert.ok(painted.new.includes(`${palette.bgAddWord}2`));
	assert.equal(stripAnsi(painted.old), "const answer = 1;"); assert.equal(stripAnsi(painted.new), "const answer = 2;");
	const raw = "\x1b[31mconst answer = \x1b[0m1;";
	const result = injectBg(raw, analysis.oldRanges, palette.bgDel, palette.bgDelWord);
	assert.equal(stripAnsi(result), "const answer = 1;"); assert.ok(result.includes(`\x1b[0m${palette.bgDel}${palette.bgDelWord}1`));
	const cluster = injectBg("👨‍👩‍👧‍👦", [[1, 2]], palette.bgAdd, palette.bgAddWord);
	assert.equal(stripAnsi(cluster), "👨‍👩‍👧‍👦"); assert.ok(cluster.includes(`${palette.bgAddWord}👨‍👩‍👧‍👦`));
	assert.equal(injectBg("\x1b[38;2;0;100;200mx", [], palette.bgAdd, palette.bgAddWord), `${palette.bgAdd}\x1b[38;2;0;100;200mx${TRANSPARENT_RESET}`, "a zero RGB channel is not an SGR reset");
});

test("renderers include word backgrounds, stripes for unpaired changes, context, separators and bounded hints", async () => {
	const output = await renderUnified(sample, "typescript", palette, plainCache(), { width: 100 });
	assert.ok(output.includes(palette.bgDelWord)); assert.ok(output.includes(palette.bgAddWord));
	const multi = parseDiff("head\nold\n", "head\nnew\nextra\n");
	const split = await renderSplit(multi, undefined, palette, plainCache(), { width: 120, layout: "split" });
	assert.ok(stripAnsi(split).includes("╱")); assert.ok(stripAnsi(split).includes("head"));
	const separated = parseDiff(Array.from({ length: 30 }, (_, index) => `row${index}`).join("\n"), Array.from({ length: 30 }, (_, index) => index === 3 || index === 25 ? `changed${index}` : `row${index}`).join("\n"), 1);
	assert.ok(stripAnsi(await renderUnified(separated, undefined, palette, plainCache(), { width: 50 })).includes("unmodified lines"));
	const clipped = await renderUnified(separated, undefined, palette, plainCache(), { width: 30, maxLines: 2, toggleHint: "custom key" });
	assert.ok(stripAnsi(clipped).includes("…")); assert.ok(clipped.split("\n").every((line) => visibleWidth(line) <= 30));
	const noHighlight = await renderUnified({ ...sample, chars: MAX_HL_CHARS + 1 }, "typescript", palette, plainCache(), { width: 100 });
	assert.ok(noHighlight.includes(palette.bgDelWord)); assert.ok(noHighlight.includes(palette.bgAddWord));
});

test("diff summaries/rules/hints and max line numbers handle large diffs and responsive metadata", () => {
	assert.equal(stripAnsi(summarizeDiff(2, 3, palette)), "+2 -3"); assert.equal(stripAnsi(summarizeDiff(0, 0, palette)), "no changes");
	assert.equal(stripAnsi(diffSummaryWithMeta(1, 0, 1, "split", palette)), "+1 • 1 hunk • split");
	assert.equal(stripAnsi(diffSummaryWithMeta(0, 2, 2, "", palette)), "-2 • 2 hunks");
	assert.equal(visibleWidth(diffRule(35, palette)), 35); assert.equal(visibleWidth(diffRule(-1, palette)), 0);
	for (const width of [0, 1, 5, 20, 80, 200]) assert.ok(visibleWidth(collapsedDiffHint(1234, 3, width)) <= width);
	assert.match(collapsedDiffHint(2, 1, 200, "alt+o to toggle"), /alt\+o to toggle/);
	const lines = Array.from({ length: 150_000 }, (_, index) => ({ type: "ctx" as const, oldNum: index + 1, newNum: index + 100, content: "" }));
	assert.equal(maxLineNumber(lines), 150_099); assert.equal(maxLineNumber([]), 0);
});

test("width helpers use explicit snapshots, terminal caps, reserved chrome and adaptive wrap budgets", () => {
	assert.equal(termWidth(), 196); assert.equal(termWidth(240), 210); assert.equal(termWidth(20), 40);
	assert.equal(termWidth({ stdoutColumns: Number.NaN, stderrColumns: 124, columns: "200" }), 120);
	assert.equal(termWidth({ columns: "100" }), 96); assert.equal(termWidth({ columns: "invalid" }), 196);
	assert.equal(branchDiffWidth(120), 116); assert.equal(branchDiffWidth(12), 20); assert.equal(branchDiffWidth(500), 210);
	assert.equal(branchDiffWidth(undefined, 4, 150), 146);
	assert.deepEqual([119, 120, 179, 180].map(adaptiveWrapRows), [1, 2, 2, 3]);
});

test("highlight language mapping handles mixed-case/Windows paths, MTS/CTS and extensionless common files", () => {
	assert.equal(langForFile("C:\\project\\file.TS"), "typescript"); assert.equal(langForFile("file.mts"), "typescript"); assert.equal(langForFile("file.cts"), "typescript");
	assert.equal(langForFile("src/Dockerfile"), "dockerfile"); assert.equal(langForFile("Makefile"), "makefile");
	assert.equal(langForFile("script.zsh"), "bash"); assert.equal(langForFile("unknown.foo"), undefined);
	assert.ok(Object.isFrozen(EXT_LANG));
});

test("CC-11: highlight cache hits share immutable results, coalesce promises, and retain only the LRU bound", async () => {
	let calls = 0;
	const gate = deferred<string>();
	const cache = createHighlightCache(2, { codeToAnsi: async (code) => { calls++; return code === "A" ? gate.promise : `${code}\n`; } });
	const a = hlBlock("A", "typescript", palette, cache);
	const same = hlBlock("A", "typescript", palette, cache);
	await Promise.resolve(); await Promise.resolve();
	gate.resolve("\x1b[31mA\x1b[0m\n");
	assert.equal(await a, await same); assert.equal(calls, 1); assert.equal(cache.size, 1);
	assert.equal(await hlBlock("A", "typescript", palette, cache), await a);
	assert.ok(Object.isFrozen(await a)); assert.equal(Reflect.set(await a, 0, "broken"), false);
	await hlBlock("B", "typescript", palette, cache); await hlBlock("A", "typescript", palette, cache); await hlBlock("C", "typescript", palette, cache);
	assert.equal(cache.size, 2); assert.equal(calls, 3);
	await hlBlock("B", "typescript", palette, cache); assert.equal(calls, 4, "B was least recently used");
	cache.clear(); assert.equal(cache.size, 0);
});

test("LRU cache keys include theme, language, code and appearance; zero/invalid bounds are safe", () => {
	const cache = createHighlightCache(3);
	cache.set("github-dark", "typescript", "code", false, ["one"]);
	cache.set("github-light", "typescript", "code", false, ["two"]);
	cache.set("github-dark", "javascript", "code", false, ["three"]);
	assert.deepEqual(cache.get("github-dark", "typescript", "code", false), ["one"]);
	assert.equal(cache.get("github-dark", "typescript", "code", true), undefined);
	assert.equal(cache.get("github-dark", "typescript", "other", false), undefined);
	assert.equal(cache.get("github-dark", "typescript", "code", false)?.[0], "one");
	cache.set("github-dark", "typescript", "code", true, ["four"]);
	assert.equal(cache.get("github-light", "typescript", "code", false), undefined);
	const disabled = createHighlightCache(0); disabled.set("x", "typescript", "x", false, ["x"]); assert.equal(disabled.size, 0);
	assert.equal(createHighlightCache(Number.NaN).limit, 300); assert.equal(createHighlightCache(-1).limit, 0);
});

test("CC-11: failed lazy loads self-heal, failed highlighter calls reset, and fallback results are never cached", async () => {
	let loads = 0;
	let calls = 0;
	const cache = createHighlightCache(3, { loader: async () => {
		loads++;
		if (loads === 1) throw new Error("temporarily missing module");
		return async (code) => { calls++; if (calls === 1) throw new Error("transient grammar failure"); return `\x1b[32m${code}\x1b[0m\n`; };
	} });
	assert.deepEqual(await hlBlock("const value = 1", "typescript", palette, cache), ["const value = 1"]);
	assert.equal(cache.size, 0);
	assert.deepEqual(await hlBlock("const value = 1", "typescript", palette, cache), ["const value = 1"]); assert.equal(cache.size, 0);
	const healed = await hlBlock("const value = 1", "typescript", palette, cache);
	assert.match(healed[0], /\x1b\[32m/); assert.equal(loads, 3); assert.equal(calls, 2);
	assert.equal(await hlBlock("const value = 1", "typescript", palette, cache), healed); assert.equal(loads, 3);
});

test("codeToAnsiLazy shares an injected loader state and evicts rejected promises without unhandled rejection", async () => {
	let attempts = 0;
	const state: CodeToAnsiState = {};
	const loader = async (): Promise<CodeToAnsi> => { attempts++; if (attempts === 1) throw new Error("load failed"); return async (code) => `${code}\n`; };
	const failed = await Promise.allSettled([codeToAnsiLazy("x", "typescript", "github-dark", loader, state), codeToAnsiLazy("y", "typescript", "github-dark", loader, state)]);
	assert.ok(failed.every((result) => result.status === "rejected")); assert.equal(attempts, 1); assert.equal(state.pending, undefined);
	assert.equal(await codeToAnsiLazy("x", "typescript", "github-dark", loader, state), "x\n"); assert.equal(attempts, 2);
	assert.equal(await codeToAnsiLazy("y", "typescript", "github-dark", loader, state), "y\n"); assert.equal(attempts, 2);
});

test("CC-11: same Shiki name with a new palette revision invalidates normalized colors and stale in-flight writes", async () => {
	const gate = deferred<string>();
	let calls = 0;
	const cache = createHighlightCache(5, { codeToAnsi: async () => { calls++; return calls === 1 ? gate.promise : "\x1b[30mNEW\x1b[0m\n"; } });
	const oldWork = hlBlock("code", "typescript", palette, cache);
	const nextPalette: PaletteSnapshot = Object.freeze({ ...palette, revision: palette.revision + 1, fgSafeMuted: "\x1b[35m" });
	const current = await hlBlock("code", "typescript", nextPalette, cache);
	assert.equal(current[0], "\x1b[35mNEW\x1b[0m");
	gate.resolve("\x1b[30mOLD\x1b[0m\n"); assert.equal((await oldWork)[0], `${palette.fgSafeMuted}OLD\x1b[0m`);
	assert.equal(await hlBlock("code", "typescript", nextPalette, cache), current); assert.equal(calls, 2);
	const cleared = deferred<string>();
	const another = createHighlightCache(5, { codeToAnsi: async () => cleared.promise });
	const pending = hlBlock("x", "typescript", palette, another); another.clear(); cleared.resolve("x\n"); await pending; assert.equal(another.size, 0);
});

test("contrast normalization follows dark/light palettes, preserves background/attributes, and respects generated themes", async () => {
	const dark = { ...palette, fgSafeMuted: "\x1b[35m" };
	const light = { ...dark, isLight: true };
	assert.equal(normalizeShikiContrast("\x1b[30mx\x1b[0m", dark), "\x1b[35mx\x1b[0m");
	assert.equal(normalizeShikiContrast("\x1b[1;38;2;20;20;20;48;2;4;5;6mx", dark), "\x1b[1m\x1b[35m\x1b[48;2;4;5;6mx");
	assert.equal(normalizeShikiContrast("\x1b[38;2;230;230;230mx", light), "\x1b[35mx");
	assert.equal(normalizeShikiContrast("\x1b[38;2;20;20;20mx", light), "\x1b[38;2;20;20;20mx");
	assert.equal(normalizeShikiContrast("\x1b[38;5;8mx", dark), "\x1b[35mx");
	assert.equal(normalizeShikiContrast("\x1b[48;2;0;0;0mx", dark), "\x1b[48;2;0;0;0mx");
	const generated: PaletteSnapshot = { ...palette, shikiTheme: { name: "fixture-generated", type: "dark", fg: "#ffffff", bg: "#000000", settings: [] } };
	const result = await hlBlock("x", "typescript", generated, createHighlightCache(3, { codeToAnsi: async () => "\x1b[30mx\n" }));
	assert.equal(result[0], "\x1b[30mx", "generated Pi colors already follow host contrast and are left intact");
});

test("unsupported/empty/very large code bypasses loader, while highlighted trailing newlines retain source shape", async () => {
	let loads = 0;
	const cache = createHighlightCache(2, { loader: async () => { loads++; return async (code) => `${code}\n`; } });
	assert.deepEqual(await hlBlock("", "typescript", palette, cache), [""]);
	assert.deepEqual(await hlBlock("a\nb", undefined, palette, cache), ["a", "b"]);
	const huge = "a".repeat(MAX_HL_CHARS + 1); assert.deepEqual(await hlBlock(huge, "typescript", palette, cache), [huge]); assert.equal(loads, 0);
	assert.deepEqual(await hlBlock("a\n", "typescript", palette, cache), ["a", ""]); assert.equal(loads, 1);
});

test("mapWithConcurrency preserves order, bounds work, handles invalid limits/empty input and propagates failures", async () => {
	let active = 0;
	let maximum = 0;
	const result = await mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (value, index) => {
		active++; maximum = Math.max(maximum, active); await new Promise<void>((resolve) => setImmediate(resolve)); active--; return `${index}:${value}`;
	});
	assert.deepEqual(result, ["0:0", "1:1", "2:2", "3:3", "4:4", "5:5"]); assert.equal(maximum, 2);
	for (const limit of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) assert.deepEqual(await mapWithConcurrency([1, 2], limit, (item) => item * 2), [2, 4]);
	assert.deepEqual(await mapWithConcurrency([], 2, () => { throw new Error("not called"); }), []);
	await assert.rejects(mapWithConcurrency([1, 2], 2, async () => { throw new Error("map failed"); }), /map failed/);
});

test("highlight/layout imports do not load Shiki, start timers or write terminal controls", () => {
	const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
	const script = `
		await import('diff');
		await import('@earendil-works/pi-tui');
		await import('./src/terminal-ui/render/text.ts');
		const { createRequire } = await import('node:module');
		const require = createRequire(import.meta.url);
		let timers = 0, writes = 0;
		const timeout = globalThis.setTimeout, write = process.stdout.write;
		globalThis.setTimeout = () => { timers++; throw new Error('unexpected timer'); };
		process.stdout.write = () => { writes++; return true; };
		await import('./src/terminal-ui/diff/highlight.ts');
		await import('./src/terminal-ui/diff/layout.ts');
		const highlighterLoaded = Object.keys(require.cache).some((path) => path.includes('@shikijs') || path.includes('node_modules/shiki/'));
		globalThis.setTimeout = timeout; process.stdout.write = write;
		console.log(JSON.stringify({timers, writes, highlighterLoaded}));
	`;
	const output = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { cwd: root, encoding: "utf8", timeout: 60_000 });
	assert.deepEqual(JSON.parse(output), { timers: 0, writes: 0, highlighterLoaded: false });
});

test("real lazy @shikijs/cli highlighting works in an isolated process with actual ANSI and cache hits", () => {
	const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
	const script = `
		const { createHighlightCache, hlBlock } = await import('./src/terminal-ui/diff/highlight.ts');
		const { createPaletteStore } = await import('./src/terminal-ui/theme/palette.ts');
		const { resolvePreferences } = await import('./src/terminal-ui/preferences.ts');
		const { stripAnsi } = await import('./src/terminal-ui/render/text.ts');
		const palette = createPaletteStore(resolvePreferences({themeAdaptive:false, diffColors:{shikiTheme:'github-dark'}})).snapshot();
		const cache = createHighlightCache();
		const code = 'const answer = 42;';
		const first = await hlBlock(code, 'typescript', palette, cache);
		const second = await hlBlock(code, 'typescript', palette, cache);
		const generated = createPaletteStore(resolvePreferences({})).snapshot({appearance:'dark',colors:{text:{kind:'rgb',r:220,g:220,b:220},syntaxKeyword:{kind:'rgb',r:100,g:160,b:200}}});
		const generatedCache = createHighlightCache();
		const generatedLines = await hlBlock(code, 'typescript', generated, generatedCache);
		process.stdout.write(JSON.stringify({ansi:first[0].includes(String.fromCharCode(27)), text:stripAnsi(first[0]), hit:first===second, size:cache.size, generatedAnsi:generatedLines[0].includes(String.fromCharCode(27)), generatedCached:generatedCache.size}));
	`;
	const output = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { cwd: root, env: { ...process.env, FORCE_COLOR: "3", COLORTERM: "truecolor" }, encoding: "utf8", timeout: 60_000 });
	assert.deepEqual(JSON.parse(output), { ansi: true, text: "const answer = 42;", hit: true, size: 1, generatedAnsi: true, generatedCached: 1 });
});
