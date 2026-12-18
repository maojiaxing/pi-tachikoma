/** CC-08 copy-safe messages, Markdown/math and session-owned render caches. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { Markdown, type Component, type MarkdownTheme } from "@earendil-works/pi-tui";
import {
	assistantListBulletMarker, borderedCodeBlockLine, boxRenderedCodeBlock, cleanUserMessageLine,
	copySafeMarkdownTheme, copySkipUserPad, COPY_SAFE_MARKDOWN_MARKER, createPromptMarkerEditorClass,
	DottedParagraph, formatSubagentNotification, formatTodoOverlayLines, isSubagentNotificationMessage,
	makeMarkdownLinksCopySafe, markUserPromptLine, MessageRenderCache, PROMPT_MARKER_EDITOR_MARKER,
	restyleAgentWidgetLines, roundedCodeBlockBottom, roundedCodeBlockTop,
	sanitizeRenderedTextBlockLines, trimRenderedBlankLines, withUserBand,
} from "../../src/transcript/messages/components.ts";
import {
	COPY_DROP_LINE, copyTextForLines, OSC133_ZONE_END, OSC133_ZONE_FINAL, OSC133_ZONE_START,
	stripAnsi, TRANSPARENT_BG, visibleWidth,
} from "../../src/transcript/render/text.ts";

const plain = (text: string): string => text;
const theme: MarkdownTheme = {
	heading: plain, link: (text) => `\x1b[34m${text}\x1b[0m`, linkUrl: (text) => `\x1b[34m${text}\x1b[0m`,
	code: plain, codeBlock: plain, codeBlockBorder: plain, quote: plain, quoteBorder: plain, hr: plain,
	listBullet: plain, bold: plain, italic: plain, strikethrough: plain, underline: plain,
	highlightCode: (code) => code.split("\n"),
};
const palette = { branchAnsi: "\x1b[90m", dimAnsi: "\x1b[90m", errorAnsi: "\x1b[31m", borderAnsi: "\x1b[90m" };
function visible(lines: readonly string[]): string[] { return lines.map((line) => stripAnsi(line).trimEnd()); }

test("message module evaluation neither starts timers nor modifies Markdown prototypes", () => {
	const url = new URL("../../src/transcript/messages/components.ts", import.meta.url).href;
	const script = `const { Markdown } = await import('@earendil-works/pi-tui'); const render = Markdown.prototype.render; globalThis.setTimeout = () => { throw new Error('timer during import'); }; await import(${JSON.stringify(url)}); if (render !== Markdown.prototype.render) throw new Error('global Markdown patch'); console.log('pure import');`;
	const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /pure import/);
});

test("code box borders are rounded, dotted, labeled and exact-width for wide/long languages", () => {
	assert.equal(stripAnsi(roundedCodeBlockTop(15, "TS", palette)), "╭· ts ······· ╮");
	assert.equal(stripAnsi(roundedCodeBlockBottom(15, palette)), "╰·············╯");
	for (let width = 0; width < 40; width++) {
		assert.ok(visibleWidth(roundedCodeBlockTop(width, "Extremely-Long-你好-Language", palette)) <= width);
		assert.ok(visibleWidth(roundedCodeBlockBottom(width, palette)) <= width);
		assert.ok(visibleWidth(borderedCodeBlockLine("  你好 long code", width, palette)) <= width);
	}
});

test("code copies skip chrome and only Pi's indentation, not the source code's indentation", () => {
	const source = Object.freeze(["  const x = 1;", "      nested();"]);
	const boxed = boxRenderedCodeBlock(source, "ts", 24, palette);
	assert.ok(boxed[0].includes(COPY_DROP_LINE));
	assert.ok(boxed.at(-1)!.includes(COPY_DROP_LINE));
	assert.ok(boxed.every((line) => visibleWidth(line) === 24));
	assert.equal(copyTextForLines(boxed), "const x = 1;\n    nested();");
	assert.deepEqual(source, ["  const x = 1;", "      nested();"]);
});

test("sanitizing rendered fenced code accepts readonly Pi output and does not rewrite literal code", () => {
	const source = Object.freeze(["### Heading", "```ts", "  console.log('### $$ \\alpha');", "```", "after ### inline"]);
	const lines = sanitizeRenderedTextBlockLines(source, 60, palette);
	assert.equal(visible(lines)[0], "Heading");
	assert.match(visible(lines)[1], /^╭.*ts.*╮$/);
	assert.match(copyTextForLines(lines), /console\.log\('### \$\$ \\alpha'\);/);
	assert.equal(visible(lines).at(-1), "after ### inline");
	assert.deepEqual(source, ["### Heading", "```ts", "  console.log('### $$ \\alpha');", "```", "after ### inline"]);
});

test("plain and unlabeled fences show copy-safe literal bodies without boxes", () => {
	for (const language of ["", "text", "txt", "plain", "plaintext"]) {
		const lines = sanitizeRenderedTextBlockLines(Object.freeze([`\`\`\`${language}`, "  plain body", "```"]), 40);
		assert.deepEqual(visible(lines), ["  plain body"]);
		assert.equal(copyTextForLines(lines), "plain body");
		assert.ok(lines.every((line) => !line.includes(COPY_DROP_LINE)));
	}
});

test("unterminated streaming code fences keep the body protected and narrow boxes never overflow", () => {
	const source = ["```ts", "  const text = '$$ literal';"];
	for (let width = 0; width <= 20; width++) {
		const lines = sanitizeRenderedTextBlockLines(source, width);
		if (width > 0) assert.ok(lines.every((line) => visibleWidth(line) <= width));
	}
	assert.match(copyTextForLines(sanitizeRenderedTextBlockLines(source, 50)), /\$\$ literal/);
});

test("copySafeMarkdownTheme removes link ANSI without altering source theme behavior", () => {
	const safe = copySafeMarkdownTheme(theme);
	const link = "\x1b[31mhttps://example.test\x1b[0m";
	assert.equal(safe.link(link), "https://example.test");
	assert.equal(safe.linkUrl(link), "https://example.test");
	assert.equal(safe.listBullet("- "), "◉ ");
	assert.equal(theme.listBullet("- "), "- ");
	assert.equal(assistantListBulletMarker("3. "), "3. ");
	assert.equal(assistantListBulletMarker("- item"), "◉ item");
});

test("Markdown's per-instance copy adapter invalidates once and survives stable symbol identity", () => {
	const md = new Markdown("[label](https://example.test)", 0, 0, theme);
	const rendered = md.render(80);
	makeMarkdownLinksCopySafe(md);
	const adapted = md as unknown as { theme: MarkdownTheme; [COPY_SAFE_MARKDOWN_MARKER]: boolean };
	assert.equal(adapted[COPY_SAFE_MARKDOWN_MARKER], true);
	assert.equal(adapted.theme.link("\x1b[32mx\x1b[0m"), "x");
	const next = md.render(80);
	assert.notEqual(next, rendered);
	makeMarkdownLinksCopySafe(md);
	assert.equal(md.render(80), next);
	assert.equal(theme.link("x").includes("\x1b[34m"), true);
});

test("DottedParagraph combines prose and Unicode math without touching original text", () => {
	const original = "§12§ A formula: $\\alpha + \\beta$\n\n\\[\\frac{a}{b} = \\gamma\\]";
	const paragraph: Component = new DottedParagraph(original, theme);
	const lines = paragraph.render(80);
	const display = visible(lines).join("\n");
	assert.match(display, / ● A formula: α \+ β/);
	assert.match(display, /\(a\)\/\(b\) = γ/);
	assert.doesNotMatch(display, /§12§|\\frac/);
	const copy = copyTextForLines(lines);
	assert.doesNotMatch(copy, /●|§12§/);
	assert.match(copy, /α \+ β/);
	assert.equal(original, "§12§ A formula: $\\alpha + \\beta$\n\n\\[\\frac{a}{b} = \\gamma\\]");
});

test("DottedParagraph protects math delimiters and heading markers inside fenced and inline code", () => {
	const original = "Literal `$$` and `\\alpha`.\n\n```bash\necho $$\nprintf '\\[ \\alpha ###'\n```";
	const lines = new DottedParagraph(original, theme).render(90);
	const copied = copyTextForLines(lines);
	assert.match(copied, /Literal \$\$ and \\alpha/);
	assert.match(copied, /echo \$\$/);
	assert.match(copied, /printf '\\\[ \\alpha ###'/);
	assert.doesNotMatch(copied, /α/);
	assert.ok(visible(lines).some((line) => /╭.*bash.*╮/.test(line)));
});

test("DottedParagraph cache invalidation, readonly arrays and tiny widths honor Pi's contract", () => {
	const paragraph = new DottedParagraph("你好 paragraph with long words.\n\n```ts\nconst value = 1\n```", theme);
	const first = paragraph.render(60);
	assert.equal(paragraph.render(60), first);
	paragraph.invalidate();
	assert.notEqual(paragraph.render(60), first);
	for (let width = 0; width <= 40; width++) assert.ok(paragraph.render(width).every((line) => visibleWidth(line) <= width));
	paragraph.dispose();
	assert.deepEqual(paragraph.render(60), []);
});

test("DottedParagraph keeps task completion glyph normalization scoped to status-like paragraphs", () => {
	assert.match(visible(new DottedParagraph("✓ Wrapped up\ntranscript: file.jsonl", theme).render(80)).join("\n"), /● Wrapped up/);
	assert.match(visible(new DottedParagraph("✓ Ordinary prose", theme).render(80)).join("\n"), /✓ Ordinary prose/);
});

test("trimRenderedBlankLines removes ANSI-only edges without mutating cached source lines", () => {
	const source = Object.freeze(["", "\x1b[0m   ", "content", "\t", "\x1b[49m"]);
	assert.deepEqual(trimRenderedBlankLines(source), ["content"]);
	assert.equal(source.length, 5);
	assert.deepEqual(trimRenderedBlankLines(["", " "]), []);
});

test("user prompt cleaning drops old bands/zones while retaining foreground and code whitespace", () => {
	const line = `${OSC133_ZONE_START}\x1b[48;2;1;2;3m   \x1b[31mhello\x1b[0m  ${OSC133_ZONE_END}${OSC133_ZONE_FINAL}`;
	const clean = cleanUserMessageLine(line);
	assert.ok(clean.startsWith(TRANSPARENT_BG) && clean.endsWith(TRANSPARENT_BG));
	assert.doesNotMatch(clean, /\x1b\[48;2;1;2;3m|\x1b\]133/);
	assert.ok(clean.includes("\x1b[31m"));
	assert.equal(stripAnsi(clean), "   hello");
});

test("past user prompt marker and continuation pad do not enter fullscreen copies", () => {
	const first = markUserPromptLine(cleanUserMessageLine("   hello"), true);
	const continuation = copySkipUserPad(cleanUserMessageLine("     nested"));
	assert.equal(stripAnsi(first), " ❯ hello");
	assert.equal(copyTextForLines([first, continuation]), "hello\n  nested");
	assert.equal(stripAnsi(markUserPromptLine("  no space")), "  no space");
	assert.equal(copyTextForLines([markUserPromptLine("   hello", false)]), " ❯ hello");
});

test("user band paints full width and survives nested reset/background resets", () => {
	const band = "\x1b[48;2;10;20;30m";
	const content = markUserPromptLine(cleanUserMessageLine("   \x1b[31mhello\x1b[0m world"), true);
	const line = withUserBand(content, 30, band);
	assert.equal(visibleWidth(line), 30);
	assert.ok(line.startsWith(band));
	assert.ok(line.endsWith(TRANSPARENT_BG));
	assert.ok(line.includes(`\x1b[0m${band}`));
	assert.equal(copyTextForLines([line]), "hello world");
	assert.equal(stripAnsi(withUserBand("hello", 3, "")), "...");
	for (let width = 0; width <= 10; width++) assert.ok(visibleWidth(withUserBand("你好 content", width, band)) <= width);
});

test("prompt editor class preserves selected editor behavior and copies readonly output before decorating", () => {
	class Editor implements Component {
		padding = 0;
		inputs: string[] = [];
		constructor(readonlyText: string) { this.readonlyText = readonlyText; }
		readonlyText: string;
		readonly rendered = Object.freeze(["editor border", "   typed text"]);
		getPaddingX(): number { return this.padding; }
		setPaddingX(padding: number): void { this.padding = padding; }
		handleInput(data: string): void { this.inputs.push(data); }
		invalidate(): void {}
		render(): readonly string[] { return this.rendered; }
	}
	const PromptEditor = createPromptMarkerEditorClass(Editor);
	const editor = new PromptEditor("selected");
	const lines = editor.render(40);
	assert.equal(PROMPT_MARKER_EDITOR_MARKER, Symbol.for("pi.tachikoma.promptMarkerEditor"));
	assert.equal(editor[PROMPT_MARKER_EDITOR_MARKER], true);
	assert.equal(editor.padding, 3);
	assert.equal(stripAnsi(lines[1]), " ❯ typed text");
	assert.equal(editor.rendered[1], "   typed text");
	editor.handleInput("input");
	assert.deepEqual(editor.inputs, ["input"]);
	editor.padding = 0;
	editor.render(40);
	assert.equal(editor.padding, 3, "Pi can reapply editor padding after creation");
});

test("todo overlay restyling is scoped, removes todo hashes and shortens branch arms", () => {
	const source = Object.freeze(["● Todos — 1/2", "├─ ✓ #first done", "└─ ○ #second pending"]);
	const lines = formatTodoOverlayLines(source, 60, palette);
	assert.deepEqual(visible(lines), [" ● Todos — 1/2", "   ├ ✓ first done", "   └ ○ second pending"]);
	assert.equal(source[1], "├─ ✓ #first done");
	const unrelated = Object.freeze(["● Other widget", "├─ #keep"]);
	assert.equal(formatTodoOverlayLines(unrelated, 60), unrelated);
});

test("subagent notification recognition and branches retain original notification history", () => {
	assert.equal(isSubagentNotificationMessage({ customType: "subagent-notification" }), true);
	assert.equal(isSubagentNotificationMessage({ customType: "workflow-notification" }), false);
	assert.equal(isSubagentNotificationMessage(null), false);
	const source = Object.freeze(["✓ Agent finished", "  model-name", "  ⎿ Done", "  transcript: output.jsonl", "✓ Another finished", "  ⎿ No output."]);
	const lines = formatSubagentNotification(source, 100, { palette, toolBackground: "default" });
	const rendered = visible(lines).join("\n");
	assert.match(rendered, / ● Agent finished/);
	assert.match(rendered, /├ Done/);
	assert.match(rendered, /└ transcript: output\.jsonl/);
	assert.match(rendered, / ● Another finished/);
	assert.match(rendered, /└ No output\./);
	assert.equal(source[0], "✓ Agent finished");
	const wrapped = visible(formatSubagentNotification(["✓ Agent finished with a very long notification title"], 28, { palette, toolBackground: "default" }));
	assert.ok(wrapped.length > 1);
	assert.match(wrapped[0], /^ ● Agent /);
	for (const cont of wrapped.slice(1)) assert.match(cont, /^   \S/, `wrapped subagent notification aligns at col 3: ${JSON.stringify(cont)}`);
});

test("custom notification framing follows explicit default/transparent/outline snapshots", () => {
	const source = ["✓ Agent done", "  ⎿ Done"];
	const defaultLines = formatSubagentNotification(source, 20, { toolBackground: "default" });
	const transparent = formatSubagentNotification(source, 20, { toolBackground: "transparent" });
	const outlined = formatSubagentNotification(source, 20, { toolBackground: "outlines" });
	assert.equal(transparent.length, defaultLines.length + 1);
	assert.equal(outlined.length, defaultLines.length + 3);
	assert.ok(outlined.every((line) => visibleWidth(line) <= 20));
});

test("agent widget restyling keeps original spinner and colors while normalizing terminal glyphs", () => {
	const source = Object.freeze(["● Agents", "├─ \x1b[32m✓ worker done\x1b[0m", "└─ ⠹ worker running", "│    ⎿ current activity", "├─ \x1b[90m■ worker stopped\x1b[0m", "└─ \x1b[31m✗ error\n\nsecond line\x1b[0m"]);
	const lines = restyleAgentWidgetLines(source, 80, palette);
	assert.equal(stripAnsi(lines[0]), " ● Agents");
	assert.match(stripAnsi(lines[1]), /^   ├ ✔ worker done$/);
	assert.ok(lines[1].includes("\x1b[32m"));
	assert.match(stripAnsi(lines[2]), /⠹ worker running/);
	assert.match(stripAnsi(lines[3]), /│   current activity/);
	assert.match(stripAnsi(lines[4]), /^   ├ ○ worker stopped$/);
	assert.doesNotMatch(lines[5], /\n/);
	assert.match(stripAnsi(lines[5]), /^   └ ✗ error second line$/);
	assert.ok(source[5].includes("\n"));
});

test("MessageRenderCache invalidates on width, palette, mode, expansion and explicit generations", () => {
	const cache = new MessageRenderCache();
	const owner = { message: { content: [{ type: "text", text: "original" }] }, expanded: false };
	const lines = Object.freeze(["cached"]);
	const options = { paletteRevision: 1, mode: "transparent" as const, generation: 1 };
	assert.equal(cache.set(owner, 30, lines, options), lines);
	assert.equal(cache.get(owner, 30, options), lines);
	for (const next of [{ ...options, paletteRevision: 2 }, { ...options, mode: "default" as const }, { ...options, generation: 2 }, { ...options, expanded: true }]) {
		cache.set(owner, 30, lines, options);
		assert.equal(cache.get(owner, 30, next), undefined);
	}
	cache.set(owner, 30, lines, options);
	assert.equal(cache.get(owner, 29, options), undefined);
	cache.set(owner, 30, lines, options);
	owner.expanded = true;
	assert.equal(cache.get(owner, 30, options), undefined);
	cache.dispose();
});

test("MessageRenderCache detects in-place text/thinking mutations and new message/block identities", () => {
	const cache = new MessageRenderCache();
	const owner = { lastMessage: { content: [{ type: "text", text: "first", thinking: "one" }] } };
	const lines = ["cached"];
	cache.set(owner, 40, lines);
	owner.lastMessage.content[0].text = "second";
	assert.equal(cache.get(owner, 40), undefined);
	cache.set(owner, 40, lines);
	owner.lastMessage.content[0].thinking = "two";
	assert.equal(cache.get(owner, 40), undefined);
	cache.set(owner, 40, lines);
	owner.lastMessage.content[0] = { ...owner.lastMessage.content[0] };
	assert.equal(cache.get(owner, 40), undefined);
	cache.set(owner, 40, lines);
	owner.lastMessage = { ...owner.lastMessage };
	assert.equal(cache.get(owner, 40), undefined);
	cache.dispose();
});

test("MessageRenderCache preserves readonly canonical history and per-owner rebuild invalidation", () => {
	const message = Object.freeze({ content: Object.freeze([Object.freeze({ type: "text", text: "history" })]) });
	const first = Object.freeze({ message });
	const second = Object.freeze({ message });
	const cache = new MessageRenderCache();
	const lines = Object.freeze(["cached"]);
	cache.set(first, 40, lines);
	cache.set(second, 40, lines);
	cache.clear(first);
	assert.equal(cache.get(first, 40), undefined);
	assert.equal(cache.get(second, 40), lines);
	assert.deepEqual(Object.keys(first), ["message"]);
	assert.equal(message.content[0].text, "history");
	cache.clear();
	assert.equal(cache.size, 0);
	cache.dispose();
});

test("MessageRenderCache is bounded LRU and releases all entries at session disposal", () => {
	const a = {}, b = {}, c = {};
	const cache = new MessageRenderCache(2);
	cache.set(a, 10, ["a"]);
	cache.set(b, 10, ["b"]);
	assert.deepEqual(cache.get(a, 10), ["a"]);
	cache.set(c, 10, ["c"]);
	assert.equal(cache.get(b, 10), undefined);
	assert.deepEqual(cache.get(a, 10), ["a"]);
	assert.equal(cache.size, 2);
	cache.dispose();
	assert.equal(cache.size, 0);
	cache.set(a, 10, ["new"]);
	assert.equal(cache.get(a, 10), undefined);
	assert.equal(cache.size, 0);
	cache.dispose();
	const disabled = new MessageRenderCache(0);
	disabled.set(a, 10, ["no caching"]);
	assert.equal(disabled.size, 0);
});
