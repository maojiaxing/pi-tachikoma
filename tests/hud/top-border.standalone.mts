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
	console.log("PASS: plain/busy/idle borders, real render, widths 1–160, scrolling, unknown/zero usage, stale context, reload and shutdown");
} finally {
	try { handlers.get("session_shutdown")?.({}, undefined); }
	finally { timers.restore(); harness.dispose(); }
}
