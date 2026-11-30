/** SP-01/SP-02: pure lifecycle transitions plus root TUI resource ownership. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { Editor, Loader, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { createActivityIndicator, type ActivityScheduler } from "../../src/activity/indicator.ts";
import { registerActivitySpinner } from "../../src/activity/register.ts";
import { createActivityState, isActivityWorking, nextActivityDelay, reduceActivityState } from "../../src/activity/state.ts";
import { DEFAULT_VERB_COLOR } from "../../src/activity/presentation.ts";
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
function hostFixture() {
	const clock = fakeClock();
	const handlers = new Map<string, Set<(event: Record<string, unknown>, ctx: ExtensionContext) => void>>();
	let subscriptions = 0;
	const reports: string[] = [];
	const pi = { on(name: string, handler: (event: Record<string, unknown>, ctx: ExtensionContext) => void) {
		const set = handlers.get(name) ?? new Set(); set.add(handler); handlers.set(name, set); subscriptions++;
		return () => { if (set.delete(handler)) subscriptions--; };
	}, getThinkingLevel: () => "off" } as unknown as ExtensionAPI;
	const context = (id: string, mode = "tui", hasUI = true) => {
		let active = true;
		let idle = true;
		let text = "";
		let writes = 0;
		let indicators = 0;
		let accent = "\x1b[31m";
		const ctx = {
			get hasUI() { if (!active) throw new Error("This extension ctx is stale after session replacement or reload."); return hasUI; },
			mode, cwd: process.cwd(),
			ui: { get theme() { if (!active) throw new Error("stale theme"); return { getFgAnsi: () => accent }; },
				setWorkingMessage(message?: string) { if (!active) throw new Error("stale UI"); text = message ?? ""; writes++; },
				setWorkingIndicator() { if (!active) throw new Error("stale UI"); indicators++; },
			},
			sessionManager: { getSessionId: () => id, getSessionFile: () => `/sessions/${id}.jsonl` }, isIdle: () => idle,
		} as unknown as ExtensionContext;
		return { ctx, text: () => text.replace(/\x1b\[[0-9;]*m/g, ""), raw: () => text, writes: () => writes, indicators: () => indicators,
			stale() { active = false; }, idle(value: boolean) { idle = value; }, theme(value: string) { accent = value; } };
	};
	const options = {
		now: clock.now, scheduler: clock.scheduler, random: () => 0,
		settings: { read: () => ({ adaptive: true, verbColor: "borderAccent", statusColor: "muted", terminalTheme: true }), invalidate() {} },
		createIndicator: (onDetached: () => void) => createActivityIndicator({ scheduler: clock.scheduler, loaderPrototype: {}, editorPrototypes: [], onDetached }),
		createReporter: () => ({ start(_manager?: unknown, _reason?: string, state = "idle") { reports.push(`start:${state}`); }, working() { reports.push("working"); }, settled() { reports.push("idle"); }, async flush() {}, dispose() { reports.push("dispose"); } }),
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
	assert.match(root.text(), /^Accomplishing…/);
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

test("working refresh follows same-object theme changes; retries/compaction retain native indicator authority", (t) => {
	const f = hostFixture(); t.after(() => f.registration.dispose());
	const root = f.context("root"); f.emit("session_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	assert.match(root.raw(), /^\x1b\[31m/);
	root.theme("\x1b[32m"); f.clock.tick(1_000);
	assert.match(root.raw(), /^\x1b\[32m/);
	f.emit("turn_end", root.ctx, { turnIndex: 0 }); f.emit("agent_end", root.ctx);
	f.emit("auto_retry_start", root.ctx);
	assert.equal(root.text(), "");
	assert.equal(f.clock.tasks.size, 0, "native countdown owns retry timers");
	f.emit("auto_retry_end", root.ctx); f.clock.tick(5_000);
	assert.equal(root.text(), "");
	f.emit("agent_start", root.ctx); f.emit("turn_start", root.ctx, { turnIndex: 0 });
	assert.match(root.text(), /^Accomplishing…/);
	f.emit("compaction_start", root.ctx);
	assert.equal(root.text(), "");
	assert.equal(f.clock.tasks.size, 0);
});


/** Real Pi objects: observe rendered output, public calls, timers and prototype ownership. */
function indicatorFixture() {
	const clock = fakeClock();
	const tui = { stopped: false, requestRender() {}, terminal: { rows: 24 } };
	let loader: Loader | undefined;
	let text = "";
	let detached = 0;
	const ui = {
		setWorkingMessage(message?: string) { text = message ?? ""; loader?.setMessage(text); },
		setWorkingIndicator(options?: { frames?: string[]; intervalMs?: number }) {
			if (options) {
				if (loader) loader.setIndicator(options);
				else loader = new Loader(tui as never, (value) => value, (value) => `dim(${value})`, text, options);
			}
		},
	};
	const ctx = { hasUI: true, mode: "tui", ui };
	const indicator = createActivityIndicator({ scheduler: clock.scheduler, onDetached: () => detached++ });
	return { clock, tui, ui, ctx, indicator, text: () => text, loader: () => loader!, detached: () => detached };
}

