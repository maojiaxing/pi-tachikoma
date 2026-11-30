/** Concrete theme colors and Shiki scope mapping extracted from pi-claude-code-ui/theme-colors.ts. */
import * as PiTui from "@earendil-works/pi-tui";
import type { Color, TerminalColorMode } from "@earendil-works/pi-tui";

export type Rgb = { r: number; g: number; b: number };

export function rgbToHex({ r, g, b }: Rgb): string {
	const hex = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
	return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** Linear sRGB mix: 0 returns a, 1 returns b. */
export function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
	return { r: a.r + (b.r - a.r) * amount, g: a.g + (b.g - a.g) * amount, b: a.b + (b.b - a.b) * amount };
}

function relativeLuminance({ r, g, b }: Rgb): number {
	const linear = (channel: number): number => {
		const value = channel / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG contrast ratio, 1–21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
	const first = relativeLuminance(a);
	const second = relativeLuminance(b);
	return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** The neutral chrome color with the requested contrast, or foreground if unreachable. */
export function blendForContrast(background: Rgb, foreground: Rgb, ratio: number): Rgb {
	if (contrastRatio(background, foreground) <= ratio) return foreground;
	let low = 0;
	let high = 1;
	for (let index = 0; index < 18; index++) {
		const middle = (low + high) / 2;
		if (contrastRatio(background, mixRgb(background, foreground, middle)) < ratio) low = middle;
		else high = middle;
	}
	return mixRgb(background, foreground, high);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object";
}

function isColor(value: unknown): value is Color {
	if (!isRecord(value)) return false;
	if (value.kind === "rgb") return typeof value.r === "number" && typeof value.g === "number" && typeof value.b === "number";
	if (value.kind === "indexed") return typeof value.index === "number";
	if (value.kind === "oklch") return typeof value.l === "number" && typeof value.c === "number" && typeof value.h === "number";
	return false;
}

function colorValueToRgb(color: unknown): Rgb | null {
	if (!isColor(color)) return null;
	try {
		if (typeof PiTui.colorToRgb === "function") {
			const rgb = PiTui.colorToRgb(color);
			if (Number.isFinite(rgb.r) && Number.isFinite(rgb.g) && Number.isFinite(rgb.b)) return { r: rgb.r, g: rgb.g, b: rgb.b };
		}
	} catch { /* unknown older host color shape */ }
	if (color.kind === "rgb" && Number.isFinite(color.r) && Number.isFinite(color.g) && Number.isFinite(color.b)) {
		return { r: color.r, g: color.g, b: color.b };
	}
	return null;
}

/** Concrete token color, or null for hosts without theme.colors. Getter failures degrade safely. */
export function themeTokenRgb(theme: unknown, token: string): Rgb | null {
	try {
		if (!isRecord(theme)) return null;
		const colors = theme.colors;
		return isRecord(colors) ? colorValueToRgb(colors[token]) : null;
	} catch { return null; }
}

export function themeAppearance(theme: unknown): "light" | "dark" | undefined {
	try {
		if (!isRecord(theme)) return undefined;
		const appearance = theme.appearance;
		return appearance === "light" || appearance === "dark" ? appearance : undefined;
	} catch { return undefined; }
}

function colorMode(theme: unknown): TerminalColorMode {
	if (isRecord(theme) && typeof theme.getColorMode === "function") {
		return theme.getColorMode() === "256color" ? "256color" : "truecolor";
	}
	return "truecolor";
}

interface ProbeTheme { readonly colors?: Readonly<Record<string, unknown>>; }
interface ProbeConstructor {
	new(fg: Record<string, string>, bg: Record<string, string>, mode: TerminalColorMode, options: { appearance?: "light" | "dark" }): ProbeTheme;
}
interface ProbeCacheEntry { probe: ProbeTheme; shape: string; }

// Pure memoization only. Maps/proxies remain live, so terminal palette changes are still visible.
const probeCache = new WeakMap<object, ProbeCacheEntry>();

function terminalDefaultsProbe(theme: unknown): ProbeTheme | null {
	try {
		if (!isRecord(theme)) return null;
		const fg = theme.fgAnsi;
		const bg = theme.bgAnsi;
		const constructor = theme.constructor;
		if (!(fg instanceof Map) || !(bg instanceof Map) || typeof constructor !== "function") return null;
		const appearance = themeAppearance(theme);
		const mode = colorMode(theme);
		const shape = JSON.stringify([appearance, mode, [...fg.keys()], [...bg.keys()]]);
		let cached = probeCache.get(fg);
		if (!cached || cached.shape !== shape) {
			const blank = (map: Map<unknown, unknown>): Record<string, string> => Object.fromEntries([...map.keys()].map((key) => [String(key), ""]));
			const ThemeConstructor = constructor as unknown as ProbeConstructor;
			cached = { probe: new ThemeConstructor(blank(fg), blank(bg), mode, { appearance }), shape };
			probeCache.set(fg, cached);
		}
		return cached.probe;
	} catch { return null; }
}

/** Read defaults through a blank-token instance of the host's active Theme class. */
export function terminalDefaultColors(theme: unknown): { background: Rgb; foreground: Rgb } | null {
	const probe = terminalDefaultsProbe(theme);
	if (!probe) return null;
	const background = themeTokenRgb(probe, "userMessageBg");
	const foreground = themeTokenRgb(probe, "text");
	return background && foreground ? { background, foreground } : null;
}

export function rgbFgAnsi(theme: unknown, color: Rgb): string {
	if (colorMode(theme) !== "truecolor" && typeof PiTui.foregroundAnsi === "function" && typeof PiTui.rgbColor === "function") {
		try { return PiTui.foregroundAnsi(PiTui.rgbColor(Math.round(color.r), Math.round(color.g), Math.round(color.b)), "256color"); }
		catch { /* truecolor fallback */ }
	}
	return `\x1b[38;2;${Math.round(color.r)};${Math.round(color.g)};${Math.round(color.b)}m`;
}

export function rgbBgAnsi(theme: unknown, color: Rgb): string {
	if (colorMode(theme) !== "truecolor" && typeof PiTui.backgroundAnsi === "function" && typeof PiTui.rgbColor === "function") {
		try { return PiTui.backgroundAnsi(PiTui.rgbColor(Math.round(color.r), Math.round(color.g), Math.round(color.b)), "256color"); }
		catch { /* truecolor fallback */ }
	}
	return `\x1b[48;2;${Math.round(color.r)};${Math.round(color.g)};${Math.round(color.b)}m`;
}

export interface ShikiThemeRegistration {
	name: string;
	type: "dark" | "light";
	fg: string;
	bg: string;
	settings: Array<{ scope?: string[]; settings: { foreground?: string; background?: string; fontStyle?: string } }>;
}

const SHIKI_SCOPES: Array<[token: string, scopes: string[], fontStyle?: string]> = [
	["syntaxComment", ["comment", "punctuation.definition.comment", "string.comment"]],
	["syntaxKeyword", ["keyword", "storage", "storage.type", "storage.modifier", "keyword.control", "variable.language", "entity.name.tag", "support.type.property-name.json"]],
	["syntaxOperator", ["keyword.operator", "keyword.operator.assignment", "keyword.operator.arithmetic", "keyword.operator.logical", "keyword.operator.comparison"]],
	["syntaxPunctuation", ["punctuation", "meta.brace", "meta.delimiter", "punctuation.definition.tag", "punctuation.separator", "punctuation.terminator"]],
	["syntaxString", ["string", "string.quoted", "string.template", "string.regexp"]],
	["syntaxNumber", ["constant.numeric", "constant.language", "constant.character", "constant.other", "support.constant"]],
	["syntaxFunction", ["entity.name.function", "support.function", "meta.function-call.generic", "variable.function"]],
	["syntaxType", ["entity.name.type", "entity.name.class", "entity.name.namespace", "entity.other.inherited-class", "support.type", "support.class", "storage.type.primitive", "storage.type.built-in"]],
	["syntaxVariable", ["variable.parameter", "entity.other.attribute-name", "meta.object-literal.key"]],
	["mdHeading", ["markup.heading", "entity.name.section"], "bold"],
	["mdLink", ["markup.underline.link", "string.other.link"]],
	["mdCode", ["markup.inline.raw", "markup.inline.raw.string", "markup.fenced_code", "markup.raw"]],
	["mdListBullet", ["punctuation.definition.list"]],
	["toolDiffAdded", ["markup.inserted"]],
	["toolDiffRemoved", ["markup.deleted"]],
];

let shikiCache: { key: string; theme: ShikiThemeRegistration } | undefined;

/** Content-keyed, bounded (one entry), and sensitive to in-place theme and terminal changes. */
export function shikiThemeFromPiTheme(theme: unknown): ShikiThemeRegistration | null {
	const defaults = terminalDefaultColors(theme);
	const text = themeTokenRgb(theme, "text") ?? defaults?.foreground;
	const appearance = themeAppearance(theme);
	if (!text || !appearance) return null;
	const background = defaults?.background ?? (appearance === "light" ? { r: 255, g: 255, b: 255 } : { r: 0, g: 0, b: 0 });
	const entries: Array<[string, string]> = [];
	for (const [token] of SHIKI_SCOPES) {
		const rgb = themeTokenRgb(theme, token);
		if (rgb) entries.push([token, rgbToHex(rgb)]);
	}
	if (entries.length === 0) return null;
	const colors: Record<string, string> = Object.fromEntries(entries);
	const fg = rgbToHex(text);
	const bg = rgbToHex(background);
	const key = `${appearance}|${fg}|${bg}|${entries.map(([token, value]) => `${token}=${value}`).join(",")}`;
	if (shikiCache?.key === key) return shikiCache.theme;
	let hash = 2166136261;
	for (let index = 0; index < key.length; index++) {
		hash ^= key.charCodeAt(index);
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	const settings: ShikiThemeRegistration["settings"] = [{ settings: { foreground: fg, background: bg } }];
	for (const [token, scopes, fontStyle] of SHIKI_SCOPES) {
		const color = colors[token];
		if (color) settings.push({ scope: [...scopes], settings: fontStyle ? { foreground: color, fontStyle } : { foreground: color } });
	}
	settings.push({ scope: ["markup.bold"], settings: { fontStyle: "bold" } });
	settings.push({ scope: ["markup.italic"], settings: { fontStyle: "italic" } });
	const registration: ShikiThemeRegistration = { name: `pi-theme-${hash.toString(16).padStart(8, "0")}`, type: appearance, fg, bg, settings };
	shikiCache = { key, theme: registration };
	return registration;
}
