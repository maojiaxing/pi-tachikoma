/** CC-05: pure diff data, atomic multi-edit localization and historical/apply_patch previews. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPatch } from "diff";
import {
	buildApplyPatchResultMeta, computeLocalizedEditDiffs, countDiffHunks, countFuzzyOccurrences,
	countLineBreaks, describeApplyPatchChange, extractApplyPatchFiles, findEditMatch,
	getEditOperations, getFirstChangedNewLine, lineNumberAtIndex, normalizeTextForFuzzyMatch,
	normalizeToLf, offsetParsedDiff, oldContentFromPatch, parseApplyPatchPreview,
	parseApplyPatchUpdateDiff, parseDiff, restoreLocalizedEditDiffs, stripBomText,
	summarizeEditOperations,
} from "../../src/terminal-ui/diff/model.ts";
import type { EditOperation, LocalizedEditDiff, SavedEditPreview } from "../../src/terminal-ui/diff/model.ts";

const rows = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `const row${from + i} = ${from + i};`);
const file = `${rows(0, 120).join("\n")}\n`;
const savedOf = (localized: LocalizedEditDiff[]): SavedEditPreview[] => localized.map((entry) => {
	assert.ok(entry.saved);
	return entry.saved;
});
const visible = (localized: LocalizedEditDiff[]): unknown => localized.map(({ diff, line }) => ({ diff, line }));

function applyAtomic(content: string, operations: readonly EditOperation[]): string {
	const matches = operations.map((operation) => ({ ...operation, index: content.indexOf(operation.oldText) })).sort((a, b) => b.index - a.index);
	for (const { index, oldText, newText } of matches) {
		assert.ok(index >= 0);
		content = `${content.slice(0, index)}${newText}${content.slice(index + oldText.length)}`;
	}
	return content;
}

test("parseDiff preserves upstream line types, 1-based numbers, counts and character budget", () => {
	const diff = parseDiff("before\nold\nafter\n", "before\nnew\nextra\nafter\n");
	assert.deepEqual(diff, {
		lines: [
			{ type: "ctx", oldNum: 1, newNum: 1, content: "before" },
			{ type: "del", oldNum: 2, newNum: null, content: "old" },
			{ type: "add", oldNum: null, newNum: 2, content: "new" },
			{ type: "add", oldNum: null, newNum: 3, content: "extra" },
			{ type: "ctx", oldNum: 3, newNum: 4, content: "after" },
		], added: 2, removed: 1, chars: "before\nold\nafter\n".length + "before\nnew\nextra\nafter\n".length,
	});
	assert.deepEqual(parseDiff("same", "same"), { lines: [], added: 0, removed: 0, chars: 8 });
	assert.equal(countDiffHunks(parseDiff("", "")), 0);
});

test("parseDiff supports new/write/deletion, omitted EOF metadata and separated hunks", () => {
	assert.deepEqual(parseDiff("", "first\nsecond\n").lines.map(({ type, newNum }) => ({ type, newNum })), [
		{ type: "add", newNum: 1 }, { type: "add", newNum: 2 },
	]);
	assert.equal(parseDiff("one\ntwo", "").removed, 2);
	assert.ok(parseDiff("old", "new").lines.every((line) => !line.content.includes("No newline")));
	const diff = parseDiff(file, file.replace("row10 = 10", "row10 = 1000").replace("row90 = 90", "row90 = 9000"), 0);
	assert.equal(countDiffHunks(diff), 2);
	assert.deepEqual(diff.lines.find((line) => line.type === "sep"), { type: "sep", oldNum: null, newNum: 79, content: "" });
});

test("edit input normalizes camel/snake spellings and rejects malformed/no-op entries", () => {
	assert.deepEqual(getEditOperations({ old_text: "old", new_text: "new" }), [{ oldText: "old", newText: "new" }]);
	assert.deepEqual(getEditOperations({ edits: [null, 5, { oldText: "" }, { oldText: "same", newText: "same" }, { old_text: "erase" }, { oldText: "x", old_text: "ignored", newText: "y" }] }), [
		{ oldText: "erase", newText: "" }, { oldText: "x", newText: "y" },
	]);
	for (const input of [undefined, null, "text", [], { newText: "insert" }]) assert.deepEqual(getEditOperations(input), []);
	const summary = summarizeEditOperations([{ oldText: "a\nb\n", newText: "c\n" }, { oldText: "x", newText: "y\nz" }]);
	assert.equal(summary.totalAdded, 3);
	assert.equal(summary.totalRemoved, 3);
	assert.equal(summary.totalHunks, 2);
	assert.equal(summary.totalLines, summary.diffs.reduce((total, diff) => total + diff.lines.length, 0));
	assert.equal(summary.summary, "+3 -3");
	assert.equal(summarizeEditOperations([]).summary, "no changes");
});

test("LF/BOM and fuzzy normalization preserve matching rules without mutating input", () => {
	assert.equal(normalizeToLf("a\r\nb\rc\n"), "a\nb\nc\n");
	assert.equal(stripBomText("\uFEFFtext\uFEFF"), "text\uFEFF");
	assert.equal(stripBomText("text"), "text");
	assert.equal(normalizeTextForFuzzyMatch("ａｂｃ ‘one’ “two” —\u00a0x  \nline\t"), "abc 'one' \"two\" - x\nline");
	assert.deepEqual(findEditMatch("xx exact yy", "exact"), { found: true, index: 3, matchLength: 5, usedFuzzyMatch: false });
	assert.deepEqual(findEditMatch("xx ‘old’  \n", "'old'\n"), { found: true, index: 3, matchLength: 6, usedFuzzyMatch: true });
	assert.deepEqual(findEditMatch("abc", "missing"), { found: false, index: -1, matchLength: 0, usedFuzzyMatch: false });
	assert.equal(countFuzzyOccurrences("‘x’\n'x'\n", "'x'"), 2);
	assert.equal(countFuzzyOccurrences("abc", ""), 0);
});

test("atomic multi-edits use original positions and accumulated new-line deltas, retaining input order", () => {
	const operations = [
		{ oldText: "const row90 = 90;", newText: "const row90 = 9000;" },
		{ oldText: "const row10 = 10;", newText: "const row10 = 1000;\nconst added = 1;" },
		{ oldText: "const row50 = 50;\n", newText: "" },
	];
	const localized = computeLocalizedEditDiffs(file, operations);
	assert.ok(localized);
	assert.deepEqual(savedOf(localized), [{ oldLine: 91, newLine: 91 }, { oldLine: 11, newLine: 11 }, { oldLine: 51, newLine: 52 }]);
	assert.equal(localized[0].line, 91);
	assert.equal(localized[1].line, 11);
	const reversed = computeLocalizedEditDiffs(file, [...operations].reverse());
	assert.ok(reversed);
	assert.deepEqual(visible(reversed.reverse()), visible(localized));
	assert.equal(computeLocalizedEditDiffs("original", [{ oldText: "original", newText: "intermediate" }, { oldText: "intermediate", newText: "final" }]), null, "an edit cannot match text introduced by another atomic edit");
});

test("adjacent and same-line edits are atomic, while separate calls use sequential snapshots", () => {
	const operations = [{ oldText: "left", newText: "LEFT\nmore" }, { oldText: "right", newText: "RIGHT" }];
	const localized = computeLocalizedEditDiffs("leftright\ntail", operations);
	assert.ok(localized);
	assert.deepEqual(savedOf(localized), [{ oldLine: 1, newLine: 1 }, { oldLine: 1, newLine: 2 }]);
	assert.equal(localized[1].line, 2);
	const first = { oldText: "head", newText: "head\ninserted" };
	const second = { oldText: "tail", newText: "TAIL" };
	assert.equal(computeLocalizedEditDiffs("head\ntail", [second])?.[0].line, 2);
	assert.equal(computeLocalizedEditDiffs(applyAtomic("head\ntail", [first]), [second])?.[0].line, 3);
});

test("localization is all-or-nothing for missing, repeated, overlapping and fuzzy-ambiguous matches", () => {
	for (const [content, operations] of [
		["a\nb", [{ oldText: "a", newText: "A" }, { oldText: "missing", newText: "B" }]],
		["same same", [{ oldText: "same", newText: "one" }]],
		["abcdef", [{ oldText: "abc", newText: "one" }, { oldText: "bcde", newText: "two" }]],
		["'x'\n‘x’", [{ oldText: "'x'", newText: "'y'" }]],
		["aaa", [{ oldText: "aa", newText: "b" }]],
	] satisfies Array<[string, EditOperation[]]>) assert.equal(computeLocalizedEditDiffs(content, operations), null);
	assert.equal(computeLocalizedEditDiffs(undefined, [{ oldText: "a", newText: "b" }]), null);
	assert.equal(computeLocalizedEditDiffs("a", []), null);
	assert.equal(computeLocalizedEditDiffs("a", [{ oldText: "", newText: "b" }]), null);
});

test("localization normalizes CRLF and BOM, saves actual fuzzy replacement text and replays it", () => {
	const operations = [{ oldText: "const x = ‘old’;\r\nnext", newText: "const x = 'new';\r\nnext\r\nextra" }];
	const content = "\uFEFFheader\r\nconst x = 'old';  \r\nnext\r\ntail\r\n";
	const localized = computeLocalizedEditDiffs(content, operations);
	assert.ok(localized);
	assert.equal(localized[0].line, 2);
	assert.deepEqual(localized[0].saved, { oldLine: 2, newLine: 2, oldText: "const x = 'old';\nnext" });
	assert.ok(localized[0].diff.lines.every((line) => !line.content.includes("\r")));
	assert.deepEqual(visible(restoreLocalizedEditDiffs(savedOf(localized), operations)!), visible(localized));
});

test("fuzzy localization uses normalized indices after trimmed and NFKC-expanded prefixes", () => {
	const content = "prefix   \nﬃ ‘old’\nexact  \n";
	const operations = Object.freeze([
		Object.freeze({ oldText: "'old'", newText: "'new'\nextra" }),
		Object.freeze({ oldText: "exact  ", newText: "changed" }),
	]);
	const localized = computeLocalizedEditDiffs(content, operations);
	assert.ok(localized);
	assert.equal(localized[0].line, 2);
	assert.deepEqual(savedOf(localized), [{ oldLine: 2, newLine: 2 }, { oldLine: 3, newLine: 4, oldText: "exact" }]);
	assert.equal(localized[1].diff.lines[0].content, "exact");
	assert.deepEqual(visible(restoreLocalizedEditDiffs(savedOf(localized), operations)!), visible(localized));
});

test("saved previews replay identical data after the caller's file changes or is deleted", () => {
	const operations = [{ oldText: "const row40 = 40;", newText: "const row40 = 4000;\nconst extra = true;" }];
	let callerContent: string | undefined = file;
	const localized = computeLocalizedEditDiffs(callerContent, operations);
	assert.ok(localized);
	const saved = JSON.parse(JSON.stringify(savedOf(localized))) as unknown;
	for (const replacement of [applyAtomic(file, operations), "unrelated new file", undefined]) {
		callerContent = replacement;
		assert.deepEqual(visible(restoreLocalizedEditDiffs(saved, operations)!), visible(localized));
	}
	assert.equal(localized[0].line, 41);
});

test("malformed historical preview data is rejected atomically, not thrown or partially restored", () => {
	const operations = [{ oldText: "x", newText: "y" }];
	for (const saved of [undefined, {}, [], [null], [5], [{}], [{ oldLine: 0, newLine: 1 }], [{ oldLine: 1, newLine: NaN }], [{ oldLine: 1.5, newLine: 1 }], [{ oldLine: 1, newLine: 1, oldText: 2 }]]) {
		assert.equal(restoreLocalizedEditDiffs(saved, operations), null);
	}
	assert.equal(restoreLocalizedEditDiffs([{ oldLine: 1, newLine: 1 }, null], [...operations, ...operations]), null);
	assert.equal(restoreLocalizedEditDiffs(Array(1), operations), null);
	assert.deepEqual(restoreLocalizedEditDiffs([], []), []);
});

test("line helpers and immutable offsets preserve hunk gaps and locate adds/replacements/deletions", () => {
	assert.equal(lineNumberAtIndex("a\nb\nc", -3), 1);
	assert.equal(lineNumberAtIndex("a\nb\nc", 2), 2);
	assert.equal(lineNumberAtIndex("a\nb\nc", 999), 3);
	assert.equal(countLineBreaks("a\nb\n"), 2);
	const diff = parseDiff(file, file.replace("row10 = 10", "row10 = 100").replace("row90 = 90", "row90 = 900"), 0);
	const snapshot = JSON.stringify(diff);
	const offset = offsetParsedDiff(diff, 10, 20);
	assert.equal(offset.lines[0].oldNum, 21);
	assert.equal(offset.lines[1].newNum, 31);
	assert.deepEqual(offset.lines[2], diff.lines[2]);
	assert.equal(JSON.stringify(diff), snapshot);
	assert.equal(offsetParsedDiff(parseDiff("old", "new"), 4).lines[1].newNum, 5);
	assert.equal(getFirstChangedNewLine(parseDiff("before\nold\nafter", "before\nafter")), 2);
	assert.equal(getFirstChangedNewLine(parseDiff("old", "")), 1);
	assert.equal(getFirstChangedNewLine(parseDiff("", "new")), 1);
	assert.equal(getFirstChangedNewLine(parseDiff("same", "same")), 0);
});

const legacyCases: Array<[string, EditOperation[], number]> = [
	["single edit", [{ oldText: "const row40 = 40;", newText: "const row40 = 4000;\nconst extra = true;" }], 41],
	["multi-edit with new-line shifts", [{ oldText: "const row90 = 90;", newText: "const row90 = 9000;" }, { oldText: "const row10 = 10;", newText: "const row10 = 1000;\nconst added = 1;" }], 92],
	["mid-line", [{ oldText: "row40 = 40", newText: "row40 = 4000" }], 41],
	["deletion", [{ oldText: "const row40 = 40;\n", newText: "" }], 41],
	["long oldText beyond patch context", [{ oldText: rows(50, 69).join("\n"), newText: rows(50, 69).join("\n").replace("row59 = 59", "row59 = 5900") }], 60],
	["long mid-line oldText", [{ oldText: ["= 58;", ...rows(59, 75)].join("\n"), newText: ["= 58;", ...rows(59, 75)].join("\n").replace("row60 = 60", "row60 = 6000") }], 61],
	["two separate changes", [{ oldText: rows(40, 70).join("\n"), newText: rows(40, 70).join("\n").replace("row42 = 42", "row42 = 4200").replace("row66 = 66", "row66 = 6600") }], 43],
	["append after long unchanged tail", [{ oldText: rows(108, 120).join("\n"), newText: `${rows(108, 120).join("\n")}\nconst appended = true;` }], 121],
];
for (const [name, operations, firstLine] of legacyCases) {
	test(`oldContentFromPatch replays legacy ${name} without a current file`, () => {
		const patch = createPatch("file.ts", file, applyAtomic(file, operations), "", "", { context: 4 });
		const reconstructed = oldContentFromPatch(patch, operations);
		assert.ok(reconstructed.includes("\u0000"), "unknown lines cannot accidentally match an operation");
		const live = computeLocalizedEditDiffs(file, operations);
		const historical = computeLocalizedEditDiffs(undefined, operations, patch);
		assert.ok(live);
		assert.ok(historical);
		assert.equal(historical[0].line, firstLine);
		assert.deepEqual(visible(historical), visible(live));
		assert.equal(computeLocalizedEditDiffs("changed/deleted file ignored", operations, patch)?.[0].line, firstLine);
	});
}

test("legacy fuzzy patch context is reconstructed and unmatched/invalid patches fail safely", () => {
	const source = file.replace("const row59 = 59;", "const row59 = 59;  ");
	const operations = [{ oldText: rows(50, 70).join("\n"), newText: rows(50, 70).join("\n").replace("row60 = 60", "row60 = 6000") }];
	const after = source.replace(rows(50, 70).join("\n").replace("const row59 = 59;", "const row59 = 59;  "), operations[0].newText);
	const patch = createPatch("file.ts", source, after, "", "", { context: 4 });
	const historical = computeLocalizedEditDiffs(undefined, operations, patch);
	assert.ok(historical);
	assert.equal(historical[0].line, 61);
	assert.deepEqual(visible(historical), visible(computeLocalizedEditDiffs(source, operations)!));
	assert.equal(computeLocalizedEditDiffs(undefined, [{ oldText: "unrelated", newText: "new" }], patch), null);
	assert.equal(computeLocalizedEditDiffs(undefined, operations, "not a patch"), null);
});

test("apply_patch parses add/delete/update/move and plain descriptions/metadata without I/O", () => {
	const patch = ["*** Begin Patch", "*** Add File: new.ts", "+const added = 1;", "+", "*** Delete File: gone.txt", "-old", "*** Update File: old.ts", "*** Move to: renamed.tsx", "@@ -2,2 +2,3 @@", " stable", "-old", "+new", "+extra", "*** End of File", "*** End Patch"].join("\r\n");
	assert.deepEqual(extractApplyPatchFiles(patch), ["new.ts", "gone.txt", "old.ts"]);
	const preview = parseApplyPatchPreview(patch, (path) => `shown/${path}`);
	assert.equal(preview.changes.length, 3);
	const [add, remove, update] = preview.changes;
	assert.equal(describeApplyPatchChange(add), "Create shown/new.ts");
	assert.equal(describeApplyPatchChange(remove), "Delete shown/gone.txt");
	assert.equal(describeApplyPatchChange(update), "Rename shown/old.ts → shown/renamed.tsx");
	assert.equal(add.language, "typescript");
	assert.equal(update.language, "tsx");
	assert.equal(update.moveTo, "renamed.tsx");
	assert.equal(update.line, 3);
	assert.equal(update.diff.added, 2);
	assert.equal(update.diff.removed, 1);
	assert.ok(update.diff.lines.every((line) => !line.content.startsWith("***")));
	assert.equal(preview.totalAdded, 3);
	assert.equal(preview.totalRemoved, 2);
	assert.equal(preview.totalHunks, 3);
	assert.equal(preview.totalLines, preview.changes.reduce((sum, change) => sum + change.diff.lines.length, 0));
	assert.equal(preview.summary, "+3 -2");
	assert.deepEqual(buildApplyPatchResultMeta(preview), {
		changeCount: 3, totalAdded: 3, totalRemoved: 2, totalHunks: 3, totalLines: preview.totalLines,
		firstChange: { displayPath: "shown/new.ts", kind: "add", hunks: 1, line: 1, added: 1, removed: 0 },
	});
});

test("apply_patch unnumbered hunks infer original/new positions sequentially from explicit CRLF/BOM source", () => {
	const body = ["@@ first", " before", "-old", "+new", "+inserted", "@@ second", " tail", "-last", "+done", "\\ No newline at end of file"];
	const source = "\uFEFFintro\r\nbefore\r\nold\r\nseparate\r\ntail\r\nlast\r\n";
	const diff = parseApplyPatchUpdateDiff(body, source);
	assert.equal(countDiffHunks(diff), 2);
	assert.deepEqual(diff.lines.filter((line) => line.type === "add").map((line) => line.newNum), [3, 4, 7]);
	assert.deepEqual(diff.lines.filter((line) => line.type === "del").map((line) => line.oldNum), [3, 6]);
	const preview = parseApplyPatchPreview(["*** Begin Patch", "*** Update File: file.ts", ...body, "*** End Patch"].join("\n"), undefined, { "file.ts": source });
	assert.deepEqual(preview.changes[0].diff, diff);
	assert.equal(describeApplyPatchChange(preview.changes[0]), "Update file.ts");
	const unknown = parseApplyPatchUpdateDiff(body);
	assert.ok(unknown.lines.filter((line) => line.type !== "sep").every((line) => line.oldNum === null && line.newNum === null));
});

test("legacy patch reconstruction does not invent uniquely positioned context for ambiguous oldText", () => {
	const patch = "--- a/file\n+++ b/file\n@@ -10,1 +10,1 @@\n-x\n+y\n@@ -20,1 +20,1 @@\n-x\n+y\n";
	const operations = [{ oldText: "missing\nx\nmissing", newText: "replacement" }];
	const content = oldContentFromPatch(patch, operations);
	assert.equal(content.split("\n")[9], "x");
	assert.equal(content.split("\n")[8], "\u0000");
	assert.equal(computeLocalizedEditDiffs(undefined, operations, patch), null);
});

test("apply_patch moves without edits, preserves payload prefixes and does not mutate source snapshots", () => {
	const snapshots = Object.freeze({ "old.ts": "unchanged\n", "old.txt": "old\n" });
	const preview = parseApplyPatchPreview("*** Begin Patch\n*** Update File: old.ts\n*** Move to: folder/new.PY\n*** Add File: plus.txt\n++literal plus\n+\\ No newline at end of file\n*** Delete File: old.txt\n-old\n*** End Patch\n", undefined, snapshots);
	assert.equal(preview.changes[0].language, "python");
	assert.equal(preview.changes[0].hunks, 0);
	assert.equal(preview.changes[0].line, 0);
	assert.equal(describeApplyPatchChange(preview.changes[0]), "Rename old.ts → folder/new.PY");
	assert.deepEqual(preview.changes[1].diff.lines.map((line) => line.content), ["+literal plus", "\\ No newline at end of file"]);
	assert.equal(preview.changes[2].diff.removed, 1);
	assert.equal(snapshots["old.ts"], "unchanged\n");
});

test("apply_patch handles numbered/body-only/missing hunks, deduplication and header-only deletion snapshots", () => {
	const numbered = parseApplyPatchUpdateDiff(["@@ -10 +20 @@", "-old", "+new", "@@ -50 +61 @@", "-second", "+third"]);
	assert.deepEqual(numbered.lines.filter((line) => line.type === "add").map((line) => line.newNum), [20, 61]);
	assert.equal(countDiffHunks(numbered), 2);
	const bodyOnly = parseApplyPatchUpdateDiff(["-old", "+new"], "before\nold\nafter");
	assert.equal(bodyOnly.lines[0].oldNum, 2);
	assert.equal(bodyOnly.lines[1].newNum, 2);
	assert.deepEqual(parseApplyPatchUpdateDiff(["@@ empty", "*** End of File"]).lines, []);
	assert.equal(parseApplyPatchUpdateDiff(["@@ missing", "-not found", "+new"], "other").lines[0].oldNum, null);
	assert.deepEqual(extractApplyPatchFiles("*** Update File: a\n*** Add File: a\n*** Delete File: b\n*** Move to: c"), ["a", "b"]);
	const deletion = "*** Begin Patch\n*** Delete File: gone.txt\n*** End Patch";
	assert.equal(parseApplyPatchPreview(deletion).changes[0].diff.removed, 0);
	assert.equal(parseApplyPatchPreview(deletion, undefined, { "gone.txt": "one\ntwo\n" }).changes[0].diff.removed, 2);
	const empty = parseApplyPatchPreview("");
	assert.deepEqual(empty, { changes: [], totalAdded: 0, totalRemoved: 0, totalHunks: 0, totalLines: 0, summary: "no changes" });
	assert.equal(buildApplyPatchResultMeta(empty).firstChange, undefined);
});
