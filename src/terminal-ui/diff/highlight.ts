/** Lazy syntax highlighting extracted from pi-claude-code-ui; caches and loader promises have explicit owners. */
import { extname } from "node:path";
import type { BundledLanguage } from "shiki";
import type { DiffShikiTheme, PaletteSnapshot } from "../theme/palette.ts";

export type CodeToAnsi = (code: string, language: BundledLanguage, theme: DiffShikiTheme) => Promise<string>;
export type CodeToAnsiLoader = () => Promise<CodeToAnsi>;
export interface CodeToAnsiState { pending?: Promise<CodeToAnsi>; }
export interface HighlightOptions {
	/** A module loader, not invoked until a supported code block actually needs highlighting. */
	readonly loader?: CodeToAnsiLoader;
	/** A ready highlighter is also useful for deterministic/failure tests. */
	readonly codeToAnsi?: CodeToAnsi;
}

export const MAX_HL_CHARS = 32_000;
export const EXT_LANG: Readonly<Record<string, BundledLanguage>> = Object.freeze({
	ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx",
	js: "javascript", jsx: "jsx", mjs: "javascript", cjs: "javascript",
	py: "python", rb: "ruby", rs: "rust", go: "go", java: "java",
	c: "c", cpp: "cpp", h: "c", hpp: "cpp", cs: "csharp", swift: "swift", kt: "kotlin", kts: "kotlin",
	html: "html", css: "css", scss: "scss", json: "json", yaml: "yaml", yml: "yaml", toml: "toml",
	md: "markdown", sql: "sql", sh: "bash", bash: "bash", zsh: "bash", lua: "lua", php: "php",
	dart: "dart", xml: "xml", graphql: "graphql", svelte: "svelte", vue: "vue",
});

export function langForFile(filePath: string): BundledLanguage | undefined {
	const basename = filePath.split(/[\\/]/).pop()?.toLowerCase();
	if (basename === "dockerfile") return "dockerfile";
	if (basename === "makefile") return "makefile";
	return EXT_LANG[extname(filePath).slice(1).toLowerCase()];
}

async function loadCodeToAnsi(): Promise<CodeToAnsi> {
	const module = await import("@shikijs/cli");
	// CLI 4.0.2 accepts Shiki registrations at runtime, but declares only bundled theme names.
	return module.codeToANSI as unknown as CodeToAnsi;
}

/** Rejected imports/calls are never retained. Pass a state object to share a lazy loader in one owner. */
export async function codeToAnsiLazy(
	code: string,
	language: BundledLanguage,
	theme: DiffShikiTheme,
	loader: CodeToAnsiLoader = loadCodeToAnsi,
	state: CodeToAnsiState = {},
): Promise<string> {
	if (!state.pending) state.pending = Promise.resolve().then(loader);
	const pending = state.pending;
	try {
		const codeToAnsi = await pending;
		if (typeof codeToAnsi !== "function") throw new TypeError("The syntax highlighter is unavailable");
		return await codeToAnsi(code, language, theme);
	} catch (error) {
		if (state.pending === pending) state.pending = undefined;
		throw error;
	}
}

