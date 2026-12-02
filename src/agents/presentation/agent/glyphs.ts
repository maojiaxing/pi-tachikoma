/** Glyphs and number formats shared by this backend's views. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { AgentState, AgentView } from "../../contracts.ts";

const STATUS_RUNNING_ANSI = "\x1b[38;2;255;255;255m"; // #FFFFFF
const STATUS_SUCCESS_ANSI = "\x1b[38;2;22;163;74m"; // #16A34A
const STATUS_ERROR_ANSI = "\x1b[38;2;255;107;128m"; // #FF6B80

export function stateGlyph(state: AgentState, frame: number, theme: Theme): string {
	if (state === "starting" || state === "running") return Math.abs(Math.trunc(frame)) % 2 === 0 ? `${STATUS_RUNNING_ANSI}●\x1b[39m` : " ";
	if (state === "idle") return theme.fg("muted", "◌");
	if (state === "interrupted") return theme.fg("warning", "⏸");
	if (state === "completed") return `${STATUS_SUCCESS_ANSI}✔\x1b[39m`;
	if (state === "failed") return `${STATUS_ERROR_ANSI}✗\x1b[39m`;
	return theme.fg("muted", "■");
}

export function formatDuration(durationMs: number): string {
	const seconds = Math.max(0, Math.floor(durationMs / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

export function formatTokens(tokenCount: number): string {
	if (tokenCount >= 1_000_000) return `${(tokenCount / 1_000_000).toFixed(1)}M`;
	if (tokenCount < 1000) return String(tokenCount);
	return `${(tokenCount / 1000).toFixed(tokenCount < 100_000 ? 1 : 0)}k`;
}

/** Counts leaving out what is zero or unknown: `12 tool calls`, `18.4k tokens`, `42s`. */
export function usageParts(usage: { toolCount?: number; tokenCount?: number; durationMs?: number }): string[] {
	const parts: string[] = [];
	if (usage.toolCount) parts.push(`${usage.toolCount} tool call${usage.toolCount === 1 ? "" : "s"}`);
	if (usage.tokenCount) parts.push(`${formatTokens(usage.tokenCount)} tokens`);
	if (usage.durationMs !== undefined) parts.push(formatDuration(usage.durationMs));
	return parts;
}

export function usageSummary(usage: { toolCount?: number; tokenCount?: number; durationMs?: number }): string {
	return usageParts(usage).join(" · ");
}

/** Counts and elapsed time of an agent. */
export function agentMetrics(agent: AgentView, now: number): string[] {
	return usageParts({ toolCount: agent.toolCount, tokenCount: agent.tokenCount, durationMs: (agent.endedAt ?? now) - agent.startedAt });
}

export function padToWidth(text: string, width: number): string {
	return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
}

/** Breaks plain text into lines no wider than the given number of columns. */
export function wrapText(text: string, width: number): string[] {
	const lines: string[] = [];
	for (const paragraph of text.split("\n")) {
		let line = "";
		let lineWidth = 0;
		for (const character of paragraph) {
			const characterWidth = visibleWidth(character);
			if (lineWidth + characterWidth > width && line) {
				lines.push(line);
				line = "";
				lineWidth = 0;
			}
			line += character;
			lineWidth += characterWidth;
		}
		lines.push(line);
	}
	return lines;
}
