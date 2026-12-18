/** Metadata recovery is scoped to one parent, skips corruption, and never follows links to other sessions. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readAgentRecords } from "../../../src/agents/core/recovery.ts";

const record = (directory: string, id: string) => ({
	version: 1, id, name: "worker", kind: "subagent", backend: "herdr", definitionName: "Generalist", description: "saved task",
	model: "fixture/model", thinkingLevel: "off", tools: ["read"], cwd: directory, depth: 1, projectTrusted: false, directory,
	outputFile: join(directory, `agent-${id}.output.md`), state: "running", startedAt: 1, foreground: false, toolCount: 0, tokenCount: 0,
});

test("restoring a parent finds its subagents and workflow agents, but ignores other parents and corrupt files", (t) => {
	const root = mkdtempSync(join(tmpdir(), "tachikoma-recovery-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const directories = [join(root, "subagents", "parent"), join(root, "workflows", "parent", "run", "agents"), join(root, "subagents", "other")];
	for (const [i, directory] of directories.entries()) {
		mkdirSync(directory, { recursive: true });
		const id = `0000000${i}`;
		writeFileSync(join(directory, `agent-${id}.meta.json`), JSON.stringify(record(directory, id)));
	}
	writeFileSync(join(directories[0], "agent-ffffffff.meta.json"), "{");
	writeFileSync(join(directories[0], "agent-eeeeeeee.meta.json"), JSON.stringify(record(directories[2], "eeeeeeee")));
	assert.deepEqual(readAgentRecords(root, "parent").map((r) => r.id).sort(), ["00000000", "00000001"]);
	assert.deepEqual(readAgentRecords(root, "../other"), []);
});

test("restoring a parent does not follow a directory link to another parent's metadata", (t) => {
	const root = mkdtempSync(join(tmpdir(), "tachikoma-recovery-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const other = join(root, "subagents", "other");
	mkdirSync(other, { recursive: true });
	writeFileSync(join(other, "agent-00000000.meta.json"), JSON.stringify(record(other, "00000000")));
	symlinkSync(other, join(root, "subagents", "parent"), process.platform === "win32" ? "junction" : "dir");
	assert.deepEqual(readAgentRecords(root, "parent"), []);
});

test("restoring a parent still works when the session directory sits under a symlinked ancestor", (t) => {
	const root = mkdtempSync(join(tmpdir(), "tachikoma-recovery-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const realBase = join(root, "real");
	const linkedBase = join(root, "linked");
	const directory = join(realBase, "subagents", "parent");
	mkdirSync(directory, { recursive: true });
	symlinkSync(realBase, linkedBase, process.platform === "win32" ? "junction" : "dir");
	const logicalDirectory = join(linkedBase, "subagents", "parent");
	writeFileSync(join(directory, "agent-00000001.meta.json"), JSON.stringify(record(logicalDirectory, "00000001")));
	assert.deepEqual(readAgentRecords(linkedBase, "parent").map((r) => r.id), ["00000001"]);
});
