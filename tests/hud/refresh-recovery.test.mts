/** Regression: refresh failures, lifecycle changes and long labels must not lose the meter. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { installFakeTimers } from "../support/fake-timers.mts";
import { createTestHarness } from "../support/harness.mts";

const STALE_MESSAGE = "This extension ctx is stale after session replacement or reload.";
const initialUsage = { tokens: 12345, contextWindow: 100000, percent: 12.345 };

/** Load the real extension and render through the installed CustomEditor. */
async function fixture(t: TestContext, mode = "tui", initialRead: () => any = () => initialUsage) {
	const harness = createTestHarness();
	const timers = installFakeTimers();
	const handlers = new Map<string, Function>();
	const entries: { type: string; data: any }[] = [];
	const notifications: string[] = [];
	let read = initialRead;
	let failNextPaint = false;
	let paints = 0;
	let status = "working...";
	const theme = { style: (text: string) => text, fg: (_color: string, text: string) => text };
	const makeContext = (reader: () => any, contextMode = mode) => {
		let active = true;
		return {
			hasUI: true,
			mode: contextMode,
			ui: { theme, notify: (message: string) => { notifications.push(message); } },
			getContextUsage() {
				if (!active) throw new Error(STALE_MESSAGE);
				return reader();
			},
			deactivate() { active = false; },
		};
	};
	const ctx = makeContext(() => read());
	t.after(() => {
		try { handlers.get("session_shutdown")?.({}, ctx); }
		finally { timers.restore(); harness.dispose(); }
	});
	const { CustomEditor } = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const { truncateToWidth, visibleWidth } = await import(harness.moduleUrl("@earendil-works/pi-tui"));
	const tui = {
		terminal: { rows: 24 },
		requestRender() {
			paints++;
			if (failNextPaint) {
				failNextPaint = false;
				throw new Error("temporary repaint failure");
			}
		},
	};
	const editor = new CustomEditor(tui, { borderColor: (text: string) => text }, { matches: () => false }, { embedWorkingStatus: true });
	editor.setWorkingStatusIndicator({ renderInBorder: (width: number) => truncateToWidth(status, width, ""), renderSpinnerInBorder: () => "*" });
	const { default: extension } = await import(harness.extensionUrl);
	extension({
		on(event: string, callback: Function) { handlers.set(event, callback); },
		appendEntry(type: string, data: any) { entries.push({ type, data }); },
	});
	handlers.get("session_start")!({}, ctx);
	return {
		ctx, timers, entries, notifications, makeContext, visibleWidth,
		border: (width = 80): string => editor.render(width)[0],
		setRead(reader: () => any) { read = reader; },
		setStatus(message: string) { status = message; },
		failPaint() { failNextPaint = true; },
		paintCount: () => paints,
		emit(event: string, context = ctx) {
			const handler = handlers.get(event);
			assert.ok(handler, `missing refresh handler: ${event}`);
			handler({}, context);
		},
	};
}

test("temporary usage failures keep the last reading and recover without reload", async (t) => {
	const f = await fixture(t);
	assert.match(f.border(), /12\.3k \(12%\)/);
	f.setRead(() => { throw new Error("temporary usage read failure"); });
	assert.doesNotThrow(() => f.timers.tick());
	assert.doesNotThrow(() => f.timers.tick());
	assert.equal(f.timers.active.size, 1, "transient failures must not stop polling");
	assert.match(f.border(), /12\.3k \(12%\)/, "keep the last known reading");
	assert.equal(f.entries.length, 1, "repeated identical failures must not flood logs");
	assert.equal(f.notifications.length, 1);
	f.setRead(() => ({ tokens: 23456, contextWindow: 100000, percent: 23.456 }));
	f.timers.tick();
	assert.match(f.border(), /23\.5k \(23%\)/);
});

