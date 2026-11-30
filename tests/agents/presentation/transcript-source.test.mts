import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, rename, rm, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { sanitizeTranscriptText, WorkflowTranscriptSource, type TranscriptSourceOptions } from "../../../src/agents/presentation/workflow/transcript-source.ts";

function entry(message: unknown): string { return JSON.stringify({ type: "message", message }); }
function text(value: string): string { return entry({ role: "assistant", content: [{ type: "text", text: value }] }); }
function call(id: string | undefined, name: string, args: unknown = {}): string {
	return entry({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
}
function result(id: string, value: string, isError = false): string {
	return entry({ role: "toolResult", toolCallId: id, content: [{ type: "text", text: value }], isError });
}
async function fixture(t: TestContext, contents?: string | Buffer, options?: TranscriptSourceOptions) {
	const directory = await mkdtemp(join(tmpdir(), "pi-transcript-source-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, "session.jsonl");
	if (contents !== undefined) await writeFile(path, contents);
	return { path, directory, source: new WorkflowTranscriptSource(path, options) };
}

test("loads Pi session records, prompt, tool activity and latest assistant outcome", async (t) => {
	const { source, path } = await fixture(t, [
		JSON.stringify({ type: "session", version: 3, id: "session-id" }),
		entry({ role: "user", content: [{ type: "image", data: "ignored" }, { type: "text", text: "  inspect routes  " }] }),
		entry({ role: "user", content: "not the original prompt" }),
		entry({ role: "assistant", content: [{ type: "thinking", thinking: "not displayed" }, { type: "text", text: "First thought\nMore context" }] }),
		call("read-1", "read", { path: "src/auth.ts" }), result("read-1", "file content\nline two"),
		text("Final answer"),
	].join("\n") + "\n");
	assert.equal(source.snapshot().status, "unloaded");
	const snapshot = await source.refresh();
	assert.equal(snapshot.status, "ready");
	assert.equal(snapshot.path, resolve(path));
	assert.equal(snapshot.prompt, "inspect routes");
	assert.deepEqual(snapshot.outcome, { kind: "text", text: "Final answer", truncated: false });
	assert.equal(snapshot.activityCount, 3);
	assert.equal(snapshot.toolCallCount, 1);
	assert.equal(snapshot.invalidLines, 0);
	assert.equal(snapshot.pendingBytes, 0);
	assert.deepEqual(snapshot.activity[0], { kind: "text", head: "First thought", body: ["More context"], truncated: false });
	assert.deepEqual(snapshot.activity[1], { kind: "tool", toolCallId: "read-1", toolName: "read", head: "read(src/auth.ts)",
		body: ["file content", "line two"], truncated: false, settled: true, isError: false });
	assert.equal(snapshot.load?.mode, "full");
	assert.equal(snapshot.load?.parsedLines, 7);
	assert.equal(snapshot.version?.contentHash.length, 64);
});

test("append refresh parses only new lines, settles old calls, and preserves cached snapshots", async (t) => {
	const prefix = Array.from({ length: 60 }, (_, index) => call(`call-${index}`, "read", { path: `file-${index}` })).join("\n") + "\n";
	const { source, path } = await fixture(t, prefix);
	const before = await source.refresh();
	assert.equal(before.load?.parsedLines, 60);
	await appendFile(path, result("call-0", "finished") + "\n" + text("done") + "\n");
	const after = await source.refresh();
	assert.equal(after.load?.mode, "append");
	assert.equal(after.load?.parsedLines, 2);
	assert.equal(after.activityCount, 61);
	assert.equal(after.activity[0].settled, true);
	assert.deepEqual(after.activity[0].body, ["finished"]);
	assert.equal(before.activity[0].settled, false, "previous snapshots must not change when results arrive");
	assert.equal(before.activityCount, 60);
	assert.equal(after.revision, before.revision + 1);
	assert.strictEqual(await source.refresh(), after, "unchanged content/metadata reuses the same snapshot");
	assert.strictEqual(source.snapshot(), after);
});

test("coalesces concurrent refreshes into one promise and revision", async (t) => {
	const { source } = await fixture(t, text("answer") + "\n", { chunkSize: 1 });
	const first = source.refresh();
	const second = source.refresh();
	assert.strictEqual(first, second);
	assert.strictEqual(await first, await second);
	assert.equal(source.snapshot().revision, 1);
});

test("partial trailing records become visible only after completion and UTF-8 spans chunks and refreshes", async (t) => {
	const line = Buffer.from(text("你好 🌍 café"));
	const unicodeStart = line.indexOf(Buffer.from("你"));
	const split = unicodeStart + 1;
	const { source, path } = await fixture(t, line.subarray(0, split), { chunkSize: 1 });
	const partial = await source.refresh();
	assert.equal(partial.activityCount, 0);
	assert.equal(partial.pendingBytes, split);
	assert.equal(partial.invalidLines, 0);
	await appendFile(path, line.subarray(split));
	const eof = await source.refresh();
	assert.equal(eof.activityCount, 1, "valid EOF records do not require a newline");
	assert.equal(eof.activity[0].head, "你好 🌍 café");
	assert.equal(eof.load?.mode, "append");
	assert.equal(eof.pendingBytes, line.length);
	await appendFile(path, "\n" + text("next") + "\n");
	const completed = await source.refresh();
	assert.deepEqual(completed.activity.map((item) => item.head), ["你好 🌍 café", "next"]);
	assert.equal(completed.pendingBytes, 0);
	assert.equal(completed.invalidLines, 0);
});

test("a provisional EOF record can become invalid without retaining stale activity", async (t) => {
	const { source, path } = await fixture(t, text("provisional"));
	const before = await source.refresh();
	assert.equal(before.activityCount, 1);
	await appendFile(path, "garbage\n" + text("valid") + "\n");
	const after = await source.refresh();
	assert.deepEqual(after.activity.map((item) => item.head), ["valid"]);
	assert.equal(after.invalidLines, 1);
	assert.equal(before.activity[0].head, "provisional");
});

test("truncation resets all records, pending bytes, pairing and outcome", async (t) => {
	const { source, path } = await fixture(t, [call("old", "read"), result("old", "old output"), text("old outcome"), '{"type":"mess'].join("\n"));
	const before = await source.refresh();
	assert.ok(before.pendingBytes > 0);
	await writeFile(path, call("new", "write") + "\n");
	const after = await source.refresh();
	assert.equal(after.load?.mode, "full");
	assert.equal(after.activityCount, 1);
	assert.equal(after.toolCallCount, 1);
	assert.equal(after.activity[0].head, "write");
	assert.equal(after.activity[0].settled, false);
	assert.equal(after.outcome, undefined);
	assert.equal(after.prompt, undefined);
	assert.equal(after.pendingBytes, 0);
	await writeFile(path, "");
	const empty = await source.refresh();
	assert.equal(empty.status, "ready");
	assert.deepEqual(empty.activity, []);
	assert.equal(empty.outcome, undefined);
});

test("same-length edits with restored mtime invalidate the content version", async (t) => {
	const initial = text("old answer") + "\n";
	const edited = text("new answer") + "\n";
	assert.equal(Buffer.byteLength(initial), Buffer.byteLength(edited));
	const { source, path } = await fixture(t, initial);
	const before = await source.refresh();
	const times = await stat(path);
	await writeFile(path, edited);
	await utimes(path, times.atime, times.mtime);
	const after = await source.refresh();
	assert.equal(after.load?.mode, "full");
	assert.notEqual(after.version?.contentHash, before.version?.contentHash);
	assert.equal(after.version?.size, before.version?.size);
	assert.equal(after.outcome?.text, "new answer");
	assert.equal(before.outcome?.text, "old answer");
});

test("compaction followed by growth does not get mistaken for an append", async (t) => {
	const { source, path } = await fixture(t, text("old") + "\n" + call("removed", "read") + "\n");
	await source.refresh();
	await writeFile(path, text("compacted summary") + "\n" + Array.from({ length: 4 }, (_, index) => call(`new-${index}`, "write", { path: `new-${index}` })).join("\n") + "\n");
	const after = await source.refresh();
	assert.equal(after.load?.mode, "full");
	assert.equal(after.toolCallCount, 4);
	assert.equal(after.outcome?.text, "compacted summary");
	assert.ok(after.activity.every((item) => item.toolCallId !== "removed"));
});

test("atomic replacement changes file identity even with the same length and timestamp", async (t) => {
	const { source, path, directory } = await fixture(t, text("before") + "\n");
	const before = await source.refresh();
	const times = await stat(path);
	const replacement = join(directory, "replacement.jsonl");
	await writeFile(replacement, text("after!") + "\n");
	await utimes(replacement, times.atime, times.mtime);
	await rename(replacement, path);
	const after = await source.refresh();
	assert.equal(after.version?.size, before.version?.size);
	assert.notEqual(after.version?.identity, before.version?.identity);
	assert.equal(after.load?.mode, "full");
	assert.equal(after.outcome?.text, "after!");
});

test("metadata changes publish a new version without reparsing complete records", async (t) => {
	const { source, path } = await fixture(t, text("same") + "\n");
	const before = await source.refresh();
	await utimes(path, new Date(), new Date(Date.now() + 60_000));
	const after = await source.refresh();
	assert.equal(after.load?.mode, "metadata");
	assert.equal(after.load?.parsedLines, 0);
	assert.equal(after.version?.contentHash, before.version?.contentHash);
	assert.notEqual(after.version?.mtimeNs, before.version?.mtimeNs);
	assert.deepEqual(after.activity, before.activity);
});

test("pairs by id, including late/out-of-order and failed results; drops orphans and preserves anonymous calls", async (t) => {
	const { source, path } = await fixture(t, [
		result("orphan", "not shown"), result("early", "arrived first"),
		call("first", "bash", { command: "echo first" }), call("second", "read", { path: "missing" }),
		call("early", "grep", { path: "src", pattern: "needle" }), call(undefined, "legacy", {}),
		result("second", "ENOENT", true), result("first", "ok"),
	].join("\n") + "\n");
	const snapshot = await source.refresh();
	assert.equal(snapshot.activityCount, 4);
	assert.deepEqual(snapshot.activity.map((item) => item.head), ["bash(echo first)", "read(missing)", "grep(needle)", "legacy"]);
	assert.deepEqual(snapshot.activity.map((item) => item.body), [["ok"], ["ENOENT"], ["arrived first"], []]);
	assert.deepEqual(snapshot.activity.map((item) => item.settled), [true, true, true, false]);
	assert.equal(snapshot.activity[1].isError, true);
	await appendFile(path, result("second", "recovered", false) + "\n");
	const updated = await source.refresh();
	assert.deepEqual(updated.activity[1].body, ["recovered"]);
	assert.equal(updated.activity[1].isError, false);
	assert.equal(snapshot.activity[1].isError, true);
});

test("structured outcomes require a successful result and outrank assistant prose", async (t) => {
	const { source, path } = await fixture(t, [
		text("fallback"), call("failed", "StructuredOutput", { value: { accepted: false } }), result("failed", "validation failed", true),
		call("valid", "StructuredOutput", { value: { ok: true, routes: 3, nested: [null, "\u001b[31mclean\u001b[0m"] } }),
	].join("\n") + "\n");
	const pending = await source.refresh();
	assert.equal(pending.outcome?.kind, "text");
	assert.equal(pending.outcome?.text, "fallback");
	await appendFile(path, result("valid", "Structured result recorded. Finish this turn.") + "\n" + text("RESULT_RECORDED") + "\n");
	const after = await source.refresh();
	assert.equal(after.outcome?.kind, "structured");
	if (after.outcome?.kind !== "structured") assert.fail("expected structured output");
	assert.deepEqual(after.outcome.value, { ok: true, routes: 3, nested: [null, "clean"] });
	assert.equal(after.outcome.text, JSON.stringify(after.outcome.value, undefined, 2));
	assert.equal(after.activity.at(-1)?.head, "RESULT_RECORDED");
	assert.ok(Object.isFrozen(after.outcome.value));
	assert.ok(Object.isFrozen((after.outcome.value as { nested: unknown[] }).nested));
});

test("structured false/null values, direct arguments and out-of-order completion are supported", async (t) => {
	const { source, path } = await fixture(t, [
		call("old", "StructuredOutput", { value: false }), call("new", "StructuredOutput", { value: null }),
		result("new", "ok"), result("old", "ok"),
	].join("\n") + "\n");
	let snapshot = await source.refresh();
	assert.equal(snapshot.outcome?.kind, "structured");
	if (snapshot.outcome?.kind !== "structured") assert.fail("expected structured output");
	assert.equal(snapshot.outcome.value, null, "the newest successful call wins, not the latest result arrival");
	await appendFile(path, result("direct", "ok") + "\n" + call("direct", "StructuredOutput", { answer: "direct args" }) + "\n");
	snapshot = await source.refresh();
	if (snapshot.outcome?.kind !== "structured") assert.fail("expected structured output");
	assert.deepEqual(snapshot.outcome.value, { answer: "direct args" });
});

test("sanitizes ANSI CSI/OSC, escape strings and unsafe controls without losing UTF-8 or line breaks", () => {
	const input = "\u001b[31mred\u001b[0m \u001b]8;;https://example.com\u0007link\u001b]8;;\u001b\\\n"
		+ "\u001b]0;unsafe title\u001b\\你好\r\tworld\u0000\u0008\u000b\u001bPignored\u001b\\\u007f\u0085"
		+ "\u009b32mC1\u009b0m\u009d0;title\u009c\u001b[2J";
	assert.equal(sanitizeTranscriptText(input), "red link\n你好   worldC1");
	assert.equal(sanitizeTranscriptText("keep\u001b]unfinished title"), "keep");
	assert.equal(sanitizeTranscriptText("safe\u001b7\u001b(Btext\u0007"), "safetext");
});

test("sanitizes every exported text surface and retains raw tool ids for correct pairing", async (t) => {
	const { source } = await fixture(t, [
		entry({ role: "user", content: "\u001b[31mPrompt\u001b[0m\ttext" }),
		text("\u001b]0;title\u0007Heading\nbody\r\u0000"),
		call("id\u0000", "\u001b[31mread\u001b[0m", { path: "a\tfile\nname" }), result("id\u0000", "\u001b[2Jresult\u001b]0;title\u0007\r"),
	].join("\n") + "\n");
	const snapshot = await source.refresh();
	assert.equal(snapshot.prompt, "Prompt   text");
	assert.equal(snapshot.outcome?.text, "Heading\nbody");
	assert.equal(snapshot.activity[1].head, "read(a file name)");
	assert.equal(snapshot.activity[1].toolName, "read");
	assert.equal(snapshot.activity[1].toolCallId, "id");
	assert.equal(snapshot.activity[1].settled, true);
	assert.deepEqual(snapshot.activity[1].body, ["result"]);
});

test("expanded activity, headings, prompt and outcome previews are bounded", async (t) => {
	const { source } = await fixture(t, [
		entry({ role: "user", content: "abcdefghijklmnop" }),
		text("omitted"), call("tool", "bash", { command: "abcdefghijklmnop" }), result("tool", "1\n2\n3\n4"),
		text("abcd\nefgh\nijkl\nmnop"),
	].join("\n") + "\n", { maxActivityItems: 2, maxPreviewLines: 2, maxPreviewCharacters: 10, maxTextCharacters: 12 });
	const snapshot = await source.refresh();
	assert.equal(snapshot.activityCount, 3);
	assert.equal(snapshot.omittedActivityCount, 1);
	assert.equal(snapshot.activity.length, 2);
	assert.equal(snapshot.activity[0].head.length, 10);
	assert.deepEqual(snapshot.activity[0].body, ["1", "2"]);
	assert.equal(snapshot.activity[0].truncated, true);
	assert.equal(snapshot.activity[1].head, "abcd");
	assert.deepEqual(snapshot.activity[1].body, ["efgh"]);
	assert.equal(snapshot.activity[1].truncated, true);
	assert.equal(snapshot.prompt, "abcdefghijkl");
	assert.equal(snapshot.promptTruncated, true);
	assert.equal(snapshot.outcome?.text.length, 12);
	assert.equal(snapshot.outcome?.truncated, true);
});

test("preview limits are inclusive and evicted tools do not grow expanded activity", async (t) => {
	const { source, path } = await fixture(t, call("old", "read") + "\n" + call("new", "read") + "\n", {
		maxActivityItems: 1, maxPreviewLines: 1, maxPreviewCharacters: 4,
	});
	const before = await source.refresh();
	assert.equal(before.activity[0].head, "read");
	assert.equal(before.activity[0].truncated, false, "an exact-limit heading is not truncated");
	await appendFile(path, result("old", "invisible") + "\n" + result("new", "done") + "\n");
	const after = await source.refresh();
	assert.equal(after.activityCount, 2);
	assert.equal(after.omittedActivityCount, 1);
	assert.equal(after.activity.length, 1);
	assert.deepEqual(after.activity[0].body, ["done"]);
	assert.equal(after.activity[0].truncated, false, "an exact-limit body is not truncated");
	assert.equal(before.activity[0].settled, false);
});

test("missing and deleted sources clear stale cache, and a recreated source reloads", async (t) => {
	const { source, path } = await fixture(t);
	const missing = await source.refresh();
	assert.equal(missing.status, "missing");
	assert.deepEqual(missing.activity, []);
	assert.strictEqual(await source.refresh(), missing);
	await writeFile(path, text("available") + "\n");
	assert.equal((await source.refresh()).outcome?.text, "available");
	await unlink(path);
	const deleted = await source.refresh();
	assert.equal(deleted.status, "missing");
	assert.equal(deleted.outcome, undefined);
	assert.equal(deleted.version, undefined);
	assert.equal(deleted.activityCount, 0);
	await writeFile(path, text("recreated") + "\n");
	const recreated = await source.refresh();
	assert.equal(recreated.outcome?.text, "recreated");
	assert.equal(recreated.load?.mode, "full");
});

test("absent paths, directories and malformed sources are handled without throwing", async (t) => {
	const absent = new WorkflowTranscriptSource(undefined);
	assert.equal((await absent.refresh()).status, "missing");
	assert.equal(absent.snapshot().path, undefined);
	const { path, source } = await fixture(t);
	await mkdir(path);
	assert.equal((await source.refresh()).status, "invalid");
	await rm(path, { recursive: true });
	await writeFile(path, "not JSON\nnull\n{}\n[]\n" + entry({ content: "missing role" }) + "\n");
	const invalid = await source.refresh();
	assert.equal(invalid.status, "invalid");
	assert.equal(invalid.invalidLines, 5);
	assert.deepEqual(invalid.activity, []);
	await appendFile(path, text("recovered") + "\n");
	const mixed = await source.refresh();
	assert.equal(mixed.status, "ready");
	assert.equal(mixed.invalidLines, 5);
	assert.equal(mixed.outcome?.text, "recovered");
	assert.equal(mixed.load?.mode, "append");
});

test("blank lines, CRLF, BOM, unsupported records, invalid UTF-8 and partial JSON are tolerated", async (t) => {
	const prefix = Buffer.from("\ufeff" + JSON.stringify({ type: "session" }) + "\r\n\n"
		+ JSON.stringify({ type: "compaction", summary: "metadata" }) + "\n"
		+ entry({ role: "custom", content: "not displayed" }) + "\n");
	const contents = Buffer.concat([prefix, Buffer.from([0xff, 0x0a]), Buffer.from(text("valid") + "\r\n{\"type\":\"mess")]);
	const { source } = await fixture(t, contents, { chunkSize: 3 });
	const snapshot = await source.refresh();
	assert.equal(snapshot.status, "ready");
	assert.equal(snapshot.invalidLines, 1);
	assert.equal(snapshot.activityCount, 1);
	assert.equal(snapshot.outcome?.text, "valid");
	assert.ok(snapshot.pendingBytes > 0);
});

test("snapshot reads are I/O-free, referentially stable and deeply immutable", async (t) => {
	const { source, path } = await fixture(t, call("tool", "read") + "\n" + result("tool", "output") + "\n");
	const snapshot = await source.refresh();
	await unlink(path);
	for (let index = 0; index < 50; index++) assert.strictEqual(source.snapshot(), snapshot);
	assert.equal(snapshot.status, "ready", "snapshot must not stat a deleted file");
	assert.ok(Object.isFrozen(snapshot));
	assert.ok(Object.isFrozen(snapshot.version));
	assert.ok(Object.isFrozen(snapshot.load));
	assert.ok(Object.isFrozen(snapshot.activity));
	assert.ok(Object.isFrozen(snapshot.activity[0]));
	assert.ok(Object.isFrozen(snapshot.activity[0].body));
	assert.equal(Reflect.set(snapshot.activity[0], "head", "tampered"), false);
	assert.throws(() => (snapshot.activity[0].body as string[]).push("tampered"), TypeError);
	assert.equal(snapshot.activity[0].head, "read");
	assert.equal((await source.refresh()).status, "missing");
});

test("independent path caches never leak activity or outcomes", async (t) => {
	const { source, directory } = await fixture(t, text("first") + "\n");
	const secondPath = join(directory, "other.jsonl");
	await writeFile(secondPath, text("second") + "\n");
	const second = new WorkflowTranscriptSource(secondPath);
	const [one, two] = await Promise.all([source.refresh(), second.refresh()]);
	assert.equal(one.outcome?.text, "first");
	assert.equal(two.outcome?.text, "second");
	assert.notEqual(one.path, two.path);
	assert.notEqual(one.version?.identity, two.version?.identity);
	assert.equal(await readFile(secondPath, "utf8"), text("second") + "\n", "the source is read-only");
});

test("rejects invalid bounds before accessing files", () => {
	for (const option of ["chunkSize", "maxActivityItems", "maxPreviewLines", "maxPreviewCharacters", "maxTextCharacters"] as const) {
		for (const value of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => new WorkflowTranscriptSource(undefined, { [option]: value }), RangeError);
	}
});
