/** Settings-path and effective-default cases ported from pi-claude-code-ui; cache/writeback coverage added. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import {
	createPreferences, getExpandedPreviewLimit, getUserSettingsPath, invalidateSettingsRevision,
	resolvePreferences, resolveSpinnerPreferences, settingsRevision, SETTINGS_CACHE_TTL_MS, SETTINGS_REVISION_SYMBOL,
	type SettingsFile, type SettingsRevisionHost,
} from "../../src/transcript/preferences.ts";

function settingsFixture(t: TestContext) {
	const directory = mkdtempSync(join(tmpdir(), "tachikoma-preferences-"));
	const cwd = join(directory, "project");
	const project = join(cwd, ".pi", "settings.json");
	const user = join(directory, "agent", "settings.json");
	mkdirSync(join(cwd, ".pi"), { recursive: true });
	mkdirSync(join(directory, "agent"), { recursive: true });
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const write = (path: string, value: unknown): void => writeFileSync(path, JSON.stringify(value));
	const host: SettingsRevisionHost = {};
	let clock = 10_000;
	const options = { cwd, userSettingsPath: user, now: () => clock, revisionHost: host };
	return { cwd, project, user, write, host, options, advance: (ms: number) => { clock += ms; } };
}

function withAgentDirectory(value: string | undefined, callback: () => void): void {
	const previous = process.env.PI_CODING_AGENT_DIR;
	if (value === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = value;
	try { callback(); }
	finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
}

test("uses Pi's configured agent directory, including tilde expansion", () => {
	withAgentDirectory(join(tmpdir(), "pi-config"), () => assert.equal(getUserSettingsPath(), join(tmpdir(), "pi-config", "settings.json")));
	withAgentDirectory("~/pi-config", () => assert.equal(getUserSettingsPath(), join(homedir(), "pi-config", "settings.json")));
});

test("defaults to ~/.pi/agent/settings.json, not ~/.pi/settings.json", () => {
	withAgentDirectory(undefined, () => assert.equal(getUserSettingsPath(), join(homedir(), ".pi", "agent", "settings.json")));
});

test("all 26 top-level settings retain their exact effective defaults", () => {
	assert.deepEqual(resolvePreferences({}), {
		toolBackground: "transparent", readOutputMode: "preview", searchOutputMode: "preview", mcpOutputMode: "preview",
		previewLines: 8, expandedPreviewMaxLines: 4_000, extraExpandedPreviewMaxLines: 12_000, extraToolOutputExpanded: false,
		groupToolCalls: true, bashOutputMode: "opencode", bashIntent: "model", bashCollapsedLines: 10, bashCommandPreviewLines: 0,
		liveToolPreview: false, liveToolPreviewLines: 5, showTruncationHints: false, diffCollapsedLines: 24, diffLayout: "auto",
		diffTheme: undefined, diffColors: {}, themeAdaptive: true, terminalTheme: true, terminalThemePrevious: undefined,
		spinnerVerbColor: "borderAccent", spinnerStatusColor: "muted", thinkingMode: "live",
	});
	assert.equal(Object.keys(resolvePreferences({})).length, 26);
});

test("every setting accepts its upstream value and aliases are normalized", () => {
	const settings = {
		toolBackground: "border", readOutputMode: "summary", searchOutputMode: "count", mcpOutputMode: "hidden",
		previewLines: 3, expandedPreviewMaxLines: 10, extraExpandedPreviewMaxLines: 20, extraToolOutputExpanded: true,
		groupToolCalls: false, bashOutputMode: "preview", bashIntent: "local", bashCollapsedLines: 0, bashCommandPreviewLines: 2,
		liveToolPreview: true, liveToolPreviewLines: 0, showTruncationHints: true, diffCollapsedLines: 7, diffLayout: "split",
		diffTheme: "github-light", diffColors: { bgAdd: "#ffffff", shikiTheme: "github-light" }, themeAdaptive: false,
		terminalTheme: false, terminalThemePrevious: "light/dark", spinnerVerbColor: "success", spinnerStatusColor: "warning",
		thinkingMode: "latest",
	} satisfies SettingsFile;
	assert.deepEqual(resolvePreferences(settings), { ...settings, toolBackground: "outlines" });
	assert.equal(getExpandedPreviewLimit(settings), 20);
	assert.equal(getExpandedPreviewLimit(settings, false), 10);
	assert.equal(resolvePreferences({ bashIntent: true }).bashIntent, "model");
	assert.equal(resolvePreferences({ bashIntent: false }).bashIntent, "off");
});

test("invalid numeric/mode values fall back, positive fractional limits floor, and permitted zero survives", () => {
	const invalid = JSON.parse(JSON.stringify({ toolBackground: "unknown", readOutputMode: "bad", searchOutputMode: 42,
		mcpOutputMode: "bad", bashOutputMode: "bad", bashIntent: "apple", thinkingMode: "bad", diffLayout: "bad",
		previewLines: -1, expandedPreviewMaxLines: "5", extraExpandedPreviewMaxLines: 0, bashCollapsedLines: -1,
		bashCommandPreviewLines: "8", liveToolPreviewLines: -2, diffCollapsedLines: 0, diffColors: ["bad"],
		spinnerVerbColor: "", spinnerStatusColor: "", liveToolPreview: "true", extraToolOutputExpanded: "true" })) as SettingsFile;
	assert.deepEqual(resolvePreferences(invalid), resolvePreferences({}));
	const values = resolvePreferences({ previewLines: 2.9, expandedPreviewMaxLines: Infinity, extraExpandedPreviewMaxLines: NaN,
		bashCollapsedLines: 0, bashCommandPreviewLines: 0, liveToolPreviewLines: 0, diffCollapsedLines: 1.9 });
	assert.equal(values.previewLines, 2);
	assert.equal(values.expandedPreviewMaxLines, 4_000);
	assert.equal(values.extraExpandedPreviewMaxLines, 12_000);
	assert.equal(values.bashCollapsedLines, 0);
	assert.equal(values.bashCommandPreviewLines, 0);
	assert.equal(values.liveToolPreviewLines, 0);
	assert.equal(values.diffCollapsedLines, 1);
});

test("project → user merge gives user precedence, preserves unknown keys, and does not deep merge overrides", (t) => {
	const fixture = settingsFixture(t);
	fixture.write(fixture.project, { previewLines: 2, bashIntent: "off", themeAdaptive: false, diffColors: { bgAdd: "#112233" }, projectOnly: true });
	fixture.write(fixture.user, { previewLines: 7, themeAdaptive: true, diffColors: { fgAdd: "#445566" }, custom: { enabled: true } });
	const preferences = createPreferences(fixture.options);
	assert.equal(preferences.snapshot().previewLines, 7);
	assert.equal(preferences.snapshot().bashIntent, "off");
	assert.equal(preferences.snapshot().themeAdaptive, true, "tools use ordinary user-wins merging");
	assert.deepEqual(preferences.snapshot().diffColors, { fgAdd: "#445566" });
	assert.deepEqual(preferences.readSettings(), { previewLines: 7, bashIntent: "off", themeAdaptive: true,
		diffColors: { fgAdd: "#445566" }, projectOnly: true, custom: { enabled: true } });
});

test("spinner adaptation is off if either layer says false; valid user color keys win", (t) => {
	const fixture = settingsFixture(t);
	fixture.write(fixture.project, { themeAdaptive: false, spinnerVerbColor: "success", spinnerStatusColor: "warning" });
	fixture.write(fixture.user, { themeAdaptive: true, spinnerVerbColor: "accent", spinnerStatusColor: "" });
	assert.deepEqual(createPreferences(fixture.options).spinnerSnapshot(), { themeAdaptive: false, spinnerVerbColor: "accent", spinnerStatusColor: "warning" });
	assert.deepEqual(resolveSpinnerPreferences({}, {}), { themeAdaptive: true, spinnerVerbColor: "borderAccent", spinnerStatusColor: "muted" });
});

test("5-second TTL keeps one snapshot, refreshes at the boundary, and tolerates a clock moving backwards", (t) => {
	const fixture = settingsFixture(t);
	fixture.write(fixture.user, { previewLines: 2 });
	const preferences = createPreferences(fixture.options);
	const first = preferences.snapshot();
	fixture.write(fixture.user, { previewLines: 9 });
	fixture.advance(SETTINGS_CACHE_TTL_MS - 1);
	assert.equal(preferences.snapshot(), first);
	fixture.advance(1);
	assert.equal(preferences.snapshot().previewLines, 9);
	fixture.write(fixture.user, { previewLines: 4 });
	fixture.advance(-1);
	assert.equal(preferences.snapshot().previewLines, 4);
});

test("reload/revision invalidation refreshes independent entry caches without waiting for TTL", (t) => {
	const fixture = settingsFixture(t);
	const first = createPreferences(fixture.options);
	const second = createPreferences(fixture.options);
	fixture.write(fixture.user, { previewLines: 2 });
	assert.equal(first.snapshot().previewLines, 2);
	assert.equal(second.snapshot().previewLines, 2);
	fixture.write(fixture.user, { previewLines: 7 });
	assert.equal(first.reload().previewLines, 7);
	assert.equal(second.snapshot().previewLines, 7);
	fixture.write(fixture.user, { previewLines: 3 });
	second.invalidate();
	assert.equal(first.snapshot().previewLines, 3);
	fixture.write(fixture.user, { previewLines: 5 });
	invalidateSettingsRevision(fixture.host);
	assert.equal(first.snapshot().previewLines, 5);
	assert.equal(second.snapshot().previewLines, 5);
	assert.equal(SETTINGS_REVISION_SYMBOL, Symbol.for("pi.tachikoma.settingsRevision"));
});

test("source changes discovered by one expired cache invalidate a different entry's still-hot cache", (t) => {
	const fixture = settingsFixture(t);
	fixture.write(fixture.user, { previewLines: 2 });
	const older = createPreferences(fixture.options);
	older.snapshot();
	fixture.advance(2_000);
	const younger = createPreferences(fixture.options);
	younger.snapshot();
	fixture.write(fixture.user, { previewLines: 8 });
	fixture.advance(3_000);
	assert.equal(older.snapshot().previewLines, 8);
	assert.equal(younger.snapshot().previewLines, 8);
});

test("settings sources follow cwd/path identity changes even within a hot cache", (t) => {
	const fixture = settingsFixture(t);
	let currentCwd = fixture.cwd;
	const preferences = createPreferences({ ...fixture.options, cwd: () => currentCwd });
	fixture.write(fixture.project, { previewLines: 2 });
	assert.equal(preferences.snapshot().previewLines, 2);
	currentCwd = join(fixture.cwd, "other");
	mkdirSync(join(currentCwd, ".pi"), { recursive: true });
	fixture.write(join(currentCwd, ".pi", "settings.json"), { previewLines: 9 });
	assert.equal(preferences.snapshot().previewLines, 9);
});

test("missing, invalid JSON, arrays, and scalar files are ignored for reads", (t) => {
	const fixture = settingsFixture(t);
	const preferences = createPreferences(fixture.options);
	assert.deepEqual(preferences.snapshot(), resolvePreferences({}));
	fixture.write(fixture.project, { previewLines: 2 });
	for (const value of ["{broken", "null", "[]", "42", '"text"']) {
		writeFileSync(fixture.user, value);
		assert.equal(preferences.reload().previewLines, 2);
	}
});

test("necessary writes read fresh user settings, atomically retain other keys, and broadcast invalidation", (t) => {
	const fixture = settingsFixture(t);
	fixture.write(fixture.project, { previewLines: 2 });
	fixture.write(fixture.user, { previewLines: 3, custom: { token: "retained" } });
	const first = createPreferences(fixture.options);
	const second = createPreferences(fixture.options);
	first.snapshot();
	second.snapshot();
	fixture.write(fixture.user, { previewLines: 9, custom: { token: "newer" }, theme: "light/dark" });
	assert.equal(first.writeSettingsKey("extraToolOutputExpanded", true), true);
	assert.equal(second.snapshot().previewLines, 9);
	assert.equal(second.snapshot().extraToolOutputExpanded, true);
	assert.equal(first.writeSettingsKey("terminalThemePrevious", "light/dark"), true);
	assert.equal(first.writeSettingsKey("extraToolOutputExpanded", undefined), true);
	assert.deepEqual(JSON.parse(readFileSync(fixture.user, "utf8")), { previewLines: 9, custom: { token: "newer" }, theme: "light/dark", terminalThemePrevious: "light/dark" });
	assert.equal(first.writeSettingsKey("terminalThemePrevious", undefined), true);
	assert.equal(second.snapshot().terminalThemePrevious, undefined);
	assert.deepEqual(readdirSync(dirname(fixture.user)).filter((name) => name.endsWith(".tmp")), []);
	assert.deepEqual(JSON.parse(readFileSync(fixture.project, "utf8")), { previewLines: 2 });
});

test("writes create a missing user directory but never destroy corrupt or non-object settings", (t) => {
	const fixture = settingsFixture(t);
	rmSync(dirname(fixture.user), { recursive: true });
	const preferences = createPreferences(fixture.options);
	assert.equal(existsSync(fixture.user), false);
	assert.equal(preferences.writeSettingsKey("extraToolOutputExpanded", true), true);
	assert.equal(existsSync(fixture.user), true);
	for (const source of ["{broken", "[]", "null"]) {
		writeFileSync(fixture.user, source);
		const revision = settingsRevision(fixture.host);
		assert.equal(preferences.writeSettingsKey("terminalThemePrevious", "dark"), false);
		assert.equal(readFileSync(fixture.user, "utf8"), source);
		assert.equal(settingsRevision(fixture.host), revision);
	}
});

test("snapshots and diff overrides are immutable copies, not exposed source state", () => {
	const colors = { fgAdd: "#abcdef" };
	const snapshot = resolvePreferences({ diffColors: colors });
	assert.ok(Object.isFrozen(snapshot));
	assert.ok(Object.isFrozen(snapshot.diffColors));
	colors.fgAdd = "#112233";
	assert.equal(snapshot.diffColors.fgAdd, "#abcdef");
});

test("all M1 leaf modules import cold without timers, input/exit hooks, or revision writes", () => {
	const root = new URL("../../src/transcript/", import.meta.url).href;
	const output = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
const before = { input: process.stdin.listenerCount("data"), exit: process.listenerCount("exit") };
const revisionKey = Symbol.for("pi.tachikoma.settingsRevision");
const revision = globalThis[revisionKey];
let timers = 0;
const timeout = globalThis.setTimeout;
const interval = globalThis.setInterval;
globalThis.setTimeout = (...args) => { timers++; return timeout(...args); };
globalThis.setInterval = (...args) => { timers++; return interval(...args); };
for (const path of ["preferences.ts", "bash/command.ts", "bash/file-edit.ts", "bash/intent.ts", "theme/colors.ts", "theme/terminal-theme.ts", "messages/math.ts", "render/text.ts"]) {
 await import(new URL(path, ${JSON.stringify(root)}).href);
}
console.log(JSON.stringify({ timers, inputListeners: process.stdin.listenerCount("data") - before.input,
 exitListeners: process.listenerCount("exit") - before.exit, revisionUnchanged: globalThis[revisionKey] === revision }));
`], { encoding: "utf8" });
	assert.deepEqual(JSON.parse(output.trim()), { timers: 0, inputListeners: 0, exitListeners: 0, revisionUnchanged: true });
});
