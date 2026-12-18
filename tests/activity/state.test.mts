/** SP-01/SP-02: pure lifecycle transitions plus root TUI resource ownership. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createActivityIndicator, type ActivityIndicatorUI, type ActivityScheduler } from "../../src/activity/indicator.ts";
import { registerActivitySpinner } from "../../src/activity/register.ts";
import { createActivityState, isActivityWorking, nextActivityDelay, reduceActivityState } from "../../src/activity/state.ts";
import { clearBackgroundActivity, setBackgroundAgentCount, setBackgroundWorkflowCount } from "../../src/shared/background-activity.ts";
import { runInChildSessionContext } from "../../src/shared/child-session-context.ts";

test("one request retains tokens and elapsed time across turns; agent_end retains completion", () => {
	let state = createActivityState();
	state = reduceActivityState(state, { type: "request-start", now: 0 });
	state = reduceActivityState(state, { type: "turn-start", now: 10, turnId: 0, verb: "Cooking" });
	state = reduceActivityState(state, { type: "message-end", now: 20, messageId: "m1", message: { usage: { output: 331 } } });
	state = reduceActivityState(state, { type: "turn-end", now: 1_000, turnId: 0 });
	assert.equal(state.completion?.elapsedMs, 1_000);
	state = reduceActivityState(state, { type: "turn-start", now: 1_500, turnId: 1, verb: "Syncing" });
	state = reduceActivityState(state, { type: "request-start", now: 1_550 });
	assert.equal(state.requestStartedAt, 0, "steering/follow-ups cannot reset the request clock");
	assert.equal(state.tokens.actual, 331);
	state = reduceActivityState(state, { type: "turn-end", now: 2_000, turnId: 1 });
	state = reduceActivityState(state, { type: "request-end", now: 2_001 });
	assert.equal(state.completion?.elapsedMs, 2_000);
	assert.equal(isActivityWorking(state), false);
	state = reduceActivityState(state, { type: "tick", now: 4_500, elapsedMs: 2_499 });
	assert.equal(state.completion, undefined);
	assert.equal(nextActivityDelay(state, 4_500), undefined, "idle has no timer to schedule");
	state = reduceActivityState(state, { type: "request-start", now: 5_000 });
	assert.equal(state.tokens.actual, 0);
});

test("an ended turn never restarts working timers when its completion expires while awaiting agent_end", () => {
	let state = reduceActivityState(createActivityState(), { type: "turn-start", now: 0, turnId: 0 });
	state = reduceActivityState(state, { type: "turn-end", now: 1_000, turnId: 0 });
	state = reduceActivityState(state, { type: "tick", now: 3_500, elapsedMs: 2_500 });
	assert.equal(state.requestActive, true, "agent request lifecycle is independent of the display");
	assert.equal(isActivityWorking(state), false);
	assert.equal(nextActivityDelay(state, 3_500), undefined);
});

test("parallel tools stay live until all end, even when a turn-end arrived early", () => {
	let state = reduceActivityState(createActivityState(), { type: "turn-start", now: 1, turnId: 0 });
	state = reduceActivityState(state, { type: "tool-start", now: 2, toolCallId: "a", name: "read", args: { path: "a.ts" } });
	state = reduceActivityState(state, { type: "tool-start", now: 3, toolCallId: "b", name: "bash", args: { command: "npm test" } });
	state = reduceActivityState(state, { type: "turn-end", now: 10, turnId: 0 });
	assert.equal(state.completion, undefined, "completion waits for still-running tools");
	state = reduceActivityState(state, { type: "tool-end", now: 11, toolCallId: "b" });
	assert.equal(isActivityWorking(state), true);
	assert.equal(state.tools.size, 1);
	state = reduceActivityState(state, { type: "tool-end", now: 12, toolCallId: "a" });
	assert.equal(isActivityWorking(state), false);
	assert.equal(state.completion?.expiresAt, 2_512);
	assert.equal(reduceActivityState(state, { type: "tool-end", now: 13, toolCallId: "a" }), state);
});

test("duplicate/out-of-order ends and stale generations cannot end a newer turn", () => {
	let state = reduceActivityState(createActivityState(7), { type: "turn-start", now: 1, turnId: 0 });
	state = reduceActivityState(state, { type: "turn-end", now: 2, turnId: 0 });
	const ended = state;
	assert.equal(reduceActivityState(state, { type: "turn-end", now: 3, turnId: 0 }), ended);
	state = reduceActivityState(state, { type: "turn-start", now: 4, turnId: 1 });
	assert.equal(reduceActivityState(state, { type: "turn-end", now: 5, turnId: 0 }), state);
	assert.equal(reduceActivityState(state, { type: "request-end", now: 5, generation: 6 }), state);
	state = reduceActivityState(state, { type: "tool-end", now: 6, toolCallId: "late" });
	state = reduceActivityState(state, { type: "tool-start", now: 7, toolCallId: "late", name: "read" });
	assert.equal(state.tools.size, 0, "an out-of-order end cannot resurrect a completed tool");
});


test("thinking-only and early stop end thinking, retain completion, then leave zero deadlines", () => {
	let state = reduceActivityState(createActivityState(), { type: "turn-start", now: 0, turnId: 0 });
	state = reduceActivityState(state, { type: "message-update", now: 10, messageId: "m", event: { type: "thinking_start", contentIndex: 0 } });
	state = reduceActivityState(state, { type: "message-update", now: 20, messageId: "m", event: { type: "thinking_delta", contentIndex: 0, delta: "x".repeat(400) } });
	state = reduceActivityState(state, { type: "request-end", now: 1_000 });
	assert.equal(state.thinking?.kind, "thought");
	assert.equal(state.completion?.elapsedMs, 1_000);
	state = reduceActivityState(state, { type: "settled", now: 1_001 });
	assert.equal(state.completion?.expiresAt, 3_500, "settled must not restart the completion linger");
	assert.equal(nextActivityDelay(state, 1_001), 2_499);
	state = reduceActivityState(state, { type: "tick", now: 3_500, elapsedMs: 2_499 });
	assert.equal(nextActivityDelay(state, 3_500), undefined);
	assert.equal(state.thinking, undefined);
});

function fakeClock() {
	let at = 0;
	let serial = 0;
	const tasks = new Map<number, { due: number; callback: () => void }>();
	const retired: Array<() => void> = [];
	const scheduler: ActivityScheduler = { schedule(delay, callback) { const id = ++serial; tasks.set(id, { due: at + delay, callback }); return () => { const task = tasks.get(id); if (task) retired.push(task.callback); tasks.delete(id); }; } };
	return { scheduler, now: () => at, tasks, retired, tick(ms: number) {
		const end = at + ms;
		for (let guard = 0; guard < 10_000; guard++) {
			const next = [...tasks.entries()].filter(([, task]) => task.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
			if (!next) { at = end; return; }
			at = next[1].due; tasks.delete(next[0]); next[1].callback();
		}
		throw new Error("timer loop did not converge");
	} };
}
function widgetHost() {
	const tui = { stopped: false, requestRender() { renders++; } };
	const visibility: boolean[] = [];
	let widget: ReturnType<NonNullable<Parameters<ActivityIndicatorUI["setWidget"]>[1]>> | undefined;
	let placement: string | undefined;
	let writes = 0;
	let renders = 0;
	const ui: ActivityIndicatorUI = {
		setWorkingVisible(visible) { visibility.push(visible); },
		setWidget(_key, factory, options) {
			widget?.dispose();
			placement = options?.placement;
			widget = factory?.(tui as never);
			writes++;
		},
	};
	return { tui, ui, visibility, widget: () => widget, placement: () => placement, writes: () => writes, renders: () => renders,
		text: () => widget?.render(120).join("\n").trim() ?? "" };
}
function hostFixture() {
	const clock = fakeClock();
	const handlers = new Map<string, Set<(event: Record<string, unknown>, ctx: ExtensionContext) => void>>();
	const hosts = new Map<string, ReturnType<typeof widgetHost>>();
	let subscriptions = 0;
	const reports: string[] = [];
	const pi = { on(name: string, handler: (event: Record<string, unknown>, ctx: ExtensionContext) => void) {
		const set = handlers.get(name) ?? new Set(); set.add(handler); handlers.set(name, set); subscriptions++;
		return () => { if (set.delete(handler)) subscriptions--; };
	}, getThinkingLevel: () => "off" } as unknown as ExtensionAPI;
	const context = (id: string, mode = "tui", hasUI = true) => {
		let active = true;
		let idle = true;
		let accent = "\x1b[31m";
		const host = hosts.get(id) ?? widgetHost();
		hosts.set(id, host);
		const ctx = {
			get hasUI() { if (!active) throw new Error("This extension ctx is stale after session replacement or reload."); return hasUI; },
			mode, cwd: process.cwd(),
			ui: { ...host.ui, get theme() { if (!active) throw new Error("stale theme"); return { getFgAnsi: () => accent }; } },
			sessionManager: { getSessionId: () => id, getSessionFile: () => "/sessions/" + id + ".jsonl" }, isIdle: () => idle,
		} as unknown as ExtensionContext;
		return { ctx, text: () => host.text().replace(/\x1b\[[0-9;]*m/g, ""), raw: host.text, writes: () => host.writes() + host.renders(), indicators: () => host.visibility.length,
			stale() { active = false; }, idle(value: boolean) { idle = value; }, theme(value: string) { accent = value; } };
	};
	const options = {
		now: clock.now, scheduler: clock.scheduler, random: () => 0, frames: ["✻"],
		settings: { read: () => ({ adaptive: true, verbColor: "borderAccent", statusColor: "muted", terminalTheme: true }), invalidate() {} },
		createReporter: () => ({ start(_manager?: unknown, _reason?: string, state = "idle") { reports.push("start:" + state); }, working() { reports.push("working"); }, settled() { reports.push("idle"); }, async flush() {}, dispose() {} }),
	};
	const registration = registerActivitySpinner(pi, options);
	return { clock, handlers, reports, pi, options, registration, context, subscriptions: () => subscriptions,
		emit(name: string, ctx: ExtensionContext, event: Record<string, unknown> = {}) { for (const handler of [...handlers.get(name) ?? []]) handler(event, ctx); } };
}

test("root event wiring retains completion through agent_end and reports idle only after settled", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const root = f.context("root");
	f.emit("session_start", root.ctx);
	assert.equal(f.clock.tasks.size, 0, "no idle polling");
	root.idle(false);
	f.emit("agent_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	assert.match(root.text(), /^✻ Accomplishing…/);
	const message = { role: "assistant", timestamp: 1, content: [] };
	f.emit("message_start", root.ctx, { message });
	f.emit("message_update", root.ctx, { message, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "x".repeat(400) } });
	f.clock.tick(2_000);
	assert.match(root.text(), /↓ 100 tokens/);
	f.emit("message_end", root.ctx, { message: { ...message, usage: { output: 331 } } });
	f.clock.tick(2_000);
	assert.match(root.text(), /↓ 331 tokens/);
	f.emit("turn_end", root.ctx, { turnIndex: 0 });
	assert.match(root.text(), /Turn took 4s/);
	f.emit("agent_end", root.ctx);
	assert.match(root.text(), /Turn took 4s/);
	assert.equal(f.reports.filter((state) => state === "idle").length, 0);
	f.emit("agent_settled", root.ctx);
	assert.equal(f.reports.filter((state) => state === "idle").length, 0, "isIdle false is not settled authority");
	root.idle(true); f.emit("agent_settled", root.ctx);
	assert.equal(f.reports.at(-1), "idle");
	f.clock.tick(2_500);
	assert.equal(root.text(), "");
	assert.equal(f.clock.tasks.size, 0);
});

test("session switch, stale ctx, canceled callbacks, and listener disposal cannot mutate the replacement", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const first = f.context("first");
	f.emit("session_start", first.ctx); f.emit("turn_start", first.ctx, { turnIndex: 0 });
	const oldTimer = [...f.clock.tasks.values()][0].callback;
	const second = f.context("second");
	f.emit("session_switch", second.ctx); f.emit("turn_start", second.ctx, { turnIndex: 0 });
	const writes = second.writes();
	oldTimer();
	f.emit("agent_end", first.ctx); f.emit("session_shutdown", first.ctx);
	assert.equal(second.writes(), writes);
	assert.equal(isActivityWorking(f.registration.snapshot()), true);
	assert.equal(f.clock.tasks.size, 1);
	second.stale();
	f.clock.tick(1_000);
	assert.equal(f.clock.tasks.size, 0, "stale ctx ends every timer, not just rendering");
	f.emit("agent_end", second.ctx);
	assert.equal(f.clock.tasks.size, 0, "retired stale event contexts cannot reacquire ownership");
	f.registration.dispose();
	assert.equal(f.subscriptions(), 0, "Pi event listener disposers are honored");
});

test("headless/RPC and in-process child contexts never acquire UI or clear the root session", async (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const rpc = f.context("rpc", "rpc"); const print = f.context("print", "print", false);
	f.emit("session_start", rpc.ctx); f.emit("turn_start", rpc.ctx); f.emit("session_start", print.ctx); f.emit("agent_start", print.ctx);
	assert.equal(rpc.writes() + print.writes() + rpc.indicators() + print.indicators(), 0);
	assert.equal(f.clock.tasks.size, 0);
	const root = f.context("root"); f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	const before = root.writes();
	await runInChildSessionContext(async () => {
		const child = f.context("child");
		f.emit("session_start", child.ctx); f.emit("turn_start", child.ctx); f.emit("agent_end", child.ctx); f.emit("session_shutdown", child.ctx);
		assert.equal(child.writes() + child.indicators(), 0);
		const registration = registerActivitySpinner(f.pi, f.options); registration.dispose();
	});
	assert.equal(root.writes(), before);
	assert.equal(f.clock.tasks.size, 1);
	assert.equal(isActivityWorking(f.registration.snapshot()), true);
});

test("duplicate extension activation disposes old listeners/timers and leaves one root owner", (t) => {
	const f = hostFixture();
	const root = f.context("root"); f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	const count = f.subscriptions();
	const next = registerActivitySpinner(f.pi, f.options); t.after(() => next.dispose());
	assert.equal(f.subscriptions(), count);
	assert.equal(f.clock.tasks.size, 0);
	f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	assert.equal(f.clock.tasks.size, 1);
	assert.equal(isActivityWorking(f.registration.snapshot()), false);
});

test("late thinking deltas after final usage cannot resurrect thinking or its timers", () => {
	let state = reduceActivityState(createActivityState(), { type: "turn-start", now: 0, turnId: 0 });
	state = reduceActivityState(state, { type: "message-end", now: 10, messageId: "m", message: { usage: { output: 40 } } });
	const ended = state;
	state = reduceActivityState(state, { type: "message-update", now: 20, messageId: "m", event: { type: "thinking_start", contentIndex: 0 } });
	assert.equal(state, ended);
});

test("late message objects cannot contaminate the next request or a switched session", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const root = f.context("root"); f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	const oldMessage = { role: "assistant", timestamp: 11, content: [] };
	f.emit("message_start", root.ctx, { message: oldMessage });
	f.emit("message_end", root.ctx, { message: { ...oldMessage, usage: { output: 100 } } });
	f.emit("turn_end", root.ctx, { turnIndex: 0 }); f.emit("agent_end", root.ctx);
	f.emit("agent_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	f.emit("message_end", root.ctx, { message: { ...oldMessage, usage: { output: 999 } } });
	assert.equal(f.registration.snapshot().tokens.actual, 0);
	const nextMessage = { role: "assistant", timestamp: 12, content: [] };
	f.emit("message_start", root.ctx, { message: nextMessage });
	f.emit("message_end", root.ctx, { message: { ...nextMessage, usage: { output: 40 } } });
	assert.equal(f.registration.snapshot().tokens.actual, 40);
});

test("working refresh follows same-object theme changes; retry and compaction fuse into spinner cleanly", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const root = f.context("root"); f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	assert.match(root.raw(), /^\x1b\[31m/);
	root.theme("\x1b[32m"); f.clock.tick(1_000);
	assert.match(root.raw(), /^\x1b\[32m/);
	f.emit("turn_end", root.ctx, { turnIndex: 0 }); f.emit("agent_end", root.ctx);
	f.emit("auto_retry_start", root.ctx, { attempt: 1, maxAttempts: 3, delayMs: 4_000 });
	assert.equal(root.text(), "✻ Retrying (1/3)… (in 4s · esc to cancel)");
	f.clock.tick(1_000);
	assert.equal(root.text(), "✻ Retrying (1/3)… (in 3s · esc to cancel)");
	f.emit("auto_retry_end", root.ctx, { success: false, attempt: 1 });
	assert.equal(root.text(), "");
	assert.equal(f.clock.tasks.size, 0, "cancelled/ended retry leaves zero timers");
	f.emit("agent_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	assert.match(root.text(), /^✻ Accomplishing…/);
	f.emit("turn_end", root.ctx, { turnIndex: 0 }); f.emit("agent_end", root.ctx);
	f.emit("compaction_start", root.ctx, { reason: "manual" });
	assert.equal(root.text(), "✻ Compacting context… (esc to cancel)");
	f.emit("compaction_end", root.ctx);
	assert.equal(root.text(), "");
	assert.equal(f.clock.tasks.size, 0);
});


test("a single above-editor widget animates, then becomes a static completion and clears cleanly", (t) => {
	const clock = fakeClock();
	const host = widgetHost();
	const indicator = createActivityIndicator({ scheduler: clock.scheduler });
	t.after(() => indicator.dispose());
	assert.equal(indicator.bind({ hasUI: true, mode: "tui", ui: host.ui }), true);
	assert.deepEqual(host.visibility, [], "binding does not affect Pi at idle");
	assert.equal(indicator.working("Cooking…", ["✻", "✽"]), true);
	assert.deepEqual(host.visibility, [false]);
	assert.equal(host.placement(), "aboveEditor");
	assert.equal(host.text(), "✻ Cooking…");
	const widget = host.widget();
	const obsolete = [...clock.tasks.values()][0].callback;
	clock.tick(170);
	assert.equal(host.text(), "✽ Cooking…");
	assert.equal(host.widget(), widget, "animation does not remount or reorder the widget");
	indicator.completion("\x1b[90m✻ Turn took 2s\x1b[0m");
	assert.equal(host.text(), "\x1b[90m✻ Turn took 2s\x1b[0m");
	assert.equal(host.widget(), widget);
	assert.equal(clock.tasks.size, 0);
	indicator.working("Syncing…", ["✻", "✽"]);
	const before = host.text();
	obsolete();
	assert.equal(host.text(), before, "queued frames cannot mutate a later run");
	assert.equal(clock.tasks.size, 1);
	indicator.clear();
	assert.equal(host.widget(), undefined);
	assert.equal(clock.tasks.size, 0);
	assert.deepEqual(host.visibility, [false], "clear must not replace a native retry/compaction status");
	indicator.dispose();
	assert.deepEqual(host.visibility, [false, true]);
});

test("stopped TUI or host widget removal cancels animation", () => {
	for (const hostRemovesWidget of [false, true]) {
		const clock = fakeClock();
		const host = widgetHost();
		let detached = 0;
		const indicator = createActivityIndicator({ scheduler: clock.scheduler, onDetached: () => detached++ });
		indicator.bind({ hasUI: true, mode: "tui", ui: host.ui });
		indicator.working("Cooking…", ["✻", "✽"]);
		if (hostRemovesWidget) host.ui.setWidget("tachikoma-activity", undefined);
		else host.tui.stopped = true;
		const renders = host.renders();
		clock.tick(170);
		assert.equal(clock.tasks.size, 0);
		assert.equal(host.renders(), renders);
		assert.equal(detached, hostRemovesWidget ? 0 : 1);
		indicator.dispose();
	}
});

test("a failing UI call stops cleanup retries against the stale context", () => {
	let calls = 0;
	let detached = 0;
	const indicator = createActivityIndicator({ onDetached: () => detached++ });
	const ctx = { hasUI: true, mode: "tui", ui: { setWorkingVisible() { calls++; throw new Error("stale"); }, setWidget() {} } };
	indicator.bind(ctx);
	assert.equal(indicator.working("Cooking…", ["✻"]), false);
	assert.equal(calls, 1, "do not repeat the failed UI call during detach");
	assert.equal(detached, 1);
	indicator.dispose();
});

test("fresh same-session event contexts update the active UI without extending a duplicate completion", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const first = f.context("root"); const fresh = f.context("root");
	f.emit("session_start", first.ctx); f.emit("turn_start", first.ctx, { turnIndex: 0 });
	f.emit("turn_end", first.ctx, { turnIndex: 0 });
	const expiry = f.registration.snapshot().completion?.expiresAt;
	f.clock.tick(1_000);
	f.emit("turn_end", fresh.ctx, { turnIndex: 0 });
	assert.equal(f.registration.snapshot().completion?.expiresAt, expiry);
	f.emit("agent_end", fresh.ctx);
	assert.match(fresh.text(), /Turn took/);
	f.clock.tick(1_500);
	assert.equal(f.clock.tasks.size, 0);
});


test("an already-delivered working tick cannot clear the new completion timer in the same session generation", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const root = f.context("root"); f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	const old = [...f.clock.tasks.values()][0].callback;
	f.emit("turn_end", root.ctx, { turnIndex: 0 }); f.emit("agent_end", root.ctx);
	// The earlier due timer may legitimately remain as the next deadline. Force its normal
	// execution, then invoke the already-delivered callback as if the host queued it twice.
	f.clock.tick(1_000);
	const writes = root.writes(); old();
	assert.equal(root.writes(), writes);
	assert.equal(f.clock.tasks.size, 1);
	f.clock.tick(1_500);
	assert.equal(f.clock.tasks.size, 0);
	assert.equal(root.text(), "");
});


test("streaming reschedules a sooner token frame and canceled callbacks cannot duplicate the replacement", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const root = f.context("root"); f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	const old = [...f.clock.tasks.values()][0].callback;
	f.emit("message_update", root.ctx, { assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "x".repeat(400) } });
	assert.equal(f.clock.tasks.size, 1);
	const tokenTick = [...f.clock.tasks.values()][0]; assert.equal(tokenTick.due, 50);
	old();
	assert.equal(f.clock.tasks.size, 1); assert.equal([...f.clock.tasks.values()][0], tokenTick);
	f.clock.tick(2_000); assert.match(root.text(), /↓ 100 tokens/);
});


test("registration preserves Herdr sequences across rapid session replacement while disposing old transports", async (t) => {
	const f = hostFixture();
	const reports: Array<{ params: { seq: number; agent_session_path?: string; state?: string } }> = [];
	const registration = registerActivitySpinner(f.pi, { ...f.options, createReporter: undefined, herdr: {
		env: { HERDR_ENV: "1", HERDR_SOCKET_PATH: "test", HERDR_PANE_ID: "pane" }, platform: "linux", hasOfficialIntegration: () => false,
		scheduler: f.clock.scheduler, now: f.clock.now,
		transport: { connect(_endpoint, handlers) { handlers.connect(); return { write(payload) { reports.push(JSON.parse(payload)); handlers.data(); }, dispose() {} }; } },
	} });
	t.after(() => registration.dispose());
	const first = f.context("first"); f.emit("session_start", first.ctx);
	for (let i = 0; i < 8; i++) await Promise.resolve();
	const second = f.context("second"); f.emit("session_switch", second.ctx);
	for (let i = 0; i < 8; i++) await Promise.resolve();
	assert.deepEqual(reports.map((report) => report.params.seq), [1, 2, 3, 4]);
	assert.deepEqual(reports.map((report) => report.params.agent_session_path), ["/sessions/first.jsonl", "/sessions/first.jsonl", "/sessions/second.jsonl", "/sessions/second.jsonl"]);
	assert.equal(f.clock.tasks.size, 0);
});


test("session replacement keeps listeners, but reload/quit removes every activity listener", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const first = f.context("first"); f.emit("session_start", first.ctx); f.emit("turn_start", first.ctx, { turnIndex: 0 });
	const listeners = f.subscriptions();
	f.emit("session_shutdown", first.ctx, { reason: "new" });
	assert.equal(f.subscriptions(), listeners); assert.equal(f.clock.tasks.size, 0);
	const second = f.context("second"); f.emit("session_start", second.ctx); f.emit("turn_start", second.ctx, { turnIndex: 0 });
	f.emit("session_shutdown", second.ctx, { reason: "reload" });
	assert.equal(f.clock.tasks.size, 0); assert.equal(f.subscriptions(), 0);
});


test("a duplicate turn_start cannot erase the current message identity and add final usage twice", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose()); const root = f.context("root");
	f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	f.emit("message_update", root.ctx, { assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "x".repeat(400) } });
	f.emit("turn_start", root.ctx, { turnIndex: 0 });
	f.emit("message_end", root.ctx, { message: { role: "assistant", content: [], usage: { output: 120 } } });
	assert.equal(f.registration.snapshot().tokens.actual, 120, "stream estimate must be replaced even without provider message IDs");
});


test("parent Herdr reporter aggregates active background agents and workflows until all finish", async (t) => {
	const eventBusListeners = new Map<string, Set<(data: unknown) => void>>();
	const events = {
		on(channel: string, handler: (data: unknown) => void) {
			const set = eventBusListeners.get(channel) ?? new Set();
			set.add(handler);
			eventBusListeners.set(channel, set);
			return () => { set.delete(handler); };
		},
		emit(channel: string, data: unknown) {
			for (const handler of [...eventBusListeners.get(channel) ?? []]) handler(data);
		},
	};
	const f = hostFixture();
	const piWithEvents = Object.assign(f.pi, { events });
	const reports: Array<{ method: string; params: { state?: string } }> = [];
	const registration = registerActivitySpinner(piWithEvents, { ...f.options, createReporter: undefined, herdr: {
		env: { HERDR_ENV: "1", HERDR_SOCKET_PATH: "test", HERDR_PANE_ID: "pane" }, platform: "linux", hasOfficialIntegration: () => false,
		scheduler: f.clock.scheduler, now: f.clock.now,
		transport: { connect(_endpoint, handlers) { handlers.connect(); return { write(payload) { reports.push(JSON.parse(payload)); handlers.data(); }, dispose() {} }; } },
	} });
	const sessionId = "bg-agg-session";
	t.after(() => { clearBackgroundActivity(sessionId); registration.dispose(); });
	const flushMicrotasks = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
	const states = () => reports.filter((r) => r.method === "pane.report_agent").map((r) => r.params.state);

	const root = f.context(sessionId);
	f.emit("session_start", root.ctx);
	await flushMicrotasks();
	assert.deepEqual(states(), ["idle"]);

	// Root starts a turn and launches a background agent + workflow.
	f.emit("agent_start", root.ctx);
	setBackgroundAgentCount(sessionId, 1, events);
	setBackgroundWorkflowCount(sessionId, 1, events);
	await flushMicrotasks();
	assert.deepEqual(states(), ["idle", "working"]);

	// Root settles, but background work is still running -> Herdr stays working!
	f.emit("agent_end", root.ctx);
	f.emit("agent_settled", root.ctx);
	await flushMicrotasks();
	assert.deepEqual(states(), ["idle", "working"]);

	// Agent completes (or teammate goes idle), workflow still running -> still working!
	setBackgroundAgentCount(sessionId, 0, events);
	await flushMicrotasks();
	assert.deepEqual(states(), ["idle", "working"]);

	// Workflow finishes -> parent transitions to idle!
	setBackgroundWorkflowCount(sessionId, 0, events);
	await flushMicrotasks();
	assert.deepEqual(states(), ["idle", "working", "idle"]);

	// Background agent resumes while root is idle -> transitions back to working!
	setBackgroundAgentCount(sessionId, 1, events);
	await flushMicrotasks();
	assert.deepEqual(states(), ["idle", "working", "idle", "working"]);

	// New session_start while background work is already active reports initial "working".
	const reloaded = f.context(sessionId);
	f.emit("session_start", reloaded.ctx);
	await flushMicrotasks();
	assert.equal(states().at(-1), "working");
});

test("spinner renders Claude Code style: activeForm headline, └ Next / └ thinking heading without tool descriptions", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const root = f.context("root");
	const lines = () => root.text().split("\n");
	f.emit("session_start", root.ctx);
	f.emit("before_agent_start", root.ctx, { messageType: "user", prompt: "排查登录重试边框显示问题" });
	f.emit("agent_start", root.ctx);
	f.emit("turn_start", root.ctx, { turnIndex: 0 });
	assert.equal(root.text(), "✻ Accomplishing…");

	// Completed thinking heading appears as a Claude Code subline under the whimsical verb.
	const message = { role: "assistant", timestamp: 1, content: [] };
	f.emit("message_start", root.ctx, { message });
	f.emit("message_update", root.ctx, { message, assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
	f.emit("message_update", root.ctx, { message, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "**定位" } });
	assert.equal(lines().length, 1);
	f.emit("message_update", root.ctx, { message, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "重试钩子**\n先检查 register.ts" } });
	assert.match(root.text(), /^✻ Accomplishing… \(thinking/);
	assert.match(root.text(), /└ 定位重试钩子$/);

	// Running a tool does not replace the verb or add a tool description to the spinner.
	f.emit("tool_execution_start", root.ctx, { toolCallId: "t1", toolName: "bash", args: { command: "npm test", displaySummary: "运行活动状态测试" } });
	assert.match(root.text(), /^✻ Accomplishing…/);
	assert.doesNotMatch(root.text(), /运行活动状态测试|npm test/);
	f.emit("tool_execution_end", root.ctx, { toolCallId: "t1", toolName: "bash", isError: false });

	// Active Task replaces the verb with activeForm, and a pending task renders as "└ Next: ...".
	f.emit("tool_execution_start", root.ctx, { toolCallId: "t2", toolName: "TaskCreate", args: { subject: "融合重试显示", activeForm: "融合重试状态到 spinner" } });
	f.emit("tool_execution_end", root.ctx, { toolCallId: "t2", toolName: "TaskCreate", isError: false, result: { details: { id: "1", subject: "融合重试显示", activeForm: "融合重试状态到 spinner", status: "pending" } } });
	f.emit("tool_execution_start", root.ctx, { toolCallId: "t3", toolName: "TaskCreate", args: { subject: "更新活动状态测试" } });
	f.emit("tool_execution_end", root.ctx, { toolCallId: "t3", toolName: "TaskCreate", isError: false, result: { details: { id: "2", subject: "更新活动状态测试", status: "pending" } } });
	f.emit("tool_execution_start", root.ctx, { toolCallId: "t4", toolName: "TaskUpdate", args: { taskId: "1", status: "in_progress" } });
	f.emit("tool_execution_end", root.ctx, { toolCallId: "t4", toolName: "TaskUpdate", isError: false, result: { details: { id: "1", subject: "融合重试显示", activeForm: "融合重试状态到 spinner", status: "in_progress" } } });
	assert.match(root.text(), /^✻ 融合重试状态到 spinner…/);
	assert.match(root.text(), /└ Next: 更新活动状态测试$/);

	// Running a tool while a task is active keeps the task headline and Next subline intact.
	f.emit("tool_execution_start", root.ctx, { toolCallId: "t5", toolName: "read", args: { path: "src/activity/register.ts" } });
	assert.match(root.text(), /^✻ 融合重试状态到 spinner…/);
	assert.match(root.text(), /└ Next: 更新活动状态测试$/);
	assert.doesNotMatch(root.text(), /Reading register\.ts/);
	f.emit("tool_execution_end", root.ctx, { toolCallId: "t5", toolName: "read", isError: false });

	// Completing the task returns to the whimsical verb with the remaining Next task.
	f.emit("tool_execution_start", root.ctx, { toolCallId: "t6", toolName: "TaskUpdate", args: { taskId: "1", status: "completed" } });
	f.emit("tool_execution_end", root.ctx, { toolCallId: "t6", toolName: "TaskUpdate", isError: false, result: { details: { id: "1", status: "completed" } } });
	assert.match(root.text(), /^✻ Accomplishing…/);
	assert.match(root.text(), /└ Next: 更新活动状态测试$/);
});