test("a failed repaint preserves usage and retries even when usage is unchanged", async (t) => {
	const f = await fixture(t);
	f.border();
	f.failPaint();
	f.setRead(() => ({ tokens: 24680, contextWindow: 100000, percent: 24.68 }));
	assert.doesNotThrow(() => f.timers.tick());
	assert.equal(f.timers.active.size, 1);
	assert.match(f.border(), /24\.7k \(25%\)/);
	const before = f.paintCount();
	f.timers.tick();
	assert.ok(f.paintCount() > before, "retry the failed repaint, not only changed usage");
	assert.equal(f.entries.length, 1);
});

test("fresh turn contexts resume polling after a genuinely stale context", async (t) => {
	const f = await fixture(t);
	f.border();
	f.ctx.deactivate();
	assert.doesNotThrow(() => f.timers.tick());
	assert.equal(f.timers.active.size, 0);
	assert.doesNotMatch(f.border(), /%/);
	const fresh = f.makeContext(() => ({ tokens: 78901, contextWindow: 100000, percent: 78.901 }));
	f.emit("turn_end", fresh);
	assert.equal(f.timers.active.size, 1);
	assert.match(f.border(), /78\.9k \(79%\)/);
});

test("25 consecutive turns and settling use fresh contexts without duplicate timers", async (t) => {
	const f = await fixture(t);
	let previous = f.ctx;
	for (let turn = 1; turn <= 25; turn++) {
		const tokens = 20000 + turn * 1000;
		const current = f.makeContext(() => ({ tokens, contextWindow: 100000, percent: tokens / 1000 }));
		previous.deactivate();
		f.emit("turn_end", current);
		f.timers.tick();
		assert.equal(f.timers.active.size, 1);
		assert.match(f.border(), new RegExp(`\\(${tokens / 1000}%\\)`));
		previous = current;
	}
	f.emit("agent_settled", previous);
	assert.match(f.border(), /45\.0k \(45%\)/);
	assert.equal(f.entries.length, 0);
});

test("unknown post-compaction usage hides until a fresh response restores it", async (t) => {
	const f = await fixture(t);
	f.setRead(() => ({ tokens: null, contextWindow: 100000, percent: null }));
	f.emit("session_compact");
	assert.doesNotMatch(f.border(), /%/);
	assert.equal(f.timers.active.size, 1);
	const fresh = f.makeContext(() => ({ tokens: 5000, contextWindow: 100000, percent: 5 }));
	f.emit("turn_end", fresh);
	assert.match(f.border(), /5\.0k \(5\.0%\)/);
	assert.equal(f.entries.length, 0);
});

test("percentages above 100 remain accurate rather than being capped", async (t) => {
	const f = await fixture(t);
	for (const percent of [100, 110, 125, 250]) {
		f.setRead(() => ({ tokens: percent * 1000, contextWindow: 100000, percent }));
		f.timers.tick();
		assert.match(f.border(), new RegExp(`${percent}k \\(${percent}%\\)`));
	}
});

test("long English, Chinese and ANSI working labels leave room for the meter", async (t) => {
	const f = await fixture(t);
	for (const status of [
		"Reading regression-top-border.test.mts… (thought for 274s · ↓ 9.9k tokens · 7m 11s)",
		"读取真实会话并检查正在运行的插件与输入框边框兼容性…（思考274秒 · 输出9.9k tokens · 7分11秒）",
		"\u001b[33m🔎 Checking the active editor and a very long working status label… (thought for 274s · ↓ 9.9k tokens · 7m 11s)\u001b[0m",
	]) {
		f.setStatus(status);
		for (let width = 1; width <= 160; width++) {
			const border = f.border(width);
			assert.equal(f.visibleWidth(border), width, `visible border width ${width}`);
			if (width >= 40) assert.match(border, /12\.3k \(12%\)/, `meter at width ${width}`);
		}
	}
});

