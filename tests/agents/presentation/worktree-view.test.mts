import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentRecord, WorktreeRecord } from "../../../src/agents/contracts.ts";
import { buildSnapshot } from "../../../src/agents/core/view-model.ts";
import { createWorktree, finishWorktree } from "../../../src/agents/core/worktree.ts";
import { buildWorktreeView, inspectWorktree } from "../../../src/agents/presentation/worktree/view.ts";
import { renderWorktreeBadge, renderWorktreeCompletionNotice, renderWorkspaceDetails } from "../../../src/agents/presentation/worktree/details.ts";
import { WorkflowEngine } from "../../../src/agents/core/workflow/engine.ts";

function git(cwd: string, ...args: string[]): string { return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true }).trim(); }
function repository(t: TestContext): string {
	const root = mkdtempSync(join(tmpdir(), "pi-worktree-view 中文 space-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	git(root, "init", "-b", "main");
	git(root, "config", "user.name", "fixture");
	git(root, "config", "user.email", "fixture@example.invalid");
	writeFileSync(join(root, "initial.txt"), "initial");
	git(root, "add", "initial.txt");
	git(root, "commit", "-m", "initial");
	return root;
}
function record(worktree: WorktreeRecord): AgentRecord {
	return { version: 1, id: "agent", name: "audit", kind: "subagent", backend: "in-process", definitionName: "Explorer", description: "audit",
		model: "fixture/model", thinkingLevel: "off", tools: [], cwd: worktree.path, depth: 1, projectTrusted: false, directory: worktree.path,
		outputFile: join(worktree.path, "output.md"), state: "running", startedAt: 100, foreground: false, toolCount: 0, tokenCount: 0, worktree };
}

test("WT-01 AgentView copies its readonly workspace identity without changing record ownership", () => {
	const workspace: WorktreeRecord = { path: "C:\\项目 with spaces\\worktree", branch: "tachikoma/audit", repository: "C:\\项目 with spaces", baseCommit: "base", state: "active" };
	const source = record(workspace);
	const view = buildSnapshot([source]).agents[0].worktree!;
	assert.notEqual(view, workspace);
	assert.deepEqual(view, { path: workspace.path, branch: workspace.branch, repository: workspace.repository, baseRef: "base", recordState: "active" });
	assert.ok(Object.isFrozen(view));
	assert.throws(() => Object.assign(view, { recordState: "removed" }), TypeError);
	workspace.state = "retained";
	assert.equal(view.recordState, "active");
	assert.equal(buildSnapshot([source]).agents[0].worktree!.recordState, "retained");
	const { worktree: _worktree, ...plain } = source;
	assert.equal(buildSnapshot([plain]).agents[0].worktree, undefined);
});

test("WT-02 async inspection distinguishes clean, dirty-only, committed and mixed retained work", async (t) => {
	const root = repository(t);
	const workspace = await createWorktree(root, "audit");
	const before = JSON.stringify(workspace);
	let view = await inspectWorktree(workspace);
	assert.equal(view.availability, "available");
	assert.equal(view.changeSummary, "clean");
	assert.equal(view.commitCount, 0);
	assert.equal(view.dirtyCount, 0);
	writeFileSync(join(workspace.path, "new 中文 file.txt"), "uncommitted");
	const retained = await finishWorktree(workspace);
	assert.equal(retained.state, "retained");
	view = await inspectWorktree(retained);
	assert.equal(view.changeSummary, "dirty");
	assert.equal(view.commitCount, 0);
	assert.equal(view.dirtyCount, 1);
	assert.match(renderWorktreeBadge(view), /worktree.*retained.*uncommitted/);
	assert.ok(renderWorkspaceDetails(view).some((line) => line.includes(workspace.path)));
	let notice = renderWorktreeCompletionNotice(view).join("\n");
	assert.match(notice, /Worktree retained/);
	assert.ok(notice.includes(workspace.path));
	assert.doesNotMatch(notice, /merge/i);
	git(workspace.path, "add", ".");
	git(workspace.path, "commit", "-m", "agent work");
	view = await inspectWorktree(retained);
	assert.equal(view.changeSummary, "committed");
	assert.equal(view.commitCount, 1);
	assert.match(renderWorktreeCompletionNotice(view).join("\n"), /Merge committed changes/);
	writeFileSync(join(workspace.path, "initial.txt"), "still dirty");
	view = await inspectWorktree(retained);
	assert.equal(view.changeSummary, "dirty-and-committed");
	notice = renderWorktreeCompletionNotice(view).join("\n");
	assert.match(notice, /does not include them/);
	assert.doesNotMatch(notice, /clean/);
	assert.equal(JSON.stringify(workspace), before);
	assert.equal(git(workspace.path, "rev-list", "--count", workspace.baseCommit + "..HEAD"), "1");
	assert.equal(readFileSync(join(workspace.path, "initial.txt"), "utf8"), "still dirty");
});

test("WT-03 removed/missing and unknown workspaces retain the business state and never claim clean", async (t) => {
	const root = repository(t);
	const clean = await createWorktree(root, "empty");
	const removed = await finishWorktree(clean);
	assert.equal(removed.state, "removed");
	const view = await inspectWorktree(removed);
	assert.equal(view.availability, "missing");
	assert.equal(view.recordState, "removed");
	assert.equal(view.changeSummary, "unknown");
	assert.match(renderWorktreeCompletionNotice(view).join("\n"), /Worktree removed/);
	assert.doesNotMatch(renderWorktreeCompletionNotice(view).join("\n"), /clean|merge/i);
	const stale: WorktreeRecord = { ...clean, state: "retained" };
	assert.equal((await inspectWorktree(stale)).recordState, "retained");
	assert.equal(stale.state, "retained");
	const plainRoot = mkdtempSync(join(tmpdir(), "pi-non-git-"));
	t.after(() => rmSync(plainRoot, { recursive: true, force: true }));
	const unknown = await inspectWorktree({ ...clean, path: plainRoot });
	assert.equal(unknown.availability, "available");
	assert.equal(unknown.changeSummary, "unknown");
	assert.equal(unknown.commitCount, undefined);
	assert.equal(unknown.dirtyCount, undefined);
	assert.doesNotMatch(renderWorktreeBadge(unknown), /clean/);
	assert.equal(buildWorktreeView(clean).availability, "unknown");
});

test("inspection counts renames once, refuses parent repositories and handles missing bases conservatively", async (t) => {
	const root = repository(t);
	const workspace = await createWorktree(root, "rename");
	renameSync(join(workspace.path, "initial.txt"), join(workspace.path, "renamed.txt"));
	git(workspace.path, "add", "-A");
	assert.equal((await inspectWorktree(workspace)).dirtyCount, 1);
	const wrongBase = await inspectWorktree({ ...workspace, state: "retained", baseCommit: "no-such-base" });
	assert.equal(wrongBase.dirtyCount, 1);
	assert.equal(wrongBase.commitCount, undefined);
	assert.equal(wrongBase.changeSummary, "unknown");
	assert.match(renderWorktreeBadge(wrongBase), /uncommitted changes.*unknown/);
	const child = await inspectWorktree({ ...workspace, path: join(root, ".git") });
	assert.equal(child.changeSummary, "unknown");
	assert.doesNotMatch(renderWorktreeCompletionNotice(child).join("\n"), /merge/i);
	const previous = process.env.GIT_WORK_TREE;
	process.env.GIT_WORK_TREE = root;
	try { assert.equal((await inspectWorktree(workspace)).dirtyCount, 1, "inherited Git overrides cannot replace the inspected worktree"); }
	finally { if (previous === undefined) delete process.env.GIT_WORK_TREE; else process.env.GIT_WORK_TREE = previous; }
});

test("pure worktree render helpers use cached data after removal, preserving copyable paths and sanitizing controls", async (t) => {
	const root = repository(t);
	const workspace = await createWorktree(root, "render");
	const cached = await inspectWorktree(workspace);
	await finishWorktree(workspace);
	assert.equal(existsSync(workspace.path), false);
	assert.equal(renderWorkspaceDetails(cached)[3], "  Path        " + workspace.path);
	assert.equal(renderWorktreeBadge(cached), "");
	assert.match(renderWorktreeBadge({ ...cached, recordState: "retained" }), /retained.*clean/);
	const hostile = buildWorktreeView({ ...workspace, branch: "safe\x1b[31mbranch\x1b[0m\x07", state: "retained" });
	assert.doesNotMatch(renderWorkspaceDetails(hostile).join("\n"), /[\x1b\x07]/);
	assert.equal(renderWorktreeBadge(undefined), "");
	assert.deepEqual(renderWorkspaceDetails(undefined), []);
	assert.deepEqual(renderWorktreeCompletionNotice(undefined), []);
});

test("WT-05 workflow workspace facts never enter StructuredOutput/result.value or mutate launcher records", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "pi-worktree-schema-"));
	const workspace: WorktreeRecord = { path: join(directory, "workspace"), branch: "tachikoma/audit", repository: directory, baseCommit: "base", state: "retained" };
	const value = { answer: 42 };
	const engine = new WorkflowEngine({ sessionId: "workspace-isolation", directory, script: 'export const meta={name:"isolation",description:"fixture"}; return await agent("check",{schema:{type:"object",properties:{answer:{type:"number"}},required:["answer"],additionalProperties:false}});',
		launch: async (_prompt, _options, _signal, progress) => { progress({ worktree: workspace }); return { value }; } });
	t.after(async () => { await engine.stop(); rmSync(directory, { recursive: true, force: true }); });
	const result = await engine.settled;
	assert.equal(result.state, "completed");
	assert.equal(result.agents[0].attempts, 1);
	assert.deepEqual(result.agents[0].result, value);
	assert.deepEqual(result.result, value);
	assert.notEqual(result.agents[0].worktree, workspace);
	assert.doesNotMatch(JSON.stringify(result.result), /worktree|retained|tachikoma/);
	workspace.state = "removed";
	assert.equal(result.agents[0].worktree!.state, "retained");
});
