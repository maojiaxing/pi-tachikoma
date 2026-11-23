/** Regression: stale contexts stop safely and a fresh session resumes exactly one timer. */
import assert from "node:assert/strict";
import { installFakeTimers } from "../support/fake-timers.mts";
import { createTestHarness } from "../support/harness.mts";

const harness = createTestHarness();
const timers = installFakeTimers();
const handlers = new Map<string, Function>();
const STALE_MESSAGE = "This extension ctx is stale after session replacement or reload.";

function makeContext(tokens: number) {
	let active = true;
	let calls = 0;
	return {
		deactivate() { active = false; },
		callCount: () => calls,
		hasUI: true,
		mode: "tui",
		ui: { theme: { style: (text: string) => text }, notify() {} },
		getContextUsage() {
			calls++;
			if (!active) throw new Error(STALE_MESSAGE);
			return { tokens, contextWindow: 500000, percent: tokens / 5000 };
		},
	};
}

try {
	const { default: extension } = await import(harness.extensionUrl);
	extension({
		on(event: string, callback: Function) { handlers.set(event, callback); },
		appendEntry() {},
	});
	const first = makeContext(100);
	handlers.get("session_start")!({}, first);
	assert.doesNotThrow(() => timers.tick());
	assert.ok(first.callCount() >= 2, "the live context must be polled");

	const callsBeforeStale = first.callCount();
	first.deactivate();
	assert.doesNotThrow(() => timers.tick());
	assert.equal(timers.active.size, 0, "confirmed stale polling must stop");
	assert.doesNotThrow(() => timers.tick());
	assert.equal(first.callCount() - callsBeforeStale, 1, "probe the stale context at most once");

	const second = makeContext(200);
	handlers.get("session_start")!({}, second);
	assert.equal(timers.active.size, 1, "a fresh session must restart one timer");
	assert.doesNotThrow(() => timers.tick());
	assert.ok(second.callCount() >= 2);
	handlers.get("session_shutdown")!({}, second);
	assert.equal(timers.active.size, 0, "shutdown must clear polling");
	console.log("PASS: live polling, one stale probe, safe stop, fresh-session recovery and shutdown");
} finally {
	try { handlers.get("session_shutdown")?.({}, undefined); }
	finally { timers.restore(); harness.dispose(); }
}
