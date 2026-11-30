/** Pure text cases for the M1 ANSI/width/copy/path/branch extraction. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	alignTrailingMarkedLine, branchLead, clampLineWidth, CLIP_MARK, COPY_DROP_LINE, copySkip, copySkipCodeIndent,
	copyTextForLines, dirIcon, fileIcon, markedContinuationPrefix, padToWidth, removeCopySkipped, shortPath,
	stripAnsi, stripCopyMarks, stripForegroundAnsi, toneStatusLine, TRAILING_MARK, visibleWidth,
	withBranch, withFinalBranchBlock, wrapMarkedLine, WRAP_MARK,
} from "../../src/terminal-ui/render/text.ts";

const palette = { branchAnsi: "\x1b[38;2;72;72;72m", dimAnsi: "\x1b[38;2;100;100;100m", errorAnsi: "\x1b[31m" };

test("ANSI and private OSC markers have zero visible width while visible Unicode stays intact", () => {
	const value = `\x1b[31m你好\x1b[0m ${copySkip("● ")}😀`;
	assert.equal(visibleWidth(value), 9);
	assert.equal(stripAnsi(value), "你好 ● 😀");
	assert.equal(stripCopyMarks(copySkip("hello")), "hello");
	assert.equal(stripAnsi("\x1b]8;;https://example.test\x1b\\label\x1b]8;;\x1b\\"), "label");
});

test("copy payload excludes decoration rows, gutters, code indentation, and styles", () => {
	const lines = [
		`${COPY_DROP_LINE}╭···╮`,
		`${copySkip("● ")}\x1b[31mhello\x1b[0m  `,
		copySkipCodeIndent("    indented"),
		`${copySkip("│ ")}body${copySkip(" │")}`,
		`${COPY_DROP_LINE}╰···╯`,
	];
	assert.equal(copyTextForLines(lines), "hello\n  indented\nbody");
	assert.equal(removeCopySkipped(`a${copySkip("skip")}b`), "ab");
	assert.equal(removeCopySkipped(`a${copySkip("")}b`), "ab");
	assert.equal(copySkip(""), "");
});

test("explicit width/ceiling handles narrow, wide-character and invalid widths without overflow", () => {
	for (const width of [0, 1, 2, 3, 8]) {
		const line = padToWidth("你好😀long text", width);
		assert.equal(visibleWidth(line), width);
		assert.ok(visibleWidth(clampLineWidth("你好😀long text", width)) <= width);
	}
	assert.equal(visibleWidth(padToWidth("abc", 20, 4)), 4);
	assert.equal(padToWidth("abc", NaN), "");
	assert.equal(clampLineWidth("abc", -1), "");
});

test("path shortening is explicit, boundary-aware, and works for Windows paths on every platform", () => {
	assert.equal(shortPath("/project", "/project/src/file.ts"), "src/file.ts");
	assert.equal(shortPath("/project", "src/file.ts"), "src/file.ts");
	assert.equal(shortPath("C:\\project", "src\\file.ts"), "src\\file.ts");
	assert.equal(shortPath("/project", "/project"), ".");
	assert.equal(shortPath("/project", "/home/me/file.ts", "/home/me"), "~/file.ts");
	assert.equal(shortPath("/project", "/home/me-other/file.ts", "/home/me"), "/home/me-other/file.ts");
	assert.equal(shortPath("C:\\project", "C:\\project\\中文\\file.ts"), "中文\\file.ts");
	assert.equal(shortPath("C:\\project", "C:\\Users\\me\\file.ts", "C:\\Users\\me"), "~\\file.ts");
	assert.equal(shortPath("/project", ""), "");
});

test("bare branch connectors preserve upstream structure and continuation alignment", () => {
	assert.equal(stripAnsi(withBranch("Done\nnext", palette)).replaceAll(WRAP_MARK, ""), "  └ Done\n    next");
	assert.equal(stripAnsi(withBranch("Done\nnext", palette, false, true)).replaceAll(WRAP_MARK, ""), "  ├ Done\n  │ next");
	assert.equal(stripAnsi(withFinalBranchBlock("first\nmiddle\nlast", palette)).replaceAll(WRAP_MARK, ""), "  ├ first\n  │ middle\n  └ last");
	assert.equal(stripAnsi(markedContinuationPrefix("  ├ ", palette)), "  │ ");
	assert.equal(markedContinuationPrefix("  └ ", palette), "    ");
	assert.equal(stripAnsi(markedContinuationPrefix("  ├─ ", palette)), "  │  ");
});

test("wrapped/clipped branches never exceed very narrow or Unicode-width budgets", () => {
	const marked = branchLead("你好😀long text with words", true, palette);
	for (const width of [1, 2, 3, 4, 5, 10, 30]) {
		for (const line of wrapMarkedLine(marked, width, palette)) assert.ok(visibleWidth(line) <= width, `${width}: ${stripAnsi(line)}`);
		for (const line of wrapMarkedLine(marked.replace(WRAP_MARK, CLIP_MARK), width, palette)) assert.ok(visibleWidth(line) <= width);
	}
});

test("trailing status alignment reserves its suffix even when labels are clipped", () => {
	const line = alignTrailingMarkedLine(`A very long command${TRAILING_MARK}12 lines`, 20);
	assert.equal(visibleWidth(line), 20);
	assert.ok(line.endsWith("12 lines"));
	assert.equal(stripAnsi(alignTrailingMarkedLine(`abc${TRAILING_MARK}long suffix`, 3)), "lon");
});

test("foreground stripping keeps backgrounds/attributes and status toning does not hide errors", () => {
	assert.equal(stripForegroundAnsi("\x1b[1;38;2;10;20;30;48;5;10mvalue"), "\x1b[1;48;5;10mvalue");
	assert.equal(toneStatusLine("\x1b[31mError", palette), "\x1b[31mError");
	assert.ok(toneStatusLine("Done", palette).startsWith(palette.dimAnsi));
});

test("file/directory icons retain upstream glyphs and special names across path separators", () => {
	assert.equal(fileIcon("src/package.json"), fileIcon("C:\\project\\package.json"));
	assert.equal(fileIcon("README.MD"), fileIcon("readme.md"));
	assert.notEqual(fileIcon("file.ts"), fileIcon("file.py"));
	assert.ok(stripAnsi(fileIcon("unknown.extension")).trim());
	assert.ok(stripAnsi(dirIcon()).trim());
});
