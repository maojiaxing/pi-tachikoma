/** CC-10: session-owned theme derivation, explicit overrides, and safe terminal-theme/background restoration. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createPreferences, resolvePreferences, type SettingsFile } from "../../src/transcript/preferences.ts";
import { TRANSPARENT_BG } from "../../src/transcript/render/text.ts";
import { contrastRatio, mixRgb, rgbBgAnsi, rgbFgAnsi, type Rgb } from "../../src/transcript/theme/colors.ts";
import {
	applyTerminalThemeForSession, applyToolBackgroundMode, createPaletteStore, DIFF_PRESETS, restorePreviousThemeIfManaged,
	type TerminalThemeContext, type TerminalThemeSessionState,
} from "../../src/transcript/theme/palette.ts";

function hex(value: string): Rgb { return { r: parseInt(value.slice(1, 3), 16), g: parseInt(value.slice(3, 5), 16), b: parseInt(value.slice(5, 7), 16) }; }
function ansiRgb(ansi: string): Rgb {
	const match = /\x1b\[38;2;(\d+);(\d+);(\d+)m/.exec(ansi);
	assert.ok(match, `expected truecolor: ${JSON.stringify(ansi)}`);
	return { r: +match[1], g: +match[2], b: +match[3] };
}

/** The host's blank-token constructor resolves live terminal defaults, independently of theme panel fills. */
function themeFixture(light = false) {
	const terminal = { background: hex(light ? "#f0f9f6" : "#161616"), foreground: hex(light ? "#2f4640" : "#d6d2cc") };
	class Theme {
		readonly fgAnsi = new Map<string, string>();
		readonly bgAnsi = new Map<string, string>();
		readonly values: Record<string, string> = {};
		name = "fixture";
		appearance: "light" | "dark";
		private readonly mode: "truecolor" | "256color";
		constructor(fg: Record<string, string>, bg: Record<string, string>, mode: "truecolor" | "256color", options: { appearance?: "light" | "dark" } = {}) {
			this.mode = mode;
			this.appearance = options.appearance ?? "dark";
			for (const [key, value] of Object.entries(fg)) { this.values[key] = value; this.fgAnsi.set(key, value ? rgbFgAnsi({}, hex(value)) : "\x1b[39m"); }
			for (const [key, value] of Object.entries(bg)) { this.values[key] = value; this.bgAnsi.set(key, value ? rgbBgAnsi({}, hex(value)) : TRANSPARENT_BG); }
		}
		get colors() {
			return Object.fromEntries(Object.entries(this.values).map(([key, value]) => [key, { kind: "rgb", ...(value ? hex(value) : this.bgAnsi.has(key) ? terminal.background : terminal.foreground) }]));
		}
		getFgAnsi(key: string) { const color = this.colors[key]; return color ? rgbFgAnsi(this, color) : ""; }
		getBgAnsi(key: string) { return this.bgAnsi.get(key) ?? ""; }
		getColorMode() { return this.mode; }
	}
	const theme = new Theme({
		text: "", muted: light ? "#596960" : "#969f9a", dim: light ? "#69796f" : "#86918a",
		success: "#49ab6d", error: "#c74662", toolDiffAdded: light ? "#26754a" : "#94a57e", toolDiffRemoved: light ? "#b53a5a" : "#de8168",
		syntaxKeyword: "#8ba1b5", syntaxString: "#94a57e", syntaxComment: "#a09d99",
	}, { userMessageBg: "#282e34", toolPendingBg: "#303030", toolSuccessBg: "#2a2f24", toolErrorBg: "#3c2424" }, "truecolor", { appearance: light ? "light" : "dark" });
	return { theme, terminal, Theme };
}

