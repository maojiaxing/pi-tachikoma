/** Glyphs and number formats shared by this backend's views. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { AgentState, AgentView } from "../../../contracts.ts";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function stateGlyph(state: AgentState, frame: number, theme: Theme): string {
	if (state === "starting" || state === "running") return theme.fg("accent", SPINNER_FRAMES[frame % SPINNER_FRAMES.length]);
	if (state === "idle") return theme.fg("muted", "◌");
	if (state === "interrupted") return theme.fg("warning", "⏸");
	if (state === "completed") return theme.fg("success", "✔");
	if (state === "failed") return theme.fg("error", "✗");
	return theme.fg("muted", "■");
}

export function stateLabel(state: AgentState): string {
	return { starting: "启动中", running: "运行中", idle: "空闲", interrupted: "已中断", completed: "已完成", failed: "失败", stopped: "已停止" }[state];
}

export function formatDuration(durationMs: number): string {
	const seconds = Math.max(0, Math.floor(durationMs / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

export function formatTokens(tokenCount: number): string {
	if (tokenCount < 1000) return String(tokenCount);
	return `${(tokenCount / 1000).toFixed(tokenCount < 100_000 ? 1 : 0)}k`;
}

/** Counts and elapsed time of an agent, leaving out what is still zero. */
export function agentMetrics(agent: AgentView, now: number): string[] {
	const metrics: string[] = [];
	if (agent.toolCount) metrics.push(`${agent.toolCount} 工具`);
	if (agent.tokenCount) metrics.push(formatTokens(agent.tokenCount));
	metrics.push(formatDuration((agent.endedAt ?? now) - agent.startedAt));
	return metrics;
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
