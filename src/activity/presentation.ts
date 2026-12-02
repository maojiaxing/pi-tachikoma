/** Pure activity text and palette resolution. No settings reads in render paths. */
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { SpinnerSettings } from "./settings.ts";
import { activeTaskLabel, isActivityWorking, nextPendingTaskLabel, SHOW_TIMER_AFTER_MS, type ActivityState } from "./state.ts";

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
	// transcript owns that preference, and its current theme is what this snapshot reflects.
	if (!settings.adaptive) return { verb: DEFAULT_VERB_COLOR, status: DEFAULT_STATUS_COLOR, glyph };
	return { verb: themeColor(theme, settings.verbColor, "accent", DEFAULT_VERB_COLOR), status: themeColor(theme, settings.statusColor, "muted", DEFAULT_STATUS_COLOR), glyph };
}
export function colorSpinnerFrames(frames: readonly string[], palette: ActivityPalette): string[] {
	return frames.map((frame) => `${palette.glyph}${frame}${ANSI_RESET}`);
}
/** Compact, single-line tool names must not carry terminal control sequences into the activity row. */
function oneLine(text: string): string {
	return text.split(/\r?\n/, 1)[0]?.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f]/g, "").trim() ?? "";
}
function clip(text: string, width: number): string {
	return truncateToWidth(oneLine(text), width, "").trimEnd();
}
function clipSummary(text: string, width: number): string {
	return truncateToWidth(oneLine(text), width, "…").trimEnd();
}
function leadingCodeComment(code: string): string {
	for (const raw of code.replace(/\r\n/g, "\n").split("\n")) {
		const line = raw.trim();
		if (!line || /^\/\/\s*@options\b/i.test(line)) continue;
		if (line.startsWith("//")) return oneLine(line.slice(2));
		return "";
	}
	return "";
}
function activeTodoText(todos: unknown): string {
	if (!Array.isArray(todos)) return "";
	for (const item of todos) {
		if (!item || typeof item !== "object") continue;
		const entry = item as Record<string, unknown>;
		if (entry.status !== "in_progress") continue;
		for (const key of ["activeForm", "content", "subject"]) {
			if (typeof entry[key] === "string" && entry[key].trim()) return oneLine(entry[key]);
		}
	}
	return "";
}
const THINKING_HEADING_RE = /(?:^|\n)[ \t]*(?:\*\*([^\n*]{2,80})\*\*|#{1,4}[ \t]+([^\n]{2,80}))[ \t]*(?=\n)/g;
/** Returns the latest completed markdown heading from a streaming thinking buffer. */
export function extractThinkingHeading(buffer: string): string | undefined {
	if (!buffer) return undefined;
	const normalized = buffer.replace(/\r\n/g, "\n");
	let latest: string | undefined;
	THINKING_HEADING_RE.lastIndex = 0;
	for (let match = THINKING_HEADING_RE.exec(normalized); match; match = THINKING_HEADING_RE.exec(normalized)) {
		const raw = (match[1] ?? match[2] ?? "").replace(/[`*_]/g, "").trim();
		const clean = oneLine(raw);
		if (clean) latest = clean;
	}
	return latest;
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
		case "bash": {
			const summary = str("displaySummary");
			if (summary) return clip(summary, 50);
			return str("command") ? `Running ${clip(str("command"), 50)}` : "Running a shell command";
		}
		case "codemode": {
			const summary = str("displaySummary") || leadingCodeComment(typeof value?.code === "string" ? value.code : "");
			return summary ? clip(summary, 50) : "Running Codemode";
		}
		case "read": return file ? `Reading ${file}` : "Reading a file";
		case "edit": return file ? `Editing ${file}` : "Editing a file";
		case "write": return file ? `Writing ${file}` : "Writing a file";
		case "grep": case "find": return str("pattern") ? `Searching for ${clip(str("pattern"), 40)}` : "Searching";
		case "ls": return `Listing ${str("path") || "."}`;
		case "Agent": return str("description") ? `Waiting for agent: ${clip(str("description"), 50)}` : "Waiting for an agent";
		case "TaskCreate": case "TaskUpdate": {
			const label = str("activeForm", "subject");
			return label ? clip(label, 50) : `Running ${humanizeToolName(name)}`;
		}
		case "TodoWrite": case "todo_write": {
			const active = activeTodoText(value?.todos);
			return active ? clip(active, 50) : "Updating tasks";
		}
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
function withEllipsis(text: string): string {
	const cleaned = oneLine(text).replace(/(?:\.{1,3}|…)+$/, "").trim();
	return cleaned ? `${cleaned}…` : "Working…";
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
	if (state.hostStatus) {
		const host = state.hostStatus;
		const details: string[] = [];
		let label: string;
		if (host.kind === "retry") {
			const remaining = host.remainingSeconds !== undefined
				? Math.max(0, Math.round(host.remainingSeconds))
				: host.retryAt !== undefined
					? Math.max(0, Math.ceil((host.retryAt - now) / 1_000))
					: undefined;
			const hasCount = host.attempt !== undefined && host.maxAttempts !== undefined && host.maxAttempts > 0;
			label = hasCount
				? `Retrying (${host.attempt}/${host.maxAttempts})…`
				: host.message
					? withEllipsis(host.message)
					: "Retrying…";
			if (remaining !== undefined && remaining > 0) details.push(`in ${remaining}s`);
			if (host.cancelHint) details.push(oneLine(host.cancelHint));
			else if (hasCount || !host.message) details.push("esc to cancel");
		} else {
			const fallback = host.kind === "compaction" ? "Auto-compacting" : "Summarizing branch";
			label = withEllipsis(host.message || fallback);
			if (host.cancelHint) details.push(oneLine(host.cancelHint));
			else details.push("esc to cancel");
		}
		if (state.tokens.shown > 0) details.push(`↓ ${formatCount(state.tokens.shown)} tokens`);
		const elapsed = state.requestStartedAt !== undefined ? Math.max(0, now - state.requestStartedAt) : 0;
		if (elapsed > SHOW_TIMER_AFTER_MS) details.push(formatActivityDuration(elapsed));
		return `${palette.verb}${label}${ANSI_RESET}${details.length > 0 ? `${palette.status} (${details.join(" · ")})${ANSI_RESET}` : ""}`;
	}
	const status: string[] = [];
	if (state.thinking?.kind === "thinking") status.push(`thinking${effort && effort !== "off" ? ` with ${oneLine(effort)} effort` : ""}`);
	else if (state.thinking?.kind === "thought" && state.thinking.expiresAt > now) status.push(`thought for ${Math.max(1, Math.round(state.thinking.durationMs / 1_000))}s`);
	if (state.tokens.shown > 0) status.push(`↓ ${formatCount(state.tokens.shown)} tokens`);
	const elapsed = Math.max(0, now - (state.requestStartedAt ?? state.turnStartedAt ?? now));
	if (elapsed > SHOW_TIMER_AFTER_MS || status.length > 0) status.push(formatActivityDuration(elapsed));
	const activeTask = activeTaskLabel(state);
	const nextPending = nextPendingTaskLabel(state);
	const workingMsg = state.workingMessage ? clipSummary(state.workingMessage, 56) : undefined;
	const headline = activeTask
		? withEllipsis(clipSummary(activeTask, 56))
		: workingMsg
			? withEllipsis(workingMsg)
			: withEllipsis(state.verb);
	const statusPart = status.length > 0 ? `${palette.status} (${status.join(" · ")})${ANSI_RESET}` : "";
	const primary = `${palette.verb}${headline}${ANSI_RESET}${statusPart}`;
	const subline = nextPending
		? `Next: ${clipSummary(nextPending, 52)}`
		: !activeTask && !workingMsg && state.thinkingHeading
			? clipSummary(state.thinkingHeading, 56)
			: undefined;
	return subline ? `${primary}\n${palette.status}  └ ${subline}${ANSI_RESET}` : primary;
}