test("initial transient errors still start retry polling", async (t) => {
	const f = await fixture(t, "tui", () => { throw new Error("temporary startup failure"); });
	assert.equal(f.timers.active.size, 1);
	assert.doesNotMatch(f.border(), /%/);
	f.setRead(() => initialUsage);
	f.timers.tick();
	assert.match(f.border(), /12\.3k \(12%\)/);
});

test("diagnostics redact credentials and identical failures are recorded once", async (t) => {
	const f = await fixture(t);
	f.setRead(() => { throw new Error("Bearer secret-value api_key=secret-token password=secret-pass"); });
	f.timers.tick();
	f.timers.tick();
	assert.equal(f.entries.length, 1);
	assert.equal(f.entries[0].type, "pi-context-meter:refresh-error");
	assert.doesNotMatch(f.entries[0].data.message, /secret-value|secret-token|secret-pass/);
	assert.doesNotMatch(f.notifications.join(" "), /secret-value|secret-token|secret-pass/);
});

test("RPC sessions do not start terminal-only polling", async (t) => {
	const f = await fixture(t, "rpc");
	assert.equal(f.timers.active.size, 0);
});

test("top border appends model name and thinking level right of context usage and degrades gracefully on narrow widths", async (t) => {
	const harness = createTestHarness();
	const timers = installFakeTimers();
	const handlers = new Map<string, Function>();
	let model: { id: string; reasoning: boolean } | undefined = { id: "deepseek-v4-pro", reasoning: true };
	let thinkingLevel = "high";
	let usage: any = { tokens: 296340, contextWindow: 500000, percent: 59.268 };
	const theme = { style: (text: string) => text, fg: (_color: string, text: string) => text };
	const ctx = {
		hasUI: true,
		mode: "tui",
		get model() { return model; },
		ui: { theme, notify() {} },
		getContextUsage: () => usage,
	};
	t.after(() => {
		try { handlers.get("session_shutdown")?.({}, ctx); }
		finally { timers.restore(); harness.dispose(); }
	});
	const { Editor, visibleWidth } = await import(harness.moduleUrl("@earendil-works/pi-tui"));
	let paints = 0;
	const editor = new Editor({ terminal: { rows: 24 }, requestRender() { paints++; } }, { borderColor: (text: string) => text });
	const { default: extension } = await import(harness.extensionUrl);
	extension({
		on(event: string, callback: Function) { handlers.set(event, callback); },
		appendEntry() {},
		getThinkingLevel: () => thinkingLevel,
	});
	handlers.get("session_start")!({}, ctx);

	const full = editor.renderTopBorder(80, 0);
	assert.equal(visibleWidth(full), 80);
	assert.match(full, /^─+ deepseek-v4-pro \(high\) • 296k \(59%\) ──$/);

	// Narrow width falls back to usage-only instead of dropping the entire meter.
	const narrow = editor.renderTopBorder(30, 0);
	assert.equal(visibleWidth(narrow), 30);
	assert.match(narrow, /^─+ 296k \(59%\) ──$/);

	// Thinking-level change repaints via polling.
	const beforePaints = paints;
	thinkingLevel = "off";
	timers.tick();
	assert.ok(paints > beforePaints);
	assert.match(editor.renderTopBorder(80, 0), /^─+ deepseek-v4-pro \(thinking off\) • 296k \(59%\) ──$/);

	// Non-reasoning model omits thinking level.
	model = { id: "gpt-4o", reasoning: false };
	handlers.get("model_select")!({}, ctx);
	assert.match(editor.renderTopBorder(80, 0), /^─+ gpt-4o • 296k \(59%\) ──$/);

	// Unknown/zero usage still displays the active model cleanly without a trailing separator.
	usage = { tokens: 0, contextWindow: 500000, percent: 0 };
	model = { id: "deepseek-v4-pro", reasoning: true };
	thinkingLevel = "max";
	timers.tick();
	assert.match(editor.renderTopBorder(80, 0), /^─+ deepseek-v4-pro \(max\) ──$/);
});
