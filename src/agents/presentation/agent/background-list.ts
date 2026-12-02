/** Background navigation only. /tasks keeps its separate team task-board component. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { AgentView, SuiteSnapshot } from "../../contracts.ts";
import type { WorkflowView } from "../workflow/view-model.ts";
import { formatCompactTokens, formatWorkflowDuration } from "../workflow/card.ts";
import { buildWorktreeView } from "../worktree/view.ts";
import { renderWorktreeBadge } from "../worktree/details.ts";
import { agentMetrics, padToWidth, stateGlyph } from "./glyphs.ts";

const NAME_COLUMN_WIDTH = 16;
const FINISHED_STATES = ["completed", "failed", "stopped"];
export type BackgroundListResult = { open: string } | { workflow: string } | undefined;
export interface BackgroundListOptions {
	theme: Theme;
	snapshot: () => SuiteSnapshot;
	workflows?: () => readonly WorkflowView[];
	selectedId?: string;
	onStop: (agentId: string) => void;
	onDismiss: (agentId: string) => void;
	onStopWorkflow?: (runId: string) => void;
	onSelection?: (id: string | undefined) => void;
	onClose: (result: BackgroundListResult) => void;
}
export type BackgroundItem = { readonly kind: "agent"; readonly id: string; readonly agent: AgentView; readonly finished: boolean }
	| { readonly kind: "workflow"; readonly id: string; readonly workflow: WorkflowView; readonly finished: boolean };
function isFinished(agent: AgentView): boolean { return FINISHED_STATES.includes(agent.state); }
/** Compatibility for callers which need just the backend agents. */
export function backgroundEntries(snapshot: SuiteSnapshot): AgentView[] {
	return [...snapshot.agents.filter((agent) => !isFinished(agent)), ...snapshot.agents.filter(isFinished)];
}
export function backgroundItems(snapshot: SuiteSnapshot, workflows: readonly WorkflowView[] = []): BackgroundItem[] {
	const items: BackgroundItem[] = [...snapshot.agents.map((agent) => ({ kind: "agent" as const, id: agent.id, agent, finished: isFinished(agent) })),
		...workflows.map((workflow) => ({ kind: "workflow" as const, id: "workflow:" + workflow.id, workflow, finished: FINISHED_STATES.includes(workflow.state) }))];
	return [...items.filter((item) => !item.finished), ...items.filter((item) => item.finished)];
}
function describe(agent: AgentView): string {
	const kind = agent.kind === "workflow-agent" ? "workflow agent" : agent.kind;
	const where = agent.backend === "herdr" ? `${agent.definitionName} (legacy)` : agent.definitionName;
	const state = agent.state === "running" || agent.state === "starting" ? agent.activity : agent.state;
	return [kind, where, state].filter(Boolean).join(" · ");
}
export function renderBackgroundList(snapshot: SuiteSnapshot, selectedId: string | undefined, frame: number, theme: Theme, width: number,
	workflows: readonly WorkflowView[] = [], now = Date.now()): string[] {
	const entries = backgroundItems(snapshot, workflows);
	const lines = [theme.fg("accent", "Background tasks")];
	if (!entries.length) lines.push(theme.fg("dim", "  No background tasks in this session"));
	let section: string | undefined;
	for (const item of entries) {
		const heading = item.finished ? "Finished" : "Running";
		if (heading !== section) lines.push(theme.fg("muted", `  ${section = heading}`));
		const cursor = item.id === selectedId ? theme.fg("accent", "❯ ") : "  ";
		if (item.kind === "agent") {
			const agent = item.agent;
			const metrics = agentMetrics(agent, now).join(" · ");
			const badge = agent.worktree ? renderWorktreeBadge(buildWorktreeView(agent.worktree)) : "";
			// Identity/workspace precedes optional stats so a narrow row still discloses its isolation.
			lines.push(`${cursor}${stateGlyph(agent.state, frame, theme)} ${padToWidth(agent.name, NAME_COLUMN_WIDTH)} ${badge}${badge ? " · " : ""}${theme.fg("dim", `${describe(agent)} · ${metrics}`)}`);
		} else {
			const run = item.workflow;
			const workflowState = run.state === "running" || run.state === "stopping" ? "running"
				: run.state === "paused" ? "interrupted"
					: run.state === "completed" ? "completed"
						: run.state === "failed" ? "failed" : "stopped";
			lines.push(`${cursor}${stateGlyph(workflowState, frame, theme)} ${padToWidth(run.name, NAME_COLUMN_WIDTH)} ${theme.fg("dim", `workflow · ${run.state} · ${run.counts.done}/${run.counts.total} agents · ${formatCompactTokens(run.tokenCount)} tokens · ${formatWorkflowDuration(run.timing.activeMs ?? run.timing.elapsedMs)}`)}`);
		}
	}
	const selected = entries.find((item) => item.id === selectedId);
	const action = selected?.kind === "workflow" ? selected.workflow.capabilities.stopWorkflow ? " · x stop workflow" : "" : " · x stop or dismiss";
	lines.push(theme.fg("dim", `↑↓ select · ⏎ open${action} · esc close`));
	return lines.map((line) => truncateToWidth(line, width));
}
export class BackgroundList implements Component {
	private readonly options: BackgroundListOptions;
	private selectedId: string | undefined;
	private frame = 0;
	constructor(options: BackgroundListOptions) {
		this.options = options;
		const items = this.items();
		this.selectedId = items.some((item) => item.id === options.selectedId) ? options.selectedId : items[0]?.id;
	}
	private items(): BackgroundItem[] { return backgroundItems(this.options.snapshot(), this.options.workflows?.()); }
	getSelection(): string | undefined { return this.selectedId; }
	tick(): void { this.frame++; }
	render(width: number): string[] {
		const items = this.items();
		const selectedId = items.some((item) => item.id === this.selectedId) ? this.selectedId : items[0]?.id;
		return renderBackgroundList(this.options.snapshot(), selectedId, this.frame, this.options.theme, width, this.options.workflows?.());
	}
	handleInput(data: string): void {
		const entries = this.items();
		const index = Math.max(0, entries.findIndex((item) => item.id === this.selectedId));
		const selected = entries[index];
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.options.onClose(undefined);
		else if (matchesKey(data, "up")) this.selectedId = entries[Math.max(0, index - 1)]?.id;
		else if (matchesKey(data, "down")) this.selectedId = entries[Math.min(entries.length - 1, index + 1)]?.id;
		else if (matchesKey(data, "enter") && selected) this.options.onClose(selected.kind === "agent" ? { open: selected.agent.id } : { workflow: selected.workflow.id });
		else if (data === "x" && selected) {
			if (selected.kind === "workflow") { if (selected.workflow.capabilities.stopWorkflow) this.options.onStopWorkflow?.(selected.workflow.id); }
			else if (selected.finished) this.options.onDismiss(selected.agent.id);
			else this.options.onStop(selected.agent.id);
		}
		this.options.onSelection?.(this.selectedId);
	}
	invalidate(): void {}
}
