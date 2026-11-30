/** Theme-color cases ported from pi-claude-code-ui/terminal-theme.test.mts with mutation/fallback coverage. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	blendForContrast, contrastRatio, mixRgb, rgbBgAnsi, rgbFgAnsi, rgbToHex, shikiThemeFromPiTheme,
	terminalDefaultColors, themeAppearance, themeTokenRgb, type Rgb,
} from "../../src/terminal-ui/theme/colors.ts";

const hex = (value: string): Rgb => ({ r: parseInt(value.slice(1, 3), 16), g: parseInt(value.slice(3, 5), 16), b: parseInt(value.slice(5, 7), 16) });
let terminalColors = { background: hex("#161616"), foreground: hex("#d6d2cc") };

class FakeTheme {
	fgAnsi = new Map<string, string>();
	bgAnsi = new Map<string, string>();
	readonly values: Record<string, string> = {};
	appearance: "dark" | "light";
	private mode: "truecolor" | "256color";
	constructor(fg: Record<string, string>, bg: Record<string, string>, mode: "truecolor" | "256color", options: { appearance?: "dark" | "light" } = {}) {
		for (const [key, value] of Object.entries(fg)) { this.fgAnsi.set(key, value ? `fg:${value}` : "\x1b[39m"); this.values[key] = value; }
		for (const [key, value] of Object.entries(bg)) { this.bgAnsi.set(key, value ? `bg:${value}` : "\x1b[49m"); this.values[key] = value; }
		this.appearance = options.appearance ?? "dark";
		this.mode = mode;
	}
	get colors() {
		const out: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(this.values)) {
			out[key] = { kind: "rgb", ...(value ? hex(value) : this.bgAnsi.has(key) ? terminalColors.background : terminalColors.foreground) };
		}
		return out;
	}
	getColorMode() { return this.mode; }
}

const charcoal = () => new FakeTheme(
	{ text: "", syntaxKeyword: "#8ba1b5", syntaxString: "#94a57e", syntaxComment: "#a09d99", toolDiffAdded: "#94a57e", toolDiffRemoved: "#de8168" },
	{ userMessageBg: "#282e34", toolSuccessBg: "#2a2f24" }, "truecolor", { appearance: "dark" },
);

test("RGB formatting clamps/rounds channels, mixes linearly, and contrast has WCAG bounds", () => {
	assert.equal(rgbToHex({ r: -10, g: 127.6, b: 300 }), "#0080ff");
	assert.deepEqual(mixRgb(hex("#000000"), hex("#ffffff"), 0.5), { r: 127.5, g: 127.5, b: 127.5 });
	assert.equal(contrastRatio(hex("#000000"), hex("#ffffff")), 21);
	assert.equal(contrastRatio(hex("#808080"), hex("#808080")), 1);
});

test("chrome blend keeps RGB 72 weight on dark themes and the same contrast on light themes", () => {
	const dark = blendForContrast(hex("#161616"), hex("#d6d2cc"), 2);
	assert.ok(Math.abs(dark.r - 72) <= 2, `branch color: ${rgbToHex(dark)}`);
	const light = blendForContrast(hex("#f0f9f6"), hex("#2f4640"), 2);
	assert.ok(Math.abs(contrastRatio(hex("#f0f9f6"), light) - 2) < 0.01);
	assert.deepEqual(blendForContrast(hex("#808080"), hex("#909090"), 2), hex("#909090"));
});

test("concrete RGB/indexed/OKLCH tokens convert while missing/malformed/throwing APIs degrade safely", () => {
	assert.deepEqual(themeTokenRgb({ colors: { text: { kind: "rgb", r: 10, g: 20, b: 30 } } }, "text"), { r: 10, g: 20, b: 30 });
	const indexed = themeTokenRgb({ colors: { text: { kind: "indexed", index: 196 } } }, "text");
	assert.ok(indexed);
	assert.equal(indexed.r, 255);
	assert.ok(themeTokenRgb({ colors: { text: { kind: "oklch", l: 0.7, c: 0.1, h: 20 } } }, "text"));
	assert.equal(themeTokenRgb({ colors: { text: { kind: "rgb", r: 1 } } }, "text"), null);
	assert.equal(themeTokenRgb({ get colors() { throw new Error("unavailable"); } }, "text"), null);
	assert.equal(themeTokenRgb(undefined, "text"), null);
	assert.equal(themeAppearance({ appearance: "light" }), "light");
	assert.equal(themeAppearance({ appearance: "dark" }), "dark");
	assert.equal(themeAppearance({ appearance: "auto" }), undefined);
	assert.equal(themeAppearance({ get appearance() { throw new Error("no theme"); } }), undefined);
});

test("terminal defaults come from blank tokens and follow same-kind terminal palette changes", () => {
	const theme = charcoal();
	assert.deepEqual(terminalDefaultColors(theme), { background: hex("#161616"), foreground: hex("#d6d2cc") });
	terminalColors = { background: hex("#121212"), foreground: hex("#dedede") };
	try {
		assert.deepEqual(terminalDefaultColors(theme)?.background, hex("#121212"));
	} finally { terminalColors = { background: hex("#161616"), foreground: hex("#d6d2cc") }; }
	assert.equal(terminalDefaultColors({ getFgAnsi: () => "" }), null);
	assert.equal(terminalDefaultColors({ fgAnsi: new Map(), bgAnsi: new Map(), constructor: () => { throw new Error("not constructable"); } }), null);
});

test("truecolor/256-color output follows the host mode with exact rounding", () => {
	const rgb = { r: 139.4, g: 161.1, b: 181.4 };
	assert.equal(rgbFgAnsi({}, rgb), "\x1b[38;2;139;161;181m");
	assert.equal(rgbBgAnsi({ getColorMode: () => "truecolor" }, rgb), "\x1b[48;2;139;161;181m");
	assert.match(rgbFgAnsi({ getColorMode: () => "256color" }, rgb), /^\x1b\[38;5;\d+m$/);
	assert.match(rgbBgAnsi({ getColorMode: () => "256color" }, rgb), /^\x1b\[48;5;\d+m$/);
});

test("Shiki themes use Pi syntax colors, terminal defaults, and content-specific names", async () => {
	const theme = shikiThemeFromPiTheme(charcoal());
	assert.ok(theme);
	assert.equal(theme.type, "dark");
	assert.equal(theme.fg, "#d6d2cc");
	assert.equal(theme.bg, "#161616");
	assert.equal(shikiThemeFromPiTheme(charcoal()), theme, "same colors reuse the bounded memoized registration");
	const other = new FakeTheme({ text: "", syntaxKeyword: "#ff0000" }, { userMessageBg: "" }, "truecolor", { appearance: "dark" });
	assert.notEqual(shikiThemeFromPiTheme(other)?.name, theme.name);
	assert.equal(shikiThemeFromPiTheme({ getFgAnsi: () => "" }), null);
	const previousColor = process.env.FORCE_COLOR;
	const previousTerm = process.env.COLORTERM;
	process.env.FORCE_COLOR = "3";
	process.env.COLORTERM = "truecolor";
	try {
		const { codeToANSI } = await import("@shikijs/cli");
		// CLI 4.0.2 accepts registrations at runtime but declares only bundled names.
		const renderRegistration = codeToANSI as unknown as (code: string, language: "python", registration: NonNullable<ReturnType<typeof shikiThemeFromPiTheme>>) => Promise<string>;
		const ansi = await renderRegistration("def f():\n    return 'x'  # done\n", "python", theme);
		assert.match(ansi, /\x1b\[38;2;139;161;181mdef/);
		assert.match(ansi, /\x1b\[38;2;148;165;126m'x'/);
		assert.match(ansi, /\x1b\[38;2;160;157;153m# done/);
	} finally {
		if (previousColor === undefined) delete process.env.FORCE_COLOR; else process.env.FORCE_COLOR = previousColor;
		if (previousTerm === undefined) delete process.env.COLORTERM; else process.env.COLORTERM = previousTerm;
	}
});

test("same theme object/name mutation and terminal defaults invalidate Shiki content caching", () => {
	const source = charcoal();
	const first = shikiThemeFromPiTheme(source);
	assert.ok(first);
	source.values.syntaxKeyword = "#123456";
	const second = shikiThemeFromPiTheme(source);
	assert.ok(second);
	assert.notEqual(second.name, first.name);
	source.appearance = "light";
	const light = shikiThemeFromPiTheme(source);
	assert.equal(light?.type, "light");
	assert.notEqual(light?.name, second.name);
	terminalColors = { background: hex("#dddddd"), foreground: hex("#222222") };
	try { assert.equal(shikiThemeFromPiTheme(source)?.bg, "#dddddd"); }
	finally { terminalColors = { background: hex("#161616"), foreground: hex("#d6d2cc") }; }
});

test("hosts without terminal probes still build Shiki themes with appearance fallback backgrounds", () => {
	const colors = { text: { kind: "rgb", r: 20, g: 30, b: 40 }, syntaxKeyword: { kind: "rgb", r: 50, g: 60, b: 70 } };
	assert.equal(shikiThemeFromPiTheme({ appearance: "light", colors })?.bg, "#ffffff");
	assert.equal(shikiThemeFromPiTheme({ appearance: "dark", colors })?.bg, "#000000");
	assert.equal(shikiThemeFromPiTheme({ appearance: "dark", colors: { text: colors.text } }), null, "no syntax colors means no registration");
});
