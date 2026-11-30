/** SP-03: standalone colors/configuration and cell-safe composition with the existing HUD. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { describeToolActivity, DEFAULT_STATUS_COLOR, DEFAULT_VERB_COLOR, formatActivityMessage, layoutActivityBorder, resolveActivityPalette } from "../../src/activity/presentation.ts";
import { createSpinnerSettingsLoader, SPINNER_SETTINGS_REVISION_KEY, type SpinnerSettings } from "../../src/activity/settings.ts";
import { createActivityState, reduceActivityState } from "../../src/activity/state.ts";
import { getSpinnerFrames, pickSpinnerVerb } from "../../src/activity/verbs.ts";
import { registerContextMeter } from "../../src/hud/context-meter.ts";
import { installFakeTimers } from "../support/fake-timers.mts";

const settings: SpinnerSettings = { adaptive: true, verbColor: "borderAccent", statusColor: "muted", terminalTheme: true };
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, "");

test("adaptive colors follow mutations of the same theme object and honor custom/fallback keys", () => {
	let accent = "\x1b[31m";
	const theme = { getFgAnsi(key: string) { if (key === "borderAccent" || key === "accent") return accent; if (key === "muted") return "\x1b[90m"; throw new Error("unknown key"); } };
	assert.equal(resolveActivityPalette(settings, theme).verb, "\x1b[31m");
	accent = "\x1b[32m";
	assert.equal(resolveActivityPalette(settings, theme).verb, "\x1b[32m");
	assert.equal(resolveActivityPalette({ ...settings, verbColor: "invalid", statusColor: "invalid" }, theme).verb, accent);
	assert.equal(resolveActivityPalette({ ...settings, verbColor: "invalid", statusColor: "invalid" }, theme).status, "\x1b[90m");
	assert.deepEqual(resolveActivityPalette({ ...settings, adaptive: false }, theme), { verb: DEFAULT_VERB_COLOR, status: DEFAULT_STATUS_COLOR, glyph: accent });
	assert.equal(resolveActivityPalette({ ...settings, terminalTheme: false }, theme).verb, accent, "terminalTheme does not disable adaptive colors or change Pi's theme");
	assert.equal(resolveActivityPalette(settings).verb, DEFAULT_VERB_COLOR);
});

test("spinner keeps the upstream either-layer adaptive veto and user-priority color keys", () => {
	const files = new Map<string, string>();
	let clock = 0;
	let reads = 0;
	const cwd = join(tmpdir(), "spinner-project");
	const agentDir = join(tmpdir(), "spinner-agent");
	const project = join(cwd, ".pi", "settings.json");
	const user = join(agentDir, "settings.json");
	files.set(project, JSON.stringify({ themeAdaptive: false, spinnerVerbColor: "warning", spinnerStatusColor: "error", terminalTheme: false }));
	files.set(user, JSON.stringify({ themeAdaptive: true, spinnerVerbColor: "success", spinnerStatusColor: "dim", terminalTheme: true }));
	const loader = createSpinnerSettingsLoader({ now: () => clock, getAgentDirectory: () => agentDir, readFile(path) { reads++; return files.get(path) ?? "{}"; } });
	assert.deepEqual(loader.read(cwd), { adaptive: false, verbColor: "success", statusColor: "dim", terminalTheme: true });
	files.set(project, "{}"); files.set(user, JSON.stringify({ themeAdaptive: false }));
	clock = 999;
	assert.equal(loader.read(cwd).verbColor, "success");
	assert.equal(reads, 2, "a one-second TTL avoids file I/O on every frame");
	clock = 1_000;
	assert.deepEqual(loader.read(cwd), { ...settings, adaptive: false });
	assert.equal(reads, 4);
	files.set(user, "{}");
	const previous = Reflect.get(globalThis, SPINNER_SETTINGS_REVISION_KEY);
	try {
		Reflect.set(globalThis, SPINNER_SETTINGS_REVISION_KEY, (typeof previous === "number" ? previous : 0) + 1);
		assert.equal(loader.read(cwd).adaptive, true, "cross-extension revision bypasses TTL immediately");
	} finally { if (previous === undefined) Reflect.deleteProperty(globalThis, SPINNER_SETTINGS_REVISION_KEY); else Reflect.set(globalThis, SPINNER_SETTINGS_REVISION_KEY, previous); }
	files.set(user, "{broken"); files.set(project, JSON.stringify({ spinnerVerbColor: "warning" }));
	loader.invalidate();
	assert.equal(loader.read(cwd).verbColor, "warning");
});

test("real settings loader uses getAgentDir and project cwd changes invalidate the cache", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "activity-settings-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; rmSync(directory, { recursive: true, force: true }); });
	const agentDir = join(directory, "agent");
	const cwd = join(directory, "project");
	mkdirSync(agentDir); mkdirSync(join(cwd, ".pi"), { recursive: true });
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ spinnerStatusColor: "warning" }));
	writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({ themeAdaptive: false }));
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const loader = createSpinnerSettingsLoader();
	assert.equal(loader.read(cwd).adaptive, false);
	assert.equal(loader.read(cwd).statusColor, "warning");
	assert.equal(loader.read(join(directory, "other-project")).adaptive, true);
});

test("activity describes the latest parallel tool and formats thinking/tokens/request elapsed time", () => {
	let state = reduceActivityState(createActivityState(), { type: "turn-start", now: 0, turnId: 0, verb: "Cooking" });
	state = reduceActivityState(state, { type: "message-update", now: 0, messageId: "m", event: { type: "thinking_start", contentIndex: 0 } });
	state = reduceActivityState(state, { type: "message-update", now: 1, messageId: "m", event: { type: "thinking_delta", contentIndex: 0, delta: "x".repeat(4_000) } });
	state = reduceActivityState(state, { type: "tick", now: 2_000, elapsedMs: 2_000 });
	const palette = resolveActivityPalette({ ...settings, adaptive: false });
	assert.match(plain(formatActivityMessage(state, { now: 2_000, palette, effort: "high" })!), /^Cooking… \(thinking with high effort · ↓ 1,000 tokens · 2s\)$/);
	state = reduceActivityState(state, { type: "tool-start", now: 2_001, toolCallId: "a", name: "read", args: { path: "C:\\项目\\数据.ts" } });
	state = reduceActivityState(state, { type: "tool-start", now: 2_002, toolCallId: "b", name: "bash", args: { command: "npm test" } });
	assert.match(plain(formatActivityMessage(state, { now: 3_000, palette })!), /^Running npm test \(\+1 more\)…/);
	state = reduceActivityState(state, { type: "tool-end", now: 3_001, toolCallId: "b" });
	assert.match(plain(formatActivityMessage(state, { now: 3_001, palette })!), /^Reading 数据.ts…/);
	assert.equal(describeToolActivity("mcp__database__queryTable", {}), "Running Query Table");
	const command = describeToolActivity("bash", { command: `echo ${"中文".repeat(80)}\nsecret` });
	assert.ok(visibleWidth(command) <= 58);
	assert.doesNotMatch(command, /…|secret/);
	assert.equal(describeToolActivity("Agent", { description: "Checking auth" }), "Waiting for agent: Checking auth");
});

test("pure border places status left and a preserved meter right at widths 1–160, including CJK", () => {
	const left = `${DEFAULT_VERB_COLOR}读取 ${"很长的中文路径/".repeat(40)}…\x1b[0m`;
	const meter = "\x1b[31m296k (59%)\x1b[0m";
	for (let width = 1; width <= 160; width++) {
		const line = layoutActivityBorder(left, meter, width);
		assert.equal(visibleWidth(line), width, `CJK border width ${width}`);
		if (width >= 26) { assert.match(plain(line), / 296k \(59%\) ──$/); assert.ok(plain(line).indexOf("读取") < plain(line).indexOf("296k")); }
	}
	assert.equal(layoutActivityBorder(left, meter, 0), "");
	assert.equal(layoutActivityBorder("", "", 1), "─");
});

test("real CustomEditor and context-meter preserve a long colored activity label at widths 1–160", (t) => {
	const timers = installFakeTimers();
	const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
	const theme = { style: (text: string) => text, fg: (_key: string, text: string) => text };
	const tui = { requestRender() {}, terminal: { rows: 24 } };
	const editor = new CustomEditor(tui as never, { borderColor: (text: string) => text } as never, { matches: () => false } as never, { embedWorkingStatus: true });
	const message = `${DEFAULT_VERB_COLOR}Reading ${"中文路径/".repeat(60)}…\x1b[0m`;
	editor.setWorkingStatusIndicator({ renderInBorder: (width: number) => truncateToWidth(`✻ ${message}`, width, ""), renderSpinnerInBorder: () => "✻" } as never);
	const ctx = { hasUI: true, mode: "tui", ui: { theme, notify() {} }, getContextUsage: () => ({ tokens: 296340, contextWindow: 500000, percent: 59.268 }) };
	t.after(() => { handlers.get("session_shutdown")?.({}, ctx); timers.restore(); });
	registerContextMeter({ on(name: string, handler: (event: unknown, ctx: unknown) => void) { handlers.set(name, handler); }, appendEntry() {} } as never);
	handlers.get("session_start")!({}, ctx);
	for (let width = 1; width <= 160; width++) {
		const line = editor.render(width)[0];
		assert.equal(visibleWidth(line), width, `real composed border width ${width}`);
		if (width >= 26) assert.match(plain(line), /296k \(59%\) ──$/);
		if (width >= 40) assert.match(plain(line), /Reading/);
	}

});

test("frame data retains upstream platform differences and verb selection is deterministic", () => {
	assert.deepEqual(getSpinnerFrames("darwin", undefined).slice(0, 6), ["·", "✢", "✳", "✶", "✻", "✽"]);
	assert.equal(getSpinnerFrames("win32", undefined)[2], "*");
	assert.equal(getSpinnerFrames("win32", "xterm-ghostty")[2], "✳");
	assert.equal(getSpinnerFrames("linux", undefined).length, 12);
	assert.equal(pickSpinnerVerb(() => 0), "Accomplishing");
	assert.equal(pickSpinnerVerb(() => 1), "Zooming");
});
