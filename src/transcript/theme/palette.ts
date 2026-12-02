/** Diff and UI palette behavior extracted from pi-claude-code-ui/index.ts; state is session-owned. */
import type { Preferences, PreferencesSnapshot, SettingsFile, ToolBackgroundMode } from "../preferences.ts";
import { TRANSPARENT_BG, TRANSPARENT_RESET } from "../render/text.ts";
import {
	blendForContrast, mixRgb, rgbBgAnsi, rgbFgAnsi, rgbToHex, shikiThemeFromPiTheme,
	terminalDefaultColors, themeAppearance, themeTokenRgb, type Rgb, type ShikiThemeRegistration,
} from "./colors.ts";
import { activeThemeName, SYSTEM_THEME_NAME, systemThemeAvailable } from "./terminal-theme.ts";

export interface DiffColors {
	readonly fgAdd: string;
	readonly fgDel: string;
	readonly fgCtx: string;
}

export interface ImmutableShikiTheme {
	readonly name: string;
	readonly type: "dark" | "light";
	readonly fg: string;
	readonly bg: string;
	readonly settings: readonly {
		readonly scope?: readonly string[];
		readonly settings: Readonly<{ foreground?: string; background?: string; fontStyle?: string }>;
	}[];
}
export type DiffShikiTheme = string | ImmutableShikiTheme;

export interface PaletteSnapshot {
	readonly bgAdd: string;
	readonly bgDel: string;
	readonly bgAddWord: string;
	readonly bgDelWord: string;
	readonly bgGutterAdd: string;
	readonly bgGutterDel: string;
	readonly bgEmpty: string;
	readonly bgBase: string;
	readonly fgAdd: string;
	readonly fgDel: string;
	readonly fgDim: string;
	readonly fgLnum: string;
	readonly fgRule: string;
	readonly fgStripe: string;
	readonly fgSafeMuted: string;
	readonly divider: string;
	readonly diffColors: DiffColors;
	readonly shikiTheme: DiffShikiTheme;
	readonly isLight: boolean;
	readonly borderColor: string;
	readonly codeBlockLangFg: string;
	readonly workedLineFg: string;
	readonly toolRule: string;
	readonly statusSuccess: string;
	readonly statusError: string;
	readonly statusPending: string;
	readonly branchAnsi: string;
	readonly outlineAnsi: string;
	/** Session-local epoch. Consumers include it in render/cache generation keys. */
	readonly revision: number;
}

export interface DiffPreset {
	readonly name: string;
	readonly description: string;
	readonly shikiTheme?: string;
	readonly bgAdd?: string;
	readonly bgDel?: string;
	readonly bgAddHighlight?: string;
	readonly bgDelHighlight?: string;
	readonly bgGutterAdd?: string;
	readonly bgGutterDel?: string;
	readonly bgEmpty?: string;
	readonly fgAdd?: string;
	readonly fgDel?: string;
	readonly fgDim?: string;
	readonly fgLnum?: string;
	readonly fgRule?: string;
	readonly fgStripe?: string;
	readonly fgSafeMuted?: string;
}

export const DIFF_PRESETS: Readonly<Record<"default" | "midnight" | "neon", DiffPreset>> = Object.freeze({
	default: Object.freeze({
		name: "default", description: "Original pi-diff colors",
		bgAdd: "#162620", bgDel: "#2d1919", bgAddHighlight: "#234b32", bgDelHighlight: "#502323",
		bgGutterAdd: "#12201a", bgGutterDel: "#261616", bgEmpty: "#121212",
		fgDim: "#505050", fgLnum: "#646464", fgRule: "#323232", fgStripe: "#282828", fgSafeMuted: "#8b949e",
	}),
	midnight: Object.freeze({
		name: "midnight", description: "Subtle tints for black backgrounds",
		bgAdd: "#0d1a12", bgDel: "#1a0d0d", bgAddHighlight: "#1a3825", bgDelHighlight: "#381a1a",
		bgGutterAdd: "#091208", bgGutterDel: "#120908", bgEmpty: "#080808",
		fgDim: "#404040", fgLnum: "#505050", fgRule: "#282828", fgStripe: "#1e1e1e", fgSafeMuted: "#8b949e",
	}),
	neon: Object.freeze({
		name: "neon", description: "Higher contrast backgrounds",
		bgAdd: "#1a3320", bgDel: "#331a16", bgAddHighlight: "#2d5c3a", bgDelHighlight: "#5c2d2d",
		bgGutterAdd: "#142818", bgGutterDel: "#28120e", bgEmpty: "#141414",
		fgDim: "#606060", fgLnum: "#787878", fgRule: "#404040", fgStripe: "#303030", fgSafeMuted: "#9da5ae",
	}),
});

