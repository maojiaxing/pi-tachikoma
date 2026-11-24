/** The /tasks view: every background entry of the conversation, whichever backend runs it. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { AgentView, SuiteSnapshot } from "../../../contracts.ts";
import { agentMetrics, padToWidth, stateGlyph } from "./glyphs.ts";

const NAME_COLUMN_WIDTH = 16;
const FINISHED_STATES = ["completed", "failed", "stopped"];

export type BackgroundListResult = { open: string } | undefined;

export interface BackgroundListOptions {
	theme: Theme;
	snapshot: () => SuiteSnapshot;
	onStop: (agentId: string) => void;
	onDismiss: (agentId: string) => void;
	onClose: (result: BackgroundListResult) => void;
}

function isFinished(agent: AgentView): boolean {
	return FINISHED_STATES.includes(agent.state);
}

/** Running entries first, each group oldest first. */
export function backgroundEntries(snapshot: SuiteSnapshot): AgentView[] {
	return [...snapshot.agents.filter((agent) => !isFinished(agent)), ...snapshot.agents.filter(isFinished)];
}

function describe(agent: AgentView): string {
	const kind = agent.kind === "workflow-agent" ? "workflow agent" : agent.kind;
	const where = agent.backend === "herdr" ? "Herdr terminal" : agent.definitionName;
	const state = agent.state === "running" || agent.state === "starting" ? agent.activity : agent.state;
	return [kind, where, state].filter(Boolean).join(" · ");
}

export function renderBackgroundList(snapshot: SuiteSnapshot, selectedId: string | undefined, frame: number, theme: Theme, width: number): string[] {
	const entries = backgroundEntries(snapshot);
	const lines = [theme.fg("accent", "Background tasks")];
	if (!entries.length) lines.push(theme.fg("dim", "  No background tasks in this session"));
	let section: string | undefined;
	for (const agent of entries) {
		const heading = isFinished(agent) ? "Finished" : "Running";
		if (heading !== section) lines.push(theme.fg("muted", `  ${section = heading}`));
		const cursor = agent.id === selectedId ? theme.fg("accent", "❯ ") : "  ";
		const metrics = agentMetrics(agent, Date.now()).join(" · ");
		lines.push(`${cursor}${stateGlyph(agent.state, frame, theme)} ${padToWidth(agent.name, NAME_COLUMN_WIDTH)} ${theme.fg("dim", `${describe(agent)} · ${metrics}`)}`);
	}
	lines.push(theme.fg("dim", "↑↓ select · ⏎ open · x stop or dismiss · esc close"));
	return lines.map((line) => truncateToWidth(line, width));
}

export class BackgroundList implements Component {
	private readonly options: BackgroundListOptions;
	private selectedId: string | undefined;
	private frame = 0;

	constructor(options: BackgroundListOptions) {
		this.options = options;
		this.selectedId = backgroundEntries(options.snapshot())[0]?.id;
	}

	/** Advances the spinner; called by the owner's clock. */
	tick(): void {
		this.frame++;
	}

	render(width: number): string[] {
		const entries = backgroundEntries(this.options.snapshot());
		if (!entries.some((agent) => agent.id === this.selectedId)) this.selectedId = entries[0]?.id;
		return renderBackgroundList(this.options.snapshot(), this.selectedId, this.frame, this.options.theme, width);
	}

	handleInput(data: string): void {
		const entries = backgroundEntries(this.options.snapshot());
		const index = entries.findIndex((agent) => agent.id === this.selectedId);
		const selected = entries[index];
		if (matchesKey(data, "escape")) this.options.onClose(undefined);
		else if (matchesKey(data, "up")) this.selectedId = entries[Math.max(0, index - 1)]?.id;
		else if (matchesKey(data, "down")) this.selectedId = entries[Math.min(entries.length - 1, index + 1)]?.id;
		else if (matchesKey(data, "enter") && selected) this.options.onClose({ open: selected.id });
		else if (data === "x" && selected) {
			if (isFinished(selected)) this.options.onDismiss(selected.id);
			else this.options.onStop(selected.id);
		}
	}

	invalidate(): void {}
}
