/** Pure activity text, palette resolution and cell-width layout. No settings reads in render paths. */
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { SpinnerSettings } from "./settings.ts";
import { isActivityWorking, SHOW_TIMER_AFTER_MS, type ActivityState } from "./state.ts";

export const ANSI_RESET = "\x1b[0m";
export const DEFAULT_VERB_COLOR = "\x1b[38;2;215;119;87m";
export const DEFAULT_STATUS_COLOR = "\x1b[38;2;153;153;153m";
export interface ActivityTheme {
	getFgAnsi(key: string): string;
}
export interface ActivityPalette {
	readonly verb: string;
	readonly status: string;
	readonly glyph: string;
}
function themeColor(theme: ActivityTheme | undefined, key: string, fallback: string, defaultColor: string): string {
	for (const candidate of key === fallback ? [key] : [key, fallback]) {
		try {
			const value = theme?.getFgAnsi(candidate);
			if (typeof value === "string" && value.length > 0) return value;
		} catch { /* Custom themes may not expose every key. */ }
	}
	return defaultColor;
}
/** Resolve on every refresh: Pi keeps the same theme Proxy across light/dark changes. */
export function resolveActivityPalette(settings: SpinnerSettings, theme?: ActivityTheme): ActivityPalette {
	const glyph = themeColor(theme, "accent", "accent", DEFAULT_VERB_COLOR);
	// terminalTheme is independent of adaptation. The spinner never switches the global theme;
	// terminal-ui owns that preference, and its current theme is what this snapshot reflects.
	if (!settings.adaptive) return { verb: DEFAULT_VERB_COLOR, status: DEFAULT_STATUS_COLOR, glyph };
	return { verb: themeColor(theme, settings.verbColor, "accent", DEFAULT_VERB_COLOR), status: themeColor(theme, settings.statusColor, "muted", DEFAULT_STATUS_COLOR), glyph };
}
export function colorSpinnerFrames(frames: readonly string[], palette: ActivityPalette): string[] {
	return frames.map((frame) => `${palette.glyph}${frame}${ANSI_RESET}`);
}
/** Compact, single-line tool names must not carry terminal control sequences into the border. */
function oneLine(text: string): string {
	return text.split(/\r?\n/, 1)[0]?.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f]/g, "").trim() ?? "";
}
function clip(text: string, width: number): string {
	return truncateToWidth(oneLine(text), width, "").trimEnd();
}
function humanizeToolName(name: string): string {
	const direct = /^mcp__.+?__(.+)$/.exec(name);
	return oneLine(direct?.[1] ?? name).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}
export function describeToolActivity(name: string, args: unknown): string {
	const value = args && typeof args === "object" ? args as Record<string, unknown> : undefined;
	const str = (...keys: string[]): string => {
		for (const key of keys) if (typeof value?.[key] === "string" && value[key].trim()) return oneLine(value[key]);
		return "";
	};
	const file = str("path", "file_path").split(/[\\/]/).at(-1) ?? "";
	switch (name) {
		case "bash": return str("command") ? `Running ${clip(str("command"), 50)}` : "Running a shell command";
		case "read": return file ? `Reading ${file}` : "Reading a file";
		case "edit": return file ? `Editing ${file}` : "Editing a file";
		case "write": return file ? `Writing ${file}` : "Writing a file";
		case "grep": case "find": return str("pattern") ? `Searching for ${clip(str("pattern"), 40)}` : "Searching";
		case "ls": return `Listing ${str("path") || "."}`;
		case "Agent": return str("description") ? `Waiting for agent: ${clip(str("description"), 50)}` : "Waiting for an agent";
		case "ask_user_question": case "questionnaire": case "question": return "Waiting for your answer";
		default: return `Running ${humanizeToolName(name) || "a tool"}`;
	}
}
export function formatActivityDuration(ms: number): string {
	const totalSec = Math.floor(Math.max(0, ms) / 1_000);
	const h = Math.floor(totalSec / 3_600);
	const m = Math.floor(totalSec % 3_600 / 60);
	const s = totalSec % 60;
	return h > 0 ? `${h}h ${m}m ${s}s` : m > 0 ? `${m}m ${s}s` : `${s}s`;
}
function formatCount(count: number): string {
	return String(Math.max(0, Math.round(count))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}
export interface ActivityPresentationOptions {
	readonly now: number;
	readonly palette: ActivityPalette;
	readonly effort?: string;
}
export function formatActivityMessage(state: ActivityState, options: ActivityPresentationOptions): string | undefined {
	const { palette, now, effort } = options;
	if (!isActivityWorking(state)) {
		return state.completion ? `${palette.status}✻ Turn took ${formatActivityDuration(state.completion.elapsedMs)}${ANSI_RESET}` : undefined;
	}
	const status: string[] = [];
	if (state.thinking?.kind === "thinking") status.push(`thinking${effort && effort !== "off" ? ` with ${oneLine(effort)} effort` : ""}`);
	else if (state.thinking?.kind === "thought" && state.thinking.expiresAt > now) status.push(`thought for ${Math.max(1, Math.round(state.thinking.durationMs / 1_000))}s`);
	if (state.tokens.shown > 0) status.push(`↓ ${formatCount(state.tokens.shown)} tokens`);
	const elapsed = Math.max(0, now - (state.requestStartedAt ?? state.turnStartedAt ?? now));
	if (elapsed > SHOW_TIMER_AFTER_MS || status.length > 0) status.push(formatActivityDuration(elapsed));
	const running = [...state.tools.values()];
	const latest = running.at(-1);
	const verb = latest ? `${describeToolActivity(latest.name, latest.args)}${running.length > 1 ? ` (+${running.length - 1} more)` : ""}` : state.verb;
	return `${palette.verb}${verb}…${ANSI_RESET}${status.length > 0 ? `${palette.status} (${status.join(" · ")})${ANSI_RESET}` : ""}`;
}
/** Same meter reservation as context-meter: right label plus four cells, at least eight left. */
export function layoutActivityBorder(left: string, meter: string, width: number, border: (text: string) => string = (text) => text): string {
	width = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
	if (width === 0) return "";
	const suffix = meter && width - visibleWidth(meter) - 4 >= 8 ? ` ${meter} ${border("──")}` : "";
	const prefixWidth = width - visibleWidth(suffix);
	const leftBudget = Math.max(0, prefixWidth - 5);
	const label = left && leftBudget > 0 ? truncateToWidth(left, leftBudget, "…") : "";
	const prefix = label ? `${border("─")} ${label} ` : "";
	return `${prefix}${border("─".repeat(Math.max(0, prefixWidth - visibleWidth(prefix))))}${suffix}`;
}