function settingsFixture(t: TestContext, settings: SettingsFile & { theme?: string } = {}) {
	const root = mkdtempSync(join(tmpdir(), "tachikoma-palette-"));
	const cwd = join(root, "project");
	const user = join(root, "agent", "settings.json");
	mkdirSync(join(cwd, ".pi"), { recursive: true }); mkdirSync(dirname(user), { recursive: true });
	writeFileSync(user, JSON.stringify(settings));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const preferences = createPreferences({ cwd, userSettingsPath: user, revisionHost: {} });
	return { preferences, user, write: (value: SettingsFile & { theme?: string }) => { writeFileSync(user, JSON.stringify(value)); preferences.reload(); } };
}

function uiFixture(options: { current?: string; available?: boolean; fail?: boolean } = {}) {
	let current = options.current ?? "dark";
	const calls: string[] = [];
	const notes: Array<{ message: string; type: string }> = [];
	const state: TerminalThemeSessionState = { managed: false };
	const ui = {
		get theme() { return { name: current, appearance: current === "light" ? "light" : "dark" }; },
		getAllThemes: () => [{ name: "dark" }, { name: "light" }, ...(options.available === false ? [] : [{ name: "system" }])],
		setTheme(name: string) { calls.push(name); if (options.fail) return { success: false, error: "fixture failure" }; current = name; return { success: true }; },
		notify(message: string, type: string) { notes.push({ message, type }); },
	};
	const ctx: TerminalThemeContext = { hasUI: true, mode: "tui", ui, argv: [], terminalThemeState: state };
	return { ui, ctx, calls, notes, state, choose: (name: string) => { current = name; } };
}

for (const light of [false, true]) {
	test(`CC-10: ${light ? "light" : "dark"} palette tints the actual terminal surface and uses semantic colors`, () => {
		const { theme, terminal } = themeFixture(light);
		const palette = createPaletteStore(resolvePreferences({})).snapshot(theme);
		const addition = hex(theme.values.toolDiffAdded);
		const deletion = hex(theme.values.toolDiffRemoved);
		assert.equal(palette.isLight, light);
		assert.equal(palette.fgAdd, rgbFgAnsi(theme, addition)); assert.equal(palette.fgDel, rgbFgAnsi(theme, deletion));
		assert.equal(palette.bgAdd, rgbBgAnsi(theme, mixRgb(terminal.background, addition, light ? 0.16 : 0.2)));
		assert.equal(palette.bgDel, rgbBgAnsi(theme, mixRgb(terminal.background, deletion, light ? 0.13 : 0.17)));
		assert.equal(palette.bgAddWord, rgbBgAnsi(theme, mixRgb(terminal.background, addition, light ? 0.3 : 0.36)));
		assert.equal(palette.bgGutterDel, rgbBgAnsi(theme, mixRgb(terminal.background, deletion, light ? 0.08 : 0.1)));
		assert.equal(palette.bgEmpty, TRANSPARENT_BG); assert.equal(palette.bgBase, TRANSPARENT_BG);
		assert.equal(palette.statusSuccess, rgbFgAnsi(theme, { r: 22, g: 163, b: 74 })); assert.equal(palette.statusError, rgbFgAnsi(theme, { r: 255, g: 107, b: 128 }));
		assert.equal(palette.statusPending, theme.getFgAnsi("dim")); assert.equal(palette.fgSafeMuted, theme.getFgAnsi("muted"));
		assert.equal(palette.borderColor, palette.outlineAnsi); assert.equal(palette.toolRule, palette.branchAnsi);
		assert.equal(palette.codeBlockLangFg, palette.outlineAnsi); assert.equal(palette.workedLineFg, palette.outlineAnsi);
		assert.ok(Math.abs(contrastRatio(terminal.background, ansiRgb(palette.branchAnsi)) - 2) < 0.03);
		assert.ok(Math.abs(contrastRatio(terminal.background, ansiRgb(palette.outlineAnsi)) - 5.1) < 0.05);
		assert.equal(typeof palette.shikiTheme, "object");
		assert.deepEqual(palette.diffColors, { fgAdd: palette.fgAdd, fgDel: palette.fgDel, fgCtx: palette.fgDim });
	});
}