/** Bundled theme colors that disappear on the current surface use the palette's safe muted text. */
export function normalizeShikiContrast(ansi: string, palette: Pick<PaletteSnapshot, "isLight" | "fgSafeMuted">): string {
	return ansi.replace(/\x1b\[([\d;]*)m/g, (sequence, parameters: string) => {
		const parts = parameters.split(";").map(Number);
		const output: string[] = [];
		let kept: number[] = [];
		const flush = (): void => { if (kept.length) { output.push(`\x1b[${kept.join(";")}m`); kept = []; } };
		let replaced = false;
		for (let index = 0; index < parts.length; index++) {
			const code = parts[index];
			let count = 1;
			let unsafe = code === 30 || code === 90;
			if ((code === 38 || code === 48) && parts[index + 1] === 5 && parts.length >= index + 3) {
				count = 3;
				unsafe = code === 38 && (parts[index + 2] === 0 || parts[index + 2] === 8);
			} else if ((code === 38 || code === 48) && parts[index + 1] === 2 && parts.length >= index + 5) {
				count = 5;
				const luminance = 0.2126 * parts[index + 2] + 0.7152 * parts[index + 3] + 0.0722 * parts[index + 4];
				unsafe = code === 38 && (palette.isLight ? luminance >= 140 : luminance < 72);
			}
			if (unsafe) { flush(); output.push(palette.fgSafeMuted); replaced = true; }
			else kept.push(...parts.slice(index, index + count));
			index += count - 1;
		}
		if (!replaced) return sequence;
		flush();
		return output.join("");
	});
}

function themeName(theme: DiffShikiTheme): string { return typeof theme === "string" ? theme : theme.name; }
function cacheKey(theme: string, language: BundledLanguage, code: string, isLight: boolean): string {
	return JSON.stringify([theme, language, code, isLight]);
}
function plainLines(code: string): readonly string[] { return Object.freeze(code.split("\n")); }

/** Bounded LRU; in-flight work belongs to a palette generation and cannot repopulate an invalidated cache. */
export class HighlightCache {
	readonly limit: number;
	private readonly entries = new Map<string, readonly string[]>();
	private readonly inFlight = new Map<string, Promise<readonly string[]>>();
	private readonly loader: CodeToAnsiLoader;
	private readonly loaderState: CodeToAnsiState = {};
	private paletteFingerprint: string | undefined;
	private generation = 0;

	constructor(limit = 300, options: HighlightOptions = {}) {
		this.limit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 300;
		this.loader = options.loader ?? (options.codeToAnsi ? async () => options.codeToAnsi! : loadCodeToAnsi);
	}

	get size(): number { return this.entries.size; }

	get(theme: string, language: BundledLanguage, code: string, isLight: boolean): readonly string[] | undefined {
		const key = cacheKey(theme, language, code, isLight);
		const hit = this.entries.get(key);
		if (hit) { this.entries.delete(key); this.entries.set(key, hit); }
		return hit;
	}

	set(theme: string, language: BundledLanguage, code: string, isLight: boolean, lines: readonly string[]): readonly string[] {
		const key = cacheKey(theme, language, code, isLight);
		const snapshot = Object.freeze([...lines]);
		this.entries.delete(key);
		if (this.limit > 0) this.entries.set(key, snapshot);
		while (this.entries.size > this.limit) {
			const first = this.entries.keys().next().value;
			if (first === undefined) break;
			this.entries.delete(first);
		}
		return snapshot;
	}

	clear(): void { this.entries.clear(); this.inFlight.clear(); this.generation++; }

	/** A revision can change contrast/chrome even when the bundled Shiki theme name did not. */
	usePalette(palette: PaletteSnapshot): void {
		const fingerprint = JSON.stringify([palette.revision, palette.isLight, palette.fgSafeMuted, palette.shikiTheme]);
		if (this.paletteFingerprint !== fingerprint) { this.clear(); this.paletteFingerprint = fingerprint; }
	}

	async highlight(code: string, language: BundledLanguage | undefined, palette: PaletteSnapshot): Promise<readonly string[]> {
		this.usePalette(palette);
		if (!code) return Object.freeze([""]);
		if (!language || code.length > MAX_HL_CHARS) return plainLines(code);
		const name = themeName(palette.shikiTheme);
		const hit = this.get(name, language, code, palette.isLight);
		if (hit) return hit;
		const key = cacheKey(name, language, code, palette.isLight);
		const running = this.inFlight.get(key);
		if (running) return running;
		const generation = this.generation;
		const work = (async (): Promise<readonly string[]> => {
			try {
				const raw = await codeToAnsiLazy(code, language, palette.shikiTheme, this.loader, this.loaderState);
				const ansi = typeof palette.shikiTheme === "string" ? normalizeShikiContrast(raw, palette) : raw;
				const lines = Object.freeze((ansi.endsWith("\n") ? ansi.slice(0, -1) : ansi).split("\n"));
				return generation === this.generation ? this.set(name, language, code, palette.isLight, lines) : lines;
			} catch {
				// Do not cache a fallback: missing dependencies and transient highlighter errors can heal.
				return plainLines(code);
			}
		})();
		this.inFlight.set(key, work);
		try { return await work; }
		finally { if (this.inFlight.get(key) === work) this.inFlight.delete(key); }
	}
}

export function createHighlightCache(limit = 300, options: HighlightOptions = {}): HighlightCache {
	return new HighlightCache(limit, options);
}

export function hlBlock(code: string, language: BundledLanguage | undefined, palette: PaletteSnapshot, cache: HighlightCache): Promise<readonly string[]> {
	return cache.highlight(code, language, palette);
}

/** Order-preserving bounded concurrency with a safe one-worker fallback for invalid limits. */
export async function mapWithConcurrency<T, R>(
	items: readonly T[], limit: number, mapItem: (item: T, index: number) => R | Promise<R>,
): Promise<R[]> {
	const count = Number.isFinite(limit) ? Math.max(1, Math.min(items.length || 1, Math.floor(limit))) : 1;
	const results = new Array<R>(items.length);
	let next = 0;
	await Promise.all(Array.from({ length: count }, async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await mapItem(items[index], index);
		}
	}));
	return results;
}
