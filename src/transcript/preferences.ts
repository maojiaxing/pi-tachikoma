/** Settings behavior extracted from pi-claude-code-ui's settings-path.ts and index.ts. */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeBashIntentMode, type BashIntentMode } from "./bash/intent.ts";

export type ToolBackgroundMode = "default" | "transparent" | "outlines";
export type ReadOutputMode = "hidden" | "summary" | "preview";
export type SearchOutputMode = "hidden" | "count" | "preview";
export type McpOutputMode = "hidden" | "summary" | "preview";
export type BashOutputMode = "opencode" | "summary" | "preview";
export type DiffLayout = "auto" | "split" | "unified";
export type ThinkingMode = "live" | "full" | "latest";

/** Original top-level keys; aliases and defaults are resolved only when building a snapshot. */
export interface SettingsFile {
	toolBackground?: ToolBackgroundMode | "border";
	readOutputMode?: ReadOutputMode;
	searchOutputMode?: SearchOutputMode;
	mcpOutputMode?: McpOutputMode;
	previewLines?: number;
	expandedPreviewMaxLines?: number;
	extraExpandedPreviewMaxLines?: number;
	extraToolOutputExpanded?: boolean;
	groupToolCalls?: boolean;
	bashOutputMode?: BashOutputMode;
	/** Applied to the tool contract at startup or /reload. Unset means "model"; true is its old alias. */
	bashIntent?: boolean | BashIntentMode;
	bashCollapsedLines?: number;
	/** Verbatim command preview is off (0) by default. */
	bashCommandPreviewLines?: number;
	/** Live output preview is off by default. */
	liveToolPreview?: boolean;
	liveToolPreviewLines?: number;
	showTruncationHints?: boolean;
	diffCollapsedLines?: number;
	diffLayout?: DiffLayout;
	diffTheme?: string;
	diffColors?: Readonly<Record<string, string>>;
	themeAdaptive?: boolean;
	terminalTheme?: boolean;
	terminalThemePrevious?: string;
	spinnerVerbColor?: string;
	spinnerStatusColor?: string;
	thinkingMode?: ThinkingMode;
}

export interface PreferencesSnapshot {
	readonly toolBackground: ToolBackgroundMode;
	readonly readOutputMode: ReadOutputMode;
	readonly searchOutputMode: SearchOutputMode;
	readonly mcpOutputMode: McpOutputMode;
	readonly previewLines: number;
	readonly expandedPreviewMaxLines: number;
	readonly extraExpandedPreviewMaxLines: number;
	readonly extraToolOutputExpanded: boolean;
	readonly groupToolCalls: boolean;
	readonly bashOutputMode: BashOutputMode;
	readonly bashIntent: BashIntentMode;
	readonly bashCollapsedLines: number;
	readonly bashCommandPreviewLines: number;
	readonly liveToolPreview: boolean;
	readonly liveToolPreviewLines: number;
	readonly showTruncationHints: boolean;
	readonly diffCollapsedLines: number;
	readonly diffLayout: DiffLayout;
	readonly diffTheme: string | undefined;
	readonly diffColors: Readonly<Record<string, string>>;
	readonly themeAdaptive: boolean;
	readonly terminalTheme: boolean;
	readonly terminalThemePrevious: string | undefined;
	readonly spinnerVerbColor: string;
	readonly spinnerStatusColor: string;
	readonly thinkingMode: ThinkingMode;
}

export const SETTINGS_CACHE_TTL_MS = 5_000;
/** The only cross-entry state: a revision, not a session, cache, listener, or timer. */
export const SETTINGS_REVISION_SYMBOL = Symbol.for("pi.cockpit.settingsRevision");
export type SettingsRevisionHost = { [key: symbol]: unknown };
export type PersistedSettingsKey = "extraToolOutputExpanded" | "terminalThemePrevious";

export interface SpinnerPreferencesSnapshot {
	readonly themeAdaptive: boolean;
	readonly spinnerVerbColor: string;
	readonly spinnerStatusColor: string;
}

export interface PreferencesOptions {
	cwd?: string | (() => string);
	userSettingsPath?: string | (() => string);
	now?: () => number;
	/** Injectable so tests do not mutate the real process-wide revision. */
	revisionHost?: SettingsRevisionHost;
}