test("default tool style derives from the panel rather than the terminal, without mutating the theme", () => {
	const { theme } = themeFixture();
	const original = [...theme.bgAnsi.entries()];
	const panel = createPaletteStore(resolvePreferences({ toolBackground: "default" })).snapshot(theme);
	assert.equal(panel.bgAdd, rgbBgAnsi(theme, mixRgb(hex(theme.values.toolSuccessBg), hex(theme.values.toolDiffAdded), 0.2)));
	assert.deepEqual([...theme.bgAnsi.entries()], original);
});

test("preset and per-color overrides beat derivation, remain independent of themeAdaptive, and are immutable", () => {
	const { theme } = themeFixture(true);
	const preferences = resolvePreferences({ diffTheme: "midnight", diffColors: { bgAdd: "#123456", fgDel: "#ab1234", shikiTheme: "nord" } });
	const palette = createPaletteStore(preferences).snapshot(theme);
	assert.equal(palette.bgAdd, "\x1b[48;2;18;52;86m"); assert.equal(palette.bgDel, "\x1b[48;2;26;13;13m");
	assert.equal(palette.fgDel, "\x1b[38;2;171;18;52m"); assert.equal(palette.fgDim, "\x1b[38;2;64;64;64m");
	assert.equal(palette.shikiTheme, "nord");
	assert.equal(Object.isFrozen(palette), true); assert.equal(Object.isFrozen(palette.diffColors), true);
	assert.equal(Reflect.set(palette, "bgAdd", "bad"), false);
	assert.ok(Object.isFrozen(DIFF_PRESETS)); assert.ok(Object.isFrozen(DIFF_PRESETS.midnight));
	const fixed = createPaletteStore(resolvePreferences({ themeAdaptive: false, diffTheme: "neon", diffColors: { fgAdd: "#abcdef" } })).snapshot(theme);
	assert.equal(fixed.fgAdd, "\x1b[38;2;171;205;239m"); assert.equal(fixed.bgAdd, "\x1b[48;2;26;51;32m");
});

test("diffColors.shikiTheme wins over a named diffTheme; preset names are not mistaken for Shiki themes", () => {
	const store = createPaletteStore(resolvePreferences({}));
	const { theme } = themeFixture();
	assert.equal(store.snapshot(theme, resolvePreferences({ diffTheme: "github-light" })).shikiTheme, "github-light");
	assert.equal(store.snapshot(theme, resolvePreferences({ diffTheme: "github-dark", diffColors: { shikiTheme: "nord" } })).shikiTheme, "nord");
	assert.equal(store.snapshot(null, resolvePreferences({ diffTheme: "default" })).shikiTheme, "github-dark");
	const invalid = store.snapshot(theme, resolvePreferences({ diffColors: { bgAdd: "invalid", fgAdd: "#fff" } }));
	assert.equal(invalid.bgAdd, TRANSPARENT_BG); assert.equal(invalid.fgAdd, "\x1b[38;2;100;180;120m");
});

test("themeAdaptive false is a fixed Claude fallback on both light/dark hosts and can be toggled live", () => {
	const off = resolvePreferences({ themeAdaptive: false });
	const store = createPaletteStore(off);
	const dark = store.snapshot(themeFixture().theme);
	const light = store.snapshot(themeFixture(true).theme);
	const { revision: firstRevision, ...first } = dark;
	const { revision: secondRevision, ...second } = light;
	assert.ok(secondRevision > firstRevision); assert.deepEqual(second, first);
	assert.equal(light.isLight, false); assert.equal(light.shikiTheme, "github-dark");
	assert.equal(light.borderColor, "\x1b[38;5;238m"); assert.equal(light.workedLineFg, "\x1b[38;2;140;140;140m");
	assert.equal(light.statusSuccess, "\x1b[38;2;22;163;74m"); assert.equal(light.statusError, "\x1b[38;2;255;107;128m");
	const theme = themeFixture(true).theme;
	assert.equal(store.update(theme, resolvePreferences({})).isLight, true);
	assert.deepEqual({ ...store.update(theme, off), revision: light.revision }, light);
});

