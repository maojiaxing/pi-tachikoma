/** Bounded M6 agent surfaces; integrated worktree UI coverage lives in a separate test. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { AgentView, WorktreeRecord } from "../../../src/agents/contracts.ts";
import type { WorktreeView } from "../../../src/agents/presentation/worktree/view.ts";
import { createTestHarness } from "../../support/harness.mts";

const theme = { fg: (_color: string, text: string) => text } as unknown as Theme;
const KEY = "pi-tachikoma:worktree-session";
const UI_KEY = Symbol.for("pi-tachikoma:worktree-current-context");
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true }).trim();

function agent(worktree?: AgentView["worktree"]): AgentView {
	return { id: "a", name: "reviewer", backend: "in-process", kind: "subagent", definitionName: "Explorer", description: "review files", model: "fixture/model",
		depth: 1, descendantCount: 0, state: "running", toolCount: 1, tokenCount: 0, startedAt: Date.now(), ...(worktree ? { worktree } : {}) };
}
function identity(path = "C:\\项目 with spaces\\worktree"): NonNullable<AgentView["worktree"]> {
	return { path, branch: "tachikoma/reviewer", repository: "C:\\项目 with spaces", baseRef: "base", recordState: "retained" };
}
async function load(t: TestContext) {
	const harness = createTestHarness();
	t.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const module = (path: string) => pathToFileURL(join(harness.directory, "src", "agents", path)).href;
	const panel: typeof import("../../../src/agents/presentation/agent/agent-panel.ts") = await import(module("presentation/agent/agent-panel.ts"));
	const viewer: typeof import("../../../src/agents/presentation/agent/transcript-viewer.ts") = await import(module("presentation/agent/transcript-viewer.ts"));
	const views: typeof import("../../../src/agents/presentation/worktree/view.ts") = await import(module("presentation/worktree/view.ts"));
	const details: typeof import("../../../src/agents/presentation/worktree/details.ts") = await import(module("presentation/worktree/details.ts"));
	const tools: typeof import("../../../src/agents/tools/worktree.ts") = await import(module("tools/worktree.ts"));
	const tui: typeof import("@earendil-works/pi-tui") = await import(harness.moduleUrl("@earendil-works/pi-tui"));
	return { panel, viewer, views, details, tools, tui };
}
function repository(t: TestContext): string {
	const root = mkdtempSync(join(tmpdir(), "pi-agent-surfaces 中文 space-"));
	t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
	git(root, "init", "-b", "main");
	git(root, "config", "user.name", "fixture");
	git(root, "config", "user.email", "fixture@example.invalid");
	writeFileSync(join(root, "initial.txt"), "initial");
	git(root, "add", "initial.txt");
	git(root, "commit", "-m", "initial");
	return root;
}

test("M6 agent rows use the shared workspace badge and keep non-worktree rows unchanged", async (t) => {
	const { panel, views, details, tui } = await load(t);
	const worktree = identity();
	const value = agent(worktree);
	const snapshot = { agents: [value] };
	const before = JSON.stringify(snapshot);
	const lines = panel.renderAgentPanel({ snapshot, now: value.startedAt, frame: 0, focused: false }, theme, 200);
	assert.ok(lines[1].includes(details.renderWorktreeBadge(views.buildWorktreeView(worktree))));
	assert.match(lines[1], /\[worktree · retained\]/);
	assert.doesNotMatch(lines[1], /availability unknown|changes unknown/);
	const activeLines = panel.renderAgentPanel({ snapshot: { agents: [agent({ ...worktree, recordState: "active" })] }, now: value.startedAt, frame: 0, focused: false }, theme, 200);
	assert.doesNotMatch(activeLines.join("\n"), /worktree/);
	assert.equal(JSON.stringify(snapshot), before);
	const plain = panel.renderAgentPanel({ snapshot: { agents: [agent()] }, now: Date.now(), frame: 0, focused: false }, theme, 200);
	assert.doesNotMatch(plain.join("\n"), /worktree/);
	for (const line of panel.renderAgentPanel({ snapshot, now: Date.now(), frame: 0, focused: false }, theme, 35)) assert.ok(tui.visibleWidth(line) <= 35);
});

test("M6 transcript caches inspection outside render and preserves message, interrupt, scroll and close controls", async (t) => {
	const { viewer, views, tui } = await load(t);
	const workspace = identity();
	let inspections = 0, updates = 0, interrupted = 0, closed = 0, hostDisposed = 0;
	const sent: string[] = [];
	let resolveInspection!: (value: WorktreeView) => void;
	const inspection = new Promise<WorktreeView>((resolve) => { resolveInspection = resolve; });
	const component = new viewer.TranscriptViewer({ theme, agent: () => agent(workspace), terminalRows: () => 30,
		messages: () => [{ role: "user", content: "Review the changes" }, { role: "assistant", content: [{ type: "text", text: "Reading the files." }] }],
		inspectWorkspace: async () => { inspections++; return inspection; }, onWorkspaceChange: () => { updates++; },
		onMessage: (text) => sent.push(text), onInterrupt: () => { interrupted++; }, onClose: () => { closed++; } });
	t.after(() => component.dispose());
	Object.assign(component, { dispose: () => { hostDisposed++; } });
	assert.equal(inspections, 1);
	for (let i = 0; i < 5; i++) {
		const screen = component.render(120).join("\n");
		assert.match(screen, /Workspace/);
		assert.ok(screen.includes(workspace.path));
		assert.match(screen, /State\s+retained$/m);
		assert.doesNotMatch(screen, /availability unknown|changes unknown/);
		assert.match(screen, /Review the changes/);
	}
	assert.equal(inspections, 1, "render never inspects disk/Git");
	resolveInspection(views.buildWorktreeView(workspace, { availability: "available", changeSummary: "dirty", dirtyCount: 2, commitCount: 0 }));
	await inspection;
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(updates, 1);
	assert.match(component.render(120).join("\n"), /retained.*uncommitted changes/);
	assert.doesNotMatch(component.render(120).join("\n"), /merge/i);
	component.handleInput(" hello 中文 ");
	component.handleInput("\r");
	assert.deepEqual(sent, ["hello 中文"]);
	component.handleInput("\x03");
	assert.equal(interrupted, 1);
	component.handleInput("\x1b[5~");
	assert.match(component.render(120).at(-1)!, /pgup\/pgdn scroll/);
	component.handleInput("\x1b[6~");
	for (const line of component.render(30)) assert.ok(tui.visibleWidth(line) <= 30);
	component.handleInput("\x1b");
	assert.equal(closed, 1);
	assert.equal(hostDisposed, 1, "host cleanup is composed with viewer cleanup");
	component.dispose();
	assert.equal(hostDisposed, 1, "cleanup is idempotent");
});

test("M6 viewer performs actual asynchronous Git inspection for Unicode/space paths", async (t) => {
	const { viewer, views } = await load(t);
	const root = repository(t);
	const worktree = identity(root);
	const actual = { ...worktree, branch: "main", repository: root, baseRef: git(root, "rev-parse", "HEAD") };
	writeFileSync(join(root, "未提交 file.txt"), "dirty");
	let resolveUpdate!: () => void;
	const updated = new Promise<void>((resolve) => { resolveUpdate = resolve; });
	const component = new viewer.TranscriptViewer({ theme, agent: () => agent(actual), messages: () => [], terminalRows: () => 30,
		onWorkspaceChange: resolveUpdate, onMessage: () => {}, onInterrupt: () => {}, onClose: () => {} });
	t.after(() => component.dispose());
	await updated;
	const screen = component.render(200).join("\n");
	assert.ok(screen.includes(root));
	assert.match(screen, /uncommitted changes/);
	assert.match(screen, /Changed\s+1/);
	assert.equal((await views.inspectWorktree(actual)).dirtyCount, 1);
});

test("M6 viewer discards stale inspections and disposes pending refresh without late updates", async (t) => {
	const { viewer, views } = await load(t);
	const workspace = identity();
	let selected = agent(workspace), calls = 0, updates = 0;
	let resolveInspection!: (value: WorktreeView) => void;
	const pending = new Promise<WorktreeView>((resolve) => { resolveInspection = resolve; });
	const component = new viewer.TranscriptViewer({ theme, agent: () => selected, messages: () => [], terminalRows: () => 30,
		inspectWorkspace: async () => { calls++; return pending; }, onWorkspaceChange: () => { updates++; }, onMessage: () => {}, onInterrupt: () => {}, onClose: () => {} });
	selected = agent(identity("different workspace"));
	resolveInspection(views.buildWorktreeView(workspace, { availability: "available", changeSummary: "clean" }));
	await pending;
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.doesNotMatch(component.render(100).join("\n"), /clean|Workspace/);
	assert.equal(updates, 0);
	const clearTimeoutMock = t.mock.method(globalThis, "clearTimeout");
	component.dispose();
	assert.equal(clearTimeoutMock.mock.callCount(), 1, "disposal clears the scheduled workspace refresh");
	assert.equal(calls, 1);
	// Let any inspection continuation finish: disposal must not install a new timer.
	await Promise.resolve();
	let cleanup = 0;
	Object.assign(component, { dispose: () => { cleanup++; } });
	assert.equal(cleanup, 1);
	assert.doesNotMatch(component.render(100).join("\n"), /Workspace/);
});

test("M6 disposing during inspection prevents publishing its result", async (t) => {
	const { viewer, views } = await load(t);
	const workspace = identity();
	let publish = 0;
	let resolveInspection!: (value: WorktreeView) => void;
	const pending = new Promise<WorktreeView>((resolve) => { resolveInspection = resolve; });
	const component = new viewer.TranscriptViewer({ theme, agent: () => agent(workspace), messages: () => [], terminalRows: () => 30,
		inspectWorkspace: () => pending, onWorkspaceChange: () => { publish++; }, onMessage: () => {}, onInterrupt: () => {}, onClose: () => {} });
	component.dispose();
	resolveInspection(views.buildWorktreeView(workspace, { availability: "available", changeSummary: "clean" }));
	await pending;
	await Promise.resolve();
	assert.equal(publish, 0);
	assert.doesNotMatch(component.render(100).join("\n"), /Workspace/);
});

type RegisteredCommand = { handler(args: string, context: ExtensionContext & { waitForIdle(): Promise<void> }): Promise<void> };
type RegisteredTool = { execute(id: string, args: { name?: string; action?: "keep" | "remove"; discard_changes?: boolean }, signal: AbortSignal, update: unknown, context: ExtensionContext): Promise<{ content: { text?: string }[]; details: { cwdSwitched: boolean; commandRequired: boolean; cwd: string; workspace?: WorktreeView } }> };
async function commands(t: TestContext) {
	const { tools } = await load(t);
	const registered = new Map<string, RegisteredCommand>();
	const registeredTools = new Map<string, RegisteredTool>();
	const listeners = new Map<string, (event: unknown, context: ExtensionContext) => void>();
	tools.registerWorktreeTools({ on: (event: string, listener: (event: unknown, context: ExtensionContext) => void) => listeners.set(event, listener),
		registerCommand: (name: string, command: RegisteredCommand) => registered.set(name, command), registerTool: (tool: RegisteredTool & { name: string }) => registeredTools.set(tool.name, tool) } as unknown as ExtensionAPI);
	t.after(() => { delete (globalThis as Record<symbol, unknown>)[UI_KEY]; });
	return { registered, registeredTools, bind: (context: ExtensionContext) => listeners.get("session_start")!(null, context) };
}
function sessionContext(root: string) {
	const original = join(root, "original session 中文.jsonl");
	writeFileSync(original, "{\"type\":\"session\"}\n");
	const notices: string[] = [], switches: string[] = [];
	let activeSession = original, cwd = root, entries: unknown[] = [];
	const context = { get cwd() { return cwd; }, ui: { notify: (text: string) => notices.push(text) }, waitForIdle: async () => {},
		sessionManager: { getSessionFile: () => activeSession, getSessionDir: () => root, getEntries: () => entries,
			getBranch: () => [{ type: "message", id: "message-id", parentId: null, message: { role: "user", content: "中文 prompt" } }] },
		switchSession: async (path: string) => { switches.push(path); return { cancelled: false }; } };
	const activate = (file: string): WorktreeRecord => {
		const content = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
		entries = content.slice(1); activeSession = file; cwd = content[0].cwd;
		return content.at(-1).data.workspace;
	};
	return { context: context as unknown as ExtensionContext & { waitForIdle(): Promise<void> }, native: context, notices, switches, original, activate,
		setManaged: (workspace: WorktreeRecord) => { cwd = workspace.path; entries = [{ type: "custom", customType: KEY, data: { workspace, returnSession: original } }]; } };
}

test("M6 tools report command-required and never invoke a native switch even if supplied", async (t) => {
	const { registeredTools } = await commands(t);
	const root = repository(t), fixture = sessionContext(root);
	for (const [name, args] of [["EnterWorktree", { name: "new" }], ["ExitWorktree", { action: "keep" as const }]] as const) {
		const result = await registeredTools.get(name)!.execute("id", args, new AbortController().signal, undefined, fixture.context);
		assert.equal(result.details.cwdSwitched, false);
		assert.equal(result.details.commandRequired, true);
		assert.equal(result.details.cwd, root);
		assert.match(result.content[0].text!, /No session or cwd switch was performed/);
	}
	assert.deepEqual(fixture.switches, []);
	assert.equal(existsSync(join(root, ".pi", "worktrees")), false);
	fixture.setManaged({ path: root, repository: root, branch: "main", baseCommit: git(root, "rev-parse", "HEAD"), state: "active" });
	const result = await registeredTools.get("ExitWorktree")!.execute("id", { action: "remove" }, new AbortController().signal, undefined, fixture.context);
	assert.equal(result.details.workspace?.availability, "available");
	assert.equal(result.details.workspace?.recordState, "active");
	assert.match(result.content[0].text!, /Workspace/);
	await assert.rejects(registeredTools.get("ExitWorktree")!.execute("id", { action: "remove", discard_changes: true }, new AbortController().signal, undefined, fixture.context), /discard_changes is not supported/);
});

test("M6 enter clones the native session and cancellation cleans only its unused clone and clean workspace", async (t) => {
	const { registered } = await commands(t);
	const root = repository(t), fixture = sessionContext(root);
	let workspacePath = "";
	fixture.native.switchSession = async (path) => {
		fixture.switches.push(path);
		const content = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));
		workspacePath = content.at(-1).data.workspace.path;
		assert.equal(content[0].parentSession, fixture.original);
		assert.equal(content[0].cwd, workspacePath);
		assert.ok(content[0].cwd.includes(basename(root)));
		assert.ok(existsSync(workspacePath));
		assert.equal(content[1].message.content, "中文 prompt");
		assert.equal(content.at(-1).parentId, "message-id");
		return { cancelled: true };
	};
	await registered.get("enter-worktree")!.handler(" agent 中文 name with spaces ", fixture.context);
	assert.equal(fixture.context.cwd, root);
	assert.equal(fixture.switches.length, 1);
	assert.equal(existsSync(fixture.switches[0]), false);
	assert.equal(existsSync(fixture.original), true);
	assert.equal(existsSync(workspacePath), false);
	assert.deepEqual(readdirSync(dirname(workspacePath)), []);
	assert.match(fixture.notices.join("\n"), /cancelled; cwd unchanged/);
	assert.match(fixture.notices.join("\n"), /Worktree removed/);
	assert.doesNotMatch(fixture.notices.join("\n"), /Entered worktree/);
});

test("M6 enter missing original session and failed switch never leave an active cloned session", async (t) => {
	const { registered } = await commands(t);
	const root = repository(t), fixture = sessionContext(root);
	unlinkSync(fixture.original);
	await assert.rejects(registered.get("enter-worktree")!.handler("review", fixture.context), /persisted session/);
	assert.deepEqual(fixture.switches, []);
	assert.equal(existsSync(join(root, ".pi", "worktrees")), false);
	writeFileSync(fixture.original, "session");
	let workspacePath = "";
	fixture.native.switchSession = async (path) => {
		fixture.switches.push(path);
		workspacePath = JSON.parse(readFileSync(path, "utf8").split("\n")[0]).cwd;
		throw new Error("native switch failed");
	};
	await assert.rejects(registered.get("enter-worktree")!.handler("review", fixture.context), /native switch failed/);
	assert.equal(existsSync(fixture.switches[0]), false);
	assert.equal(existsSync(workspacePath), false);
	assert.deepEqual(readdirSync(dirname(workspacePath)), []);
});

test("M6 exit cancellation keeps active workspace state; remove after switch retains dirty Unicode/space paths", async (t) => {
	const { registered, bind } = await commands(t);
	const root = repository(t), fixture = sessionContext(root);
	fixture.native.switchSession = async (path) => { fixture.switches.push(path); fixture.activate(path); bind(fixture.context); return { cancelled: false }; };
	await registered.get("enter-worktree")!.handler("review 中文 space", fixture.context);
	const workspace = fixture.activate(fixture.switches[0]);
	assert.match(fixture.notices.join("\n"), /Entered worktree/);
	writeFileSync(join(workspace.path, "new 中文 file.txt"), "keep this");
	fixture.notices.length = 0;
	fixture.native.switchSession = async (path) => { fixture.switches.push(path); return { cancelled: true }; };
	await registered.get("exit-worktree")!.handler("remove", fixture.context);
	assert.equal(workspace.state, "active");
	assert.equal(fixture.context.cwd, workspace.path);
	assert.ok(existsSync(workspace.path));
	assert.match(fixture.notices.join("\n"), /cwd and workspace state unchanged/);
	assert.match(fixture.notices.join("\n"), /State\s+active/);
	fixture.notices.length = 0;
	fixture.native.switchSession = async (path) => {
		fixture.switches.push(path);
		assert.equal(path, fixture.original);
		assert.equal(readFileSync(join(workspace.path, "new 中文 file.txt"), "utf8"), "keep this", "no cleanup before native switch");
		bind({ sessionManager: { getSessionFile: () => fixture.original }, ui: { notify: (text: string) => fixture.notices.push(text) } } as unknown as ExtensionContext);
		return { cancelled: false };
	};
	await registered.get("exit-worktree")!.handler("remove", fixture.context);
	assert.ok(existsSync(workspace.path));
	assert.match(fixture.notices.join("\n"), /Worktree retained.*uncommitted changes/);
	assert.ok(fixture.notices.join("\n").includes(workspace.path));
	assert.doesNotMatch(fixture.notices.join("\n"), /merge/i);
	assert.equal(git(workspace.path, "rev-list", "--count", workspace.baseCommit + "..HEAD"), "0");
});

test("M6 exit handles a missing original session and a missing workspace without realpath failures", async (t) => {
	const { registered, bind } = await commands(t);
	const root = repository(t), fixture = sessionContext(root);
	const workspace: WorktreeRecord = { path: join(root, "missing 中文 workspace"), repository: root, branch: "no-such-branch", baseCommit: git(root, "rev-parse", "HEAD"), state: "active" };
	fixture.setManaged(workspace);
	unlinkSync(fixture.original);
	await assert.rejects(registered.get("exit-worktree")!.handler("remove", fixture.context), /original session file is missing.*No switch or removal/s);
	assert.deepEqual(fixture.switches, []);
	writeFileSync(fixture.original, "session");
	fixture.native.switchSession = async (path) => {
		fixture.switches.push(path);
		bind({ sessionManager: { getSessionFile: () => fixture.original }, ui: { notify: (text: string) => fixture.notices.push(text) } } as unknown as ExtensionContext);
		return { cancelled: false };
	};
	await registered.get("exit-worktree")!.handler("keep", fixture.context);
	assert.deepEqual(fixture.switches, [fixture.original]);
	assert.match(fixture.notices.join("\n"), /Worktree retained.*workspace missing/);
	assert.doesNotMatch(fixture.notices.join("\n"), /merge/i);
	await assert.rejects(registered.get("exit-worktree")!.handler("force", fixture.context), /Usage/);
});