export interface Preferences {
	/** Cached project → user merge. Pass snapshot() to renderers instead of doing I/O there. */
	readSettings(): Readonly<SettingsFile>;
	snapshot(): PreferencesSnapshot;
	/** Spinner retains the upstream rule that false in either source disables adaptation. */
	spinnerSnapshot(): SpinnerPreferencesSnapshot;
	invalidate(): void;
	reload(): PreferencesSnapshot;
	/** Fresh read-merge-write of the user file; unknown keys are retained. False means no write. */
	writeSettingsKey<K extends PersistedSettingsKey>(key: K, value: SettingsFile[K]): boolean;
}

/** Pi's agent-dir rules, without importing the interactive host into this leaf module. */
function configuredAgentDirectory(): string {
	let directory = process.env.PI_CODING_AGENT_DIR;
	if (!directory) return join(homedir(), ".pi", "agent");
	if (process.platform === "win32" && directory.startsWith("/") && !directory.startsWith("//") && !directory.includes("\\")) {
		const shellPath = /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(directory);
		if (shellPath) directory = `${shellPath[1].toUpperCase()}:\\${shellPath[2]?.replaceAll("/", "\\") ?? ""}`;
	}
	if (directory === "~") return homedir();
	if (directory.startsWith("~/") || (process.platform === "win32" && directory.startsWith("~\\"))) {
		return join(homedir(), directory.slice(2));
	}
	return directory.startsWith("file://") ? fileURLToPath(directory) : directory;
}

/** <agentDir>/settings.json (normally ~/.pi/agent/settings.json, not ~/.pi/settings.json). */
export function getUserSettingsPath(): string {
	return join(configuredAgentDirectory(), "settings.json");
}

function globalRevisionHost(): SettingsRevisionHost {
	return globalThis as unknown as SettingsRevisionHost;
}

export function settingsRevision(host: SettingsRevisionHost = globalRevisionHost()): number {
	const revision = host[SETTINGS_REVISION_SYMBOL];
	return typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
}

export function invalidateSettingsRevision(host: SettingsRevisionHost = globalRevisionHost()): number {
	const next = settingsRevision(host) + 1;
	host[SETTINGS_REVISION_SYMBOL] = next;
	return next;
}

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface SettingsSource { value: SettingsFile; fingerprint: string; }

function readSource(path: string): SettingsSource {
	try {
		const text = readFileSync(path, "utf8");
		const raw: unknown = JSON.parse(text);
		return { value: record(raw) ? raw as SettingsFile : {}, fingerprint: text };
	} catch {
		// Missing, unreadable, and malformed source files never break rendering.
		return { value: {}, fingerprint: "" };
	}
}

function valueOf(value: string | (() => string)): string {
	return typeof value === "function" ? value() : value;
}

interface PreferencesCache {
	projectPath: string;
	userPath: string;
	timestamp: number;
	revision: number;
	fingerprint: string;
	settings: Readonly<SettingsFile>;
	snapshot: PreferencesSnapshot;
	spinner: SpinnerPreferencesSnapshot;
}

/** No files are read, globals changed, or resources installed until an explicit operation. */
export function createPreferences(options: PreferencesOptions = {}): Preferences {
	const now = options.now ?? Date.now;
	const cwd = options.cwd ?? process.cwd;
	const userSettingsPath = options.userSettingsPath ?? getUserSettingsPath;
	const host = options.revisionHost ?? globalRevisionHost();
	let cache: PreferencesCache | undefined;
	const invalidate = (): void => {
		cache = undefined;
		invalidateSettingsRevision(host);
	};
	const read = (): PreferencesCache => {
		const timestamp = now();
		const projectPath = join(valueOf(cwd), ".pi", "settings.json");
		const userPath = valueOf(userSettingsPath);
		let revision = settingsRevision(host);
		if (cache && cache.projectPath === projectPath && cache.userPath === userPath
			&& cache.revision === revision && timestamp >= cache.timestamp
			&& timestamp - cache.timestamp < SETTINGS_CACHE_TTL_MS) return cache;
		const project = readSource(projectPath);
		const user = readSource(userPath);
		const fingerprint = JSON.stringify([project.fingerprint, user.fingerprint]);
		// A source change found at TTL expiry also wakes a different entry's still-hot cache.
		if (cache && cache.revision === revision && cache.projectPath === projectPath
			&& cache.userPath === userPath && cache.fingerprint !== fingerprint) revision = invalidateSettingsRevision(host);
		const merged = { ...project.value, ...user.value };
		if (record(merged.diffColors)) merged.diffColors = getDiffColors(merged);
		const settings = Object.freeze(merged);
		cache = {
			projectPath, userPath, timestamp, revision, fingerprint, settings,
			snapshot: resolvePreferences(settings), spinner: resolveSpinnerPreferences(project.value, user.value),
		};
		return cache;
	};
	return {
		readSettings: () => read().settings,
		snapshot: () => read().snapshot,
		spinnerSnapshot: () => read().spinner,
		invalidate,
		reload: () => { invalidate(); return read().snapshot; },
		writeSettingsKey: (key, value) => {
			if (!writePersistedKey(valueOf(userSettingsPath), key, value)) return false;
			invalidate();
			return true;
		},
	};
}

