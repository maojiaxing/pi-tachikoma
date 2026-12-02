/** The agent list below the editor. Rendering is a pure function of the snapshot. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { AgentView, SuiteSnapshot } from "../../contracts.ts";
import { renderWorktreeBadge } from "../worktree/details.ts";
import { buildWorktreeView } from "../worktree/view.ts";
import { agentMetrics, padToWidth, stateGlyph } from "./glyphs.ts";

export const PANEL_ROW_LIMIT = 8;
/** A failed or stopped agent keeps its row this long; a completed one leaves at once. */
export const PANEL_LINGER_MS = 30_000;
const NAME_COLUMN_WIDTH = 14;

export interface PanelView {
	snapshot: SuiteSnapshot;
	showIdle?: boolean;
	now: number;
	frame: number;
	focused: boolean;
	selectedId?: string;
}

function isShown(agent: AgentView, now: number): boolean {
	if (agent.backend !== "in-process") return false;
	if (agent.state === "completed") return false;
	if (agent.state === "failed" || agent.state === "stopped") return agent.endedAt !== undefined && now - agent.endedAt < PANEL_LINGER_MS;
	return true;
}

/** Rows in display order: each agent is followed by its own agents. Running rows are kept when the list is cut. */
export function panelRows(snapshot: SuiteSnapshot, now: number, showIdle = false): AgentView[] {
	const candidates = snapshot.agents.filter((agent) => isShown(agent, now));
	const teammates = candidates.filter((agent) => agent.kind === "teammate");
	const hideIdle = !showIdle && teammates.length > 0 && teammates.every((agent) => agent.state === "idle" && agent.idleSince !== undefined && now - agent.idleSince >= PANEL_LINGER_MS);
	const shown = candidates.filter((agent) => !hideIdle || agent.kind !== "teammate");
	const ids = new Set(shown.map((agent) => agent.id));
	const ordered: AgentView[] = [];
	const visit = (parentId: string | undefined): void => {
		for (const agent of shown) {
			if ((agent.parentId && ids.has(agent.parentId) ? agent.parentId : undefined) !== parentId) continue;
			ordered.push(agent);
			visit(agent.id);
		}
	};
	visit(undefined);
	return ordered;
}

function describe(agent: AgentView, now: number): string {
	const parts = [agent.definitionName === agent.name ? "" : agent.definitionName];
	if (agent.state === "failed") parts.push(`failed${agent.error ? `: ${agent.error.split("\n")[0]}` : ""}`);
	else if (agent.state === "starting" || agent.state === "running") parts.push(agent.activity ?? agent.description);
	else parts.push(agent.state);
	return [...parts.filter(Boolean), ...agentMetrics(agent, now)].join(" · ");
}

export function renderAgentPanel(view: PanelView, theme: Theme, width: number): string[] {
	const rows = panelRows(view.snapshot, view.now, view.showIdle);
	if (!rows.length) return [];
	const idle = rows.filter((agent) => agent.kind === "teammate" && agent.state === "idle");
	const folded = !view.showIdle && idle.length >= 3;
	const shown = folded ? rows.filter((agent) => !idle.includes(agent)) : rows;
	const visible = shown.slice(0, PANEL_ROW_LIMIT);
	const lines = [`  ${theme.fg("accent", "●")} main`];
	for (const agent of visible) {
		const cursor = view.focused && agent.id === view.selectedId ? theme.fg("accent", "❯ ") : "  ";
		const indent = agent.parentId && rows.some((row) => row.id === agent.parentId) ? "└ " : "";
		const hidden = agent.descendantCount && !rows.some((row) => row.parentId === agent.id) ? theme.fg("dim", ` (+${agent.descendantCount})`) : "";
		const name = padToWidth(`${indent ? theme.fg("dim", indent) : ""}${agent.name}`, NAME_COLUMN_WIDTH);
		const badge = agent.worktree ? renderWorktreeBadge(buildWorktreeView(agent.worktree)) : "";
		lines.push(`${cursor}${stateGlyph(agent.state, view.frame, theme)} ${name}${badge ? ` ${theme.fg("dim", badge)}` : ""} ${theme.fg("dim", describe(agent, view.now))}${hidden}`);
	}
	if (folded) lines.push(theme.fg("muted", `  ◌ ${idle.length} idle teammates · ↓ expand`));
	if (shown.length > visible.length) lines.push(theme.fg("dim", `  … ${shown.length - visible.length} more · /list-agents shows all`));
	lines.push(theme.fg("dim", view.focused ? "  ↑↓ select · ⏎ open · x stop · esc back" : "  ↓ select"));
	return lines.map((line) => truncateToWidth(line, width));
}