test("palette revision detects identity/name/color/syntax/default/mode/config changes and is stable between changes", (t) => {
	const fixture = settingsFixture(t);
	const store = createPaletteStore(fixture.preferences);
	const { theme, terminal } = themeFixture();
	let previous = store.snapshot(theme);
	assert.equal(store.snapshot(theme), previous);
	const changed = (change: () => void): void => {
		change(); const next = store.snapshot(theme); assert.equal(next.revision, previous.revision + 1); assert.notEqual(next, previous); previous = next;
	};
	changed(() => { theme.name = "other"; });
	changed(() => { theme.values.toolDiffAdded = "#117755"; });
	changed(() => { theme.values.syntaxComment = "#778899"; });
	changed(() => { terminal.background = hex("#202020"); });
	changed(() => { theme.appearance = "light"; });
	changed(() => { theme.getColorMode = () => "256color"; });
	changed(() => { fixture.write({ diffColors: { fgRule: "#234567" } }); });
	changed(() => { fixture.write({ diffColors: { fgRule: "#234567" }, diffLayout: "unified" }); });
	changed(() => { store.invalidate(); });
	const switched = store.snapshot(themeFixture(true).theme);
	assert.equal(switched.revision, previous.revision + 1);
	assert.equal(store.snapshot(), switched);
});

test("palette snapshot deeply freezes generated syntax registrations without freezing the source theme", () => {
	const { theme } = themeFixture();
	const palette = createPaletteStore(resolvePreferences({})).snapshot(theme);
	assert.equal(typeof palette.shikiTheme, "object");
	if (typeof palette.shikiTheme === "string") return;
	assert.ok(Object.isFrozen(palette.shikiTheme)); assert.ok(Object.isFrozen(palette.shikiTheme.settings));
	assert.ok(Object.isFrozen(palette.shikiTheme.settings[0].settings)); assert.ok(Object.isFrozen(palette.shikiTheme.settings[1].scope));
	theme.values.syntaxKeyword = "#ff00ff";
	assert.equal(palette.shikiTheme.settings[1].settings.foreground, "#a09d99", "source mutations do not affect published registrations");
});

test("ANSI-only and missing/throwing hosts fall back safely, including indexed colors and light detection", () => {
	const ansiTheme = { getFgAnsi: (key: string) => key === "toolDiffAdded" ? "\x1b[38;5;120m" : key === "text" ? "\x1b[38;2;30;30;30m" : "", getBgAnsi: () => "\x1b[48;2;240;240;240m" };
	const store = createPaletteStore(resolvePreferences({}));
	const palette = store.snapshot(ansiTheme);
	assert.equal(palette.isLight, true); assert.equal(palette.shikiTheme, "github-light");
	assert.equal(palette.fgAdd, "\x1b[38;2;135;255;135m");
	assert.equal(store.snapshot(null).isLight, false);
	const broken = new Proxy({}, { get() { throw new Error("disposed"); } });
	assert.doesNotThrow(() => store.snapshot(broken));
});

test("concrete-only host colors and malformed names are handled without requiring ANSI getter methods", () => {
	const theme = {
		appearance: "light",
		colors: { text: { kind: "rgb", r: 20, g: 30, b: 40 }, muted: { kind: "rgb", r: 90, g: 95, b: 100 }, syntaxKeyword: { kind: "rgb", r: 80, g: 120, b: 150 } },
	};
	const snapshot = createPaletteStore(resolvePreferences({})).snapshot(theme);
	assert.equal(snapshot.fgDim, "\x1b[38;2;90;95;100m"); assert.equal(snapshot.isLight, true);
	const name: Record<string, unknown> = {}; name.self = name;
	assert.doesNotThrow(() => createPaletteStore(resolvePreferences({})).snapshot({ name }));
});

