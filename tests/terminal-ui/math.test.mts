/** Math/code-protection regression cases ported from pi-claude-code-ui without internal namespaces/UI loading. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildParagraphSegments, formatMathForDisplay, replaceInlineMath, sanitizeToolResultForDisplay,
	scrubMagicContextForDisplay, stripTransientMagicContextTags, type ParagraphSegment,
} from "../../src/terminal-ui/messages/math.ts";

function renderedText(segments: ParagraphSegment[]): string {
	return segments.map((segment) => segment.kind === "markdown" ? segment.text : segment.raw).join("\n");
}

test("display math scanning preserves fenced blocks containing $$", () => {
	const text = 'Check:\n\n```bash\necho "pid $$"\nkill -0 $$ && echo alive\n```\n';
	const segments = buildParagraphSegments(text);
	assert.deepEqual(
		segments.map((segment) => segment.kind),
		["markdown"],
		"a fenced $$ must not split the paragraph into math segments",
	);
	const output = renderedText(segments);
	assert.ok(output.includes('echo "pid $$"'), `fence line missing: ${output}`);
	assert.ok(output.includes("kill -0 $$ && echo alive"), `fence line missing: ${output}`);
});

test("display math scanning preserves fenced blocks containing \\[ ... \\]", () => {
	const text = "Search:\n\n```bash\ngrep -E '\\[ERROR\\] code=[0-9]+' app.log\n```\n";
	const segments = buildParagraphSegments(text);
	assert.deepEqual(
		segments.map((segment) => segment.kind),
		["markdown"],
		"a fenced \\[ … \\] must not split the paragraph into math segments",
	);
	assert.ok(
		renderedText(segments).includes("grep -E '\\[ERROR\\] code=[0-9]+' app.log"),
		"fence line missing",
	);
});

test("math candidates inside inline code spans do not split the paragraph", () => {
	const text = 'Run `echo "pid $$"` and `grep \'\\[a-z\\]\'` for details.\n';
	const segments = buildParagraphSegments(text);
	assert.ok(
		segments.every((segment) => segment.kind === "markdown"),
		"inline code spans must never be cut into math segments",
	);
	const output = renderedText(segments);
	assert.ok(output.includes('echo "pid $$"'), `inline span mangled: ${output}`);
	assert.ok(output.includes("grep '[a-z]'") || output.includes("grep '\\[a-z\\]'"), `span lost: ${output}`);
});

test("genuine display math after a fenced block is still honored", () => {
	const text = '```bash\nkill -0 $$ && echo alive\n```\n\nThe PID result:\n\n$$\nE = mc^2\n$$\n';
	const segments = buildParagraphSegments(text);
	const kinds = segments.map((segment) => segment.kind);
	assert.ok(kinds.includes("math"), `math segment missing: ${kinds.join(",")}`);
	const math = segments.find((segment) => segment.kind === "math") as { raw: string };
	assert.equal(math.raw, "E = mc^2");
	assert.ok(
		renderedText(segments).includes("kill -0 $$ && echo alive"),
		"fence must survive alongside real math",
	);
});

test("genuine display math before a fenced block is still honored", () => {
	const text = 'Math:\n\n$$\n\\alpha + \\beta\n$$\n\nShell:\n\n```bash\nkill -0 $$\n```\n';
	const segments = buildParagraphSegments(text);
	const kinds = segments.map((segment) => segment.kind);
	assert.ok(kinds.includes("math"), `math segment missing: ${kinds.join(",")}`);
	assert.equal((segments.find((segment) => segment.kind === "math") as { raw: string }).raw, "\\alpha + \\beta");
	assert.ok(renderedText(segments).includes("```bash\n"), `fence lost: ${renderedText(segments)}`);
});

test("inline code spans keep $-variables byte-for-byte", () => {
	const text = "Run `echo \"$base $scope\"` to verify.\n";
	const segments = buildParagraphSegments(text);
	assert.ok(
		segments.every((segment) => segment.kind === "markdown"),
		"inline code spans must never be cut into math segments",
	);
	const output = renderedText(segments);
	// pi-tui renders inline code with its own padding; assert on the span body
	assert.ok(output.includes('echo "$base $scope"'), `inline span mangled: ${output}`);
});

test("fenced \$\$ code stays intact across many fences in one paragraph", () => {
	const text = [
		"```bash",
		'echo "one $$"',
		"```",
		"",
		"Prose with $$E=mc^2$$ inline.",
		"",
		"```bash",
		"kill -0 $$",
		"```",
		"",
	].join("\n");
	const segments = buildParagraphSegments(text);
	const output = renderedText(segments);
	assert.ok(output.includes('echo "one $$"'), `first fence damaged: ${output}`);
	assert.ok(output.includes("kill -0 $$"), `second fence damaged: ${output}`);
	assert.ok(output.includes("E=mc") || output.includes("E = mc"), `prose math lost: ${output}`);
});

test("inline math converts to Unicode code spans while dollars in code/currency remain literal", () => {
	assert.equal(replaceInlineMath(String.raw`Use \(\alpha + \beta\) and $x_i^2$ here.`), "Use `α + β` and `x_i^2` here.");
	const protectedText = String.raw`Run \`echo "$base $scope"\` and pay $100$.`.replaceAll("\\`", "`");
	assert.equal(replaceInlineMath(protectedText), protectedText);
	const fenced = "```bash\necho '$x_i$'\n```\nOutside: $x_i$";
	assert.equal(replaceInlineMath(fenced), "```bash\necho '$x_i$'\n```\nOutside: `x_i`");
});

test("nested fractions, Greek symbols, roots, font groups, sets, and alignment become terminal text", () => {
	assert.equal(formatMathForDisplay(String.raw`\frac{\frac{a}{b}}{\sqrt{c}}`), "((a)/(b))/(√(c))");
	assert.equal(formatMathForDisplay(String.raw`\left(\alpha + \beta\right) \leq \mathbb{R}`), "(α + β) ≤ ℝ");
	assert.equal(formatMathForDisplay(String.raw`\begin{aligned}x &= \mathbf{a} \\ y &= \sqrt{b}\end{aligned}`), "x = a\ny = √(b)");
	assert.equal(formatMathForDisplay(String.raw`\alpha \\ \beta`, false), "α β");
	assert.equal(formatMathForDisplay(String.raw`\unknown{x} + \frac{a}`), String.raw`\unknownx + \fraca`, "unsupported/malformed commands keep upstream's conservative text fallback");
});

test("display delimiter environments and loose brackets split from surrounding prose", () => {
	for (const [open, close] of [["\\[", "\\]"], ["$$", "$$"], ["\\begin{equation}", "\\end{equation}"],
		["\\begin{equation*}", "\\end{equation*}"], ["\\begin{align}", "\\end{align}"],
		["\\begin{align*}", "\\end{align*}"], ["\\begin{aligned}", "\\end{aligned}"]]) {
		const segments = buildParagraphSegments(`Before\n${open}\n\\alpha + \\beta\n${close}\nAfter`);
		assert.deepEqual(segments.map((segment) => segment.kind), ["markdown", "math", "markdown"]);
		assert.deepEqual(segments[1], { kind: "math", raw: "\\alpha + \\beta" });
	}
	assert.deepEqual(buildParagraphSegments("[\nx = y\n]"), [{ kind: "math", raw: "x = y" }]);
	assert.deepEqual(buildParagraphSegments("[\nordinary words\n]"), [{ kind: "markdown", text: "[\nordinary words\n]" }]);
});

test("standalone math is normalized but prose documents and code spans never collapse", () => {
	assert.deepEqual(buildParagraphSegments(String.raw`\alpha + \beta`), [{ kind: "markdown", text: "α + β" }]);
	const paragraph = String.raw`The value is \alpha.` + "\n\nKeep this paragraph.";
	assert.deepEqual(buildParagraphSegments(paragraph), [{ kind: "markdown", text: paragraph }]);
	const inlineCode = "`" + String.raw`\frac{a}{b}` + "`";
	assert.deepEqual(buildParagraphSegments(inlineCode), [{ kind: "markdown", text: inlineCode }]);
	const fenced = "```tex\n" + String.raw`\alpha + \beta` + "\n```";
	assert.deepEqual(buildParagraphSegments(fenced), [{ kind: "markdown", text: fenced }]);
});

test("Magic Context prefixes are display-only and complete token scrubbing preserves ANSI escapes", () => {
	const text = "  §12§ §4§ First\r\n\t§3§ Next\nLiteral §9§ reference\n§not-a-tag§";
	assert.equal(stripTransientMagicContextTags(text), "First\r\nNext\nLiteral §9§ reference\n§not-a-tag§");
	assert.equal(scrubMagicContextForDisplay("\x1b[31m§1§Error §20§here\x1b[0m §not-a-tag§"), "\x1b[31mError here\x1b[0m §not-a-tag§");
	assert.equal(text, "  §12§ §4§ First\r\n\t§3§ Next\nLiteral §9§ reference\n§not-a-tag§", "input remains untouched");
});

test("tool display scrub clones only changed text blocks and never mutates content/details", () => {
	const text = { type: "text", text: "§8§ private prefix\n§4§ second" };
	const image = { type: "image", data: "unchanged" };
	const plain = { type: "text", text: "ordinary result" };
	const details = { fileEdits: [{ before: "§1§ stored", after: "§2§ stored" }] };
	const result = { content: [text, image, plain], details, isError: false };
	const display = sanitizeToolResultForDisplay(result);
	assert.notEqual(display, result);
	assert.notEqual(display.content, result.content);
	assert.notEqual(display.content[0], text);
	assert.equal(display.content[1], image);
	assert.equal(display.content[2], plain);
	assert.equal(display.details, details);
	const displayText = display.content[0];
	assert.ok("text" in displayText);
	assert.equal(displayText.text, "private prefix\nsecond");
	assert.equal(text.text, "§8§ private prefix\n§4§ second");
	assert.equal(sanitizeToolResultForDisplay({ content: [plain] }).content[0], plain);
	assert.equal(sanitizeToolResultForDisplay(display), display);
	assert.equal(sanitizeToolResultForDisplay(undefined), undefined);
	assert.equal(sanitizeToolResultForDisplay(42), 42);
});