test("import and factory creation do not patch Loader; activation is selective, reversible and uses public frames", (t) => {
	const start = Loader.prototype.start;
	const stop = Loader.prototype.stop;
	const border = Reflect.get(CustomEditor.prototype, "renderTopBorder");
	const f = indicatorFixture(); t.after(() => { f.loader()?.stop(); f.indicator.dispose(); });
	assert.equal(Loader.prototype.start, start, "factory creation must have no prototype effect");
	assert.equal(f.indicator.bind(f.ctx), true);
	assert.notEqual(Loader.prototype.start, start);
	assert.equal(f.indicator.working(`${DEFAULT_VERB_COLOR}Cooking…\x1b[0m`, ["✻", "✽"]), true);
	const line = f.loader().render(80).join("\n");
	assert.match(line, /Cooking…/);
	assert.doesNotMatch(line, /dim\(/, "the host message color must not rewrap raw ANSI");
	assert.equal(f.clock.tasks.size, 1);
	f.loader().stop(); f.indicator.dispose();
	assert.equal(f.clock.tasks.size, 0);
	assert.equal(Loader.prototype.start, start);
	assert.equal(Loader.prototype.stop, stop);
	assert.equal(Reflect.get(CustomEditor.prototype, "renderTopBorder"), border);
});

test("loader restart ignores an already-queued old generation and completion/stop leaves no animation timers", (t) => {
	const f = indicatorFixture(); t.after(() => { f.loader()?.stop(); f.indicator.dispose(); });
	f.indicator.bind(f.ctx); f.indicator.working("Cooking…", ["✻", "✽"]);
	const obsolete = [...f.clock.tasks.values()][0].callback;
	f.loader().start();
	assert.equal(f.clock.tasks.size, 1);
	const before = f.loader().render(80).join("\n");
	obsolete();
	assert.equal(f.clock.tasks.size, 1, "old callbacks cannot cancel or duplicate the new timer");
	assert.equal(f.loader().render(80).join("\n"), before);
	f.clock.tick(170);
	assert.match(f.loader().render(80).join("\n"), /✽/);
	f.indicator.completion("✻ Turn took 2s");
	assert.equal(f.clock.tasks.size, 0, "completion is static even before Pi removes the working loader");
	f.indicator.working("Syncing…", ["✻", "✽"]);
	assert.equal(f.clock.tasks.size, 1, "another turn resumes the stopped loader");
	f.loader().stop();
	assert.equal(f.clock.tasks.size, 0);
});

test("stopped UI releases Loader compatibility and every animation timer", (t) => {
	const start = Loader.prototype.start;
	const f = indicatorFixture(); t.after(() => f.indicator.dispose());
	f.indicator.bind(f.ctx); f.indicator.working("Cooking…", ["✻", "✽"]);
	f.tui.stopped = true;
	f.clock.tick(170);
	assert.equal(f.clock.tasks.size, 0);
	assert.equal(f.detached(), 1);
	assert.equal(Loader.prototype.start, start);
});

test("native default/retry loaders retain their own frames and are not adopted by spinner compatibility", (t) => {
	const f = indicatorFixture(); t.after(() => f.indicator.dispose());
	f.indicator.bind(f.ctx); f.indicator.working("Cooking…", ["✻", "✽"]);
	const retry = new Loader(f.tui as never, (value) => value, (value) => `warning(${value})`, "Retrying...", { frames: ["R"] });
	t.after(() => retry.stop());
	assert.match(retry.render(80).join("\n"), /R warning\(Retrying\.\.\.\)/);
	assert.equal(f.clock.tasks.size, 1, "only the activity loader uses activity timers");
	f.loader().stop();
});

test("completion survives real Pi working-indicator removal without overwriting active native status or another TUI", (t) => {
	const f = indicatorFixture(); t.after(() => { f.loader()?.stop(); f.indicator.dispose(); });
	f.indicator.bind(f.ctx); f.indicator.working("Cooking…", ["✻", "✽"]);
	const editor = new CustomEditor(f.tui as never, { borderColor: (text: string) => text } as never, { matches: () => false } as never, { embedWorkingStatus: true });
	const sibling = new CustomEditor({ ...f.tui } as never, { borderColor: (text: string) => text } as never, { matches: () => false } as never, { embedWorkingStatus: true });
	f.indicator.completion("✻ Turn took 2s"); f.loader().stop(); editor.setWorkingStatusIndicator(undefined);
	for (let width = 1; width <= 160; width++) {
		const line = editor.render(width)[0];
		assert.equal(visibleWidth(line), width, `completion width ${width}`);
		if (width >= 30) assert.match(line, /Turn took 2s/);
	}
	assert.doesNotMatch(sibling.render(80)[0], /Turn took/);
	editor.setWorkingStatusIndicator({ renderInBorder: () => "Retrying...", renderSpinnerInBorder: () => "R" } as never);
	assert.match(editor.render(80)[0], /Retrying/);
	assert.doesNotMatch(editor.render(80)[0], /Turn took/);
	editor.setWorkingStatusIndicator(undefined); f.indicator.clear();
	assert.doesNotMatch(editor.render(80)[0], /Turn took/);
});

test("reload updates compat ownership instead of stacking and cleanup never overwrites a later wrapper", (t) => {
	const original = Loader.prototype.start;
	const first = indicatorFixture(); const second = indicatorFixture();
	t.after(() => { first.loader()?.stop(); second.loader()?.stop(); first.indicator.dispose(); second.indicator.dispose(); Loader.prototype.start = original; });
	first.indicator.bind(first.ctx); first.indicator.working("First…", ["✻", "✽"]);
	second.indicator.bind(second.ctx); second.indicator.working("Second…", ["✻", "✽"]);
	assert.equal(first.detached(), 1);
	assert.equal(first.clock.tasks.size, 0);
	assert.equal(second.clock.tasks.size, 1);
	first.indicator.dispose();
	assert.equal(second.clock.tasks.size, 1, "retiring owner must not stop the replacement");
	const installed = Loader.prototype.start;
	const later = function (this: Loader) { installed.call(this); };
	Loader.prototype.start = later;
	second.loader().stop(); second.indicator.dispose();
	assert.equal(Loader.prototype.start, later, "do not remove a later extension's layer");
});


test("completion border composes with context-meter in either installation order at widths 1–160", (t) => {
	const meterSuffix = " 296k (59%) ──";
	for (const activityFirst of [false, true]) {
		const base = function (_this: unknown, width: number): string { return "─".repeat(width); };
		const proto: Record<string, unknown> = { renderTopBorder(width: number) { return base(this, width); } };
		const installMeter = () => {
			const previous = proto.renderTopBorder as (width: number, hidden: number) => string;
			proto.renderTopBorder = function (width: number, hidden: number) {
				const line = previous.call(this, width, hidden);
				if (width < 26 || hidden > 0) return line;
				const prefixWidth = width - visibleWidth(meterSuffix);
				const prefix = truncateToWidth(line, prefixWidth, "…");
				return prefix + "─".repeat(prefixWidth - visibleWidth(prefix)) + meterSuffix;
			};
		};
		const f = indicatorFixture();
		const indicator = createActivityIndicator({ scheduler: f.clock.scheduler, editorPrototypes: [proto] });
		t.after(() => { f.loader()?.stop(); indicator.dispose(); });
		if (!activityFirst) installMeter();
		indicator.bind(f.ctx); indicator.working("Cooking…", ["✻", "✽"]);
		if (activityFirst) installMeter();
		indicator.completion("✻ Turn took 2s"); f.loader().stop();
		const editor = Object.assign(Object.create(proto) as { renderTopBorder(width: number, hidden: number): string }, { tui: f.tui, borderColor: (text: string) => text });
		for (let width = 1; width <= 160; width++) {
			const line = editor.renderTopBorder(width, 0);
			assert.equal(visibleWidth(line), width, `completion/meter width ${width}, activityFirst=${activityFirst}`);
			if (width >= 26) assert.match(line, /296k \(59%\) ──$/);
			if (width >= 40) assert.match(line, /Turn took/);
		}
		assert.doesNotMatch(editor.renderTopBorder(80, 3), /Turn took|296k/);
		indicator.dispose();
	}
});

test("custom editor completion uses one disposable working-row fallback, never a second input/footer", (t) => {
	const messages: Array<string[] | undefined> = [];
	const ui = { setWorkingMessage() {}, setWorkingIndicator() {}, setWidget(_key: string, content: string[] | undefined) { messages.push(content); } };
	const indicator = createActivityIndicator({ loaderPrototype: {}, editorPrototypes: [] }); t.after(() => indicator.dispose());
	indicator.bind({ hasUI: true, mode: "tui", ui });
	indicator.completion("✻ Turn took 2s");
	assert.deepEqual(messages.at(-1), ["✻ Turn took 2s"]);
	indicator.clear();
	assert.equal(messages.at(-1), undefined);
	indicator.completion("✻ Turn took 3s"); indicator.dispose();
	assert.equal(messages.at(-1), undefined);
});

test("a failing UI call stops cleanup retries against the stale context", () => {
	let calls = 0;
	let detached = 0;
	const indicator = createActivityIndicator({ loaderPrototype: {}, editorPrototypes: [], onDetached: () => detached++ });
	const ctx = { hasUI: true, mode: "tui", ui: { setWorkingMessage() { calls++; throw new Error("stale"); }, setWorkingIndicator() {} } };
	indicator.bind(ctx);
	assert.equal(indicator.working("Cooking…", ["✻"]), false);
	assert.equal(calls, 1, "do not repeat the failed UI call during detach");
	assert.equal(detached, 1);
	indicator.dispose();
});


test("child creation while a root owns Loader compatibility delegates to the original Loader behavior", async (t) => {
	const f = indicatorFixture(); t.after(() => { f.loader()?.stop(); f.indicator.dispose(); });
	f.indicator.bind(f.ctx); f.indicator.working("Root…", ["✻", "✽"]);
	await runInChildSessionContext(async () => {
		const child = new Loader(f.tui as never, (value) => value, (value) => `child(${value})`, `${DEFAULT_VERB_COLOR}Child…\x1b[0m`, { frames: ["✻", "✽"] });
		try { assert.match(child.render(80).join("\n"), /child\(/); assert.equal(f.clock.tasks.size, 1); }
		finally { child.stop(); }
	});
	assert.equal(f.clock.tasks.size, 1, "child stop must not stop the root loader");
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


test("default-indicator restoration during dispose cannot restart an unowned host animation", (t) => {
	const intervals = new Map<object, () => void>();
	const setInterval = globalThis.setInterval; const clearInterval = globalThis.clearInterval;
	globalThis.setInterval = ((callback: () => void) => { const timer = {}; intervals.set(timer, callback); return timer; }) as unknown as typeof globalThis.setInterval;
	globalThis.clearInterval = ((timer: object) => { intervals.delete(timer); }) as unknown as typeof globalThis.clearInterval;
	t.after(() => { globalThis.setInterval = setInterval; globalThis.clearInterval = clearInterval; });
	const clock = fakeClock(); const tui = { requestRender() {}, terminal: { rows: 24 } };
	let loader: Loader | undefined;
	const ui = { setWorkingMessage(message?: string) { loader?.setMessage(message ?? "Working..."); }, setWorkingIndicator(options?: { frames?: string[]; intervalMs?: number }) {
		if (loader) loader.setIndicator(options); else loader = new Loader(tui as never, (value) => value, (value) => value, "Working...", options);
	} };
	const indicator = createActivityIndicator({ scheduler: clock.scheduler }); t.after(() => { loader?.stop(); indicator.dispose(); });
	indicator.bind({ hasUI: true, mode: "tui", ui }); indicator.working("Cooking…", ["✻", "✽"]);
	indicator.completion("✻ Turn took 2s");
	assert.equal(clock.tasks.size, 0); assert.equal(intervals.size, 0);
	indicator.dispose();
	assert.equal(clock.tasks.size, 0); assert.equal(intervals.size, 0, "default frame restore must be followed by host stop");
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


test("completion hidden frames still preserve raw ANSI without nesting the native message color", (t) => {
	const f = indicatorFixture(); t.after(() => { f.loader()?.stop(); f.indicator.dispose(); });
	f.indicator.bind(f.ctx); f.indicator.working(`${DEFAULT_VERB_COLOR}Cooking…\x1b[0m`, ["✻", "✽"]);
	f.indicator.completion("\x1b[90m✻ Turn took 2s\x1b[0m");
	const lines = f.loader().render(80).join("\n");
	assert.match(lines, /Turn took 2s/); assert.doesNotMatch(lines, /dim\(/);
	assert.equal((lines.match(/✻/g) ?? []).length, 1, "one static completion glyph, no animation prefix");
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