test("environment DIFF_THEME is read on explicit operations, explicit config takes priority, and changes bump revision", () => {
	const previous = process.env.DIFF_THEME;
	try {
		process.env.DIFF_THEME = "nord";
		const store = createPaletteStore(resolvePreferences({}));
		const first = store.snapshot(); assert.equal(first.shikiTheme, "nord");
		process.env.DIFF_THEME = "github-light";
		assert.equal(store.snapshot().revision, first.revision + 1);
		assert.equal(store.snapshot(undefined, resolvePreferences({ diffColors: { shikiTheme: "github-dark" } })).shikiTheme, "github-dark");
	} finally { if (previous === undefined) delete process.env.DIFF_THEME; else process.env.DIFF_THEME = previous; }
});

for (const shape of ["bgAnsi", "bgColors-map", "bgColors-record"] as const) {
	test(`tool backgrounds restore transparent/outlines/default transitions on ${shape} hosts`, () => {
		const initial = { userMessageBg: "user", toolPendingBg: "pending", toolSuccessBg: "success", toolErrorBg: "error" };
		const target = shape === "bgColors-record" ? { ...initial } : new Map(Object.entries(initial));
		const theme = shape === "bgAnsi" ? { bgAnsi: target } : { bgColors: target };
		const read = (key: keyof typeof initial) => target instanceof Map ? target.get(key) : target[key];
		const store = createPaletteStore(resolvePreferences({}));
		store.applyToolBackgroundMode(theme, "transparent");
		for (const key of Object.keys(initial) as Array<keyof typeof initial>) assert.equal(read(key), TRANSPARENT_BG);
		store.applyToolBackgroundMode(theme, "outlines"); assert.equal(read("toolSuccessBg"), TRANSPARENT_BG);
		store.applyToolBackgroundMode(theme, "default");
		assert.equal(read("userMessageBg"), TRANSPARENT_BG); assert.equal(read("toolSuccessBg"), "success");
		store.dispose();
		for (const key of Object.keys(initial) as Array<keyof typeof initial>) assert.equal(read(key), initial[key]);
	});
}

test("background restoration removes newly inserted keys, is idempotent, and never clobbers another owner", () => {
	const theme = { bgAnsi: new Map<string, string>([["userMessageBg", "user"]]) };
	const owner = applyToolBackgroundMode(theme, "transparent");
	theme.bgAnsi.set("toolSuccessBg", "user-choice");
	owner.restore(); owner.restore();
	assert.equal(theme.bgAnsi.get("userMessageBg"), "user"); assert.equal(theme.bgAnsi.get("toolSuccessBg"), "user-choice");
	assert.equal(theme.bgAnsi.has("toolErrorBg"), false);
	const next = applyToolBackgroundMode(theme, "outlines");
	const defaultOwner = applyToolBackgroundMode(theme, "default", next);
	assert.equal(theme.bgAnsi.get("toolSuccessBg"), "user-choice"); defaultOwner.restore();
	assert.doesNotThrow(() => applyToolBackgroundMode(Object.freeze({ bgColors: Object.freeze({ userMessageBg: "user" }) }), "transparent"));
});

test("terminal theme startup remembers Pi's saved pair atomically, stays idempotent, and restores on config off", (t) => {
	const fixture = settingsFixture(t, { theme: "light/dark" });
	const host = uiFixture();
	assert.equal(applyTerminalThemeForSession(host.ctx, fixture.preferences, { announce: true }), true);
	assert.deepEqual(host.calls, ["system"]); assert.equal(fixture.preferences.snapshot().terminalThemePrevious, "light/dark");
	assert.equal(JSON.parse(readFileSync(fixture.user, "utf8")).theme, "light/dark");
	assert.ok(host.notes[0].message.includes("terminalTheme")); assert.ok(host.notes.every(({ message }) => !message.includes("/cc-")));
	assert.equal(applyTerminalThemeForSession(host.ctx, fixture.preferences), true); assert.deepEqual(host.calls, ["system"]);
	fixture.write({ theme: "light/dark", terminalTheme: false, terminalThemePrevious: "light/dark" });
	assert.equal(applyTerminalThemeForSession(host.ctx, fixture.preferences), false);
	assert.deepEqual(host.calls, ["system", "dark"]); assert.equal(fixture.preferences.snapshot().terminalThemePrevious, undefined);
	assert.equal(restorePreviousThemeIfManaged(host.ctx, fixture.preferences), undefined);
});