const FG_TOKENS = [
	"text", "fg", "success", "error", "borderMuted", "accent", "muted", "dim", "thinkingText",
	"toolDiffAdded", "toolDiffRemoved", "syntaxKeyword", "syntaxString", "syntaxComment",
] as const;
const BG_TOKENS = ["toolSuccessBg", "userMessageBg", "selectedBg"] as const;
const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const STATUS_SUCCESS_RGB: Rgb = { r: 22, g: 163, b: 74 }; // #16A34A
const STATUS_ERROR_RGB: Rgb = { r: 255, g: 107, b: 128 }; // #FF6B80
const TINT = {
	dark: { line: [0.2, 0.17], word: [0.36, 0.32], gutter: [0.12, 0.1] },
	light: { line: [0.16, 0.13], word: [0.3, 0.26], gutter: [0.1, 0.08] },
} as const;

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object";
}

function ansiToken(theme: unknown, key: string, background = false): string | undefined {
	try {
		if (!record(theme)) return undefined;
		const getter = theme[background ? "getBgAnsi" : "getFgAnsi"];
		const value: unknown = typeof getter === "function" ? getter.call(theme, key) : undefined;
		if (typeof value === "string" && value) return value;
		const rgb = themeTokenRgb(theme, key);
		const safeTheme = { getColorMode: () => colorMode(theme) };
		return rgb ? background ? rgbBgAnsi(safeTheme, rgb) : rgbFgAnsi(safeTheme, rgb) : undefined;
	} catch { return undefined; }
}

