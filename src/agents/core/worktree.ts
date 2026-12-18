/** Isolated Git workspaces owned by the suite. Changed worktrees, including new commits, are always retained. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { WorktreeRecord } from "../contracts.ts";
import { withFileLock } from "../../shared/file-lock.ts";

const executeFile = promisify(execFile);
async function git(cwd: string, argumentsList: string[]): Promise<string> {
	return (await executeFile("git", ["-C", cwd, ...argumentsList], { encoding: "utf8", windowsHide: true, timeout: 30_000 })).stdout.trim();
}

export async function createWorktree(cwd: string, name: string): Promise<WorktreeRecord> {
	const repository = await git(cwd, ["rev-parse", "--show-toplevel"]);
	let base = "HEAD";
	for (const reference of ["refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"]) {
		try { await git(repository, ["rev-parse", "--verify", reference]); base = reference; break; }
		catch { /* Local-only repositories use the current branch as the final fallback. */ }
	}
	const slug = `${name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "").slice(0, 36) || "agent"}-${randomUUID().slice(0, 8)}`;
	const path = join(repository, ".pi", "worktrees", slug);
	const branch = `tachikoma/${slug}`;
	const exclude = resolve(repository, await git(repository, ["rev-parse", "--git-path", "info/exclude"]));
	mkdirSync(dirname(exclude), { recursive: true });
	withFileLock(exclude, () => {
		const previous = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
		if (!previous.split(/\r?\n/).includes("/.pi/worktrees/")) appendFileSync(exclude, `${previous && !previous.endsWith("\n") ? "\n" : ""}/.pi/worktrees/\n`);
	});
	mkdirSync(dirname(path), { recursive: true });
	await git(repository, ["worktree", "add", "-b", branch, path, base]);
	return { path, branch, repository, baseCommit: await git(path, ["rev-parse", "HEAD"]), state: "active" };
}

/** Git itself refuses removal if a file changes between inspection and cleanup. */
export async function finishWorktree(worktree: WorktreeRecord): Promise<WorktreeRecord> {
	if (worktree.state === "removed") return worktree;
	try {
		const dirty = await git(worktree.path, ["status", "--porcelain", "--untracked-files=all"]);
		const head = await git(worktree.path, ["rev-parse", "HEAD"]);
		if (dirty || head !== worktree.baseCommit) return { ...worktree, state: "retained" };
		await git(worktree.repository, ["worktree", "remove", worktree.path]);
		await git(worktree.repository, ["branch", "-d", worktree.branch]).catch(() => undefined);
		return { ...worktree, state: "removed" };
	} catch { return { ...worktree, state: "retained" }; }
}