test("restore picks the light member of a saved pair and retained metadata is usable after reload", (t) => {
	const fixture = settingsFixture(t, { terminalThemePrevious: "light/dark", terminalTheme: false });
	const host = uiFixture({ current: "system" });
	const ui = { ...host.ui, theme: { name: "system", appearance: "light" } };
	assert.equal(restorePreviousThemeIfManaged({ ...host.ctx, ui, terminalThemeState: undefined }, fixture.preferences), "light");
	assert.deepEqual(host.calls, ["light"]); assert.equal(fixture.preferences.snapshot().terminalThemePrevious, undefined);
});

for (const argv of [["--use-theme", "light"], ["--use-theme=light"]]) {
	test(`CLI ${argv.join(" ")} takes precedence for both activation and restoration`, (t) => {
		const fixture = settingsFixture(t, { terminalThemePrevious: "dark" });
		const host = uiFixture({ current: "system" });
		const ctx = { ...host.ctx, argv };
		assert.equal(applyTerminalThemeForSession(ctx, fixture.preferences), false);
		assert.equal(restorePreviousThemeIfManaged(ctx, fixture.preferences), undefined);
		assert.deepEqual(host.calls, []); assert.equal(fixture.preferences.snapshot().terminalThemePrevious, "dark");
	});
}

test("an options-provided CLI override is retained by the explicit session owner during restoration", (t) => {
	const fixture = settingsFixture(t, { terminalThemePrevious: "dark" });
	const host = uiFixture({ current: "system" });
	assert.equal(applyTerminalThemeForSession(host.ctx, fixture.preferences, { argv: ["--use-theme=system"] }), false);
	assert.equal(restorePreviousThemeIfManaged(host.ctx, fixture.preferences), undefined);
	assert.deepEqual(host.calls, []);
});

test("user theme picks after activation win over config reload, repeated activation, and disposal restore", (t) => {
	const fixture = settingsFixture(t);
	const host = uiFixture();
	assert.equal(applyTerminalThemeForSession(host.ctx, fixture.preferences), true);
	host.choose("light");
	assert.equal(applyTerminalThemeForSession(host.ctx, fixture.preferences), false);
	assert.equal(applyTerminalThemeForSession(host.ctx, fixture.preferences), false);
	assert.equal(restorePreviousThemeIfManaged(host.ctx, fixture.preferences), undefined);
	assert.deepEqual(host.calls, ["system"]); assert.equal(fixture.preferences.snapshot().terminalThemePrevious, undefined);
	fixture.write({ terminalTheme: false }); applyTerminalThemeForSession(host.ctx, fixture.preferences);
	fixture.write({ terminalTheme: true }); assert.equal(applyTerminalThemeForSession(host.ctx, fixture.preferences), true, "an explicit off/on transition re-enables management");
});

test("without an optional runtime owner, persisted recovery metadata protects user choices across repeated sync", (t) => {
	const fixture = settingsFixture(t);
	const host = uiFixture();
	const ctx = { ...host.ctx, terminalThemeState: undefined };
	assert.equal(applyTerminalThemeForSession(ctx, fixture.preferences), true);
	host.choose("light");
	assert.equal(applyTerminalThemeForSession(ctx, fixture.preferences), false);
	assert.equal(applyTerminalThemeForSession(ctx, fixture.preferences), false);
	assert.deepEqual(host.calls, ["system"]);
	fixture.write({ terminalTheme: false, terminalThemePrevious: "dark" });
	assert.equal(applyTerminalThemeForSession(ctx, fixture.preferences), false);
	assert.equal(fixture.preferences.snapshot().terminalThemePrevious, undefined);
	assert.deepEqual(host.calls, ["system"]);
});