/** Atomic replacement avoids torn JSON; unique temp names do not collide between writers. */
function writePersistedKey<K extends PersistedSettingsKey>(path: string, key: K, value: SettingsFile[K]): boolean {
	let settings: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		// Do not silently destroy a malformed/non-object settings file during a state writeback.
		if (!record(parsed)) return false;
		settings = parsed;
	} catch (error) {
		if (!record(error) || error.code !== "ENOENT") return false;
	}
	if (value === undefined) delete settings[key];
	else settings[key] = value;
	const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
	try {
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
		renameSync(temporary, path);
		return true;
	} catch {
		return false;
	} finally {
		try { unlinkSync(temporary); } catch { /* renamed, or never created */ }
	}
}

function mode<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
	return typeof value === "string" && allowed.some((item) => item === value) ? value as T : fallback;
}

function lineLimit(value: unknown, fallback: number, allowZero = false): number {
	return typeof value === "number" && Number.isFinite(value) && (allowZero ? value >= 0 : value > 0)
		? Math.floor(value) : fallback;
}

export function getToolBackground(settings: SettingsFile): ToolBackgroundMode {
	return settings.toolBackground === "border" ? "outlines" : mode(settings.toolBackground, ["default", "transparent", "outlines"], "transparent");
}
export function getReadOutputMode(settings: SettingsFile): ReadOutputMode { return mode(settings.readOutputMode, ["hidden", "summary", "preview"], "preview"); }
export function getSearchOutputMode(settings: SettingsFile): SearchOutputMode { return mode(settings.searchOutputMode, ["hidden", "count", "preview"], "preview"); }
export function getMcpOutputMode(settings: SettingsFile): McpOutputMode { return mode(settings.mcpOutputMode, ["hidden", "summary", "preview"], "preview"); }
export function getPreviewLines(settings: SettingsFile): number { return lineLimit(settings.previewLines, 8); }
export function getExpandedPreviewMaxLines(settings: SettingsFile): number { return lineLimit(settings.expandedPreviewMaxLines, 4_000); }
export function getExtraExpandedPreviewMaxLines(settings: SettingsFile): number { return lineLimit(settings.extraExpandedPreviewMaxLines, 12_000); }
export function getExtraToolOutputExpanded(settings: SettingsFile): boolean { return settings.extraToolOutputExpanded === true; }
export function getGroupToolCalls(settings: SettingsFile): boolean { return settings.groupToolCalls !== false; }
export function getBashOutputMode(settings: SettingsFile): BashOutputMode { return mode(settings.bashOutputMode, ["opencode", "summary", "preview"], "opencode"); }
export function getBashIntent(settings: SettingsFile): BashIntentMode { return normalizeBashIntentMode(settings.bashIntent); }
export function getBashCollapsedLines(settings: SettingsFile): number { return lineLimit(settings.bashCollapsedLines, 10, true); }
export function getBashCommandPreviewLines(settings: SettingsFile): number { return lineLimit(settings.bashCommandPreviewLines, 0, true); }
export function getLiveToolPreview(settings: SettingsFile): boolean { return settings.liveToolPreview === true; }
export function getLiveToolPreviewLines(settings: SettingsFile): number { return lineLimit(settings.liveToolPreviewLines, 5, true); }
export function getShowTruncationHints(settings: SettingsFile): boolean { return settings.showTruncationHints === true; }
export function getDiffCollapsedLines(settings: SettingsFile): number { return lineLimit(settings.diffCollapsedLines, 24); }
export function getDiffLayout(settings: SettingsFile): DiffLayout { return mode(settings.diffLayout, ["auto", "split", "unified"], "auto"); }
export function getDiffTheme(settings: SettingsFile): string | undefined { return typeof settings.diffTheme === "string" ? settings.diffTheme : undefined; }
export function getDiffColors(settings: SettingsFile): Readonly<Record<string, string>> {
	const colors = settings.diffColors;
	return Object.freeze(record(colors) ? Object.fromEntries(Object.entries(colors).filter((entry) => typeof entry[1] === "string")) : {});
}
export function getThemeAdaptive(settings: SettingsFile): boolean { return settings.themeAdaptive !== false; }
export function getTerminalTheme(settings: SettingsFile): boolean { return settings.terminalTheme !== false; }
export function getTerminalThemePrevious(settings: SettingsFile): string | undefined { return typeof settings.terminalThemePrevious === "string" ? settings.terminalThemePrevious : undefined; }
export function getSpinnerVerbColor(settings: SettingsFile): string { return typeof settings.spinnerVerbColor === "string" && settings.spinnerVerbColor ? settings.spinnerVerbColor : "borderAccent"; }
export function getSpinnerStatusColor(settings: SettingsFile): string { return typeof settings.spinnerStatusColor === "string" && settings.spinnerStatusColor ? settings.spinnerStatusColor : "muted"; }
export function getThinkingMode(settings: SettingsFile): ThinkingMode { return mode(settings.thinkingMode, ["live", "full", "latest"], "live"); }

