/** WT-01..05: common workspace badges, truthful notices/cards and background navigation isolation. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { pathToFileURL } from "node:url";
import type { Theme, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentView, AgentWorktreeView, SuiteActions, SuiteSnapshot, WorktreeRecord } from "../../../src/agents/contracts.ts";
import type { AgentResultDetails } from "../../../src/agents/core/notifications.ts";
import type { WorkflowSuite } from "../../../src/agents/workflow-suite.ts";
import { createTestHarness } from "../../support/harness.mts";

const harness = createTestHarness(); after(() => harness.dispose()); harness.copyExtension("agents.ts", "agents.ts");
const path = (name: string): string => pathToFileURL(join(harness.directory, "src/agents", name)).href;
const details: typeof import("../../../src/agents/presentation/worktree/details.ts") = await import(path("presentation/worktree/details.ts"));
const { buildWorktreeView }: typeof import("../../../src/agents/presentation/worktree/view.ts") = await import(path("presentation/worktree/view.ts"));
const { renderAgentPanel }: typeof import("../../../src/agents/presentation/agent/agent-panel.ts") = await import(path("presentation/agent/agent-panel.ts"));
const { BackgroundList, renderBackgroundList }: typeof import("../../../src/agents/presentation/agent/background-list.ts") = await import(path("presentation/agent/background-list.ts"));
const { TranscriptViewer }: typeof import("../../../src/agents/presentation/agent/transcript-viewer.ts") = await import(path("presentation/agent/transcript-viewer.ts"));
const { createAgentPresenter }: typeof import("../../../src/agents/presentation/presenter.ts") = await import(path("presentation/presenter.ts"));
const { buildWorkflowView }: typeof import("../../../src/agents/presentation/workflow/view-model.ts") = await import(path("presentation/workflow/view-model.ts"));
const cards: typeof import("../../../src/agents/presentation/conversation-cards.ts") = await import(path("presentation/conversation-cards.ts"));
const { agentCallFields }: typeof import("../../../src/agents/tools/agent.ts") = await import(path("tools/agent.ts"));
const theme = { fg: (_key: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;
function workspace(state: WorktreeRecord["state"] = "retained"): WorktreeRecord { return { path: "C:/项目 space/工作 副本", branch: "tachikoma/工作", repository: "C:/项目 space", baseCommit: "abc", state }; }
function agent(worktree?: AgentWorktreeView): AgentView {
	return { id: "a1", name: "reviewer", description: "Check auth", definitionName: "Explorer", backend: "in-process", kind: "subagent", state: "running", activity: "Reading auth",
		toolCount: 2, tokenCount: 8200, startedAt: 1000, model: "fixture", depth: 1, descendantCount: 0, ...(worktree ? { worktree } : {}) };
}
function notice(worktree: WorktreeRecord): AgentResultDetails { return { agentId: "a1", name: "reviewer", definitionName: "Explorer", status: "completed", partial: false, toolCount: 2, tokenCount: 8200, durationMs: 12000, outputFile: "/fixture/output", worktree }; }
function workflow() {
	return { version: 1 as const, id: "r1", taskId: "workflow-r1", sessionId: "s", ownerPid: 1, state: "running" as const, directory: "/fixture", scriptPath: "/fixture/script.js", args: null,
		meta: { name: "review-workflow", description: "Review", phases: ["Review"] }, startedAt: 1000, agents: [], logs: [] };
}
async function settle(): Promise<void> { for (let i = 0; i < 8; i++) await Promise.resolve(); }

test("WT-01: panel and background share the retained WorktreeView badge, hiding active/removed worktrees", () => {
	const view = buildWorktreeView(workspace()); const badge = details.renderWorktreeBadge(view);
	assert.equal(badge, "[worktree · retained]");
	assert.equal(details.renderWorktreeBadge(buildWorktreeView(workspace("active"))), "");
	assert.equal(details.renderWorktreeBadge(buildWorktreeView(workspace("removed"))), "");
	const snapshot: SuiteSnapshot = { agents: [agent(view)] };
	const panel = renderAgentPanel({ snapshot, now: 13000, frame: 0, focused: false }, theme, 240).join("\n");
	const background = renderBackgroundList(snapshot, "a1", 0, theme, 240).join("\n");
	const result = cards.agentResultText({ content: [], details: { status: "completed", worktree: workspace() } }, theme, { expanded: false });
	assert.ok(panel.includes(badge), panel); assert.ok(background.includes(badge), background);
	assert.match(result, /Worktree retained/); assert.doesNotMatch(result, /availability unknown|changes unknown/);
	assert.match(cards.agentNoticeText("done", notice(workspace()), theme, { expanded: false }), /Worktree retained/);
	assert.doesNotMatch(cards.agentResultText({ content: [], details: { status: "async_launched", worktree: workspace("active") } }, theme, { expanded: false }), /worktree/i);
	assert.doesNotMatch(cards.agentResultText({ content: [], details: { status: "running", worktree: workspace("active") } }, theme, { expanded: false }), /worktree/i);
	assert.doesNotMatch(cards.agentResultText({ content: [], details: { status: "completed", worktree: workspace("removed") } }, theme, { expanded: false }), /worktree/i);
	assert.doesNotMatch(cards.agentNoticeText("done", notice(workspace("removed")), theme, { expanded: false }), /worktree/i);
	assert.match(details.renderWorkspaceDetails(view).join("\n"), /State\s+retained$/m);
	assert.doesNotMatch(details.renderWorkspaceDetails(view).join("\n"), /availability unknown|changes unknown/);
});

test("WT-01: Agent call hides requested worktree isolation while running", () => {
	const args = agentCallFields({ description: "Review", isolation: "worktree" });
	assert.equal(args.isolation, "worktree");
	const text = cards.agentCallText(args, theme, { expanded: false });
	assert.equal(details.renderWorktreeBadge(undefined, true), "");
	assert.doesNotMatch(text, /worktree|requested|retained|removed|clean|C:\//i);
});

test("WT-02: retained notices use real paths; removed worktrees stay silent on Agent notices; only known commits offer merge guidance", () => {
	const retained = cards.agentNoticeText({ answer: "not text" }, notice(workspace()), theme, { expanded: false });
	assert.match(retained, /Worktree retained/); assert.match(retained, /C:\/项目 space\/工作 副本/); assert.doesNotMatch(retained, /Merge|availability unknown|changes unknown/);
	const removed = cards.agentNoticeText("done", notice(workspace("removed")), theme, { expanded: true });
	assert.doesNotMatch(removed, /Worktree/);
	const dirty = buildWorktreeView(workspace(), { availability: "available", changeSummary: "dirty", dirtyCount: 4, commitCount: 0 });
	assert.doesNotMatch(details.renderWorktreeCompletionNotice(dirty).join("\n"), /Merge/);
	const committed = buildWorktreeView(workspace(), { availability: "available", changeSummary: "dirty-and-committed", dirtyCount: 1, commitCount: 2 });
	const guidance = details.renderWorktreeCompletionNotice(committed).join("\n");
	assert.match(guidance, /Merge committed changes/); assert.match(guidance, /merging the branch does not include them/);
});

test("WT-03/05: EnterWorktree/ExitWorktree cards show real workspace, required command and actual session switch outcome", () => {
	const view = buildWorktreeView(workspace("active"));
	const required = cards.worktreeResultText("EnterWorktree", { content: [], details: { workspace: view, commandRequired: true, command: "/enter-worktree", cwdSwitched: false, cwd: "C:/项目 space" } }, theme, { expanded: false });
	assert.match(required, /No session or cwd switch was performed/); assert.match(required, /Use \/enter-worktree/); assert.match(required, /Current workspace: C:\/项目 space/);
	assert.match(required, /Workspace/); assert.match(required, /C:\/项目 space\/工作 副本/); assert.doesNotMatch(required, /^.*Session switched/m);
	const switched = cards.worktreeResultText("ExitWorktree", { content: [], details: { workspace: workspace(), cwdSwitched: true, sessionFile: "C:/会话 dir/原始 会话.jsonl" } }, theme, { expanded: false });
	assert.match(switched, /Session switched/); assert.match(switched, /Session: C:\/会话 dir\/原始 会话.jsonl/); assert.match(switched, /Worktree retained/);
	const cancelled = cards.worktreeResultText("ExitWorktree", { content: [], details: { workspace: workspace("active"), cancelled: true, cwdSwitched: false, sessionFile: "C:/session file" } }, theme, { expanded: false });
	assert.match(cancelled, /Session switch cancelled · cwd unchanged/); assert.match(cancelled, /Requested session/); assert.doesNotMatch(cancelled, /Worktree retained/);
	const failed = cards.worktreeResultText("ExitWorktree", { content: [{ type: "text", text: "The original session is missing" }] }, theme, { expanded: false, isError: true });
	assert.match(failed, /original session is missing/);
});

test("WT-01/05: TranscriptViewer inspects outside render and preserves CJK/space workspace identity", async (t) => {
	const view = buildWorktreeView(workspace()); let calls = 0;
	const viewer = new TranscriptViewer({ theme, agent: () => agent(view), messages: () => [], terminalRows: () => 40, onMessage() {}, onInterrupt() {}, onClose() {},
		inspectWorkspace: async () => { calls++; return { ...view, availability: "available", changeSummary: "dirty", dirtyCount: 3 }; } });
	t.after(() => viewer.dispose()); await settle();
	const before = calls;
	for (let i = 0; i < 10; i++) {
		const rendered = viewer.render(160).join("\n");
		assert.match(rendered, /Workspace/); assert.match(rendered, /C:\/项目 space\/工作 副本/); assert.match(rendered, /uncommitted changes/);
	}
	assert.equal(calls, before);
});

test("background workflows coexist with agents and selection is restorable without using /tasks board items", () => {
	const snapshot: SuiteSnapshot = { agents: [agent(buildWorktreeView(workspace()))], tasks: [{ id: "1", subject: "Team item", description: "Team task", status: "pending", blockedBy: [] }] };
	const view = buildWorkflowView(workflow(), 13000, { live: true }); const opened: unknown[] = [];
	const list = new BackgroundList({ theme, snapshot: () => snapshot, workflows: () => [view], onStop() {}, onDismiss() {}, onClose: (value) => opened.push(value) });
	list.handleInput("\x1b[B"); list.handleInput("\r"); assert.deepEqual(opened, [{ workflow: "r1" }]);
	assert.equal(list.getSelection(), "workflow:r1");
	const returned = new BackgroundList({ theme, snapshot: () => snapshot, workflows: () => [view], selectedId: list.getSelection(), onStop() {}, onDismiss() {}, onClose() {} });
	const text = returned.render(160).join("\n"); assert.match(text, /reviewer/); assert.match(text, /review-workflow/); assert.doesNotMatch(text, /Team item/);
	assert.equal(returned.getSelection(), "workflow:r1");
});

test("WT-04: /tasks still opens the team board, while background workflow returns to the previous selection", async () => {
	const run = workflow(); const snapshot: SuiteSnapshot = { agents: [agent()], tasks: [{ id: "1", subject: "Team item", description: "Task", status: "pending", blockedBy: [] }] };
	let step = 0; const screens: string[] = [];
	const callbacks = new Set<() => void>();
	const workflowSuite = { list: () => [run], find: () => ({}), subscribe: (listener: () => void) => { callbacks.add(listener); return () => callbacks.delete(listener); }, transcriptSource: () => undefined } as unknown as WorkflowSuite;
	const actions = { open: async () => true, stop: async () => {}, dismiss() {} } as unknown as SuiteActions;
	const context = { hasUI: true, mode: "tui", ui: {
		custom: async (factory: (tui: unknown, theme: Theme, keys: unknown, done: (result?: unknown) => void) => { render(width: number): readonly string[]; handleInput?(key: string): void; dispose?(): void }) => {
			let result: unknown;
			const component = factory({ terminal: { rows: 40 }, requestRender() {} }, theme, {}, (value) => { result = value; });
			screens.push(component.render(180).join("\n"));
			if (step === 0) { component.handleInput?.("\x1b[B"); component.handleInput?.("\r"); }
			else if (step === 1) component.handleInput?.("\x03");
			else component.handleInput?.("\x1b");
			step++; component.dispose?.(); return result;
		}, notify() {} } } as unknown as ExtensionContext;
	const presenter = createAgentPresenter(() => actions, () => workflowSuite);
	await presenter.open({ list: "background" }, snapshot, actions, context);
	assert.equal(screens.length, 3); assert.match(screens[1], /Workflow review-workflow/); assert.match(screens[2], /❯.*review-workflow/);
	assert.equal(callbacks.size, 0);
	await presenter.open({ list: "tasks" }, snapshot, actions, context);
	assert.match(screens[3], /Shared tasks/); assert.match(screens[3], /Team item/); assert.doesNotMatch(screens[3], /review-workflow/);
	presenter.dispose();
});

test("WT-04: UI integrations add no automatic commit, merge, push or force removal", () => {
	for (const file of ["src/agents/presentation/worktree/view.ts", "src/agents/presentation/worktree/details.ts", "src/agents/presentation/conversation-cards.ts", "src/agents/tools/worktree.ts"]) {
		const source = readFileSync(file, "utf8");
		assert.doesNotMatch(source, /\[\s*["'](?:commit|merge|push)["']|\b(?:exec|execFile|spawn)\([^\n]*(?:git (?:commit|merge|push)|--force)|["']--force["']/);
	}
});
