import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TaskBoard } from "../../../../src/agents/core/team/task-board.ts";

test("a board shares ownership, rejects blocked work and cycles, and unlocks dependents on completion", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "pi-task-board-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const board = new TaskBoard(directory);
	const first = board.create({ subject: "Build parser", description: "Implement parsing", activeForm: "Building parser" });
	const second = board.create({ subject: "Add tests", description: "Cover edge cases" });
	board.update(second.id, { addBlockedBy: [first.id] });
	assert.throws(() => board.update(second.id, { status: "in_progress" }), /blocked by 1/);
	assert.equal(board.claimNext("alice")?.id, first.id);
	assert.equal(board.claimNext("alice"), undefined, "a member with an active task does not claim another");
	assert.throws(() => board.update(first.id, { owner: "bob" }), /already owned by alice/);
	assert.throws(() => board.update(first.id, { addBlockedBy: [second.id] }), /cycle/);
	board.update(first.id, { status: "completed" });
	assert.equal(board.get(second.id).blockedBy.length, 0);
	assert.equal(board.claimNext("bob")?.id, second.id);
	board.update(second.id, { status: "deleted" });
	assert.equal(board.list().length, 1);
});
