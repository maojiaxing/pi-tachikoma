import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createWorktree, finishWorktree } from "../../../src/agents/domain/worktree.ts";

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true }).trim();

test("worktrees use the repository's default branch, remove clean work, and retain modified files or commits", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-worktree-中文-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	git(root, "init", "-b", "main");
	git(root, "config", "user.name", "fixture");
	git(root, "config", "user.email", "fixture@example.invalid");
	writeFileSync(join(root, "initial"), "main");
	git(root, "add", "initial");
	git(root, "commit", "-m", "initial");
	const main = git(root, "rev-parse", "HEAD");
	git(root, "checkout", "-b", "feature");
	writeFileSync(join(root, "initial"), "feature");
	git(root, "commit", "-am", "feature");
	const clean = await createWorktree(root, "agent / one");
	assert.equal(clean.baseCommit, main);
	assert.equal(git(root, "status", "--porcelain"), "");
	assert.equal((await finishWorktree(clean)).state, "removed");
	assert.equal(existsSync(clean.path), false);
	const changed = await createWorktree(root, "changed");
	writeFileSync(join(changed.path, "new"), "work");
	assert.equal((await finishWorktree(changed)).state, "retained");
	git(changed.path, "add", "new");
	git(changed.path, "commit", "-m", "agent work");
	assert.equal((await finishWorktree(changed)).state, "retained");
	assert.equal(existsSync(changed.path), true);
});