export function getExpandedPreviewLimit(settings: SettingsFile, extraExpanded = getExtraToolOutputExpanded(settings)): number {
	return extraExpanded ? getExtraExpandedPreviewMaxLines(settings) : getExpandedPreviewMaxLines(settings);
}

/** Pure, complete normalized view. Explicit diff overrides remain independent of themeAdaptive. */
export function resolvePreferences(settings: SettingsFile): PreferencesSnapshot {
	return Object.freeze({
		toolBackground: getToolBackground(settings), readOutputMode: getReadOutputMode(settings),
		searchOutputMode: getSearchOutputMode(settings), mcpOutputMode: getMcpOutputMode(settings),
		previewLines: getPreviewLines(settings), expandedPreviewMaxLines: getExpandedPreviewMaxLines(settings),
		extraExpandedPreviewMaxLines: getExtraExpandedPreviewMaxLines(settings), extraToolOutputExpanded: getExtraToolOutputExpanded(settings),
		groupToolCalls: getGroupToolCalls(settings), bashOutputMode: getBashOutputMode(settings), bashIntent: getBashIntent(settings),
		bashCollapsedLines: getBashCollapsedLines(settings), bashCommandPreviewLines: getBashCommandPreviewLines(settings),
		liveToolPreview: getLiveToolPreview(settings), liveToolPreviewLines: getLiveToolPreviewLines(settings),
		showTruncationHints: getShowTruncationHints(settings), diffCollapsedLines: getDiffCollapsedLines(settings),
		diffLayout: getDiffLayout(settings), diffTheme: getDiffTheme(settings), diffColors: getDiffColors(settings),
		themeAdaptive: getThemeAdaptive(settings), terminalTheme: getTerminalTheme(settings), terminalThemePrevious: getTerminalThemePrevious(settings),
		spinnerVerbColor: getSpinnerVerbColor(settings), spinnerStatusColor: getSpinnerStatusColor(settings), thinkingMode: getThinkingMode(settings),
	});
}

export function resolveSpinnerPreferences(project: SettingsFile, user: SettingsFile): SpinnerPreferencesSnapshot {
	return Object.freeze({
		themeAdaptive: getThemeAdaptive(project) && getThemeAdaptive(user),
		spinnerVerbColor: typeof user.spinnerVerbColor === "string" && user.spinnerVerbColor ? user.spinnerVerbColor : getSpinnerVerbColor(project),
		spinnerStatusColor: typeof user.spinnerStatusColor === "string" && user.spinnerStatusColor ? user.spinnerStatusColor : getSpinnerStatusColor(project),
	});
}