function ansiRgb(ansi: string | undefined): Rgb | null {
	if (!ansi) return null;
	const truecolor = /\x1b\[(?:38|48);2;(\d+);(\d+);(\d+)m/.exec(ansi);
	if (truecolor) return { r: +truecolor[1], g: +truecolor[2], b: +truecolor[3] };
	const indexed = /\x1b\[(?:38|48);5;(\d+)m/.exec(ansi);
	if (!indexed || +indexed[1] > 255) return null;
	const index = +indexed[1];
	if (index >= 232) return { r: 8 + (index - 232) * 10, g: 8 + (index - 232) * 10, b: 8 + (index - 232) * 10 };
	if (index >= 16) {
		const cube = [0, 95, 135, 175, 215, 255];
		const cell = index - 16;
		return { r: cube[Math.floor(cell / 36)], g: cube[Math.floor(cell / 6) % 6], b: cube[cell % 6] };
	}
	const colors = [
		[0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0], [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
		[128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
	];
	const [r, g, b] = colors[index];
	return { r, g, b };
}

function colorMode(theme: unknown): "truecolor" | "256color" {
	try { return record(theme) && typeof theme.getColorMode === "function" && theme.getColorMode() === "256color" ? "256color" : "truecolor"; }
	catch { return "truecolor"; }
}

function isLightTheme(theme: unknown): boolean {
	const appearance = themeAppearance(theme);
	if (appearance) return appearance === "light";
	const luminance = (rgb: Rgb): number => 0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b;
	for (const token of BG_TOKENS) {
		const color = themeTokenRgb(theme, token) ?? ansiRgb(ansiToken(theme, token, true));
		if (color) return luminance(color) > 165;
	}
	const text = themeTokenRgb(theme, "text") ?? ansiRgb(ansiToken(theme, "text")) ?? ansiRgb(ansiToken(theme, "fg"));
	return text ? luminance(text) < 95 : false;
}

function immutableShikiTheme(theme: ShikiThemeRegistration): ImmutableShikiTheme {
	return Object.freeze({ ...theme, settings: Object.freeze(theme.settings.map((entry) => Object.freeze({
		...(entry.scope ? { scope: Object.freeze([...entry.scope]) } : {}), settings: Object.freeze({ ...entry.settings }),
	}))) });
}

function themeFingerprint(theme: unknown): string {
	let name: string | undefined;
	try { if (record(theme) && typeof theme.name === "string") name = theme.name; } catch { /* disposed proxy */ }
	return JSON.stringify([
		name, themeAppearance(theme), colorMode(theme), terminalDefaultColors(theme),
		FG_TOKENS.map((key) => [key, ansiToken(theme, key), themeTokenRgb(theme, key)]),
		BG_TOKENS.map((key) => [key, ansiToken(theme, key, true), themeTokenRgb(theme, key)]),
		shikiThemeFromPiTheme(theme)?.name,
	]);
}

function hexRgb(value: string | undefined): Rgb | null {
	if (!value || !/^#[\da-f]{6}$/i.test(value)) return null;
	return { r: parseInt(value.slice(1, 3), 16), g: parseInt(value.slice(3, 5), 16), b: parseInt(value.slice(5, 7), 16) };
}

function buildPalette(theme: unknown, preferences: PreferencesSnapshot, revision: number, environmentTheme?: string): PaletteSnapshot {
	const adaptive = preferences.themeAdaptive;
	const isLight = adaptive && isLightTheme(theme);
	// Do not let a broken host getter turn palette derivation into a rendering failure.
	const ansiTheme = { getColorMode: () => adaptive ? colorMode(theme) : "truecolor" };
	const fg = (rgb: Rgb): string => rgbFgAnsi(ansiTheme, rgb);
	const bg = (rgb: Rgb): string => rgbBgAnsi(ansiTheme, rgb);
	const defaults = adaptive ? terminalDefaultColors(theme) : null;
	const chrome = (kind: "branch" | "outline"): string => fg(defaults
		? blendForContrast(defaults.background, defaults.foreground, kind === "branch" ? 2 : 5.1)
		: isLight ? blendForContrast(WHITE, BLACK, kind === "branch" ? 2 : 5.1)
			: { r: kind === "branch" ? 72 : 136, g: kind === "branch" ? 72 : 136, b: kind === "branch" ? 72 : 136 });
	const branchAnsi = chrome("branch");
	const outlineAnsi = chrome("outline");
	const muted = adaptive ? ansiToken(theme, "muted") : undefined;
	const palette = {
		bgAdd: TRANSPARENT_BG, bgDel: TRANSPARENT_BG, bgAddWord: TRANSPARENT_BG, bgDelWord: TRANSPARENT_BG,
		bgGutterAdd: TRANSPARENT_BG, bgGutterDel: TRANSPARENT_BG, bgEmpty: TRANSPARENT_BG, bgBase: TRANSPARENT_BG,
		fgAdd: fg({ r: 100, g: 180, b: 120 }), fgDel: fg({ r: 200, g: 100, b: 100 }),
		fgDim: muted ?? fg({ r: 80, g: 80, b: 80 }), fgLnum: muted ?? fg({ r: 100, g: 100, b: 100 }),
		fgRule: adaptive ? outlineAnsi : fg({ r: 50, g: 50, b: 50 }),
		fgStripe: adaptive ? outlineAnsi : fg({ r: 40, g: 40, b: 40 }), fgSafeMuted: muted ?? fg({ r: 139, g: 148, b: 158 }),
		borderColor: adaptive ? outlineAnsi : "\x1b[38;5;238m",
		codeBlockLangFg: adaptive ? outlineAnsi : fg({ r: 95, g: 95, b: 95 }),
		workedLineFg: adaptive ? outlineAnsi : fg({ r: 140, g: 140, b: 140 }),
		toolRule: branchAnsi, branchAnsi, outlineAnsi,
		statusSuccess: fg(STATUS_SUCCESS_RGB),
		statusError: fg(STATUS_ERROR_RGB),
		statusPending: (adaptive ? ansiToken(theme, "dim") ?? muted ?? ansiToken(theme, "thinkingText") : undefined) ?? "\x1b[90m",
	};
	const preset = Object.hasOwn(DIFF_PRESETS, preferences.diffTheme ?? "") ? DIFF_PRESETS[preferences.diffTheme as keyof typeof DIFF_PRESETS] : undefined;
	const overrides = preferences.diffColors;
	// Preserve explicit-palette behavior: a preset/color configuration is never auto-derived over.
	if (!preset && Object.keys(overrides).length === 0) {
		const add = adaptive ? themeTokenRgb(theme, "toolDiffAdded") : null;
		const del = adaptive ? themeTokenRgb(theme, "toolDiffRemoved") : null;
		const surface = adaptive ? (preferences.toolBackground === "default" ? themeTokenRgb(theme, "toolSuccessBg") : null) ?? defaults?.background : null;
		if (add && del && surface) {
			const tint = TINT[isLight ? "light" : "dark"];
			palette.fgAdd = fg(add); palette.fgDel = fg(del);
			palette.bgAdd = bg(mixRgb(surface, add, tint.line[0])); palette.bgDel = bg(mixRgb(surface, del, tint.line[1]));
			palette.bgAddWord = bg(mixRgb(surface, add, tint.word[0])); palette.bgDelWord = bg(mixRgb(surface, del, tint.word[1]));
			palette.bgGutterAdd = bg(mixRgb(surface, add, tint.gutter[0])); palette.bgGutterDel = bg(mixRgb(surface, del, tint.gutter[1]));
		} else {
			const addFg = (adaptive ? ansiRgb(ansiToken(theme, "toolDiffAdded")) : null) ?? { r: 110, g: 210, b: 130 };
			const delFg = (adaptive ? ansiRgb(ansiToken(theme, "toolDiffRemoved")) : null) ?? { r: 225, g: 110, b: 110 };
			const base = (adaptive ? ansiRgb(ansiToken(theme, "toolSuccessBg", true)) ?? ansiRgb(ansiToken(theme, "userMessageBg", true)) : null)
				?? (isLight ? { r: 232, g: 233, b: 236 } : { r: 32, g: 35, b: 42 });
			const addTint = mixRgb(addFg, { r: 84, g: 190, b: 118 }, 0.35);
			const delTint = mixRgb(delFg, { r: 232, g: 95, b: 122 }, 0.65);
			palette.fgAdd = fg(addFg); palette.fgDel = fg(delFg);
			palette.bgAdd = bg(mixRgb(base, addTint, 0.24)); palette.bgDel = bg(mixRgb(base, delTint, 0.12));
			palette.bgAddWord = bg(mixRgb(base, addTint, 0.44)); palette.bgDelWord = bg(mixRgb(base, delTint, 0.26));
			palette.bgGutterAdd = bg(mixRgb(base, addTint, 0.14)); palette.bgGutterDel = bg(mixRgb(base, delTint, 0.08));
		}
	}
	const bgFields = [
		["bgAdd", "bgAdd"], ["bgDel", "bgDel"], ["bgAddWord", "bgAddHighlight"], ["bgDelWord", "bgDelHighlight"],
		["bgGutterAdd", "bgGutterAdd"], ["bgGutterDel", "bgGutterDel"], ["bgEmpty", "bgEmpty"], ["bgBase", "bgBase"],
	] as const;
	for (const [field, key] of bgFields) {
		const color = hexRgb(overrides[key] ?? overrides[field] ?? (preset && key in preset ? preset[key as keyof DiffPreset] : undefined));
		if (color) palette[field] = bg(color);
	}
	for (const field of ["fgAdd", "fgDel", "fgDim", "fgLnum", "fgRule", "fgStripe", "fgSafeMuted"] as const) {
		const color = hexRgb(overrides[field] ?? preset?.[field]);
		if (color) palette[field] = fg(color);
	}
	const explicitShiki = overrides.shikiTheme || preset?.shikiTheme || (!preset ? preferences.diffTheme : undefined) || environmentTheme;
	const fromTheme = adaptive && !explicitShiki ? shikiThemeFromPiTheme(theme) : null;
	const shikiTheme: DiffShikiTheme = explicitShiki || (fromTheme ? immutableShikiTheme(fromTheme) : isLight ? "github-light" : "github-dark");
	return Object.freeze({ ...palette, isLight, shikiTheme, revision,
		divider: `${palette.fgRule}│${TRANSPARENT_RESET}`,
		diffColors: Object.freeze({ fgAdd: palette.fgAdd, fgDel: palette.fgDel, fgCtx: palette.fgDim }),
	});
}

export type PalettePreferences = PreferencesSnapshot | Pick<Preferences, "snapshot">;

/** Constructing a store does not read settings, touch a theme, or install terminal resources. */
export class PaletteStore {
	private readonly preferences: PalettePreferences;
	private theme: unknown;
	private fingerprint: string | undefined;
	private current: PaletteSnapshot | undefined;
	private epoch = 0;
	private readonly backgrounds = new Map<object, ToolBackgroundState>();

	constructor(preferences: PalettePreferences) { this.preferences = preferences; }

	/** No theme mutations: apply tool-background changes explicitly at the host boundary. */
	snapshot(theme: unknown = this.theme, preferences?: PreferencesSnapshot): PaletteSnapshot {
		const settings = preferences ?? ("snapshot" in this.preferences ? this.preferences.snapshot() : this.preferences);
		const environmentTheme = process.env.DIFF_THEME || undefined;
		const fingerprint = JSON.stringify([themeFingerprint(theme), { ...settings, diffColors: Object.entries(settings.diffColors).sort(([a], [b]) => a.localeCompare(b)) }, environmentTheme]);
		if (!this.current || this.theme !== theme || this.fingerprint !== fingerprint) {
			this.theme = theme;
			this.fingerprint = fingerprint;
			this.current = buildPalette(theme, settings, ++this.epoch, environmentTheme);
		}
		return this.current;
	}

	update(theme: unknown, preferences?: PreferencesSnapshot): PaletteSnapshot { return this.snapshot(theme, preferences); }
	/** Force a new generation after a lifecycle/config reload, even if colors stayed identical. */
	invalidate(): void { this.fingerprint = undefined; }

	applyToolBackgroundMode(theme: unknown, mode: ToolBackgroundMode): void {
		if (!record(theme)) return;
		this.backgrounds.set(theme, applyToolBackgroundMode(theme, mode, this.backgrounds.get(theme)));
	}

	dispose(): void {
		for (const owner of this.backgrounds.values()) owner.restore();
		this.backgrounds.clear();
		this.current = undefined;
		this.theme = undefined;
		this.fingerprint = undefined;
	}
}

export function createPaletteStore(preferences: PalettePreferences): PaletteStore { return new PaletteStore(preferences); }

export interface ToolBackgroundState {
	readonly theme: unknown;
	readonly mode: ToolBackgroundMode;
	/** Restore only escapes still owned by this operation; leave later theme/extension changes alone. */
	restore(): void;
}

/** Retain the returned owner (or use PaletteStore) to restore tool fills when switching to default. */
export function applyToolBackgroundMode(theme: unknown, mode: ToolBackgroundMode, previous?: ToolBackgroundState): ToolBackgroundState {
	previous?.restore();
	const restorers: Array<() => void> = [];
	try {
		if (record(theme)) {
			const target: unknown = theme.bgAnsi instanceof Map ? theme.bgAnsi : theme.bgColors;
			for (const key of ["userMessageBg", ...(mode === "default" ? [] : ["toolPendingBg", "toolSuccessBg", "toolErrorBg"])]) {
				if (target instanceof Map) {
					const had = target.has(key);
					const original: unknown = target.get(key);
					target.set(key, TRANSPARENT_BG);
					restorers.push(() => { if (target.get(key) === TRANSPARENT_BG) { if (had) target.set(key, original); else target.delete(key); } });
				} else if (record(target)) {
					const had = Object.hasOwn(target, key);
					const original = target[key];
					target[key] = TRANSPARENT_BG;
					restorers.push(() => { if (target[key] === TRANSPARENT_BG) { if (had) target[key] = original; else delete target[key]; } });
				}
			}
		}
	} catch { /* frozen/older/headless themes simply keep their original backgrounds */ }
	let active = true;
	return Object.freeze({ theme, mode, restore: () => {
		if (!active) return;
		active = false;
		for (const restore of restorers) { try { restore(); } catch { /* host disposed */ } }
	} });
}

/** Optional explicit session ownership; persisted previous-theme metadata also survives reload. */
export interface TerminalThemeSessionState {
	managed: boolean;
	enabled?: boolean;
	relinquished?: boolean;
	previousTheme?: string;
	argv?: readonly string[];
}
export interface TerminalThemeContext {
	readonly hasUI: boolean;
	readonly mode?: string;
	readonly ui: unknown;
	readonly terminalThemeState?: TerminalThemeSessionState;
	readonly argv?: readonly string[];
}
export interface TerminalThemeOptions {
	readonly announce?: boolean;
	readonly reportUnavailable?: boolean;
	readonly argv?: readonly string[];
	/** Pi may store a light/dark pair even though ui.theme exposes just the active member. */
	readonly previousTheme?: string;
}

function commandLineTheme(argv: readonly string[]): boolean {
	return argv.some((argument) => argument === "--use-theme" || argument.startsWith("--use-theme="));
}
function notify(ui: unknown, message: string, type: "info" | "error"): void {
	try { if (record(ui) && typeof ui.notify === "function") ui.notify(message, type); } catch { /* session replaced */ }
}
function setTheme(ui: unknown, name: string): { success: boolean; error?: string } {
	try {
		if (!record(ui) || typeof ui.setTheme !== "function") return { success: false, error: "Theme switching is unavailable" };
		const result: unknown = ui.setTheme(name);
		return record(result) ? { success: result.success === true, error: typeof result.error === "string" ? result.error : undefined } : { success: false };
	} catch (error) { return { success: false, error: error instanceof Error ? error.message : "unknown error" }; }
}

/** Explicit session/config operation. No implicit global theme, focus hooks, or deferred timers. */
export function applyTerminalThemeForSession(ctx: TerminalThemeContext, preferences: Preferences, options: TerminalThemeOptions = {}): boolean {
	if (!ctx.hasUI || ctx.mode !== "tui") return false;
	const state = ctx.terminalThemeState;
	const argv = options.argv ?? ctx.argv ?? process.argv;
	if (state) state.argv = argv;
	if (commandLineTheme(argv)) return false;
	const settings = preferences.snapshot();
	if (!settings.terminalTheme) {
		restorePreviousThemeIfManaged(ctx, preferences);
		if (state) { state.enabled = false; state.relinquished = false; }
		return false;
	}
	if (state?.enabled === false) state.relinquished = false;
	if (state) state.enabled = true;
	const current = activeThemeName(ctx.ui);
	// A theme picked after our activation is a user decision, not a reason to activate again.
	if (current !== SYSTEM_THEME_NAME && (state?.managed || settings.terminalThemePrevious)) {
		if (state) {
			state.managed = false; state.relinquished = true; state.previousTheme = undefined;
			preferences.writeSettingsKey("terminalThemePrevious", undefined);
		}
		// Without an explicit runtime owner, retain the persisted marker until config-off restoration.
		// Otherwise the next synchronization would forget the user's choice and reactivate system.
		return false;
	}
	if (state?.relinquished) return false;
	if (!systemThemeAvailable(ctx.ui)) {
		if (options.reportUnavailable) notify(ctx.ui, "Terminal colors need Pi's built-in `system` theme (Pi 1.4 or newer).", "error");
		return false;
	}
	if (current === SYSTEM_THEME_NAME) {
		if (state && settings.terminalThemePrevious) { state.managed = true; state.previousTheme = settings.terminalThemePrevious; }
		return true;
	}
	const raw = preferences.readSettings() as Readonly<SettingsFile> & { readonly theme?: unknown };
	const previous = options.previousTheme ?? (typeof raw.theme === "string" && raw.theme ? raw.theme : undefined) ?? current;
	const result = setTheme(ctx.ui, SYSTEM_THEME_NAME);
	if (!result.success) {
		notify(ctx.ui, `Could not switch to the terminal theme: ${result.error ?? "unknown error"}`, "error");
		return false;
	}
	if (previous && previous !== SYSTEM_THEME_NAME) preferences.writeSettingsKey("terminalThemePrevious", previous);
	if (state) { state.managed = true; state.previousTheme = previous; }
	if (options.announce) notify(ctx.ui, `Theme follows the terminal's colors. Set terminalTheme to false in settings to restore "${previous ?? "the previous theme"}".`, "info");
	return true;
}

/** Restore only a managed system theme. CLI overrides and later user choices always win. */
export function restorePreviousThemeIfManaged(ctx: TerminalThemeContext, preferences: Preferences): string | undefined {
	if (!ctx.hasUI || ctx.mode !== "tui" || commandLineTheme(ctx.terminalThemeState?.argv ?? ctx.argv ?? process.argv)) return undefined;
	const state = ctx.terminalThemeState;
	const previous = state?.previousTheme ?? preferences.snapshot().terminalThemePrevious;
	if (!previous || previous === SYSTEM_THEME_NAME || state?.relinquished) return undefined;
	if (activeThemeName(ctx.ui) !== SYSTEM_THEME_NAME) {
		preferences.writeSettingsKey("terminalThemePrevious", undefined);
		if (state) { state.managed = false; state.relinquished = true; state.previousTheme = undefined; }
		return undefined;
	}
	const [light, dark] = previous.split("/");
	const name = previous.includes("/") ? (record(ctx.ui) && themeAppearance(ctx.ui.theme) === "light" ? light : dark) : previous;
	if (!name || !setTheme(ctx.ui, name).success) return undefined;
	preferences.writeSettingsKey("terminalThemePrevious", undefined);
	if (state) { state.managed = false; state.previousTheme = undefined; }
	return name;
}
