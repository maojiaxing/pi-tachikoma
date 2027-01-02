/** Lifecycle tests: hooks, tool blocking, incremental tool policy, session_tree/fork, worktree cwd drift, cross-session handoff, and child session isolation. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import type { AgentSession, ExtensionAPI, ExtensionCommandContext, ExtensionCommandContextActions, SessionEntry } from "@earendil-works/pi-coding-agent";
import lonewolfExtension from "../../extensions/lonewolf.ts";
import { registerCommandAliases } from "../../src/commands/aliases.ts";
import { registerLonewolf } from "../../src/lonewolf/register.ts";
import { commitHandoff } from "../../src/lonewolf/handoff.ts";
import { acquireChainLock, getChainDir, getHandoffRoot, listAllChainDirs, listPendingChains, META_FILENAME, readChainLock, readChainMeta, releaseChainLock } from "../../src/lonewolf/lock.ts";
import { DEFAULT_CONFIG, LONEWOLF_STATE_ENTRY_TYPE, restoreState, UPDATE_GOAL_TOOL_NAME, WRITE_HANDOFF_TOOL_NAME } from "../../src/lonewolf/state.ts";
import { clearBackgroundActivity, setBackgroundAgentCount } from "../../src/shared/background-activity.ts";
import { runInChildSessionContext } from "../../src/shared/child-session-context.ts";
import { clearLonewolfHudState, getLonewolfHudState } from "../../src/shared/lonewolf-hud.ts";
import { createTestHarness } from "../support/harness.mts";

interface MockEnv {
	pi: ExtensionAPI;
	ctx: ExtensionCommandContext;
	readonly handlers: Map<string, Array<(...args: any[]) => any>>;
	readonly tools: Map<string, any>;
	readonly commands: Map<string, any>;
	readonly notifications: Array<{ message: string; type: string }>;
	readonly statuses: Map<string, string | undefined>;
	readonly sentUserMessages: Array<{ content: unknown; options?: unknown }>;
	readonly branchEntries: SessionEntry[];
	activeTools: string[];
	allToolNames: string[];
	tokens: number | null;
	idle: boolean;
	pendingMessages: boolean;
	editorText: string;
	mode: "tui" | "rpc" | "print" | "json";
	hasUI: boolean;
	cwd: string;
	sessionFile: string | undefined;
	sessionId: string;
	model: { provider: string; id: string } | undefined;
	thinkingLevel: string;
	selectChoice: string | undefined;
	newSessionBehavior?: (options: any) => Promise<{ cancelled: boolean }>;
	emit: (eventName: string, event: any) => Promise<any>;
	runCommand: (args: string) => Promise<void>;
}

function createMockEnv(cwd: string, options?: {
	sessionId?: string;
	activeTools?: string[];
	allToolNames?: string[];
	mode?: "tui" | "rpc" | "print" | "json";
	sessionFile?: string | undefined;
	settings?: Record<string, unknown>;
}): MockEnv {
	const handlers = new Map<string, Array<(...args: any[]) => any>>();
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	const notifications: Array<{ message: string; type: string }> = [];
	const statuses = new Map<string, string | undefined>();
	const sentUserMessages: Array<{ content: unknown; options?: unknown }> = [];
	const branchEntries: SessionEntry[] = [];
	const eventBusListeners = new Map<string, Set<(data: unknown) => void>>();

	const env: MockEnv = {
		handlers,
		tools,
		commands,
		notifications,
		statuses,
		sentUserMessages,
		branchEntries,
		activeTools: options?.activeTools ? [...options.activeTools] : ["read", "edit", "write", "bash", "Agent", "Workflow", "SendMessage"],
		allToolNames: options?.allToolNames
			? [...options.allToolNames]
			: ["read", "edit", "write", "bash", "grep", "find", "ls", "codemode", "Agent", "Workflow", "SendMessage", WRITE_HANDOFF_TOOL_NAME],
		tokens: 10_000,
		idle: true,
		pendingMessages: false,
		editorText: "",
		mode: options?.mode ?? "tui",
		hasUI: (options?.mode ?? "tui") === "tui" || options?.mode === "rpc",
		cwd,
		sessionFile: options && "sessionFile" in options ? options.sessionFile : join(cwd, "session-1.jsonl"),
		sessionId: options?.sessionId ?? `sess-${Math.random().toString(16).slice(2, 8)}`,
		model: { provider: "anthropic", id: "claude-sonnet-4" },
		thinkingLevel: "high",
		selectChoice: undefined,
		pi: null as unknown as ExtensionAPI,
		ctx: null as unknown as ExtensionCommandContext,
		async emit(eventName: string, event: any) {
			let lastResult: any;
			for (const fn of handlers.get(eventName) ?? []) {
				const res = await fn(event, env.ctx);
				if (res !== undefined) lastResult = res;
			}
			return lastResult;
		},
		async runCommand(args: string) {
			const cmd = commands.get("lonewolf");
			assert.ok(cmd, "lonewolf command must be registered");
			await cmd.handler(args, env.ctx);
		},
	};

	env.pi = {
		on(eventName: string, handler: (...args: any[]) => any) {
			const list = handlers.get(eventName) ?? [];
			list.push(handler);
			handlers.set(eventName, list);
			return () => {
				const idx = list.indexOf(handler);
				if (idx >= 0) list.splice(idx, 1);
			};
		},
		registerTool(tool: any) {
			tools.set(tool.name, tool);
			if (!env.allToolNames.includes(tool.name)) env.allToolNames.push(tool.name);
		},
		registerCommand(name: string, cmd: any) {
			commands.set(name, cmd);
		},
		appendEntry(customType: string, data?: unknown) {
			branchEntries.push({
				type: "custom",
				id: `e-${branchEntries.length + 1}`,
				parentId: branchEntries.at(-1)?.id ?? null,
				timestamp: new Date().toISOString(),
				customType,
				data,
			});
		},
		sendUserMessage(content: unknown, opts?: unknown) {
			sentUserMessages.push({ content, options: opts });
		},
		getActiveTools: () => [...env.activeTools],
		setActiveTools(next: string[]) { env.activeTools = [...next]; },
		getAllTools: () => env.allToolNames.map((name) => ({ name })) as any,
		getSettings: () => (options?.settings ?? {}) as any,
		getThinkingLevel: () => env.thinkingLevel as any,
		setThinkingLevel(level: string) { env.thinkingLevel = level; },
		async setModel(model: any) { env.model = model; return true; },
		async exec() { return { stdout: "", stderr: "", code: 1, killed: false }; },
		events: {
			emit(channel: string, data: unknown) {
				for (const fn of eventBusListeners.get(channel) ?? []) fn(data);
			},
			on(channel: string, fn: (data: unknown) => void) {
				let set = eventBusListeners.get(channel);
				if (!set) { set = new Set(); eventBusListeners.set(channel, set); }
				set.add(fn);
				return () => { set?.delete(fn); };
			},
		},
	} as unknown as ExtensionAPI;

	env.ctx = {
		get cwd() { return env.cwd; },
		get mode() { return env.mode; },
		get hasUI() { return env.hasUI; },
		get model() { return env.model as any; },
		modelRegistry: { find: (provider: string, id: string) => ({ provider, id }) as any },
		sessionManager: {
			getSessionId: () => env.sessionId,
			getSessionFile: () => env.sessionFile,
			getBranch: () => [...env.branchEntries],
			getEntries: () => [...env.branchEntries],
		},
		ui: {
			notify(message: string, type = "info") { notifications.push({ message, type }); },
			setStatus(key: string, text: string | undefined) { statuses.set(key, text); },
			setEditorText(text: string) { env.editorText = text; },
			async confirm() { return false; },
			async select(_title: string, opts: string[]) { return env.selectChoice ?? opts[0]; },
		},
		isIdle: () => env.idle,
		hasPendingMessages: () => env.pendingMessages,
		abort() {},
		getContextUsage: () => ({ tokens: env.tokens, contextWindow: 200_000, percent: env.tokens === null ? null : (env.tokens / 200_000) * 100 }),
		async waitForIdle() { env.idle = true; },
		async newSession(opts?: any) {
			if (env.newSessionBehavior) return env.newSessionBehavior(opts);
			return { cancelled: false };
		},
	} as unknown as ExtensionCommandContext;

	return env;
}

function makeWorkspace(t: { after: (fn: () => void) => void }): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-lonewolf-lifecycle-"));
	t.after(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
		rmSync(getHandoffRoot(dir), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	});
	return dir;
}

test("child session context completely skips lonewolf extension registration", async () => {
	const env = createMockEnv(tmpdir());
	await runInChildSessionContext(async () => {
		lonewolfExtension(env.pi);
	});
	assert.equal(env.handlers.size, 0);
	assert.equal(env.tools.size, 0);
	assert.equal(env.commands.size, 0);
});

test("incremental tool withdrawal preserves --tools/--agent restrictions and restores only withdrawn tools on off", async (t) => {
	const cwd = makeWorkspace(t);
	// Simulate --tools / --agent narrowing: only read, Agent, Workflow are active (edit/write are NOT active).
	const env = createMockEnv(cwd, {
		activeTools: ["read", "Agent", "Workflow"],
		allToolNames: ["read", "edit", "write", "bash", "Agent", "Workflow", WRITE_HANDOFF_TOOL_NAME],
	});
	t.after(() => {
		clearLonewolfHudState(env.sessionId);
		clearBackgroundActivity(env.sessionId);
	});
	registerLonewolf(env.pi);
	await env.emit("session_start", { type: "session_start", reason: "startup" });

	// Background work warning triggers on /lonewolf on
	setBackgroundAgentCount(env.sessionId, 2);
	await env.runCommand("on narrow-test");
	assert.ok(env.notifications.some((n) => n.type === "warning" && /2 background/.test(n.message)));
	assert.deepEqual(env.activeTools, ["read"]);
	assert.ok(getLonewolfHudState(env.sessionId)?.phase === "running");
	assert.match(env.statuses.get("lonewolf") ?? "", /^LONEWOLF · AWAITING TASK/);

	// before_agent_start removes agent/workflow sections & tools, injects lonewolf section
	const promptOpts = {
		selectedTools: ["read", "Agent", "Workflow", WRITE_HANDOFF_TOOL_NAME],
		sections: {
			pi_tachikoma_agents: "delegate freely",
			pi_tachikoma_workflow: "use workflow",
		} as Record<string, string>,
	};
	await env.emit("before_agent_start", { type: "before_agent_start", systemPromptOptions: promptOpts });
	assert.ok(promptOpts.sections.pi_tachikoma_lonewolf);
	assert.equal(promptOpts.sections.pi_tachikoma_agents, undefined);
	assert.equal(promptOpts.sections.pi_tachikoma_workflow, undefined);
	assert.deepEqual(promptOpts.selectedTools, ["read"]);

	// tool_call blocks multi-agent tools and nested pi CLI calls in bash/powershell
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "Agent", input: {} }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "Workflow", input: {} }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "bash", input: { command: "pi -p hi" } }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "powershell", input: { command: "pi.exe --print hi" } }))?.block, true);
	assert.equal(await env.emit("tool_call", { type: "tool_call", toolName: "bash", input: { command: "git status" } }), undefined);

	// /lonewolf off restores ONLY Agent & Workflow, never enabling edit/write
	await env.runCommand("off");
	assert.deepEqual([...env.activeTools].sort(), ["Agent", "Workflow", "read"]);
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
	assert.equal(env.statuses.get("lonewolf"), undefined);
});

test("default token window survives /lonewolf on; turn 85 forces handoff even below the minimum", async (t) => {
	const env = createMockEnv(makeWorkspace(t));
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { type: "session_start", reason: "startup" });
	await env.runCommand("on");
	await env.runCommand("on --auto-switch off");
	const hud = () => getLonewolfHudState(env.sessionId)!;
	assert.equal(hud().minHandoffTokens, 140_000);
	assert.equal(hud().maxTokens, 170_000);
	env.tokens = 20_000;
	const turn = { type: "turn_end", outcome: "completed", toolResults: [], context: { pendingMessages: [] } };
	for (let i = 0; i < 84; i++) await env.emit("turn_end", turn);
	assert.equal(hud().phase, "running");
	assert.equal(hud().waitingForMinTokens, true);
	await env.emit("turn_end", turn);
	assert.equal(hud().phase, "handoff_required");
	await env.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.match(String(env.sentUserMessages[0].content), /Turn hard limit reached .*85/);
});

test("turn_end ignores aborted/error outcomes and commits the handoff alongside queued messages", async (t) => {
	const cwd = makeWorkspace(t);
	const env = createMockEnv(cwd);
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { type: "session_start", reason: "startup" });
	await env.runCommand("on thresh --max-tokens 8000 --max-turns 5 --min-handoff-turns 0 --auto-switch off");

	// Aborted and error turns must not count or trigger handoff even when tokens >= maxTokens
	env.tokens = 9000;
	await env.emit("turn_end", { type: "turn_end", outcome: "aborted", toolResults: [], context: { pendingMessages: [] } });
	await env.emit("turn_end", { type: "turn_end", outcome: "error", toolResults: [], context: { pendingMessages: [] } });
	assert.equal(env.sentUserMessages.length, 0);
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 0);

	// Boundary entries commit before Pi drains queued messages, without another input hook.
	env.pendingMessages = true;
	const boundary = await env.emit("turn_end", { type: "turn_end", outcome: "completed", toolResults: [], context: { pendingMessages: [{ role: "user" }] } });
	assert.equal(boundary.continue, true);
	assert.equal(boundary.entries[0].type, "custom_message");
	assert.match(boundary.entries[0].content, /^\[LONEWOLF HANDOFF TRIGGERED\]/);
	assert.equal(env.sentUserMessages.length, 0);
	assert.ok(env.activeTools.includes(WRITE_HANDOFF_TOOL_NAME));

	// In handoff_required: read/grep/find/ls/write_handoff allowed; edit/write/bash/codemode blocked
	assert.equal(await env.emit("tool_call", { type: "tool_call", toolName: "read", input: {} }), undefined);
	assert.equal(await env.emit("tool_call", { type: "tool_call", toolName: WRITE_HANDOFF_TOOL_NAME, input: {} }), undefined);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "edit", input: {} }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "codemode", input: {} }))?.block, true);

	// User abort on agent_settled pauses without auto-retry
	await env.emit("agent_settled", { type: "agent_settled", aborted: true });
	assert.equal(env.sentUserMessages.length, 0);
	assert.ok(env.notifications.some((n) => /paused after abort/i.test(n.message)));

	// Settling without calling write_handoff retries up to maxHandoffRetries (2), then stops
	await env.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.equal(env.sentUserMessages.length, 1);
	await env.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.equal(env.sentUserMessages.length, 2);
	await env.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.equal(env.sentUserMessages.length, 2, "retry fuse must stop after maxHandoffRetries");
	assert.ok(env.notifications.some((n) => /Auto-retry stopped/i.test(n.message)));

	// Execute write_handoff -> transitions to handoff_ready -> blocks ALL tools -> semi-auto prefills editor
	const writeHandoff = env.tools.get(WRITE_HANDOFF_TOOL_NAME);
	await writeHandoff.execute(
		"call-1",
		{
			nextSessionFocus: "Finish tests",
			verifiedState: ["Checked parser"],
			uncertaintiesAndBlockers: ["Verify edge case"],
			rejectedAlternatives: ["Global pointer"],
			artifactRefs: ["src/lonewolf/register.ts"],
			nextActions: ["Run npm test"],
		},
		undefined,
		undefined,
		env.ctx,
	);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "read", input: {} }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: WRITE_HANDOFF_TOOL_NAME, input: {} }))?.block, true);
	await env.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.equal(env.editorText, "/lonewolf next");
	const checkpoint = env.branchEntries.at(-1);
	await env.runCommand("handoff different focus");
	assert.match(env.notifications.at(-1)!.message, /already ready.*lonewolf next/);
	assert.equal(env.branchEntries.at(-1), checkpoint);
	assert.equal(env.sentUserMessages.length, 2);
	await env.emit("agent_settled", { aborted: true });
	await env.emit("session_start", { reason: "reload" });
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_ready");

	await env.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
});

for (const [taskChecklist, verifiedState, complete] of [
	[undefined, ["Checked output"], true],
	[undefined, [], false],
	[[], ["Checked output"], false],
	[["- [X] tested", "* [x] built"], [], true],
	[["[x] built", "[ ] test"], [], false],
	[["- [~] testing"], [], false],
	[["* [!] verify"], [], false],
	[["verify"], [], false],
] as const) test(`write_handoff checks completion against ${taskChecklist ? JSON.stringify(taskChecklist) : `omitted checklist (verified=${verifiedState.length})`}`, async t => {
	const env = createMockEnv(makeWorkspace(t), { settings: { tachikoma: { lonewolf: { minHandoffTurns: 0 } } } });
	registerLonewolf(env.pi);
	await env.emit("session_start", { reason: "startup" });
	await env.runCommand("handoff");
	const { details } = await env.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("call", {
		nextSessionFocus: "Verify", verifiedState: [...verifiedState], uncertaintiesAndBlockers: [], rejectedAlternatives: [],
		artifactRefs: [], nextActions: [], taskChecklist: taskChecklist ? [...taskChecklist] : undefined, isTaskComplete: true,
	}, undefined, undefined, env.ctx);
	const root = getHandoffRoot(env.cwd);
	assert.equal(details.isTaskComplete, complete);
	assert.equal(readChainMeta(root, details.chainId)?.status, complete ? "completed" : "pending");
	assert.equal(readChainLock(root, details.chainId)?.sessionId, complete ? undefined : env.sessionId);
	if (complete) {
		assert.ok(details.nextChainId && details.nextChainId !== details.chainId);
		assert.equal(readChainMeta(root, details.nextChainId)?.status, "active");
		assert.equal(readChainLock(root, details.nextChainId)?.sessionId, env.sessionId);
		const hud = getLonewolfHudState(env.sessionId);
		assert.equal(hud?.phase, "running");
		assert.equal(hud?.chainId, details.nextChainId);
		assert.equal(hud?.chainIndex, 1);
	} else {
		assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_ready");
	}
	await env.emit("session_shutdown", { reason: "quit" });
});

test("session_before_compact handles manual, threshold, and overflow correctly", async (t) => {
	const cwd = makeWorkspace(t);
	const env = createMockEnv(cwd, { sessionFile: undefined }); // also test --no-session in-memory
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { type: "session_start", reason: "startup" });
	await env.runCommand("on compact-test --min-handoff-turns 0");

	// manual /compact passes through
	const manualRes = await env.emit("session_before_compact", {
		type: "session_before_compact",
		reason: "manual",
		branchEntries: [],
		signal: new AbortController().signal,
	});
	assert.equal(manualRes, undefined);

	// threshold compaction while idle cancels and queues handoff prompt for agent_settled
	const threshRes = await env.emit("session_before_compact", {
		type: "session_before_compact",
		reason: "threshold",
		branchEntries: [],
		signal: new AbortController().signal,
	});
	assert.deepEqual(threshRes, { cancel: true });
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_required");

	// Repeated threshold compaction during handoff_required must still be cancelled
	const repeatThreshRes = await env.emit("session_before_compact", {
		type: "session_before_compact",
		reason: "threshold",
		branchEntries: [],
		signal: new AbortController().signal,
	});
	assert.deepEqual(repeatThreshRes, { cancel: true });

	await env.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.equal(env.sentUserMessages.length, 1);

	// Compaction can happen after Pi has already taken a queued message for this request.
	await env.runCommand("off");
	await env.runCommand("on compact-stream-test --min-handoff-turns 0");
	env.idle = false;
	const streamThreshRes = await env.emit("session_before_compact", {
		type: "session_before_compact",
		reason: "threshold",
		branchEntries: [],
		signal: new AbortController().signal,
	});
	assert.deepEqual(streamThreshRes, { cancel: true });
	const messages = [{ role: "user", content: "already queued" }];
	await env.emit("context", { messages });
	await env.emit("context", { messages });
	assert.equal(messages.length, 2);
	assert.match(messages[1].content, /^\[LONEWOLF HANDOFF TRIGGERED\]/);
	assert.equal(env.sentUserMessages.length, 1);
	assert.equal(await env.emit("session_before_compact", { reason: "manual" }), undefined);
	assert.deepEqual(await env.emit("session_before_compact", { reason: "overflow", branchEntries: [] }), { cancel: true });
	const ready = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	assert.equal(ready.phase, "handoff_ready");
	assert.match(readFileSync(ready.lastHandoffPath!, "utf8"), /EMERGENCY OVERFLOW FALLBACK/);
	assert.equal(await env.emit("session_before_compact", { reason: "manual" }), undefined);
	for (const reason of ["threshold", "overflow"]) {
		assert.deepEqual(await env.emit("session_before_compact", { reason, branchEntries: [] }), { cancel: true });
		assert.deepEqual(restoreState(env.branchEntries, DEFAULT_CONFIG), ready);
	}
	env.idle = true;

	// Reset and test overflow emergency handoff
	await env.runCommand("off");
	await env.runCommand("on overflow-test --min-handoff-turns 0");
	const overflowRes = await env.emit("session_before_compact", {
		type: "session_before_compact",
		reason: "overflow",
		branchEntries: [
			{
				type: "message",
				id: "m1",
				parentId: null,
				timestamp: new Date().toISOString(),
				message: { role: "user", content: "Keep going on overflow test" } as any,
			},
		],
		signal: new AbortController().signal,
	});
	assert.deepEqual(overflowRes, { cancel: true });
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_ready");
	// autoSwitch is on by default -> agent_settled sends /lonewolf next
	await env.emit("agent_settled", { type: "agent_settled", aborted: false });
	const lastMsg = env.sentUserMessages.at(-1);
	assert.equal(lastMsg?.content, "/lonewolf next");
	assert.deepEqual(lastMsg?.options, { expandPromptTemplates: true });

	await env.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
});

function recordKickoff(env: MockEnv, content: string) {
	env.branchEntries.push({
		type: "message", id: "kickoff", parentId: env.branchEntries.at(-1)?.id ?? null, timestamp: new Date().toISOString(),
		message: { role: "user", content: [{ type: "text", text: content }], timestamp: Date.now() },
	});
}

function replaceSession(from: MockEnv, to: MockEnv, unrelated?: MockEnv) {
	return async (options?: any) => {
		await from.emit("session_shutdown", { reason: "new", targetSessionFile: to.sessionFile });
		await options?.setup?.(to.ctx.sessionManager);
		await unrelated?.emit("session_start", { reason: "new", previousSessionFile: "unrelated.jsonl" });
		await to.emit("session_start", { reason: "new", previousSessionFile: from.sessionFile });
		await options?.withSession?.({ ...to.ctx, async sendUserMessage(content: string) { recordKickoff(to, content); } });
		return { cancelled: false };
	};
}

test("off during the Git snapshot invalidates the pending completion handoff", async (t) => {
	const env = createMockEnv(makeWorkspace(t), { settings: { tachikoma: { lonewolf: { minHandoffTurns: 0 } } } });
	registerLonewolf(env.pi);
	await env.runCommand("handoff");
	const root = getHandoffRoot(env.cwd);
	const chainId = getLonewolfHudState(env.sessionId)!.chainId;
	let release!: () => void;
	const snapshot = new Promise<void>(resolve => { release = resolve; });
	const git = t.mock.method(env.pi, "exec", async () => {
		await snapshot;
		return { stdout: "", stderr: "", code: 1, killed: false };
	});
	const writing = env.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("old", {
		nextSessionFocus: "Done", verifiedState: ["Verified result"], uncertaintiesAndBlockers: [],
		rejectedAlternatives: [], artifactRefs: [], nextActions: [], isTaskComplete: true,
	}, undefined, undefined, env.ctx);
	assert.equal(git.mock.callCount(), 1);
	await env.runCommand("off");
	release();
	await assert.rejects(writing, /no longer active/i);
	assert.equal(readChainMeta(root, chainId)?.status, "stopped");
	assert.equal(readChainLock(root, chainId), undefined);
	assert.deepEqual(listAllChainDirs(root), [chainId]);
	assert.equal(restoreState(env.branchEntries, DEFAULT_CONFIG)?.phase, "idle");
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
});

test("unfinished handoffs continue past segment 8 and stop when the task is complete", async t => {
	const cwd = makeWorkspace(t);
	let env = createMockEnv(cwd);
	registerLonewolf(env.pi);
	await env.runCommand("on long-task --min-handoff-turns 0 --auto-switch on");
	const chainId = getLonewolfHudState(env.sessionId)!.chainId;
	for (let segment = 1; segment <= 9; segment++) {
		assert.equal(getLonewolfHudState(env.sessionId)?.chainIndex, segment);
		await env.runCommand("handoff");
		await env.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("call", {
			nextSessionFocus: "Verify", verifiedState: segment === 9 ? ["All checks verified"] : [], uncertaintiesAndBlockers: [], rejectedAlternatives: [],
			artifactRefs: [], nextActions: [], isTaskComplete: segment === 9,
		}, undefined, undefined, env.ctx);
		const sent = env.sentUserMessages.length;
		await env.emit("agent_settled", { aborted: false });
		if (segment === 9) {
			assert.equal(env.sentUserMessages.length, sent);
			assert.equal(readChainMeta(getHandoffRoot(cwd), chainId)?.status, "completed");
			break;
		}
		assert.equal(env.sentUserMessages[sent]?.content, "/lonewolf next");
		const next = createMockEnv(cwd);
		registerLonewolf(next.pi);
		env.newSessionBehavior = replaceSession(env, next);
		await env.runCommand("next");
		env = next;
	}
});

test("/clear carries only active Lonewolf settings into an independent chain, unlike /new", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const previous = createMockEnv(cwd);
	const fresh = createMockEnv(cwd, { activeTools: ["read", "Agent"] });
	const plain = createMockEnv(cwd);
	for (const env of [previous, fresh, plain]) {
		// The alias may receive session_start before Lonewolf.
		registerCommandAliases(env.pi);
		registerLonewolf(env.pi);
		t.after(() => clearLonewolfHudState(env.sessionId));
	}
	const clear = (env: MockEnv) => env.commands.get("clear").handler("", env.ctx);
	await previous.runCommand("on original");
	await previous.runCommand("on --max-tokens 80000 --min-handoff-tokens 50000 --max-turns 1 --min-handoff-turns 0 --auto-switch off");
	await previous.emit("turn_end", { outcome: "completed", messageEntryId: "original-turn", toolResults: [] });
	const original = restoreState(previous.branchEntries, DEFAULT_CONFIG)!;
	assert.equal(original.turnWarned, true);
	previous.newSessionBehavior = async () => ({ cancelled: true });
	await clear(previous);
	assert.equal(readChainLock(root, original.chainId!)?.sessionId, previous.sessionId);
	assert.equal(getLonewolfHudState(previous.sessionId)?.turnCount, 1);
	await plain.emit("session_start", { reason: "new" });
	assert.equal(getLonewolfHudState(plain.sessionId), undefined);

	previous.model = { provider: "openai", id: "alternate" };
	fresh.thinkingLevel = plain.thinkingLevel = "low";
	previous.newSessionBehavior = replaceSession(previous, fresh, plain);
	await clear(previous);
	assert.equal(getLonewolfHudState(plain.sessionId), undefined);
	assert.equal(plain.model?.provider, "anthropic");
	assert.equal(plain.thinkingLevel, "low");
	assert.deepEqual(fresh.model, previous.model);
	assert.equal(fresh.thinkingLevel, previous.thinkingLevel);
	const next = restoreState(fresh.branchEntries, DEFAULT_CONFIG);
	assert.ok(next?.enabled);
	assert.equal(next.phase, "running");
	assert.notEqual(next.chainId, original.chainId);
	assert.equal(next.chainIndex, 1);
	assert.equal(next.turnCount, 0);
	assert.equal(next.lastCountedEntryId, undefined);
	assert.equal(next.turnWarned, false);
	assert.deepEqual(next.config, original.config);
	assert.equal(readChainLock(root, original.chainId!), undefined);
	assert.equal(readChainMeta(root, original.chainId!)?.status, "active");
	assert.equal(readChainLock(root, next.chainId!)?.sessionId, fresh.sessionId);
	assert.equal(readChainMeta(root, next.chainId!)?.activeSessionId, fresh.sessionId);
	assert.equal(getLonewolfHudState(fresh.sessionId)?.turnCount, 0);
	assert.deepEqual(next.withdrawnTools, ["Agent"]);
	assert.deepEqual(fresh.activeTools, ["read"]);
	assert.equal(fresh.sentUserMessages.length, 0);
	await fresh.emit("session_start", { reason: "reload" });
	assert.equal(getLonewolfHudState(fresh.sessionId)?.chainId, next.chainId);
	await replaceSession(fresh, plain)();
	assert.equal(getLonewolfHudState(plain.sessionId), undefined);
	await previous.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(previous.sessionId)?.chainId, original.chainId);
	assert.equal(getLonewolfHudState(previous.sessionId)?.turnCount, 1);
	await previous.runCommand("off");
	previous.newSessionBehavior = replaceSession(previous, plain);
	await clear(previous);
	assert.equal(getLonewolfHudState(plain.sessionId), undefined);
});

test("/clear leaves an existing handoff pending and starts in the new workspace without a kickoff", async (t) => {
	const from = createMockEnv(makeWorkspace(t), { sessionFile: undefined });
	const to = createMockEnv(makeWorkspace(t), { sessionFile: undefined });
	for (const env of [from, to]) {
		registerLonewolf(env.pi);
		registerCommandAliases(env.pi);
		t.after(() => clearLonewolfHudState(env.sessionId));
	}
	await from.runCommand("on --min-handoff-turns 0 --auto-switch off");
	await from.emit("session_before_compact", { reason: "overflow", branchEntries: [] });
	const original = restoreState(from.branchEntries, DEFAULT_CONFIG)!;
	assert.equal(original.phase, "handoff_ready");
	from.newSessionBehavior = replaceSession(from, to);
	await from.commands.get("clear").handler("", from.ctx);
	const fresh = restoreState(to.branchEntries, DEFAULT_CONFIG)!;
	assert.equal(fresh.phase, "running");
	assert.equal(fresh.handoffRoot, getHandoffRoot(to.cwd));
	assert.equal(fresh.lastHandoffPath, undefined);
	assert.equal(fresh.triggerReason, undefined);
	assert.equal(to.sentUserMessages.length, 0);
	assert.deepEqual(listPendingChains(original.handoffRoot!).map(item => item.chainId), [original.chainId]);
});

test("fresh chain setup releases the lock and restores tools if the checkpoint fails", async (t) => {
	const env = createMockEnv(makeWorkspace(t), {
		activeTools: ["Agent", "read", "Workflow", "edit"],
		settings: { tachikoma: { lonewolf: { minHandoffTurns: 0 } } },
	});
	registerLonewolf(env.pi);
	const activeTools = [...env.activeTools];
	const append = t.mock.method(env.pi, "appendEntry", () => { throw new Error("checkpoint failed"); });
	for (const command of ["on", "handoff first focus"]) {
		await assert.rejects(env.runCommand(command), /checkpoint failed/);
		assert.equal(await env.emit("tool_call", { toolName: "edit", input: {} }), undefined);
		assert.equal(env.sentUserMessages.length, 0);
	}
	const root = getHandoffRoot(env.cwd);
	for (const chainId of listAllChainDirs(root)) assert.equal(readChainLock(root, chainId), undefined);
	assert.deepEqual(env.activeTools, activeTools);
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
	append.mock.restore();
	await env.runCommand("handoff retry focus");
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_required");
	assert.match(String(env.sentUserMessages[0].content), /Requested Next-Session Focus: retry focus/);
	await env.runCommand("off");
});

test("reload and resume recover only completed branch turns, preserving the latest config and handoff phase", async (t) => {
	const cwd = makeWorkspace(t);
	const env = createMockEnv(cwd);
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	const assistant = (id: string, stopReason: string) => env.branchEntries.push({
		type: "message", id, parentId: env.branchEntries.at(-1)?.id ?? null, timestamp: new Date().toISOString(),
		message: { role: "assistant", stopReason } as any,
	});
	const complete = (messageEntryId: string) => env.emit("turn_end", { outcome: "completed", messageEntryId, toolResults: [] });
	assistant("before-on", "stop");
	await env.runCommand("on recover --max-turns 9 --min-handoff-turns 0");
	assistant("one", "toolUse");
	await complete("one");
	await complete("one");
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 1);
	const checkpoint = env.branchEntries.at(-1)!;
	assert.ok(checkpoint.type === "custom");
	assert.equal((checkpoint.data as any).lastCountedEntryId, "one");
	const forkPoint = env.branchEntries.length;
	assistant("two", "stop");
	for (const reason of ["aborted", "error", "pending", "deferred"]) assistant(reason, reason);
	const partial = { ...(checkpoint.data as any), turnCount: undefined };
	partial.config = { ...partial.config, maxTurns: 7 };
	env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, partial);
	assistant("three", "length");
	await env.emit("session_shutdown", { reason: "reload" });
	for (const reason of ["reload", "resume", "startup"]) {
		await env.emit("session_start", { reason });
		assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 3);
		assert.equal(getLonewolfHudState(env.sessionId)?.maxTurns, 7);
	}
	await complete("three");
	assistant("four", "stop");
	await complete("four");
	await env.runCommand("status");
	assert.match(env.notifications.at(-1)!.message, /Turns: 4\/7/);
	await env.runCommand("handoff");
	assistant("handoff-reply", "stop");
	await env.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_required");
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 4);
	assert.ok(env.activeTools.includes(WRITE_HANDOFF_TOOL_NAME));
	env.branchEntries.length = forkPoint;
	await env.emit("session_tree", {});
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 1);
	assert.equal(getLonewolfHudState(env.sessionId)?.maxTurns, 9);
	await env.runCommand("off");
	await env.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
});

test("legacy counter recovery respects zero, idle, chain and segment boundaries", () => {
	const env = createMockEnv(tmpdir());
	const running = { enabled: true, phase: "running", chainId: "legacy", chainIndex: 1 };
	const save = (data: object) => env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, data);
	const count = () => restoreState(env.branchEntries, DEFAULT_CONFIG)?.turnCount;
	save({ ...running, turnCount: 8 });
	save({ ...running, turnCount: -1 });
	assert.equal(count(), 8);
	save({ ...running, turnCount: 0 });
	assert.equal(count(), 0);
	for (const boundary of [{ enabled: false, phase: "idle" }, { chainId: "another" }, { chainIndex: 2 }]) {
		save({ ...running, turnCount: 10 });
		save({ ...running, ...boundary });
		save(running);
		assert.equal(count(), 0);
	}
});

test("a busy lock suspends activation without overwriting the session, then reload recovers its count", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const env = createMockEnv(cwd);
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.runCommand("on busy");
	const chat = async (id: string) => {
		await env.emit("turn_start", {});
		env.branchEntries.push({
			type: "message", id, parentId: env.branchEntries.at(-1)?.id ?? null, timestamp: new Date().toISOString(),
			message: { role: "assistant", stopReason: "stop" } as any,
		});
		await env.emit("turn_end", { outcome: "completed", messageEntryId: id, toolResults: [] });
	};
	await chat("one");
	const chainId = getLonewolfHudState(env.sessionId)!.chainId;
	await env.emit("session_shutdown", { reason: "resume" });
	const saved = env.branchEntries.length;
	assert.ok(acquireChainLock(root, chainId, "other", process.ppid).ok);
	await env.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
	assert.equal(env.branchEntries.length, saved);
	assert.equal(readChainLock(root, chainId)?.pid, process.ppid);
	await chat("paused");
	await env.emit("session_start", { reason: "reload" });
	await chat("still-paused");
	assert.ok(releaseChainLock(root, chainId, process.ppid));
	await env.emit("session_start", { reason: "reload" });
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 1);
	assert.equal(readChainLock(root, chainId)?.sessionId, env.sessionId);
	await env.emit("session_start", { reason: "reload" });
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 1);
	await chat("two");
	await env.emit("session_start", { reason: "reload" });
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 2);
	const other = createMockEnv(cwd);
	other.branchEntries.push(...env.branchEntries);
	registerLonewolf(other.pi);
	await other.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(other.sessionId), undefined);
	assert.equal(readChainLock(root, chainId)?.sessionId, env.sessionId);
	await env.emit("session_shutdown", { reason: "resume" });
	await other.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(other.sessionId), undefined, "metadata also guards an unlocked chain");
	assert.equal(readChainLock(root, chainId), undefined);
});

test("clean --all cannot resurrect a completed segment via an earlier running branch", async (t) => {
	const env = createMockEnv(makeWorkspace(t));
	registerLonewolf(env.pi);
	await env.runCommand("on history");
	const { chainId } = getLonewolfHudState(env.sessionId)!;
	const root = getHandoffRoot(env.cwd);
	const tip = env.branchEntries.length;
	await env.runCommand("off");
	await env.runCommand("clean --all");
	assert.equal(readChainMeta(root, chainId), undefined);
	env.branchEntries.length = tip;
	await env.emit("session_tree", {});
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
	assert.deepEqual(listAllChainDirs(root), []);
	assert.match(env.notifications.at(-1)!.message, /lonewolf on/);
});

for (const status of ["blocked", "paused", "goalCorrupt"] as const) {
	test(`unstarted ${status} handoff survives quit after next and resume, but is consumed after chat`, async (t) => {
		const cwd = makeWorkspace(t);
		const root = getHandoffRoot(cwd);
		const session = () => {
			const env = createMockEnv(cwd);
			registerLonewolf(env.pi);
			t.after(() => clearLonewolfHudState(env.sessionId));
			return env;
		};
		const source = session();
		await source.runCommand("on unstarted --min-handoff-turns 0");
		const snap = restoreState(source.branchEntries, DEFAULT_CONFIG)!;
		const chainId = snap.chainId!;
		const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
		const goal = createChainGoal({ objective: "Check output", acceptanceCriteria: ["Verify"], constraints: [], blockedCondition: "Ask user" })!;
		if (status !== "goalCorrupt") goal.loopStatus = status;
		source.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, {
			...snap, enhancement: { phase: "executing" }, ...(status === "goalCorrupt" ? { goalCorrupt: true } : { goal }),
		});
		await source.emit("session_start", { reason: "reload" });
		await source.runCommand("handoff");
		await source.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("save", {
			nextSessionFocus: "Wait", verifiedState: [], uncertaintiesAndBlockers: [], rejectedAlternatives: [], artifactRefs: [], nextActions: [],
		}, undefined, undefined, source.ctx);
		const original = readChainMeta(root, chainId)!;
		assert.equal(original.status, "pending");
		for (const command of ["next", `resume ${chainId}`, "resume"]) {
			const from = command === "next" ? source : session();
			const target = session();
			from.newSessionBehavior = replaceSession(from, target);
			await from.runCommand(command);
			assert.equal(getLonewolfHudState(target.sessionId)?.chainIndex, 2);
			assert.equal(readChainLock(root, chainId)?.sessionId, target.sessionId);
			assert.ok(!target.branchEntries.some(e => e.type === "message"));
			assert.equal(target.sentUserMessages.length, 0);
			if (command === "resume") recordKickoff(target, "Inspect the handoff");
			await target.emit("session_shutdown", { reason: "quit" });
			assert.equal(readChainLock(root, chainId), undefined);
			if (command !== "resume") {
				assert.deepEqual(listPendingChains(root), [{ chainId, meta: original }]);
			} else {
				assert.deepEqual(listPendingChains(root), []);
				assert.equal(readChainMeta(root, chainId)?.activeSessionId, target.sessionId);
				await target.emit("session_start", { reason: "resume" });
				assert.equal(getLonewolfHudState(target.sessionId)?.chainIndex, 2);
				await target.runCommand("off");
			}
		}
	});
}

test("cancelled or failed resume keeps the original lock and returns the target to the pending list", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const env = createMockEnv(cwd);
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.runCommand("on keep");
	const original = getLonewolfHudState(env.sessionId)!.chainId;
	const target = "pending-task";
	commitHandoff({ handoffRoot: root, chainId: target, chainIndex: 3, nextSessionFocus: "resume", markdown: "fixture", config: DEFAULT_CONFIG, isTaskComplete: false });
	for (const cancel of [true, false]) {
		env.newSessionBehavior = async () => {
			assert.equal(readChainLock(root, original)?.sessionId, env.sessionId);
			if (!cancel) throw new Error("switch failed");
			return { cancelled: true };
		};
		if (cancel) await env.runCommand(`resume ${target}`);
		else await assert.rejects(env.runCommand(`resume ${target}`), /switch failed/);
		assert.equal(readChainLock(root, original)?.sessionId, env.sessionId);
		assert.deepEqual(listPendingChains(root).map(item => item.chainId), [target]);
	}
	const next = createMockEnv(cwd, { sessionFile: undefined });
	const unrelated = createMockEnv(cwd, { sessionFile: undefined });
	for (const session of [next, unrelated]) {
		registerLonewolf(session.pi);
		t.after(() => clearLonewolfHudState(session.sessionId));
	}
	env.newSessionBehavior = replaceSession(env, next, unrelated);
	await env.runCommand("resume");
	assert.equal(getLonewolfHudState(unrelated.sessionId), undefined);
	assert.equal(unrelated.branchEntries.length, 0);
	assert.equal(next.branchEntries.at(-1)?.id, "kickoff");
	assert.equal(readChainLock(root, original), undefined);
	assert.equal(readChainLock(root, target)?.sessionId, next.sessionId);
	assert.equal(getLonewolfHudState(next.sessionId)?.turnCount, 0);
	assert.equal(readChainMeta(root, target)?.chainIndex, 4);
	assert.equal(readChainMeta(root, target)?.activeSessionId, next.sessionId);
});

test("cross-session handoff preserves lock across newSession, restores model/thinking, and reverts meta on withSession error", async (t) => {
	const cwd = makeWorkspace(t);
	const env1 = createMockEnv(cwd, { sessionId: "sess-chain-1" });
	env1.model = { provider: "openai", id: "gpt-5" };
	env1.thinkingLevel = "medium";
	t.after(() => clearLonewolfHudState(env1.sessionId));

	registerLonewolf(env1.pi);
	await env1.emit("session_start", { type: "session_start", reason: "startup" });
	await env1.runCommand("on relay-task --min-handoff-turns 0");
	const chainId = getLonewolfHudState(env1.sessionId)!.chainId;
	const root = getHandoffRoot(cwd);

	// Trigger manual handoff and write handoff doc
	await env1.runCommand("handoff Next focus");
	await env1.tools.get(WRITE_HANDOFF_TOOL_NAME).execute(
		"call-relay",
		{
			nextSessionFocus: "Continue relay",
			verifiedState: ["Step 1 done"],
			uncertaintiesAndBlockers: [],
			rejectedAlternatives: [],
			artifactRefs: ["README.md"],
			nextActions: ["Step 2"],
		},
		undefined,
		undefined,
		env1.ctx,
	);

	// Simulate mid-session /enter-worktree changing cwd before /lonewolf next: handoffRoot must stay anchored!
	const worktreeCwd = mkdtempSync(join(tmpdir(), "pi-lonewolf-wt-"));
	t.after(() => rmSync(worktreeCwd, { recursive: true, force: true }));
	env1.cwd = worktreeCwd;

	// Create second extension instance simulating Pi's newSession() reload + withSession()
	const env2 = createMockEnv(worktreeCwd, { sessionId: "sess-chain-2" });
	env2.model = { provider: "anthropic", id: "default-model" };
	env2.thinkingLevel = "low";
	t.after(() => clearLonewolfHudState(env2.sessionId));
	registerLonewolf(env2.pi);

	let kickoffReceived = "";
	env1.newSessionBehavior = async (opts) => {
		// 1. Old session shuts down with reason "new" -> lock MUST NOT be released because switchingChainId matches!
		await env1.emit("session_shutdown", { type: "session_shutdown", reason: "new" });
		assert.ok(readChainLock(root, chainId), "active.lock must survive same-chain newSession shutdown");

		// 2. New instance runs session_start (reason: "new") -> claims pending handoff
		await opts.setup(env2.ctx.sessionManager);
		await env2.emit("session_start", { type: "session_start", reason: "new" });

		// 3. withSession runs on replacementCtx
		await opts.withSession({
			...env2.ctx,
			async sendUserMessage(content: string) { kickoffReceived = content; recordKickoff(env2, content); },
		});
		return { cancelled: false };
	};

	await env1.runCommand("next");
	assert.match(kickoffReceived, /LONEWOLF CONTINUATION — Chain #2/);
	assert.match(kickoffReceived, /Continue relay/);
	assert.deepEqual(env2.model, { provider: "openai", id: "gpt-5" }, "model restored on new session");
	assert.equal(env2.thinkingLevel, "medium", "thinkingLevel restored on new session");
	assert.equal(getLonewolfHudState(env2.sessionId)?.chainIndex, 2);
	assert.equal(getLonewolfHudState(env2.sessionId)?.phase, "running");
	assert.equal(readChainMeta(root, chainId)?.status, "active");
	assert.equal(readChainMeta(root, chainId)?.chainIndex, 2);
	assert.equal(readChainMeta(root, chainId)?.activeSessionId, env2.sessionId);
	await env2.emit("session_shutdown", { reason: "resume" });
	await env1.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(env1.sessionId), undefined, "consumed handoff must stay inactive");
	assert.equal(readChainLock(root, chainId), undefined);
	await env2.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(env2.sessionId)?.chainIndex, 2);
	await env2.runCommand("next");
	assert.equal(readChainMeta(root, chainId)?.chainIndex, 2, "cannot replay an already consumed handoff");

	// Now test withSession failure reverting meta.json to pending
	await env2.runCommand("handoff Fail test");
	await env2.tools.get(WRITE_HANDOFF_TOOL_NAME).execute(
		"call-fail",
		{
			nextSessionFocus: "Recover",
			verifiedState: ["Ok"],
			uncertaintiesAndBlockers: [],
			rejectedAlternatives: [],
			artifactRefs: ["README.md"],
			nextActions: ["Retry"],
		},
		undefined,
		undefined,
		env2.ctx,
	);
	const env3 = createMockEnv(worktreeCwd, { sessionId: "sess-chain-3" });
	t.after(() => clearLonewolfHudState(env3.sessionId));
	registerLonewolf(env3.pi);
	env2.newSessionBehavior = async (opts) => {
		await env2.emit("session_shutdown", { type: "session_shutdown", reason: "new" });
		await opts.setup(env3.ctx.sessionManager);
		await env3.emit("session_start", { type: "session_start", reason: "new" });
		await opts.withSession({
			...env3.ctx,
			async sendUserMessage() { throw new Error("No API key configured"); },
		});
		return { cancelled: false };
	};
	await env2.runCommand("next");
	assert.equal(readChainMeta(root, chainId)?.status, "pending", "failed kickoff must revert meta to pending");
	assert.ok(env3.notifications.some((n) => n.type === "error" && /No API key configured/.test(n.message)));

	assert.equal(readChainMeta(root, chainId)?.chainIndex, 2);
	assert.equal(readChainLock(root, chainId), undefined, "failed kickoff must not strand the target lock");
	assert.equal(getLonewolfHudState(env3.sessionId), undefined);
	await env2.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(env2.sessionId)?.phase, "handoff_ready");
	await env2.runCommand("off");
	await env1.emit("session_start", { reason: "resume" });
	assert.equal(getLonewolfHudState(env1.sessionId), undefined, "completed chain must not reactivate");
	await env3.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
	assert.equal(readChainLock(root, chainId), undefined, "quit releases active.lock");
});

test("fork resets lonewolf to idle, session_tree restores branch state, and in-place update + completions work", async (t) => {
	const cwd = makeWorkspace(t);
	const env = createMockEnv(cwd);
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { type: "session_start", reason: "startup" });
	await env.runCommand("on branch-task --max-tokens 100000 --max-turns 50");
	const chainId = getLonewolfHudState(env.sessionId)!.chainId;
	const root = getHandoffRoot(cwd);

	// In-place update while running updates config and keeps chainId/chainIndex
	await env.runCommand("on --max-tokens 60000 --max-turns 20");
	const hudAfterUpdate = getLonewolfHudState(env.sessionId);
	assert.equal(hudAfterUpdate?.chainId, chainId);
	assert.equal(hudAfterUpdate?.maxTokens, 60_000);
	assert.equal(hudAfterUpdate?.minHandoffTokens, 48_000);

	// Completions for subcommands and flags
	const cmd = env.commands.get("lonewolf");
	assert.ok(cmd.getArgumentCompletions("").some((i: any) => i.label === "resume"));
	assert.ok(cmd.getArgumentCompletions("on --max").some((i: any) => i.label === "--max-tokens"));
	assert.ok(cmd.getArgumentCompletions("on --min").some((i: any) => i.label === "--min-handoff-turns"));
	assert.ok(cmd.getArgumentCompletions("clean ").some((i: any) => i.label === "--all"));

	// /lonewolf resume rejects path traversal
	await env.runCommand("resume ../evil");
	assert.ok(env.notifications.some((n) => n.type === "error" && /Invalid chain ID/.test(n.message)));

	// Forked session inherits branch entries containing enabled=true -> auto-disables without touching parent lock
	const forkEnv = createMockEnv(cwd, { sessionId: "sess-fork" });
	forkEnv.branchEntries.push(...env.branchEntries);
	t.after(() => clearLonewolfHudState(forkEnv.sessionId));
	registerLonewolf(forkEnv.pi);
	await forkEnv.emit("session_start", { type: "session_start", reason: "fork" });
	assert.equal(getLonewolfHudState(forkEnv.sessionId), undefined);
	assert.ok(readChainLock(root, chainId), "fork must not delete parent's active.lock");
	const lastForkEntry = forkEnv.branchEntries.at(-1);
	assert.equal(lastForkEntry?.type, "custom");
	if (lastForkEntry?.type === "custom") {
		assert.equal(lastForkEntry.customType, LONEWOLF_STATE_ENTRY_TYPE);
		assert.equal((lastForkEntry.data as any).enabled, false);
	}

	// session_tree navigating to an earlier idle branch releases lock and restores idle
	env.branchEntries.length = 0;
	await env.emit("session_tree", { type: "session_tree", newLeafId: null, oldLeafId: "e-1" });
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
	assert.equal(readChainLock(root, chainId), undefined);
	assert.ok(existsSync(join(root, "chains")));
});

for (const trigger of ["compaction", "turn_end"]) test(`Pi SDK: ${trigger} delivers the handoff on the next request despite slow input and queued messages`, async (t) => {
	const harness = createTestHarness();
	const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
	const prevOffline = process.env.PI_OFFLINE;
	t.after(() => {
		if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
		if (prevOffline === undefined) delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = prevOffline;
		rmSync(getHandoffRoot(harness.directory), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
		harness.dispose();
	});

	process.env.PI_CODING_AGENT_DIR = join(harness.directory, "agent");
	process.env.PI_OFFLINE = "1";
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const ai: typeof import("@earendil-works/pi-ai") = await import(harness.moduleUrl("@earendil-works/pi-ai"));

	let turnIdx = 0;
	const seenUsers: string[][] = [];
	const settings = {
		tachikoma: { lonewolf: { promptEnhancement: false } },
		compaction: { enabled: true, reserveTokens: 5000, keepRecentTokens: 10 },
		retry: { enabled: false },
		cacheWarming: "off",
		defaultProjectTrust: "never",
	} as const;
	const settingsManager = sdk.SettingsManager.inMemory(settings);
	const lonewolfEntry = harness.copyExtension("lonewolf.ts", "lonewolf.ts");
	const createServices = () => sdk.createAgentSessionServices({
		cwd: harness.directory,
		agentDir: process.env.PI_CODING_AGENT_DIR,
		settingsManager,
		resourceLoaderOptions: {
			additionalExtensionPaths: [fileURLToPath(lonewolfEntry), fileURLToPath(new URL("command-aliases.ts", lonewolfEntry))],
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			extensionFactories: [
				(api) => {
					api.on("turn_end", () => {
						if (turnIdx === 2) api.sendMessage({ customType: "queued", content: "already queued", display: false }, { deliverAs: "steer" });
					});
					api.on("input", async event => {
						if (trigger === "compaction" && event.text.startsWith("[LONEWOLF CONTINUATION")) return { action: "handled" };
						await new Promise((resolve) => setTimeout(resolve, 120));
						return { action: "continue" };
					});
					api.registerProvider("lw-sdk-test", {
						apiKey: "disposable",
						api: "openai-completions",
						baseUrl: "https://example.invalid",
						models: [
							{
								id: "m",
								name: "m",
								reasoning: false,
								input: ["text"],
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
								contextWindow: 20_000,
								maxTokens: 512,
							},
						],
						streamSimple(model, context) {
							turnIdx++;
							const userTexts = context.messages
								.filter((m) => m.role === "user")
								.map((m) => (typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join("")));
							seenUsers.push(userTexts);
							const stream = ai.createAssistantMessageEventStream();
							if (turnIdx === 1 || turnIdx > 4) {
								stream.push({
									type: "done",
									reason: "stop",
									message: {
										role: "assistant",
										api: model.api,
										provider: model.provider,
										model: model.id,
										content: [{ type: "text", text: "A".repeat(200) }],
										stopReason: "stop",
										timestamp: Date.now(),
										usage: { input: 5000, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 5050, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
									},
								});
							} else if (turnIdx === 2) {
								// 16050 crosses Pi's compaction threshold. A 14000 hard limit fires at turn_end first.
								stream.push({
									type: "done",
									reason: "toolUse",
									message: {
										role: "assistant",
										api: model.api,
										provider: model.provider,
										model: model.id,
										content: [{ type: "toolCall", id: "tc-1", name: "ls", arguments: {} }],
										stopReason: "toolUse",
										timestamp: Date.now(),
										usage: { input: 16000, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 16050, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
									},
								});
							} else if (turnIdx === 3) {
								// Model calls write_handoff immediately upon seeing the steered handoff user message
								stream.push({
									type: "done",
									reason: "toolUse",
									message: {
										role: "assistant",
										api: model.api,
										provider: model.provider,
										model: model.id,
										content: [
											{
												type: "toolCall",
												id: "tc-handoff",
												name: WRITE_HANDOFF_TOOL_NAME,
												arguments: {
													nextSessionFocus: "Continue cleanly",
													verifiedState: ["Turn 2 completed"],
													uncertaintiesAndBlockers: [],
													rejectedAlternatives: [],
													artifactRefs: ["README.md"],
													nextActions: ["Verify next turn"],
													isTaskComplete: false,
												},
											},
										],
										stopReason: "toolUse",
										timestamp: Date.now(),
										usage: { input: 16200, output: 80, cacheRead: 0, cacheWrite: 0, totalTokens: 16280, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
									},
								});
							} else {
								stream.push({
									type: "done",
									reason: "stop",
									message: {
										role: "assistant",
										api: model.api,
										provider: model.provider,
										model: model.id,
										content: [{ type: "text", text: "HANDOFF_SAVED" }],
										stopReason: "stop",
										timestamp: Date.now(),
										usage: { input: 16300, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 16320, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
									},
								});
							}
							return stream;
						},
					});
				},
			],
		},
	});

	const runtime = await sdk.createAgentSessionRuntime(async options => {
		const services = await createServices();
		const result = await sdk.createAgentSessionFromServices({ ...options, services });
		return { ...result, services, diagnostics: services.diagnostics };
	}, { cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, sessionManager: sdk.SessionManager.inMemory(harness.directory) });
	t.after(() => runtime.dispose());
	const errors: unknown[] = [];
	const bind = (session: AgentSession) => session.bindExtensions({
		mode: "print",
		onError: (err) => errors.push(err),
		commandContextActions: { newSession: options => runtime.newSession(options) } as ExtensionCommandContextActions,
	});
	runtime.setRebindSession(bind);
	const session = runtime.session;
	await bind(session);

	await session.prompt(`/lonewolf on --max-tokens ${trigger === "compaction" ? 20000 : 14000} --min-handoff-turns 0 --auto-switch off`);
	await session.prompt("turn 1 " + "x".repeat(200));
	await session.waitForIdle();
	await session.reload();
	assert.equal(getLonewolfHudState(session.sessionManager.getSessionId())?.turnCount, 1);
	await session.prompt("turn 2 " + "y".repeat(200));
	await session.waitForIdle();

	assert.deepEqual(errors, []);
	assert.equal(seenUsers.length, 4, "no extra compaction LLM calls should occur");
	assert.ok(seenUsers[2].includes("already queued"));
	const prompts = seenUsers[2].filter(text => text.startsWith("[LONEWOLF HANDOFF TRIGGERED]"));
	assert.equal(prompts.length, 1);
	assert.match(prompts[0], trigger === "compaction" ? /compaction intercepted/ : /hard limit reached/);
	assert.equal(seenUsers.flat().some(text => text.startsWith("<conversation>")), false);

	const root = getHandoffRoot(harness.directory);
	const { chainId } = getLonewolfHudState(session.sessionManager.getSessionId())!;
	const pending = readChainMeta(root, chainId);
	assert.equal(pending?.status, "pending");
	await session.prompt("/lonewolf next");
	assert.notEqual(runtime.session, session);
	const target = runtime.session.sessionManager;
	if (trigger === "turn_end") {
		assert.match(seenUsers[4].at(-1)!, /^\[LONEWOLF CONTINUATION/);
		assert.equal(getLonewolfHudState(target.getSessionId())?.chainIndex, 2);
		assert.equal(readChainMeta(root, chainId)?.activeSessionId, target.getSessionId());
		await runtime.session.prompt("/clear");
		const fresh = getLonewolfHudState(runtime.session.sessionManager.getSessionId());
		assert.equal(fresh?.maxTokens, 14000);
		assert.notEqual(fresh?.chainId, chainId);
		assert.deepEqual(errors, []);
		return;
	}
	// A handled input resolves sendUserMessage but does not append a user entry.
	assert.equal(target.getBranch().some(entry => entry.type === "message"), false);
	assert.equal(restoreState(target.getBranch(), DEFAULT_CONFIG)?.phase, "idle");
	assert.equal(getLonewolfHudState(target.getSessionId()), undefined);
	assert.deepEqual(readChainMeta(root, chainId), pending);
	assert.deepEqual(listPendingChains(root).map(item => item.chainId), [chainId]);
	assert.deepEqual(errors, []);
});

test("/lonewolf off writes stopped status, abort pauses active goal, and extension U1/U2 never overrides blocked/paused across handoff", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const env1 = createMockEnv(cwd, { sessionId: "sess-goal-1" });
	t.after(() => clearLonewolfHudState(env1.sessionId));
	registerLonewolf(env1.pi);
	await env1.emit("session_start", { reason: "startup" });
	await env1.runCommand("on goal-lifecycle --min-handoff-turns 0");
	const chainId = getLonewolfHudState(env1.sessionId)!.chainId;

	const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
	const goal = createChainGoal({
		objective: "Ship export fix",
		acceptanceCriteria: ["Fix encoding", "Run regression test"],
		constraints: ["Do not push"],
		blockedCondition: "Ask if env missing",
	})!;
	const current = restoreState(env1.branchEntries, DEFAULT_CONFIG)!;
	env1.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, {
		...current,
		enhancement: { phase: "executing" },
		goal,
	});
	await env1.emit("session_start", { reason: "reload" });
	assert.equal(getLonewolfHudState(env1.sessionId)?.goal?.status, "active");

	// Esc abort pauses active goal with user_abort
	await env1.emit("agent_settled", { type: "agent_settled", aborted: true });
	assert.equal(restoreState(env1.branchEntries, DEFAULT_CONFIG)?.goal?.loopStatus, "paused");
	assert.equal(restoreState(env1.branchEntries, DEFAULT_CONFIG)?.goal?.pauseReason, "user_abort");
	assert.equal(readChainMeta(root, chainId)?.goal?.loopStatus, "paused");

	// Hand off while paused -> Chain #2 must preserve paused status even after extension-sent U1 kickoff!
	await env1.runCommand("handoff Continue after pause");
	await env1.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("h-paused", {
		nextSessionFocus: "Await user",
		verifiedState: ["Paused cleanly"],
		uncertaintiesAndBlockers: [],
		rejectedAlternatives: [],
		artifactRefs: ["README.md"],
		nextActions: ["Wait for user"],
		isTaskComplete: false,
	}, undefined, undefined, env1.ctx);

	const env2 = createMockEnv(cwd, { sessionId: "sess-goal-2" });
	t.after(() => clearLonewolfHudState(env2.sessionId));
	registerLonewolf(env2.pi);
	env1.newSessionBehavior = async (opts) => {
		await env1.emit("session_shutdown", { reason: "new" });
		await opts.setup(env2.ctx.sessionManager);
		await env2.emit("session_start", { reason: "new" });
		await opts.withSession({
			...env2.ctx,
			async sendUserMessage(content: string) {
				const transformed = await env2.emit("input", { source: "extension", text: content, images: [] });
				await env2.emit("before_agent_start", {
					type: "before_agent_start",
					messageType: "user",
					prompt: content,
					images: transformed?.images ?? [],
					systemPromptOptions: { sections: {}, selectedTools: ["read"] },
				});
				recordKickoff(env2, content);
			},
		});
		return { cancelled: false };
	};
	await env1.runCommand("next");
	assert.equal(getLonewolfHudState(env2.sessionId)?.goal?.status, "paused", "extension kickoff U1 must not resume paused goal");

	// Genuine interactive user input restores paused -> active
	await env2.emit("input", { source: "interactive", text: "Please resume now" });
	await env2.emit("before_agent_start", {
		type: "before_agent_start",
		messageType: "user",
		prompt: "Please resume now",
		systemPromptOptions: { sections: {}, selectedTools: ["read"] },
	});
	assert.equal(getLonewolfHudState(env2.sessionId)?.goal?.status, "active");

	// /lonewolf off writes status="stopped", never "completed"
	await env2.runCommand("off");
	assert.equal(readChainMeta(root, chainId)?.status, "stopped");
	assert.match(env2.notifications.at(-1)!.message, /stopped/i);
});

test("corrupted goal metadata disables auto-continuation and blocks auto-completion", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const env = createMockEnv(cwd, { sessionId: "sess-corrupt" });
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { reason: "startup" });
	await env.runCommand("on corrupt-check --min-handoff-turns 0");
	const chainId = getLonewolfHudState(env.sessionId)!.chainId;

	const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, {
		...snap,
		enhancement: { phase: "executing" },
		goal: { schemaVersion: 999, objective: "broken" },
	});
	await env.emit("session_start", { reason: "reload" });
	assert.ok(env.notifications.some((n) => n.type === "warning" && /corrupted goal/i.test(n.message)));

	const settle = await env.emit("agent_before_settle", {
		type: "agent_before_settle",
		outcome: "completed",
		entries: [],
		continue: false,
		context: { canContinue: true, pendingMessages: [], contextEntries: [], contextMessages: [], llmMessages: [] },
	});
	assert.equal(settle, undefined);

	await env.runCommand("handoff");
	const res = await env.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("c1", {
		nextSessionFocus: "Inspect",
		verifiedState: ["Some fact"],
		uncertaintiesAndBlockers: [],
		rejectedAlternatives: [],
		artifactRefs: [],
		nextActions: [],
		isTaskComplete: true,
	}, undefined, undefined, env.ctx);
	assert.equal(res.details.isTaskComplete, false);
	assert.equal(readChainMeta(root, chainId)?.status, "pending");
	await env.runCommand("off");
});

test("slow circuit breaker pauses after 5 consecutive agent_before_settle nudges without Chain Goal progress", async (t) => {
	const cwd = makeWorkspace(t);
	const env = createMockEnv(cwd, { sessionId: "sess-slow-fuse" });
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { reason: "startup" });
	await env.runCommand("on slow-fuse");

	const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
	const goal = createChainGoal({
		objective: "Fix flaky test",
		acceptanceCriteria: ["Test passes 5 times"],
		constraints: [],
		blockedCondition: "Ask if test env broken",
	})!;
	const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, {
		...snap,
		enhancement: { phase: "executing" },
		goal,
	});
	await env.emit("session_start", { reason: "reload" });

	for (let i = 1; i <= 5; i++) {
		env.branchEntries.push({
			type: "message",
			id: `msg-${i}`,
			parentId: env.branchEntries.at(-1)?.id ?? null,
			timestamp: new Date().toISOString(),
			message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `try ${i}` }] } as any,
		});
		await env.emit("turn_end", {
			type: "turn_end",
			outcome: "completed",
			messageEntryId: `msg-${i}`,
			toolResults: [{ toolCallId: `tc-${i}`, isError: false, content: [{ type: "text", text: "ok" }] }],
			context: { pendingMessages: [] },
		});
		const res = await env.emit("agent_before_settle", {
			type: "agent_before_settle",
			outcome: "completed",
			entries: [],
			continue: false,
			context: { canContinue: true, pendingMessages: [], contextEntries: [], contextMessages: [], llmMessages: [] },
		});
		if (i < 5) {
			assert.equal(res?.continue, true, `nudge ${i} should continue`);
		} else {
			assert.equal(res, undefined, "5th consecutive nudge without goal delta must trip slow fuse");
		}
	}
	const paused = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	assert.equal(paused.goal?.loopStatus, "paused");
	assert.equal(paused.goal?.pauseReason, "stagnant");
	await env.runCommand("off");
});

test("in-flight secret guards block sensitive files/dumps, redact tool_result/context, respect settings whitelist, and pause on gateway error", async (t) => {
	const cwd = makeWorkspace(t);
	let settingsObj: unknown = {};
	const env = createMockEnv(cwd, { sessionId: "sess-sec-guard" });
	(env.pi as any).getSettings = () => settingsObj;
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { reason: "startup" });
	await env.runCommand("on sec-guard");

	const rsaFile = ["id_", "rsa"].join("");
	// Default: blocks reading .env, private keys, and shell credential dumps
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "read", input: { path: ".env" } }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "read", input: { path: `/root/.ssh/${rsaFile}` } }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "grep", input: { path: ".env.production", pattern: "DB" } }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "bash", input: { command: "cat .env" } }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "bash", input: { command: "printenv" } }))?.block, true);

	// Allows benign templates and normal files/commands
	assert.equal(await env.emit("tool_call", { type: "tool_call", toolName: "read", input: { path: ".env.example" } }), undefined);
	assert.equal(await env.emit("tool_call", { type: "tool_call", toolName: "bash", input: { command: "env NODE_ENV=test npm test" } }), undefined);

	// tool_result returns undefined on clean output (no mutation)
	const cleanRes = await env.emit("tool_result", {
		type: "tool_result",
		toolCallId: "tr-clean",
		toolName: "read",
		input: { path: "README.md" },
		content: [{ type: "text", text: "Normal output without credentials." }],
	});
	assert.equal(cleanRes, undefined);

	// tool_result redacts secrets in both content and structuredContent
	const fakeKey = ["sk", "proj", "1234567890abcdef12345678"].join("-");
	const dirtyRes = await env.emit("tool_result", {
		type: "tool_result",
		toolCallId: "tr-dirty",
		toolName: "bash",
		input: { command: "node script.mjs" },
		content: [{ type: "text", text: `Output leaked ${fakeKey}` }],
		structuredContent: { db: "postgres://admin:superPass99@db.local:5432/app" },
	});
	assert.ok(dirtyRes);
	assert.equal(dirtyRes.content[0].text, "Output leaked [REDACTED_KEY]");
	assert.match(dirtyRes.content[1].text, /redacted before sending to the model gateway/i);
	assert.deepEqual(dirtyRes.structuredContent, { db: "postgres://admin:[REDACTED]@db.local:5432/app" });

	// context and context_with_system hooks sanitize toolResult, user, and assistant toolCall.arguments
	const skProj = ["sk", "-proj-"].join("");
	const bearerKw = ["Bea", "rer"].join("");
	const bearerTok = ["super_secret_", "token_"].join("");
	const cleanCtx = await env.emit("context", {
		type: "context",
		messages: [{ role: "toolResult", content: [{ type: "text", text: "clean log" }] }],
	});
	assert.equal(cleanCtx, undefined);
	const dirtyCtx = await env.emit("context", {
		type: "context",
		messages: [
			{ role: "user", content: `prompt with ${skProj}{}` },
			{
				role: "assistant",
				content: [
					{
						type: "toolCall",
						id: "call-1",
						name: "codemode",
						arguments: {
							code: `format!("${skProj}{}") && format!("${bearerKw} ${bearerTok}{}")`,
							displaySummary: "edit tests",
						},
					},
				],
			},
			{ role: "toolResult", content: [{ type: "text", text: `old log ${fakeKey}` }] },
		],
	});
	assert.ok(dirtyCtx);
	assert.equal(dirtyCtx.messages[0].content, "prompt with [REDACTED_KEY]{}");
	assert.deepEqual(dirtyCtx.messages[1].content[0].arguments, {
		code: 'format!("[REDACTED_KEY]{}") && format!("Bearer [REDACTED_TOKEN]{}")',
		displaySummary: "edit tests",
	});
	assert.equal(dirtyCtx.messages[2].content[0].text, "old log [REDACTED_KEY]");

	const dirtyWithSystem = await env.emit("context_with_system", {
		type: "context_with_system",
		messages: [
			{ role: "system", content: "sys" },
			{
				role: "assistant",
				content: [{ type: "toolCall", id: "call-2", name: "codemode", arguments: { code: `${skProj}{}` } }],
			},
		],
	});
	assert.ok(dirtyWithSystem);
	assert.equal(dirtyWithSystem.messages[1].content[0].arguments.code, "[REDACTED_KEY]{}");

	// Gateway 403 / policy error pauses active ChainGoal cleanly
	const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
	const goal = createChainGoal({
		objective: "Test gateway pause",
		acceptanceCriteria: ["Done"],
		constraints: [],
		blockedCondition: "Ask",
	})!;
	const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
	await env.emit("session_start", { reason: "reload" });
	await env.emit("turn_end", {
		type: "turn_end",
		outcome: "error",
		message: { role: "assistant", errorMessage: "HTTP 403: blocked by gateway DLP policy" },
		toolResults: [],
		context: { pendingMessages: [] },
	});
	const paused = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	assert.equal(paused.goal?.loopStatus, "paused");
	assert.equal(paused.goal?.pauseReason, "gateway_blocked");

	// Respects settings.json whitelist & disable flags on new chain
	await env.runCommand("off");
	settingsObj = {
		tachikoma: {
			lonewolf: {
				allowedSensitivePaths: [".env.test"],
				redactToolResults: false,
			},
		},
	};
	await env.runCommand("on sec-whitelist");
	assert.equal(await env.emit("tool_call", { type: "tool_call", toolName: "read", input: { path: ".env.test" } }), undefined);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "read", input: { path: ".env.production" } }))?.block, true);
	assert.equal(
		await env.emit("tool_result", {
			type: "tool_result",
			toolCallId: "tr-off",
			toolName: "read",
			input: { path: "x.txt" },
			content: [{ type: "text", text: `raw ${fakeKey}` }],
		}),
		undefined,
	);
	assert.equal(
		await env.emit("context_with_system", {
			type: "context_with_system",
			messages: [{ role: "assistant", content: [{ type: "toolCall", id: "c-off", name: "codemode", arguments: { code: `${skProj}{}` } }] }],
		}),
		undefined,
	);
	await env.runCommand("off");
});

test("consecutive zero-turn automatic handoffs pause auto-switch and warn the user to check maxTokens", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	let env = createMockEnv(cwd, { sessionId: "sess-zero-1" });
	env.tokens = 10_000;
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { reason: "startup" });
	await env.runCommand("on zero-loop --max-tokens 9000 --min-handoff-turns 0 --auto-switch on");
	const chainId = getLonewolfHudState(env.sessionId)!.chainId;

	// Segment 1: threshold compaction/auto handoff with 0 execution turns -> streak=1, auto-switch allowed once
	await env.emit("session_before_compact", { reason: "threshold", branchEntries: [] });
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_required");
	await env.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("zh-1", {
		nextSessionFocus: "Try fresh session",
		verifiedState: ["Context exceeded maxTokens before turn 1"],
		uncertaintiesAndBlockers: [],
		rejectedAlternatives: [],
		artifactRefs: [],
		nextActions: ["Start task"],
		isTaskComplete: false,
	}, undefined, undefined, env.ctx);
	assert.equal(readChainMeta(root, chainId)?.consecutiveZeroTurnHandoffs, 1);
	await env.emit("agent_settled", { aborted: false });
	assert.equal(env.sentUserMessages.at(-1)?.content, "/lonewolf next");

	// Switch to Segment 2: startup context is still 10,000 >= 9,000, hits auto handoff again with 0 turns -> streak=2 -> pauses auto-switch!
	const env2 = createMockEnv(cwd, { sessionId: "sess-zero-2" });
	env2.tokens = 10_000;
	t.after(() => clearLonewolfHudState(env2.sessionId));
	registerLonewolf(env2.pi);
	env.newSessionBehavior = replaceSession(env, env2);
	await env.runCommand("next");
	env = env2;

	await env.emit("session_before_compact", { reason: "threshold", branchEntries: [] });
	await env.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("zh-2", {
		nextSessionFocus: "Still over threshold",
		verifiedState: ["Context still exceeded maxTokens before turn 1"],
		uncertaintiesAndBlockers: [],
		rejectedAlternatives: [],
		artifactRefs: [],
		nextActions: ["Raise maxTokens"],
		isTaskComplete: false,
	}, undefined, undefined, env.ctx);
	assert.equal(readChainMeta(root, chainId)?.consecutiveZeroTurnHandoffs, 2);
	const sentBefore = env.sentUserMessages.length;
	await env.emit("agent_settled", { aborted: false });
	assert.equal(env.sentUserMessages.length, sentBefore, "2nd consecutive zero-turn auto handoff must pause auto-switch");
	assert.ok(env.notifications.some((n) => n.type === "warning" && /0 execution turns/i.test(n.message) && /9000/.test(n.message)));
	await env.runCommand("off");
});

test("blocked and paused goals skip auto-handoff, pause auto-switch, block mutating tools, and do not auto-execute after /lonewolf next", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const env1 = createMockEnv(cwd, { sessionId: "sess-blocked-1" });
	t.after(() => clearLonewolfHudState(env1.sessionId));
	registerLonewolf(env1.pi);
	await env1.emit("session_start", { reason: "startup" });
	await env1.runCommand("on blocked-guard --max-tokens 9000 --min-handoff-turns 0 --auto-switch on");
	const chainId = getLonewolfHudState(env1.sessionId)!.chainId;

	const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
	const goal = createChainGoal({
		objective: "Deploy config update",
		acceptanceCriteria: ["Confirm target region", "Apply update"],
		constraints: [],
		blockedCondition: "Ask user for target region",
	})!;
	const snap = restoreState(env1.branchEntries, DEFAULT_CONFIG)!;
	env1.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
	await env1.emit("session_start", { reason: "reload" });

	// Model calls update_goal(blocked) on a turn whose token count already exceeds maxTokens
	env1.tokens = 12_000;
	const upd = await env1.tools.get(UPDATE_GOAL_TOOL_NAME).execute("ug-block", {
		updates: [{ id: "G1", status: "blocked", reason: "Target region missing" }],
		loopAction: "blocked",
		blocker: {
			reason: "Target region not specified",
			tried: ["Checked config files"],
			neededInput: "Which deployment region should be used?",
		},
	}, undefined, undefined, env1.ctx);
	assert.equal(upd.details.blocked, true);

	// Same turn_end must NOT trigger automatic handoff_required when goal is blocked
	const turnRes = await env1.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		messageEntryId: "m-blocked",
		toolResults: [],
		context: { pendingMessages: [] },
	});
	assert.equal(turnRes, undefined);
	assert.equal(getLonewolfHudState(env1.sessionId)?.phase, "running");

	// Write/mutating tools are blocked while goal is blocked, while read-only inspection stays allowed
	assert.equal((await env1.emit("tool_call", { type: "tool_call", toolName: "edit", input: {} }))?.block, true);
	assert.equal((await env1.emit("tool_call", { type: "tool_call", toolName: "write", input: {} }))?.block, true);
	assert.equal((await env1.emit("tool_call", { type: "tool_call", toolName: "bash", input: { command: "echo hi" } }))?.block, true);
	assert.equal(await env1.emit("tool_call", { type: "tool_call", toolName: "read", input: { path: "README.md" } }), undefined);

	// Manual handoff while blocked is allowed to save, but autoSwitch must NOT send /lonewolf next
	await env1.runCommand("handoff Save blocked state");
	await env1.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("wh-blocked", {
		nextSessionFocus: "Wait for target region",
		verifiedState: ["Checked config files"],
		uncertaintiesAndBlockers: ["Need target region from user"],
		rejectedAlternatives: [],
		artifactRefs: ["README.md"],
		nextActions: ["Await user answer"],
		isTaskComplete: false,
	}, undefined, undefined, env1.ctx);
	const sentCount = env1.sentUserMessages.length;
	await env1.emit("agent_settled", { aborted: false });
	assert.equal(env1.sentUserMessages.length, sentCount, "blocked goal must not auto-send /lonewolf next");
	assert.ok(env1.notifications.some((n) => n.type === "warning" && /blocked/i.test(n.message)));

	// Even when user manually runs /lonewolf next, next session must NOT send kickoff execution prompt
	const env2 = createMockEnv(cwd, { sessionId: "sess-blocked-2" });
	t.after(() => clearLonewolfHudState(env2.sessionId));
	registerLonewolf(env2.pi);
	let kickoffSent = false;
	env1.newSessionBehavior = async (opts) => {
		await env1.emit("session_shutdown", { reason: "new" });
		await opts.setup(env2.ctx.sessionManager);
		await env2.emit("session_start", { reason: "new" });
		await opts.withSession({
			...env2.ctx,
			async sendUserMessage(content: string) {
				kickoffSent = true;
				recordKickoff(env2, content);
			},
		});
		return { cancelled: false };
	};
	await env1.runCommand("next");
	assert.equal(kickoffSent, false, "switching to a blocked chain must not auto-send kickoff execution prompt");
	assert.equal(getLonewolfHudState(env2.sessionId)?.goal?.status, "blocked");
	assert.equal(readChainMeta(root, chainId)?.status, "active");

	// In Chain #2 while still blocked, before_agent_start strips mutating tools and tool_call blocks them
	const promptOpts = {
		selectedTools: ["read", "edit", "write", "bash", UPDATE_GOAL_TOOL_NAME],
		sections: {} as Record<string, string>,
	};
	await env2.emit("before_agent_start", { type: "before_agent_start", messageType: "user", systemPromptOptions: promptOpts });
	assert.deepEqual(promptOpts.selectedTools, ["read"]);
	assert.equal((await env2.emit("tool_call", { type: "tool_call", toolName: "edit", input: {} }))?.block, true);

	// User confirms the answer resolves the blocker before restoring full tools.
	t.mock.method(env2.ctx.ui, "confirm", async () => true);
	await env2.emit("input", { source: "interactive", text: "Use us-east-1" });
	const resumedOpts = {
		selectedTools: ["read", "edit", "write", "bash"],
		sections: {} as Record<string, string>,
	};
	await env2.emit("before_agent_start", { type: "before_agent_start", messageType: "user", systemPromptOptions: resumedOpts });
	assert.equal(getLonewolfHudState(env2.sessionId)?.goal?.status, "active");
	assert.ok(resumedOpts.selectedTools.includes("edit"));
	assert.ok(resumedOpts.selectedTools.includes(UPDATE_GOAL_TOOL_NAME));
	assert.equal(await env2.emit("tool_call", { type: "tool_call", toolName: "edit", input: {} }), undefined);
	await env2.runCommand("off");
});

test("write_handoff refuses automatic completion when lenient goalUpdates produces validation warnings", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const env = createMockEnv(cwd, { sessionId: "sess-warn-complete" });
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { reason: "startup" });
	await env.runCommand("on warn-complete --min-handoff-turns 0 --auto-switch off");
	const chainId = getLonewolfHudState(env.sessionId)!.chainId;

	const { createChainGoal, applyGoalUpdates } = await import("../../src/lonewolf/goal.ts");
	let goal = createChainGoal({
		objective: "Complete 10 milestones",
		acceptanceCriteria: Array.from({ length: 10 }, (_, i) => `Milestone ${i + 1}`),
		constraints: [],
		blockedCondition: "Ask if blocked",
	})!;
	goal = applyGoalUpdates(goal, {
		updates: goal.criteria.map((c) => ({
			id: c.id,
			status: "verified" as const,
			evidence: { kind: "command" as const, ref: "npm test", summary: `Verified ${c.id} with passing test output` },
		})),
	}).goal;
	const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
	await env.emit("session_start", { reason: "reload" });

	await env.runCommand("handoff");
	const res = await env.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("wh-warn", {
		nextSessionFocus: "Address 11th requirement",
		goalUpdates: { addCriteria: ["New 11th user requirement"] },
		verifiedState: ["10 milestones verified"],
		uncertaintiesAndBlockers: [],
		rejectedAlternatives: [],
		artifactRefs: ["README.md"],
		nextActions: ["Handle 11th requirement"],
		isTaskComplete: true,
	}, undefined, undefined, env.ctx);

	assert.equal(res.details.isTaskComplete, false);
	assert.ok(Array.isArray(res.details.warnings) && res.details.warnings.length > 0);
	assert.ok(Array.isArray(res.details.gaps) && res.details.gaps.some((g: string) => /10 criteria/i.test(g)));
	assert.equal(readChainMeta(root, chainId)?.status, "pending");
	assert.ok(readChainLock(root, chainId), "lock must remain held when completion is refused");
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_ready");
	await env.runCommand("off");
});

test("goalCorrupt protection survives normal and emergency overflow handoffs into the next session", async (t) => {
	for (const kind of ["normal", "overflow"] as const) {
		const cwd = makeWorkspace(t);
		const root = getHandoffRoot(cwd);
		const env1 = createMockEnv(cwd, { sessionId: `sess-corrupt-${kind}-1` });
		t.after(() => clearLonewolfHudState(env1.sessionId));
		registerLonewolf(env1.pi);
		await env1.emit("session_start", { reason: "startup" });
		await env1.runCommand(`on corrupt-${kind} --min-handoff-turns 0 --auto-switch off`);
		const chainId = getLonewolfHudState(env1.sessionId)!.chainId;

		const snap = restoreState(env1.branchEntries, DEFAULT_CONFIG)!;
		env1.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, {
			...snap,
			enhancement: { phase: "executing" },
			goal: { schemaVersion: 999, objective: "broken" },
		});
		await env1.emit("session_start", { reason: "reload" });

		if (kind === "normal") {
			await env1.runCommand("handoff");
			const r1 = await env1.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("c1", {
				nextSessionFocus: "Inspect",
				verifiedState: ["Verified something"],
				uncertaintiesAndBlockers: [],
				rejectedAlternatives: [],
				artifactRefs: [],
				nextActions: [],
				isTaskComplete: true,
			}, undefined, undefined, env1.ctx);
			assert.equal(r1.details.isTaskComplete, false);
		} else {
			await env1.emit("session_before_compact", { reason: "overflow", branchEntries: [] });
		}
		assert.equal(readChainMeta(root, chainId)?.goalCorrupt, true, `${kind} handoff must persist goalCorrupt`);

		// Switch to next session and verify goalCorrupt protection is still active
		const env2 = createMockEnv(cwd, { sessionId: `sess-corrupt-${kind}-2` });
		t.after(() => clearLonewolfHudState(env2.sessionId));
		registerLonewolf(env2.pi);
		env1.newSessionBehavior = replaceSession(env1, env2);
		await env1.runCommand("next");

		assert.equal(restoreState(env2.branchEntries, DEFAULT_CONFIG)?.goalCorrupt, true);
		assert.equal(readChainMeta(root, chainId)?.goalCorrupt, true);

		await env2.runCommand("handoff");
		const r2 = await env2.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("c2", {
			nextSessionFocus: "Try complete again",
			verifiedState: ["Verified again"],
			uncertaintiesAndBlockers: [],
			rejectedAlternatives: [],
			artifactRefs: [],
			nextActions: [],
			isTaskComplete: true,
		}, undefined, undefined, env2.ctx);
		assert.equal(r2.details.isTaskComplete, false, `${kind} next session must still refuse auto-completion`);
		assert.equal(readChainMeta(root, chainId)?.status, "pending");
		await env2.runCommand("off");
	}
});

test("progressNote-only update_goal calls cannot reset fast or slow stagnation circuit breakers", async (t) => {
	// Case 1: Only progressNote updates with no other tool calls -> fast circuit breaker trips at 2 stops
	{
		const cwd = makeWorkspace(t);
		const env = createMockEnv(cwd, { sessionId: "sess-note-fast" });
		t.after(() => clearLonewolfHudState(env.sessionId));
		registerLonewolf(env.pi);
		await env.emit("session_start", { reason: "startup" });
		await env.runCommand("on note-fast");

		const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
		const goal = createChainGoal({
			objective: "Fix bug",
			acceptanceCriteria: ["Verify fix"],
			constraints: [],
			blockedCondition: "Ask if unclear",
		})!;
		const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
		env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
		await env.emit("session_start", { reason: "reload" });

		for (let i = 1; i <= 2; i++) {
			await env.tools.get(UPDATE_GOAL_TOOL_NAME).execute(`ug-fast-${i}`, {
				progressNote: `Trying approach ${i}`,
			}, undefined, undefined, env.ctx);
			env.branchEntries.push({
				type: "message",
				id: `nf-${i}`,
				parentId: env.branchEntries.at(-1)?.id ?? null,
				timestamp: new Date().toISOString(),
				message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `note ${i}` }] } as any,
			});
			await env.emit("turn_end", {
				type: "turn_end",
				outcome: "completed",
				messageEntryId: `nf-${i}`,
				toolResults: [{ toolCallId: `ug-fast-${i}`, isError: false, content: [{ type: "text", text: "ok" }] }],
				context: { pendingMessages: [] },
			});
			const res = await env.emit("agent_before_settle", {
				type: "agent_before_settle",
				outcome: "completed",
				entries: [],
				continue: false,
				context: { canContinue: true, pendingMessages: [], contextEntries: [], contextMessages: [], llmMessages: [] },
			});
			if (i === 1) assert.equal(res?.continue, true);
			else assert.equal(res, undefined, "2nd progressNote-only stop must trip fast fuse");
		}
		const paused = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
		assert.equal(paused.goal?.loopStatus, "paused");
		assert.equal(paused.goal?.pauseReason, "stagnant");
		assert.equal(paused.goal?.progressNote, "Trying approach 2");
		await env.runCommand("off");
	}

	// Case 2: Real tool calls + progressNote-only updates -> slow circuit breaker still trips at 5 nudges
	{
		const cwd = makeWorkspace(t);
		const env = createMockEnv(cwd, { sessionId: "sess-note-slow" });
		t.after(() => clearLonewolfHudState(env.sessionId));
		registerLonewolf(env.pi);
		await env.emit("session_start", { reason: "startup" });
		await env.runCommand("on note-slow");

		const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
		const goal = createChainGoal({
			objective: "Fix bug",
			acceptanceCriteria: ["Verify fix"],
			constraints: [],
			blockedCondition: "Ask if unclear",
		})!;
		const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
		env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
		await env.emit("session_start", { reason: "reload" });

		for (let i = 1; i <= 5; i++) {
			await env.tools.get(UPDATE_GOAL_TOOL_NAME).execute(`ug-slow-${i}`, {
				progressNote: `Still debugging iteration ${i}`,
			}, undefined, undefined, env.ctx);
			env.branchEntries.push({
				type: "message",
				id: `ns-${i}`,
				parentId: env.branchEntries.at(-1)?.id ?? null,
				timestamp: new Date().toISOString(),
				message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: `try ${i}` }] } as any,
			});
			await env.emit("turn_end", {
				type: "turn_end",
				outcome: "completed",
				messageEntryId: `ns-${i}`,
				toolResults: [
					{ toolCallId: `ug-slow-${i}`, isError: false, content: [{ type: "text", text: "ok" }] },
					{ toolCallId: `read-${i}`, isError: false, content: [{ type: "text", text: "file content" }] },
				],
				context: { pendingMessages: [] },
			});
			const res = await env.emit("agent_before_settle", {
				type: "agent_before_settle",
				outcome: "completed",
				entries: [],
				continue: false,
				context: { canContinue: true, pendingMessages: [], contextEntries: [], contextMessages: [], llmMessages: [] },
			});
			if (i < 5) assert.equal(res?.continue, true);
			else assert.equal(res, undefined, "5th nudge with only progressNote changes must trip slow fuse");
		}
		const paused = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
		assert.equal(paused.goal?.loopStatus, "paused");
		assert.equal(paused.goal?.pauseReason, "stagnant");
		assert.equal(paused.goal?.nudgesWithoutGoalDelta, 5);
		assert.equal(paused.goal?.progressNote, "Still debugging iteration 5");
		await env.runCommand("off");
	}
});

for (const tool of [UPDATE_GOAL_TOOL_NAME, WRITE_HANDOFF_TOOL_NAME]) {
	test(`${tool} completion keeps active session turn progress across wrap-up and reload`, async (t) => {
		const env = createMockEnv(makeWorkspace(t));
		registerLonewolf(env.pi);
		await env.runCommand("on progress --max-turns 2 --min-handoff-turns 0");
		const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
		const goal = createChainGoal({ objective: "Verify output", acceptanceCriteria: ["Check output"], constraints: [], blockedCondition: "Ask user" })!;
		const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
		env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, {
			...snap, config: { ...snap.config, promptEnhancement: false }, enhancement: { phase: "executing" }, goal,
		});
		await env.emit("session_start", { reason: "reload" });
		const turn = async (id: string) => {
			env.branchEntries.push({
				type: "message", id, parentId: env.branchEntries.at(-1)?.id ?? null, timestamp: new Date().toISOString(),
				message: { role: "assistant", stopReason: "stop" } as any,
			});
			if (id === "wrap") {
				// A reload can land between the SDK appending the reply and turn_end.
				assert.equal(restoreState(env.branchEntries, DEFAULT_CONFIG)?.turnCount, 2);
			}
			await env.emit("turn_end", { outcome: "completed", messageEntryId: id, toolResults: [] });
		};
		await turn("one");
		await turn("two");
		const updates = [{ id: "G1", status: "verified", evidence: { kind: "command", ref: "check", summary: "Output matched fixture" } }];
		if (tool === WRITE_HANDOFF_TOOL_NAME) await env.runCommand("handoff");
		const result = await env.tools.get(tool).execute("finish", tool === UPDATE_GOAL_TOOL_NAME ? { updates, loopAction: "complete" } : {
			goalUpdates: { updates }, nextSessionFocus: "Done", verifiedState: [], uncertaintiesAndBlockers: [],
			rejectedAlternatives: [], artifactRefs: [], nextActions: [], isTaskComplete: true,
		}, undefined, undefined, env.ctx);
		const root = getHandoffRoot(env.cwd);
		assert.equal(readChainMeta(root, snap.chainId!)?.status, "completed");
		assert.equal(readChainMeta(root, result.details.nextChainId)?.status, "active");
		assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 2);
		assert.equal(restoreState(env.branchEntries, DEFAULT_CONFIG)?.lastCountedEntryId, "two");
		await turn("wrap");
		await env.emit("agent_settled", { aborted: false });
		await env.emit("session_start", { reason: "reload" });
		assert.equal(getLonewolfHudState(env.sessionId)?.phase, "running");
		assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 2);
		await env.runCommand("status");
		assert.match(env.notifications.at(-1)!.message, /Turns: 2\/2/);
		assert.equal(restoreState(env.branchEntries, DEFAULT_CONFIG)?.turnWarned, true);
		await env.emit("before_agent_start", { messageType: "user", prompt: "Next task" });
		recordKickoff(env, "Next task");
		await turn("three");
		assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 3);
		assert.equal(restoreState(env.branchEntries, DEFAULT_CONFIG)?.turnCount, 3);
		await env.runCommand("off");
	});
}

for (const failure of ["appendEntry", "writeChainMeta"] as const) {
	test(`completion falls back to idle if the next chain fails in ${failure}`, async (t) => {
		const env = createMockEnv(makeWorkspace(t), { settings: { tachikoma: { lonewolf: { minHandoffTurns: 0 } } } });
		const root = getHandoffRoot(env.cwd);
		registerLonewolf(env.pi);
		const tools = [...env.activeTools];
		await env.runCommand("handoff");
		const completed = getLonewolfHudState(env.sessionId)!.chainId;
		const append = env.pi.appendEntry;
		const checkpointError = new Error("next checkpoint failed");
		let next: string | undefined;
		const mock = t.mock.method(env.pi, "appendEntry", (type: string, data: any) => {
			if (type === LONEWOLF_STATE_ENTRY_TYPE && data.phase === "running") {
				next = data.chainId;
				if (failure === "appendEntry") throw checkpointError;
				// Force the atomic rename to fail after the new checkpoint was appended.
				mkdirSync(join(getChainDir(root, data.chainId), META_FILENAME));
			}
			append(type, data);
		});
		await assert.rejects(env.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("complete", {
			nextSessionFocus: "Done", verifiedState: ["Verified output"], uncertaintiesAndBlockers: [],
			rejectedAlternatives: [], artifactRefs: [], nextActions: [], isTaskComplete: true,
		}, undefined, undefined, env.ctx), (err: Error) => failure === "appendEntry" ? err === checkpointError : err.message.includes(META_FILENAME));
		mock.mock.restore();
		assert.ok(next && next !== completed);
		assert.equal(readChainMeta(root, completed)?.status, "completed");
		assert.equal(readChainLock(root, completed), undefined);
		assert.equal(readChainMeta(root, next), undefined);
		assert.equal(readChainLock(root, next), undefined);
		assert.equal(restoreState(env.branchEntries, DEFAULT_CONFIG)?.phase, "idle");
		assert.deepEqual(env.activeTools, tools);
		assert.equal(getLonewolfHudState(env.sessionId), undefined);
		assert.equal(env.statuses.get("lonewolf"), undefined);
		await env.emit("session_start", { reason: "reload" });
		assert.equal(getLonewolfHudState(env.sessionId), undefined);
		assert.equal(readChainLock(root, next), undefined);
		assert.equal(readChainMeta(root, completed)?.status, "completed");
	});
}

test("task completion keeps lonewolf active on a fresh chain without returning to idle or triggering wrap-up handoff", async (t) => {
	const cwd = makeWorkspace(t);
	const env = createMockEnv(cwd, { sessionId: "sess-stay-lonewolf" });
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { reason: "startup" });
	await env.runCommand("on task-one --max-tokens 10000 --max-turns 5 --min-handoff-turns 0 --auto-switch off");
	const root = getHandoffRoot(cwd);
	const chain1 = getLonewolfHudState(env.sessionId)!.chainId;

	const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
	const goal = createChainGoal({
		objective: "Ship task one",
		acceptanceCriteria: ["Verify output"],
		constraints: [],
		blockedCondition: "Ask if unclear",
	})!;
	const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
	await env.emit("session_start", { reason: "reload" });

	// Complete task via update_goal while context tokens are already above maxTokens
	env.tokens = 12_000;
	const res = await env.tools.get(UPDATE_GOAL_TOOL_NAME).execute("ug-done", {
		updates: [{ id: "G1", status: "verified", evidence: { kind: "command", ref: "npm test", summary: "All 12 tests passed" } }],
		loopAction: "complete",
	}, undefined, undefined, env.ctx);
	assert.equal(res.details.complete, true);
	const chain2 = res.details.nextChainId as string;
	assert.ok(chain2 && chain2 !== chain1);

	// Completed chain is finalized and unlocked; fresh chain is active and locked with preserved config
	assert.equal(readChainMeta(root, chain1)?.status, "completed");
	assert.equal(readChainMeta(root, chain1)?.goal?.loopStatus, "completed");
	assert.equal(readChainLock(root, chain1), undefined);
	assert.equal(readChainMeta(root, chain2)?.status, "active");
	assert.equal(readChainLock(root, chain2)?.sessionId, env.sessionId);

	const hudAfter = getLonewolfHudState(env.sessionId)!;
	assert.equal(hudAfter.phase, "running");
	assert.equal(hudAfter.chainId, chain2);
	assert.equal(hudAfter.chainIndex, 1);
	assert.equal(hudAfter.turnCount, 0);
	assert.equal(hudAfter.maxTokens, 10_000);
	assert.equal(hudAfter.maxTurns, 5);
	assert.equal(hudAfter.enhancement, "awaiting_task");
	assert.equal(hudAfter.goal, undefined);

	// Lonewolf guards (subagent blocking & secret file guard) remain enforced immediately
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "Agent", input: {} }))?.block, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: "read", input: { path: ".env" } }))?.block, true);

	// Wrap-up turn_end right after completion must NOT increment turnCount or trigger handoff even with tokens >= maxTokens
	env.branchEntries.push({
		type: "message",
		id: "m-wrapup",
		parentId: env.branchEntries.at(-1)?.id ?? null,
		timestamp: new Date().toISOString(),
		message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Task one complete." }] } as any,
	});
	const wrapTurn = await env.emit("turn_end", {
		type: "turn_end",
		outcome: "completed",
		messageEntryId: "m-wrapup",
		toolResults: [],
		context: { pendingMessages: [] },
	});
	assert.equal(wrapTurn, undefined);
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "running");
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 0);

	const settle = await env.emit("agent_before_settle", {
		type: "agent_before_settle",
		outcome: "completed",
		entries: [],
		continue: false,
		context: { canContinue: true, pendingMessages: [], contextEntries: [], contextMessages: [], llmMessages: [] },
	});
	assert.equal(settle, undefined);
	const threshold = { reason: "threshold", branchEntries: env.branchEntries };
	assert.equal(await env.emit("session_before_compact", threshold), undefined);
	await env.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.equal(env.sentUserMessages.length, 0);
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "running");
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 0);
	assert.equal(await env.emit("session_before_compact", { ...threshold, reason: "overflow" }), undefined);

	// Reloading after completion keeps lonewolf active on chain2 with 0 turns and awaiting_task
	await env.emit("session_start", { reason: "reload" });
	const restored = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	assert.equal(restored.enabled, true);
	assert.equal(restored.phase, "running");
	assert.equal(restored.chainId, chain2);
	assert.equal(restored.chainIndex, 1);
	assert.equal(restored.turnCount, 0);
	assert.equal(restored.enhancement?.phase, "awaiting_task");
	assert.equal(restored.lastHandoffPath, undefined);
	assert.equal(restored.config.maxTokens, 10_000);
	assert.equal(restored.config.autoSwitch, false);

	// The SDK also checks compaction before starting the next prompt.
	const prompt = "Next task";
	const input = await env.emit("input", { source: "interactive", text: prompt, images: [] });
	assert.equal(await env.emit("session_before_compact", threshold), undefined);
	await env.emit("before_agent_start", {
		messageType: "user", prompt, images: input?.images, systemPromptOptions: { sections: {}, selectedTools: ["read"] },
	});
	recordKickoff(env, prompt);
	assert.equal(restoreState(env.branchEntries, DEFAULT_CONFIG)?.awaitingNextTaskTurn, undefined);
	assert.deepEqual(await env.emit("session_before_compact", threshold), { cancel: true });
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_required");
	await env.emit("agent_settled", { aborted: false });
	assert.equal(env.sentUserMessages.length, 1);

	// Only explicit /lonewolf off returns to idle and releases chain2's lock
	await env.runCommand("off");
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
	assert.equal(readChainLock(root, chain2), undefined);
});

test("rejected 11th addCriteria during write_handoff persists blocker across segments and blocks premature completion", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const env1 = createMockEnv(cwd, { sessionId: "sess-11th-1" });
	t.after(() => clearLonewolfHudState(env1.sessionId));
	registerLonewolf(env1.pi);
	await env1.emit("session_start", { reason: "startup" });
	await env1.runCommand("on eleventh-req --min-handoff-turns 0 --auto-switch on");
	const chainId = getLonewolfHudState(env1.sessionId)!.chainId;

	const { createChainGoal, applyGoalUpdates } = await import("../../src/lonewolf/goal.ts");
	let goal = createChainGoal({
		objective: "Complete 10 milestones",
		acceptanceCriteria: Array.from({ length: 10 }, (_, i) => `Milestone ${i + 1}`),
		constraints: [],
		blockedCondition: "Ask if blocked",
	})!;
	goal = applyGoalUpdates(goal, {
		updates: goal.criteria.map((c) => ({
			id: c.id,
			status: "verified" as const,
			evidence: { kind: "command" as const, ref: "npm test", summary: `Verified ${c.id} with passing test output` },
		})),
	}).goal;
	const snap = restoreState(env1.branchEntries, DEFAULT_CONFIG)!;
	env1.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
	await env1.emit("session_start", { reason: "reload" });

	await env1.runCommand("handoff");
	const r1 = await env1.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("wh-11-1", {
		nextSessionFocus: "Finish task",
		goalUpdates: { addCriteria: ["New 11th user requirement"] },
		verifiedState: ["10 milestones verified"],
		uncertaintiesAndBlockers: [],
		rejectedAlternatives: [],
		artifactRefs: ["README.md"],
		nextActions: ["Check scope"],
		isTaskComplete: true,
	}, undefined, undefined, env1.ctx);
	assert.equal(r1.details.isTaskComplete, false);

	// Rejected requirement is durably recorded in both handoff.md and meta.json blocker
	const handoffText = readFileSync(r1.details.handoffPath as string, "utf8");
	assert.match(handoffText, /New 11th user requirement/);
	const meta1 = readChainMeta(root, chainId)!;
	assert.equal(meta1.status, "pending");
	assert.equal(meta1.goal?.loopStatus, "blocked");
	assert.match(meta1.goal?.blocker?.neededInput ?? "", /New 11th user requirement/);

	// autoSwitch pauses because goal is blocked
	env1.sentUserMessages.length = 0;
	await env1.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.equal(env1.sentUserMessages.length, 0, "autoSwitch must pause when unrecorded criteria blocked the goal");

	// Even after manually switching to segment 2 without user resolution, completion is still refused
	const env2 = createMockEnv(cwd, { sessionId: "sess-11th-2" });
	t.after(() => clearLonewolfHudState(env2.sessionId));
	registerLonewolf(env2.pi);
	env1.newSessionBehavior = replaceSession(env1, env2);
	await env1.runCommand("next");

	assert.equal(env2.sentUserMessages.length, 0, "blocked segment must not auto-kickoff");
	assert.equal((await env2.emit("tool_call", { type: "tool_call", toolName: UPDATE_GOAL_TOOL_NAME, input: { loopAction: "complete" } }))?.block, true);

	const ask = async (env: MockEnv, text: string) => {
		const opts = { selectedTools: ["read", "edit"], sections: {} as Record<string, string> };
		await env.emit("input", { source: "interactive", text });
		await env.emit("before_agent_start", { messageType: "user", prompt: text, systemPromptOptions: opts });
		return opts;
	};
	const progress = await ask(env2, "目前进度如何？");
	assert.match(progress.sections.pi_tachikoma_goal, /New 11th user requirement/);
	assert.deepEqual(progress.selectedTools, ["read"]);
	assert.deepEqual(restoreState(env2.branchEntries, DEFAULT_CONFIG)?.goal?.blocker, meta1.goal?.blocker);
	const premature = await env2.tools.get(UPDATE_GOAL_TOOL_NAME).execute("too-soon", { loopAction: "complete" }, undefined, undefined, env2.ctx);
	assert.equal(premature.details.complete, false);
	assert.match(premature.details.gaps.join(" "), /New 11th user requirement/);
	assert.deepEqual(readChainMeta(root, chainId)?.goal?.blocker, meta1.goal?.blocker);

	await env2.runCommand("handoff");
	const r2 = await env2.tools.get(WRITE_HANDOFF_TOOL_NAME).execute("wh-11-2", {
		nextSessionFocus: "Try complete again",
		verifiedState: ["10 milestones verified"],
		uncertaintiesAndBlockers: [],
		rejectedAlternatives: [],
		artifactRefs: ["README.md"],
		nextActions: [],
		isTaskComplete: true,
	}, undefined, undefined, env2.ctx);
	assert.equal(r2.details.isTaskComplete, false);
	assert.equal(readChainMeta(root, chainId)?.status, "pending");
	const env3 = createMockEnv(cwd);
	t.after(() => clearLonewolfHudState(env3.sessionId));
	registerLonewolf(env3.pi);
	env2.newSessionBehavior = replaceSession(env2, env3);
	await env2.runCommand("next");
	t.mock.method(env3.ctx.ui, "confirm", async (_title: string, message: string) => {
		assert.match(message, /New 11th user requirement/);
		return true;
	});
	const resumed = await ask(env3, "确认第 11 项不在本次范围内");
	assert.ok(resumed.selectedTools.includes(UPDATE_GOAL_TOOL_NAME));
	assert.equal(readChainMeta(root, chainId)?.goal?.blocker, undefined);
	const completed = await env3.tools.get(UPDATE_GOAL_TOOL_NAME).execute("confirmed", { loopAction: "complete" }, undefined, undefined, env3.ctx);
	assert.equal(completed.details.complete, true);
	assert.equal(readChainMeta(root, chainId)?.status, "completed");
	await env3.runCommand("off");
});

test("all-dropped criteria pause the continuation loop instead of urging completion while mixed verified+dropped still completes", async (t) => {
	// Case 1: all criteria dropped -> agent_before_settle pauses instead of continuing
	{
		const cwd = makeWorkspace(t);
		const env = createMockEnv(cwd, { sessionId: "sess-all-dropped" });
		t.after(() => clearLonewolfHudState(env.sessionId));
		registerLonewolf(env.pi);
		await env.emit("session_start", { reason: "startup" });
		await env.runCommand("on all-dropped");

		const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
		const goal = createChainGoal({
			objective: "Single item task",
			acceptanceCriteria: ["Deliver report"],
			constraints: [],
			blockedCondition: "Ask if unclear",
		})!;
		const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
		env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
		await env.emit("session_start", { reason: "reload" });

		const dropRes = await env.tools.get(UPDATE_GOAL_TOOL_NAME).execute("ug-drop", {
			updates: [{ id: "G1", status: "dropped", reason: "User cancelled report" }],
		}, undefined, undefined, env.ctx);
		assert.equal(dropRes.details.ok, true);
		assert.match(dropRes.details.summary as string, /all criteria dropped/i);

		const settleRes = await env.emit("agent_before_settle", {
			type: "agent_before_settle",
			outcome: "completed",
			entries: [],
			continue: false,
			context: { canContinue: true, pendingMessages: [], contextEntries: [], contextMessages: [], llmMessages: [] },
		});
		assert.equal(settleRes, undefined, "all-dropped goal must not auto-continue");
		const restored = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
		assert.equal(restored.goal?.loopStatus, "paused");
		assert.equal(restored.goal?.pauseReason, "all_dropped");
		assert.ok(env.notifications.some((n) => /all acceptance criteria were dropped/i.test(n.message)));
		await env.runCommand("off");
	}

	// Case 2: 1 verified + 1 dropped still completes normally
	{
		const cwd = makeWorkspace(t);
		const env = createMockEnv(cwd, { sessionId: "sess-mixed-dropped" });
		t.after(() => clearLonewolfHudState(env.sessionId));
		registerLonewolf(env.pi);
		await env.emit("session_start", { reason: "startup" });
		await env.runCommand("on mixed-dropped");

		const { createChainGoal } = await import("../../src/lonewolf/goal.ts");
		const goal = createChainGoal({
			objective: "Two item task",
			acceptanceCriteria: ["Keep item 1", "Drop item 2"],
			constraints: [],
			blockedCondition: "Ask if unclear",
		})!;
		const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
		env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
		await env.emit("session_start", { reason: "reload" });

		const compRes = await env.tools.get(UPDATE_GOAL_TOOL_NAME).execute("ug-mix-complete", {
			updates: [
				{ id: "G1", status: "verified", evidence: { kind: "command", ref: "npm test", summary: "Item 1 verified passing" } },
				{ id: "G2", status: "dropped", reason: "User narrowed scope" },
			],
			loopAction: "complete",
		}, undefined, undefined, env.ctx);
		assert.equal(compRes.details.complete, true);
		await env.runCommand("off");
	}
});

test("update_goal rejects storing a real blocker without loopAction='blocked' so complete cannot bypass an unresolved blocker", async (t) => {
	const cwd = makeWorkspace(t);
	const env = createMockEnv(cwd, { sessionId: "sess-blocker-guard" });
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { reason: "startup" });
	await env.runCommand("on blocker-guard");

	const { createChainGoal, applyGoalUpdates } = await import("../../src/lonewolf/goal.ts");
	let goal = createChainGoal({
		objective: "Deploy service",
		acceptanceCriteria: ["Build passes"],
		constraints: [],
		blockedCondition: "Ask before deploying",
	})!;
	goal = applyGoalUpdates(goal, {
		updates: [{ id: "G1", status: "verified", evidence: { kind: "command", ref: "npm run build", summary: "Build succeeded cleanly" } }],
	}).goal;
	const snap = restoreState(env.branchEntries, DEFAULT_CONFIG)!;
	env.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, { ...snap, enhancement: { phase: "executing" }, goal });
	await env.emit("session_start", { reason: "reload" });

	// Omitting loopAction while passing a real blocker must be rejected
	const rejected = await env.tools.get(UPDATE_GOAL_TOOL_NAME).execute("ug-bad-blocker", {
		blocker: { reason: "Need deploy approval", tried: ["Built artifact"], neededInput: "Approve production deploy" },
	}, undefined, undefined, env.ctx);
	assert.equal(rejected.isError, true);
	assert.match(rejected.content[0].text, /loopAction='blocked'/i);

	// Explicitly marking loopAction='blocked' stores blocker and locks update_goal
	const blocked = await env.tools.get(UPDATE_GOAL_TOOL_NAME).execute("ug-real-blocker", {
		blocker: { reason: "Need deploy approval", tried: ["Built artifact"], neededInput: "Approve production deploy" },
		loopAction: "blocked",
	}, undefined, undefined, env.ctx);
	assert.equal(blocked.details.blocked, true);
	assert.equal((await env.emit("tool_call", { type: "tool_call", toolName: UPDATE_GOAL_TOOL_NAME, input: { loopAction: "complete" } }))?.block, true);
	await env.runCommand("off");
});

test("goalCorrupt pauses autoSwitch and skips automatic kickoff on manual /lonewolf next", async (t) => {
	const cwd = makeWorkspace(t);
	const env1 = createMockEnv(cwd, { sessionId: "sess-corrupt-autoswitch-1" });
	t.after(() => clearLonewolfHudState(env1.sessionId));
	registerLonewolf(env1.pi);
	await env1.emit("session_start", { reason: "startup" });
	await env1.runCommand("on corrupt-autoswitch --min-handoff-turns 0 --auto-switch on");

	const snap = restoreState(env1.branchEntries, DEFAULT_CONFIG)!;
	env1.pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, {
		...snap,
		enhancement: { phase: "executing" },
		goal: { schemaVersion: 999, objective: "broken" },
	});
	await env1.emit("session_start", { reason: "reload" });

	await env1.emit("session_before_compact", { reason: "overflow", branchEntries: [] });
	env1.sentUserMessages.length = 0;
	await env1.emit("agent_settled", { type: "agent_settled", aborted: false });
	assert.equal(env1.sentUserMessages.length, 0, "autoSwitch must pause when goalCorrupt is true");
	assert.ok(env1.notifications.some((n) => /auto-switch is paused.*corrupted/i.test(n.message)));

	// Manual /lonewolf next switches without auto-starting kickoff prompt
	const env2 = createMockEnv(cwd, { sessionId: "sess-corrupt-autoswitch-2" });
	t.after(() => clearLonewolfHudState(env2.sessionId));
	registerLonewolf(env2.pi);
	env1.newSessionBehavior = replaceSession(env1, env2);
	await env1.runCommand("next");

	assert.equal(env2.sentUserMessages.length, 0, "corrupt chain must not auto-send kickoff on /lonewolf next");
	assert.ok(env2.notifications.some((n) => /did not auto-start.*corrupted/i.test(n.message)));
	await env2.runCommand("off");
});

test("default minHandoffTurns (15) blocks all handoff triggers until 15 turns and allows them at >= 15 turns", async (t) => {
	const cwd = makeWorkspace(t);
	const root = getHandoffRoot(cwd);
	const env = createMockEnv(cwd, { sessionId: "sess-min-turns" });
	t.after(() => clearLonewolfHudState(env.sessionId));
	registerLonewolf(env.pi);
	await env.emit("session_start", { type: "session_start", reason: "startup" });

	// Idle manual handoff is blocked by default minHandoffTurns=15 without creating any chain or lock
	await env.runCommand("handoff too early");
	assert.equal(getLonewolfHudState(env.sessionId), undefined);
	assert.equal(listAllChainDirs(root).length, 0);
	assert.match(env.notifications.at(-1)!.message, /minimum turns \(0\/15\)/i);

	// Enable with aggressive maxTokens/maxTurns but default minHandoffTurns=15
	await env.runCommand("on min-turns --max-tokens 8000 --max-turns 3 --auto-switch off");
	env.tokens = 12_000;
	const turn = { type: "turn_end", outcome: "completed", toolResults: [], context: { pendingMessages: [] } };

	// Turns 1..14: turn_end emits blocked softTokenWarn once, never hands off
	for (let i = 1; i <= 14; i++) {
		const res = await env.emit("turn_end", turn);
		assert.equal(res, undefined);
		assert.equal(getLonewolfHudState(env.sessionId)?.phase, "running");
		assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, i);
	}
	assert.ok(env.notifications.some((n) => n.type === "warning" && /handoff blocked until 15 turns \(1\/15\)/i.test(n.message)));

	// Compaction threshold & overflow below 15 turns return undefined (native compaction runs, no handoff)
	assert.equal(await env.emit("session_before_compact", { reason: "threshold", branchEntries: [], signal: new AbortController().signal }), undefined);
	assert.equal(await env.emit("session_before_compact", { reason: "overflow", branchEntries: [], signal: new AbortController().signal }), undefined);
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "running");

	// In-place threshold tightening below 15 turns still respects minHandoffTurns=15
	await env.runCommand("on --max-tokens 5000 --max-turns 2");
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "running");

	// Manual /lonewolf handoff at turn 14 is blocked
	await env.runCommand("handoff manual early");
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "running");
	assert.match(env.notifications.at(-1)!.message, /minimum turns \(14\/15\)/i);

	// Turn 15 reaches minHandoffTurns -> turn_end triggers handoff immediately
	await env.emit("turn_end", turn);
	assert.equal(getLonewolfHudState(env.sessionId)?.turnCount, 15);
	assert.equal(getLonewolfHudState(env.sessionId)?.phase, "handoff_required");
	await env.runCommand("off");

	// Verify >= 15 turns also unlocks compaction (threshold & overflow), manual handoff, and in-place lowering
	const env2 = createMockEnv(cwd, { sessionId: "sess-min-turns-2" });
	t.after(() => clearLonewolfHudState(env2.sessionId));
	registerLonewolf(env2.pi);
	await env2.emit("session_start", { type: "session_start", reason: "startup" });
	await env2.runCommand("on min-turns-allowed --max-tokens 100000 --max-turns 50 --auto-switch off");
	env2.tokens = 10_000;
	for (let i = 0; i < 15; i++) await env2.emit("turn_end", turn);
	assert.equal(getLonewolfHudState(env2.sessionId)?.turnCount, 15);
	assert.equal(getLonewolfHudState(env2.sessionId)?.phase, "running");

	// At 15 turns, threshold compaction intercepts and enters handoff_required
	assert.deepEqual(
		await env2.emit("session_before_compact", { reason: "threshold", branchEntries: [], signal: new AbortController().signal }),
		{ cancel: true },
	);
	assert.equal(getLonewolfHudState(env2.sessionId)?.phase, "handoff_required");

	// Overflow compaction at >= 15 turns builds emergency handoff
	assert.deepEqual(
		await env2.emit("session_before_compact", { reason: "overflow", branchEntries: [], signal: new AbortController().signal }),
		{ cancel: true },
	);
	assert.equal(getLonewolfHudState(env2.sessionId)?.phase, "handoff_ready");
	await env2.runCommand("off");

	// Manual /lonewolf handoff at 15 turns succeeds; lowering --min-handoff-turns in place triggers when over maxTokens
	const env3 = createMockEnv(cwd, { sessionId: "sess-min-turns-3" });
	t.after(() => clearLonewolfHudState(env3.sessionId));
	registerLonewolf(env3.pi);
	await env3.emit("session_start", { type: "session_start", reason: "startup" });
	await env3.runCommand("on min-turns-manual --max-tokens 100000 --max-turns 50 --auto-switch off");
	env3.tokens = 10_000;
	for (let i = 0; i < 15; i++) await env3.emit("turn_end", turn);
	await env3.runCommand("handoff ready now");
	assert.equal(getLonewolfHudState(env3.sessionId)?.phase, "handoff_required");
	await env3.runCommand("off");

	const env4 = createMockEnv(cwd, { sessionId: "sess-min-turns-inplace" });
	t.after(() => clearLonewolfHudState(env4.sessionId));
	registerLonewolf(env4.pi);
	await env4.emit("session_start", { type: "session_start", reason: "startup" });
	await env4.runCommand("on min-turns-inplace --max-tokens 8000 --auto-switch off");
	env4.tokens = 12_000;
	await env4.emit("turn_end", turn);
	await env4.emit("turn_end", turn);
	assert.equal(getLonewolfHudState(env4.sessionId)?.phase, "running");
	await env4.runCommand("on --min-handoff-turns 2");
	assert.equal(getLonewolfHudState(env4.sessionId)?.phase, "handoff_required");
	await env4.runCommand("off");
});
