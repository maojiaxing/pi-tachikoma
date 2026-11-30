/** External workspace observations. Inspection is asynchronous; drawing consumes only these snapshots. */
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import type { AgentWorktreeView, WorktreeRecord } from "../../contracts.ts";

export type WorktreeAvailability = "available" | "missing" | "unknown";
export type WorktreeChangeSummary = "clean" | "dirty" | "committed" | "dirty-and-committed" | "unknown";
export interface WorktreeInspection {
	readonly availability: WorktreeAvailability;
	readonly changeSummary: WorktreeChangeSummary;
	readonly commitCount?: number;
	readonly dirtyCount?: number;
}
export interface WorktreeView extends AgentWorktreeView, WorktreeInspection {}

export function buildWorktreeView(worktree: AgentWorktreeView | WorktreeRecord, inspection?: WorktreeInspection): WorktreeView {
	const identity = "recordState" in worktree ? worktree : {
		path: worktree.path, branch: worktree.branch, repository: worktree.repository,
		baseRef: worktree.baseCommit, recordState: worktree.state,
	};
	return Object.freeze({ path: identity.path, branch: identity.branch, repository: identity.repository,
		baseRef: identity.baseRef, recordState: identity.recordState,
		availability: inspection?.availability ?? "unknown", changeSummary: inspection?.changeSummary ?? "unknown",
		...(inspection?.commitCount !== undefined ? { commitCount: inspection.commitCount } : {}),
		...(inspection?.dirtyCount !== undefined ? { dirtyCount: inspection.dirtyCount } : {}),
	});
}

const executeFile = promisify(execFile);
async function git(path: string, argumentsList: string[]): Promise<string> {
	// Disable optional index writes, hooks, prompts and fsmonitor helpers. Inherited Git overrides must not
	// make this path inspect another repository/index (e.g. while Pi was started by a Git hook).
	const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1" };
	for (const key of Object.keys(env)) if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG(?:_|$)|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)/.test(key)) delete env[key];
	const result = await executeFile("git", ["--no-optional-locks", "-C", path, "-c", "core.fsmonitor=false", ...argumentsList], {
		encoding: "utf8", windowsHide: true, timeout: 10_000, maxBuffer: 4 * 1024 * 1024, env,
	});
	return result.stdout;
}
async function commitsSinceBase(view: WorktreeView, cwd: string, reference: string): Promise<number | undefined> {
	try {
		// Explicit argument validation avoids option injection without shell-specific revision spellings.
		if (!view.baseRef || view.baseRef.startsWith("-") || /[\x00-\x1f]/.test(view.baseRef)) return undefined;
		const base = (await git(cwd, ["rev-parse", "--verify", view.baseRef])).trim();
		const head = (await git(cwd, ["rev-parse", "--verify", reference])).trim();
		if (!/^[a-f0-9]{40,64}$/.test(base) || !/^[a-f0-9]{40,64}$/.test(head)) return undefined;
		const output = (await git(cwd, ["rev-list", "--count", base + ".." + head, "--"])).trim();
		if (!/^\d+$/.test(output)) return undefined;
		const count = Number(output);
		return Number.isSafeInteger(count) && count >= 0 ? count : undefined;
	} catch { return undefined; }
}
function countDirtyEntries(porcelain: string): number {
	const entries = porcelain.split("\0");
	let count = 0;
	for (let index = 0; index < entries.length; index++) {
		const entry = entries[index];
		if (!entry) continue;
		if (entry.length < 4 || entry[2] !== " ") throw new Error("Invalid Git status.");
		count++;
		// Porcelain -z emits the original path as a separate field for renames and copies.
		if (/[RC]/.test(entry.slice(0, 2))) index++;
	}
	return count;
}

/** Missing/unknown are observations, not changes to the suite-owned active/retained/removed state. */
export async function inspectWorktree(worktree: AgentWorktreeView | WorktreeRecord): Promise<WorktreeView> {
	const view = buildWorktreeView(worktree);
	try {
		if (!(await stat(view.path)).isDirectory()) return view;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT" && code !== "ENOTDIR") return view;
		const commitCount = await commitsSinceBase(view, view.repository, "refs/heads/" + view.branch);
		return buildWorktreeView(view, { availability: "missing", changeSummary: "unknown", commitCount });
	}
	let dirtyCount: number | undefined, commitCount: number | undefined;
	try {
		// Git otherwise walks up to a parent repository and can falsely report an unrelated directory as clean.
		// --show-prefix avoids mixing Git-for-Windows/MSYS path spellings with Node's native paths.
		if ((await git(view.path, ["rev-parse", "--show-prefix"])).trim()) return buildWorktreeView(view, { availability: "available", changeSummary: "unknown" });
		dirtyCount = countDirtyEntries(await git(view.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]));
		const branch = (await git(view.path, ["symbolic-ref", "--quiet", "HEAD"])).trim();
		if (branch === "refs/heads/" + view.branch) commitCount = await commitsSinceBase(view, view.path, "HEAD");
	} catch { /* A busy, corrupt, detached or unavailable Git source stays unknown, never clean. */ }
	const changeSummary: WorktreeChangeSummary = dirtyCount === undefined || commitCount === undefined ? "unknown"
		: dirtyCount > 0 ? commitCount > 0 ? "dirty-and-committed" : "dirty" : commitCount > 0 ? "committed" : "clean";
	return buildWorktreeView(view, { availability: "available", changeSummary, dirtyCount, commitCount });
}