test("turning terminal theme off does not replace a later user theme, or an unmanaged system theme", (t) => {
	const fixture = settingsFixture(t);
	const host = uiFixture(); applyTerminalThemeForSession(host.ctx, fixture.preferences);
	host.choose("light"); fixture.write({ terminalTheme: false, terminalThemePrevious: "dark" });
	applyTerminalThemeForSession(host.ctx, fixture.preferences); assert.deepEqual(host.calls, ["system"]);
	const unmanaged = uiFixture({ current: "system" });
	assert.equal(restorePreviousThemeIfManaged(unmanaged.ctx, fixture.preferences), undefined); assert.deepEqual(unmanaged.calls, []);
});

test("unavailable/failed theme APIs stay quiet by default and do not persist false ownership", (t) => {
	const fixture = settingsFixture(t);
	const unavailable = uiFixture({ available: false });
	assert.equal(applyTerminalThemeForSession(unavailable.ctx, fixture.preferences), false); assert.equal(unavailable.notes.length, 0);
	applyTerminalThemeForSession(unavailable.ctx, fixture.preferences, { reportUnavailable: true });
	assert.equal(unavailable.notes[0].type, "error"); assert.equal(fixture.preferences.snapshot().terminalThemePrevious, undefined);
	const failed = uiFixture({ fail: true });
	assert.equal(applyTerminalThemeForSession(failed.ctx, fixture.preferences), false); assert.equal(failed.state.managed, false);
	assert.equal(fixture.preferences.snapshot().terminalThemePrevious, undefined); assert.match(failed.notes[0].message, /fixture failure/);
});

test("failed restores retain recovery metadata to allow retry", (t) => {
	const fixture = settingsFixture(t, { terminalThemePrevious: "dark", terminalTheme: false });
	const host = uiFixture({ current: "system", fail: true });
	assert.equal(restorePreviousThemeIfManaged(host.ctx, fixture.preferences), undefined);
	assert.equal(fixture.preferences.snapshot().terminalThemePrevious, "dark");
});

test("RPC/print/headless contexts never touch theme or settings", (t) => {
	const fixture = settingsFixture(t, { terminalThemePrevious: "dark" });
	const host = uiFixture({ current: "system" });
	for (const ctx of [{ ...host.ctx, hasUI: false }, { ...host.ctx, mode: "rpc" }, { ...host.ctx, mode: "print" }, { ...host.ctx, mode: undefined }]) {
		assert.equal(applyTerminalThemeForSession(ctx, fixture.preferences), false); assert.equal(restorePreviousThemeIfManaged(ctx, fixture.preferences), undefined);
	}
	assert.deepEqual(host.calls, []); assert.equal(fixture.preferences.snapshot().terminalThemePrevious, "dark");
});

test("importing the palette has no settings I/O, timers, terminal writes, or global theme mutation", () => {
	const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
	const script = `
		await import('@earendil-works/pi-tui');
		await import('./src/transcript/preferences.ts');
		await import('./src/transcript/theme/colors.ts');
		const fs = await import('node:fs');
		const module = await import('node:module');
		let reads = 0, timers = 0, writes = 0;
		const oldRead = fs.default.readFileSync;
		fs.default.readFileSync = (...args) => { if (!/\.(?:m?[jt]s|cjs)$/.test(String(args[0]))) reads++; return oldRead(...args); };
		module.syncBuiltinESMExports();
		const oldTimeout = globalThis.setTimeout;
		globalThis.setTimeout = () => { timers++; throw new Error('unexpected timer'); };
		const oldWrite = process.stdout.write;
		process.stdout.write = () => { writes++; return true; };
		const key = Symbol.for('@earendil-works/pi-coding-agent:theme');
		const theme = globalThis[key];
		await import('./src/transcript/theme/palette.ts');
		const result = [reads, timers, writes, globalThis[key] === theme];
		globalThis.setTimeout = oldTimeout; process.stdout.write = oldWrite;
		fs.default.readFileSync = oldRead; module.syncBuiltinESMExports();
		console.log(JSON.stringify(result));
	`;
	const result = execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { cwd: root, encoding: "utf8" });
	assert.deepEqual(JSON.parse(result), [0, 0, 0, true]);
});
