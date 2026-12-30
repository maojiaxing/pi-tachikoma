/** Regression: the meter must survive Pi's working-status border and hot reload. */
import assert from "node:assert/strict";
import { installFakeTimers } from "../support/fake-timers.mts";
import { createTestHarness } from "../support/harness.mts";

const harness = createTestHarness();
const reloadedUrl = harness.copyExtension("reloaded.ts");
const timers = installFakeTimers();
let renders = 0;
const handlers = new Map<string, Function>();

try {
	const { Editor, visibleWidth } = await import(harness.moduleUrl("@earendil-works/pi-tui"));
	const { CustomEditor } = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const theme = { style: (text: string) => text, fg: (_color: string, text: string) => text };
	const tui = { requestRender() { renders++; }, terminal: { rows: 24 } };
	const editorTheme = { borderColor: (text: string) => text };
	const editor = new Editor(tui, editorTheme);
	const custom = new CustomEditor(tui, editorTheme, { matches: () => false }, { embedWorkingStatus: true });
	const idleCustom = new CustomEditor(tui, editorTheme, { matches: () => false }, { embedWorkingStatus: true });
	custom.setWorkingStatusIndicator({ renderInBorder: () => "working...", renderSpinnerInBorder: () => "*" });
	const pi = { on(event: string, callback: Function) { handlers.set(event, callback); }, appendEntry() {} };
	let active = true;
	let usage: any = { tokens: 296340, contextWindow: 500000, percent: 59.268 };
	const ctx = {
		hasUI: true, mode: "tui",
		ui: { get theme() { assert.ok(active, "stale UI context"); return theme; }, notify() {} },
		getContextUsage() { assert.ok(active, "This extension ctx is stale after session replacement or reload."); return usage; },
	};
	const { default: extension } = await import(harness.extensionUrl);
	extension(pi);
	handlers.get("session_start")!({}, ctx);

	assert.match(editor.renderTopBorder(80, 0), /296k \(59%\)/);
	const busyBorder = custom.renderTopBorder(80, 0);
	assert.match(busyBorder, /296k \(59%\)/);
	assert.match(busyBorder, /working\.\.\./);
	assert.equal(visibleWidth(busyBorder), 80);
	assert.match(custom.render(80)[0], /296k \(59%\)/);
	assert.equal(idleCustom.render(80)[0].match(/%/g)?.length, 1, "parent delegation must not decorate twice");
	assert.doesNotMatch(idleCustom.render(80)[0], /…/, "an idle border must not truncate its own meter");
	for (let width = 1; width <= 160; width++) {
		assert.equal(visibleWidth(custom.renderTopBorder(width, 0)), width, `busy border width ${width}`);
		assert.equal(visibleWidth(editor.renderTopBorder(width, 0)), width, `plain border width ${width}`);
	}
	assert.match(custom.renderTopBorder(80, 3), /working\.\.\./);
	assert.match(custom.renderTopBorder(80, 3), /↑ 3 more/);
	assert.doesNotMatch(custom.renderTopBorder(80, 3), /296k/);

	usage = { tokens: 5123, contextWindow: 500000, percent: 1.0246 };
	timers.tick();
	assert.match(custom.render(80)[0], /5\.1k \(1\.0%\)/);
	assert.ok(renders > 0, "usage changes must request a repaint");
	usage = { tokens: null, contextWindow: 500000, percent: null };
	timers.tick();
	assert.doesNotMatch(custom.render(80)[0], /%/);
	usage = { tokens: 0, contextWindow: 500000, percent: 0 };
	timers.tick();
	assert.doesNotMatch(editor.renderTopBorder(80, 0), /%/);

	// Rendering before the next poll must also tolerate a newly stale UI getter.
	active = false;
	assert.doesNotThrow(() => custom.render(80));
	assert.doesNotMatch(custom.render(80)[0], /%/);
	// A missed shutdown must still stop polling safely.
	assert.doesNotThrow(() => timers.tick());
	assert.equal(timers.active.size, 0);
	assert.doesNotThrow(() => custom.renderTopBorder(80, 0));
	active = true;

	// The module changes while the real host editor prototypes persist.
	handlers.get("session_shutdown")?.({}, ctx);
	const { default: reloaded } = await import(reloadedUrl);
	reloaded(pi);
	usage = { tokens: 150000, contextWindow: 500000, percent: 30 };
	handlers.get("session_start")!({}, ctx);
	assert.match(custom.render(80)[0], /150k \(30%\)/);
	assert.match(editor.renderTopBorder(80, 0), /150k \(30%\)/);
	assert.equal(timers.active.size, 1, "reload must leave exactly one polling timer");
	handlers.get("session_shutdown")?.({}, ctx);
	assert.equal(timers.active.size, 0);
	assert.doesNotMatch(custom.render(80)[0], /%/);

	// Lonewolf HUD integration: segmented colors, full LONEWOLF label, 4-state width degradation (1-160), cleanup.
	const { setLonewolfHudState, clearLonewolfHudState, LONEWOLF_HUD_EVENT } = await import("../../src/shared/lonewolf-hud.ts");
	const eventListeners = new Map<string, Set<(data: unknown) => void>>();
	const eventsBus = {
		on(channel: string, handler: (data: unknown) => void) {
			let set = eventListeners.get(channel);
			if (!set) { set = new Set(); eventListeners.set(channel, set); }
			set.add(handler);
			return () => { set?.delete(handler); };
		},
		emit(channel: string, data: unknown) {
			for (const listener of eventListeners.get(channel) ?? []) listener(data);
		},
	};
	const styledCalls: Array<{ text: string; fg?: string }> = [];
	const coloredTheme = {
		style(text: string, opts?: { fg?: string }) {
			styledCalls.push({ text, fg: opts?.fg });
			return text;
		},
		fg(_color: string, text: string) { return text; },
	};
	const lwHandlers = new Map<string, Function>();
	const lwPi = {
		on(event: string, callback: Function) { lwHandlers.set(event, callback); },
		appendEntry() {},
		events: eventsBus,
		getThinkingLevel: () => "high",
	};
	let lwUsage: any = { tokens: 112000, contextWindow: 200000, percent: 56 };
	const lwCtx = {
		hasUI: true,
		mode: "tui",
		model: { id: "deepseek-v4-pro", reasoning: true },
		sessionManager: { getSessionId: () => "lw-session-1" },
		ui: { get theme() { return coloredTheme; }, notify() {} },
		getContextUsage: () => lwUsage,
	};
	reloaded(lwPi);
	lwHandlers.get("session_start")!({}, lwCtx);

	// 1. running (normal) -> accent prefix, usage retains green/success
	styledCalls.length = 0;
	setLonewolfHudState("lw-session-1", {
		phase: "running",
		chainId: "fix-auth-a1b2",
		chainIndex: 2,
		turnCount: 42,
		maxTurns: 70,
		minHandoffTokens: 120000,
		maxTokens: 150000,
		waitingForMinTokens: false,
	}, eventsBus);
	const runningWide = editor.renderTopBorder(140, 0);
	assert.match(runningWide, /LONEWOLF \[fix-auth-a1b2\] #2 42\/70t • deepseek-v4-pro \(high\) • 112k \(56%\)/);
	assert.doesNotMatch(runningWide, /\bLW\b/, "HUD must use full LONEWOLF label, never LW");
	assert.ok(styledCalls.some((c) => c.text.includes("LONEWOLF") && c.fg === "accent"), "running prefix uses accent");
	assert.ok(styledCalls.some((c) => c.text.includes("112k (56%)") && c.fg === "success"), "usage keeps independent meter color");

	// 2. running (waiting for minHandoffTokens) -> warning prefix
	styledCalls.length = 0;
	setLonewolfHudState("lw-session-1", {
		phase: "running",
		chainId: "fix-auth-a1b2",
		chainIndex: 2,
		turnCount: 74,
		maxTurns: 70,
		minHandoffTokens: 120000,
		maxTokens: 150000,
		waitingForMinTokens: true,
	}, eventsBus);
	const waitingWide = editor.renderTopBorder(150, 0);
	assert.match(waitingWide, /LONEWOLF \[fix-auth-a1b2\] #2 74\/70t \(wait 120k\) • deepseek-v4-pro \(high\) • 112k \(56%\)/);
	assert.ok(styledCalls.some((c) => c.text.includes("wait 120k") && c.fg === "warning"), "waiting prefix uses warning");
	// Narrow width degrades cleanly from full -> short -> usage
	const waitingNarrow = editor.renderTopBorder(45, 0);
	assert.equal(visibleWidth(waitingNarrow), 45);
	assert.match(waitingNarrow, /LONEWOLF #2/);

	// 3. handoff_required -> warning prefix
	styledCalls.length = 0;
	setLonewolfHudState("lw-session-1", {
		phase: "handoff_required",
		chainId: "fix-auth-a1b2",
		chainIndex: 2,
		turnCount: 74,
		maxTurns: 70,
		minHandoffTokens: 120000,
		maxTokens: 150000,
		waitingForMinTokens: false,
	}, eventsBus);
	const handoffWide = editor.renderTopBorder(140, 0);
	assert.match(handoffWide, /LONEWOLF HANDOFF #2 74\/70t • deepseek-v4-pro \(high\) • 112k \(56%\)/);
	assert.ok(styledCalls.some((c) => c.text.includes("LONEWOLF HANDOFF") && c.fg === "warning"));

	// 4. handoff_ready -> success prefix
	styledCalls.length = 0;
	setLonewolfHudState("lw-session-1", {
		phase: "handoff_ready",
		chainId: "fix-auth-a1b2",
		chainIndex: 2,
		turnCount: 74,
		maxTurns: 70,
		minHandoffTokens: 120000,
		maxTokens: 150000,
		waitingForMinTokens: false,
	}, eventsBus);
	const readyWide = editor.renderTopBorder(140, 0);
	assert.match(readyWide, /LONEWOLF READY #2 switching\.\.\. • deepseek-v4-pro \(high\) • 112k \(56%\)/);
	assert.ok(styledCalls.some((c) => c.text.includes("LONEWOLF READY") && c.fg === "success"));

	// 5. running with active / blocked / paused ChainGoal -> compact goal progress & warning color on blocked/paused
	styledCalls.length = 0;
	setLonewolfHudState("lw-session-1", {
		phase: "running",
		chainId: "fix-auth-a1b2",
		chainIndex: 2,
		turnCount: 12,
		maxTurns: 70,
		minHandoffTokens: 120000,
		maxTokens: 150000,
		waitingForMinTokens: false,
		goal: { verified: 1, total: 3, focus: "G2", status: "active" },
	}, eventsBus);
	const goalActiveWide = editor.renderTopBorder(150, 0);
	assert.match(goalActiveWide, /LONEWOLF \[fix-auth-a1b2\] #2 12\/70t · G2 \(1\/3\)/);
	assert.ok(styledCalls.some((c) => c.text.includes("G2 (1/3)") && c.fg === "accent"));

	const beforeGoalUpdate = renders;
	styledCalls.length = 0;
	setLonewolfHudState("lw-session-1", {
		phase: "running",
		chainId: "fix-auth-a1b2",
		chainIndex: 2,
		turnCount: 12,
		maxTurns: 70,
		minHandoffTokens: 120000,
		maxTokens: 150000,
		waitingForMinTokens: false,
		goal: { verified: 1, total: 3, focus: "G2", status: "blocked" },
	}, eventsBus);
	assert.ok(renders > beforeGoalUpdate, "goal status change must trigger immediate HUD repaint");
	const goalBlockedWide = editor.renderTopBorder(150, 0);
	assert.match(goalBlockedWide, /LONEWOLF \[fix-auth-a1b2\] #2 BLOCKED \(1\/3\)/);
	assert.ok(styledCalls.some((c) => c.text.includes("BLOCKED (1/3)") && c.fg === "warning"));
	for (let width = 1; width <= 160; width++) {
		assert.equal(visibleWidth(custom.renderTopBorder(width, 0)), width, `lonewolf goal blocked width ${width}`);
		assert.equal(visibleWidth(editor.renderTopBorder(width, 0)), width, `lonewolf goal blocked plain width ${width}`);
	}

	// Verify exact rendered width across widths 1-160 for all 4 states and when usage is null.
	const allStates = [
		{ phase: "running" as const, waitingForMinTokens: false },
		{ phase: "running" as const, waitingForMinTokens: true },
		{ phase: "running" as const, waitingForMinTokens: false, enhancement: "enhancing" as const },
		{ phase: "running" as const, waitingForMinTokens: false, enhancement: "submitting" as const },
		{ phase: "running" as const, waitingForMinTokens: false, enhancement: "submission_unconfirmed" as const },
		{ phase: "handoff_required" as const, waitingForMinTokens: false },
		{ phase: "handoff_ready" as const, waitingForMinTokens: false },
	];
	for (const sample of allStates) {
		setLonewolfHudState("lw-session-1", {
			phase: sample.phase,
			enhancement: sample.enhancement,
			chainId: "fix-auth-a1b2",
			chainIndex: 2,
			turnCount: 74,
			maxTurns: 70,
			minHandoffTokens: 120000,
			maxTokens: 150000,
			waitingForMinTokens: sample.waitingForMinTokens,
		}, eventsBus);
		for (const u of [{ tokens: 112000, contextWindow: 200000, percent: 56 }, { tokens: null, contextWindow: 200000, percent: null }]) {
			lwUsage = u;
			timers.tick();
			if (sample.enhancement) assert.ok(editor.renderTopBorder(160, 0).includes(sample.enhancement.replaceAll("_", " ").toUpperCase()));
			for (let width = 1; width <= 160; width++) {
				assert.equal(visibleWidth(custom.renderTopBorder(width, 0)), width, `lonewolf ${sample.phase} busy width ${width}`);
				assert.equal(visibleWidth(editor.renderTopBorder(width, 0)), width, `lonewolf ${sample.phase} plain width ${width}`);
			}
		}
	}

	// A phase-only update must request a repaint without waiting for the polling timer.
	const stableHud = {
		phase: "running" as const,
		chainId: "fix-auth-a1b2",
		chainIndex: 2,
		turnCount: 74,
		maxTurns: 70,
		minHandoffTokens: 120000,
		maxTokens: 150000,
		waitingForMinTokens: false,
	};
	setLonewolfHudState("lw-session-1", { ...stableHud, enhancement: "enhancing" }, eventsBus);
	const beforePhaseChange = renders;
	setLonewolfHudState("lw-session-1", { ...stableHud, enhancement: "submitting" }, eventsBus);
	assert.ok(renders > beforePhaseChange, "enhancement-only changes must request an immediate repaint");

	// Clearing lonewolf state restores original meter cleanly.
	lwUsage = { tokens: 112000, contextWindow: 200000, percent: 56 };
	clearLonewolfHudState("lw-session-1", eventsBus);
	const restoredBorder = editor.renderTopBorder(120, 0);
	assert.doesNotMatch(restoredBorder, /LONEWOLF/);
	assert.match(restoredBorder, /deepseek-v4-pro \(high\) • 112k \(56%\)/);

	// Shutdown unsubscribes from LONEWOLF_HUD_EVENT.
	lwHandlers.get("session_shutdown")?.({}, lwCtx);
	assert.equal(eventListeners.get(LONEWOLF_HUD_EVENT)?.size ?? 0, 0, "shutdown must unsubscribe lonewolf HUD listener");

	console.log("PASS: plain/busy/idle borders, real render, widths 1–160, scrolling, unknown/zero usage, stale context, reload, shutdown and LONEWOLF HUD states");
} finally {
	try { handlers.get("session_shutdown")?.({}, undefined); }
	finally { timers.restore(); harness.dispose(); }
}
