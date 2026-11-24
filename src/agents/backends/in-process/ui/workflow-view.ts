/**
 * `/workflows` in the initiating terminal, Herdr parents included: runs, a run's phases, a phase's agents and
 * one agent, laid out as in Claude Code's workflow progress view.
 */
import { readFileSync } from "node:fs";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { AgentState } from "../../../contracts.ts";
import { isWorkflowFinished, type WorkflowAgentRecord, type WorkflowRecord, type WorkflowState } from "../../../domain/workflow/run-record.ts";
import { formatDuration, formatTokens, padToWidth, stateGlyph, usageParts, wrapText } from "./glyphs.ts";
import { toolSubject } from "./transcript-viewer.ts";

/** From this many agents on, the progress line carries a warning, as in Claude Code. */
const LARGE_WORKFLOW_AGENTS = 25;
const FILTERS = ["all", "running", "failed", "completed"] as const;
const LOG_LINES = 5;
const PREVIEW_LINES = 3;
const RECENT_TOOL_CALLS = 5;
const LABEL_COLUMN_LIMIT = 34;
const SPINNER_INTERVAL_MS = 100;
const DEFAULT_TERMINAL_ROWS = 30;

type Level = "runs" | "run" | "phase" | "agent";
type Filter = typeof FILTERS[number];

export interface WorkflowViewActions {
	list(): WorkflowRecord[];
	pause(id: string): void;
	resume(id: string): void;
	stop(id: string): Promise<unknown>;
	stopAgent(id: string, index: number): void;
	restartAgent(id: string, index: number): void;
	save(id: string): Promise<void>;
}

export interface WorkflowViewOptions {
	theme: Theme;
	actions: WorkflowViewActions;
	onClose(): void;
	now?: () => number;
	terminalRows?: () => number;
}

function isDone(call: WorkflowAgentRecord): boolean {
	return call.state === "completed" || call.state === "replayed";
}

function matchesFilter(call: WorkflowAgentRecord, filter: Filter): boolean {
	if (filter === "running") return call.state === "running" || call.state === "queued";
	if (filter === "failed") return call.state === "failed" || call.state === "stopped";
	return filter === "all" || isDone(call);
}

/** The agent-state glyphs stand for the workflow states that mean the same. */
function callGlyph(call: WorkflowAgentRecord, frame: number, theme: Theme): string {
	const state: AgentState = call.state === "queued" ? "idle" : call.state === "replayed" ? "completed" : call.state;
	return stateGlyph(state, frame, theme);
}

function runGlyph(state: WorkflowState, frame: number, theme: Theme): string {
	return stateGlyph(state === "paused" ? "interrupted" : state === "stopping" ? "running" : state, frame, theme);
}

function phaseGlyph(calls: WorkflowAgentRecord[], frame: number, theme: Theme): string {
	if (calls.some((call) => call.state === "running")) return stateGlyph("running", frame, theme);
	if (calls.some((call) => call.state === "failed")) return stateGlyph("failed", frame, theme);
	return stateGlyph(calls.length && calls.every(isDone) ? "completed" : "idle", frame, theme);
}

/** `running · 12/40 agents · 210k tokens · 1m12s · ⚠ Large workflow`. Without a time, the elapsed part is left out. */
function progress(run: WorkflowRecord, now: number | undefined): string {
	const tokens = run.agents.reduce((total, call) => total + call.tokenCount, 0);
	return [
		run.state, `${run.agents.filter(isDone).length}/${run.agents.length} agents`, tokens ? `${formatTokens(tokens)} tokens` : "",
		now === undefined ? "" : formatDuration((run.endedAt ?? now) - run.startedAt), run.agents.length > LARGE_WORKFLOW_AGENTS ? "⚠ Large workflow" : "",
	].filter(Boolean).join(" · ");
}

/** One line per run. The widget above the editor is redrawn only when a run changes, so it passes no time. */
export function workflowSummary(run: WorkflowRecord, width: number, now?: number): string {
	return truncateToWidth(`${run.meta.name} · ${progress(run, now)}`, width);
}

/** The tool calls in an agent's saved conversation, oldest first. The file may not exist yet, or end in a half-written line. */
function toolCalls(transcriptFile: string | undefined): string[] {
	if (!transcriptFile) return [];
	let text: string;
	try { text = readFileSync(transcriptFile, "utf8"); }
	catch { return []; }
	const calls: string[] = [];
	for (const line of text.split("\n")) {
		let entry: { message?: { role?: unknown; content?: unknown } };
		try { entry = JSON.parse(line); }
		catch { continue; }
		if (entry?.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
		for (const part of entry.message.content) if (part?.type === "toolCall" && typeof part.name === "string") calls.push(`${part.name}${toolSubject(part.arguments)}`);
	}
	return calls;
}

function resultText(call: WorkflowAgentRecord): string {
	if (call.error) return call.error;
	if (call.result === undefined) return call.state === "running" || call.state === "queued" ? "(not returned yet)" : "(no result)";
	return typeof call.result === "string" ? call.result : JSON.stringify(call.result, undefined, 2);
}

export class WorkflowView {
	private level: Level = "runs";
	private selected = 0;
	private runId: string | undefined;
	private phase: string | undefined;
	private agentIndex: number | undefined;
	private filter: Filter = "all";
	private expanded = false;
	private scroll = 0;
	/** With a single run the list of runs is skipped, as in Claude Code; this records that the choice was made. */
	private opened = false;
	private readonly options: WorkflowViewOptions;

	constructor(options: WorkflowViewOptions) {
		this.options = options;
	}

	invalidate(): void {}

	private run(): WorkflowRecord | undefined {
		return this.options.actions.list().find((run) => run.id === this.runId);
	}

	private phases(run: WorkflowRecord): string[] {
		return [...new Set([...run.meta.phases, ...run.agents.map((call) => call.phase)])];
	}

	private calls(run: WorkflowRecord): WorkflowAgentRecord[] {
		return run.agents.filter((call) => call.phase === this.phase && matchesFilter(call, this.filter));
	}

	private enter(level: Level): void {
		this.level = level;
		this.selected = 0;
		this.scroll = 0;
		this.expanded = false;
	}

	/** Leaves the list of runs when there is exactly one, and returns to it when the open run is gone. */
	private settle(): void {
		const runs = this.options.actions.list();
		if (!this.opened && runs.length === 1) {
			this.opened = true;
			this.runId = runs[0].id;
			this.level = "run";
		}
		if (this.level !== "runs" && !this.run()) this.enter("runs");
	}

	handleInput(key: string): void {
		this.settle();
		const runs = this.options.actions.list();
		const run = this.level === "runs" ? runs[Math.min(this.selected, runs.length - 1)] : this.run();
		const calls = run && this.level === "phase" ? this.calls(run) : [];
		const call = this.level === "agent" ? run?.agents[this.agentIndex ?? -1] : calls[this.selected];
		const rowCount = this.level === "runs" ? runs.length : this.level === "run" && run ? this.phases(run).length : calls.length;
		if (matchesKey(key, "escape") || matchesKey(key, "left")) {
			if (this.level === "agent") this.enter("phase");
			else if (this.level === "phase") this.enter("run");
			else if (this.level === "run" && runs.length > 1) this.enter("runs");
			else this.options.onClose();
		} else if (matchesKey(key, "up") && this.level !== "agent") this.selected = Math.max(0, this.selected - 1);
		else if (matchesKey(key, "down") && this.level !== "agent") this.selected = Math.max(0, Math.min(rowCount - 1, this.selected + 1));
		else if (matchesKey(key, "enter") || matchesKey(key, "right")) {
			if (this.level === "runs" && run) { this.opened = true; this.runId = run.id; this.enter("run"); }
			else if (this.level === "run" && run && rowCount) { this.phase = this.phases(run)[this.selected]; this.enter("phase"); }
			else if (this.level === "phase" && call) { this.agentIndex = call.index; this.enter("agent"); }
			else if (this.level === "agent" && matchesKey(key, "enter")) { this.expanded = !this.expanded; this.scroll = 0; }
		} else if (key === "f" && this.level === "phase") {
			this.filter = FILTERS[(FILTERS.indexOf(this.filter) + 1) % FILTERS.length];
			this.selected = 0;
		} else if (key === "j" && this.level === "agent") this.scroll++;
		else if (key === "k" && this.level === "agent") this.scroll = Math.max(0, this.scroll - 1);
		else if (key === "p" && run && !isWorkflowFinished(run.state)) {
			if (run.state === "paused") this.options.actions.resume(run.id);
			else this.options.actions.pause(run.id);
		} else if (key === "x" && run && !isWorkflowFinished(run.state)) {
			// On an agent the key stops that agent; with the focus on the run it stops the whole workflow.
			if (call) this.options.actions.stopAgent(run.id, call.index);
			else if (this.level === "runs" || this.level === "run") void this.options.actions.stop(run.id);
		} else if (key === "r" && run && call?.state === "running") this.options.actions.restartAgent(run.id, call.index);
		else if (key === "s" && run && (this.level === "runs" || this.level === "run")) void this.options.actions.save(run.id);
	}

	render(width: number): string[] {
		this.settle();
		const now = (this.options.now ?? Date.now)();
		const frame = Math.floor(now / SPINNER_INTERVAL_MS);
		const run = this.run();
		const lines = this.level === "runs" || !run ? this.renderRuns(now, frame)
			: this.level === "run" ? this.renderRun(run, now, frame)
				: this.level === "phase" ? this.renderPhase(run, now, frame)
					: this.renderAgent(run, width);
		return lines.map((line) => truncateToWidth(line, Math.max(1, width)));
	}

	private cursor(index: number): string {
		return index === this.selected ? this.options.theme.fg("accent", "❯ ") : "  ";
	}

	private renderRuns(now: number, frame: number): string[] {
		const { theme, actions } = this.options;
		const runs = actions.list();
		if (!runs.length) return [theme.fg("accent", "Workflows"), "  No workflow runs.", "", theme.fg("dim", "esc close")];
		this.selected = Math.min(this.selected, runs.length - 1);
		const nameWidth = Math.max(...runs.map((run) => visibleWidth(run.meta.name)));
		return [
			theme.fg("accent", "Workflows"),
			...runs.map((run, index) => `${this.cursor(index)}${runGlyph(run.state, frame, theme)} ${padToWidth(run.meta.name, nameWidth)}  ${theme.fg("dim", progress(run, now))}`),
			"",
			theme.fg("dim", "↑↓ select · ⏎/→ open · p pause/resume · x stop · s save as command · esc close"),
		];
	}

	private renderRun(run: WorkflowRecord, now: number, frame: number): string[] {
		const { theme } = this.options;
		const phases = this.phases(run);
		this.selected = Math.max(0, Math.min(this.selected, phases.length - 1));
		const nameWidth = Math.max(5, ...phases.map((phase) => visibleWidth(phase)));
		const lines = [
			`${theme.fg("accent", run.meta.name)}${run.meta.description ? ` · ${run.meta.description}` : ""}`,
			`${runGlyph(run.state, frame, theme)} ${progress(run, now)}`,
			...run.logs.slice(-LOG_LINES).map((log) => theme.fg("dim", `  ${log.text.split("\n")[0]}`)),
			"",
		];
		if (phases.length) lines.push(theme.fg("dim", `    ${padToWidth("Phase", nameWidth)}     done  running  failed`));
		else lines.push(theme.fg("dim", "  (no agents yet)"));
		phases.forEach((phase, index) => {
			const calls = run.agents.filter((call) => call.phase === phase);
			const count = (states: string[]): string => String(calls.filter((call) => states.includes(call.state)).length || "");
			lines.push(`${this.cursor(index)}${phaseGlyph(calls, frame, theme)} ${padToWidth(phase, nameWidth)}  ${`${calls.filter(isDone).length}/${calls.length}`.padStart(7)}  ${count(["running"]).padStart(7)}  ${count(["failed"]).padStart(6)}`);
		});
		const close = this.options.actions.list().length > 1 ? "esc/← back" : "esc close";
		const control = isWorkflowFinished(run.state) ? "" : `p ${run.state === "paused" ? "resume" : "pause"} · x stop run · `;
		lines.push("", theme.fg("dim", `↑↓ select · ⏎/→ open · ${control}s save as command · ${close}`));
		return lines;
	}

	private renderPhase(run: WorkflowRecord, now: number, frame: number): string[] {
		const { theme } = this.options;
		const all = run.agents.filter((call) => call.phase === this.phase);
		const calls = this.calls(run);
		this.selected = Math.max(0, Math.min(this.selected, calls.length - 1));
		const label = (call: WorkflowAgentRecord): string => `${call.label}${call.attempts > 1 ? ` (retry ${call.attempts - 1})` : ""}`;
		const labelWidth = Math.min(LABEL_COLUMN_LIMIT, Math.max(0, ...calls.map((call) => visibleWidth(label(call)))));
		const describe = (call: WorkflowAgentRecord): string => [
			call.options.agentType ?? "",
			call.state === "failed" ? `failed${call.error ? `: ${call.error.split("\n")[0]}` : ""}` : call.state === "running" || call.state === "completed" ? "" : call.state,
			...usageParts({ toolCount: call.toolCount, tokenCount: call.tokenCount, durationMs: call.startedAt === undefined ? undefined : (call.endedAt ?? now) - call.startedAt }),
		].filter(Boolean).join(" · ");
		return [
			`${theme.fg("accent", `${run.meta.name} › ${this.phase}`)}  ${theme.fg("dim", `filter: ${this.filter} · ${all.filter(isDone).length}/${all.length}`)}`,
			...(calls.length ? calls.map((call, index) => `${this.cursor(index)}${callGlyph(call, frame, theme)} ${padToWidth(truncateToWidth(label(call), labelWidth), labelWidth)}  ${theme.fg("dim", describe(call))}`)
				: [theme.fg("dim", `  (no ${this.filter === "all" ? "" : `${this.filter} `}agents)`)]),
			"",
			theme.fg("dim", `↑↓ select · ⏎/→ details · f filter · ${isWorkflowFinished(run.state) ? "" : "x stop agent · r restart · "}esc/← back`),
		];
	}

	private renderAgent(run: WorkflowRecord, width: number): string[] {
		const { theme } = this.options;
		const call = run.agents[this.agentIndex ?? -1];
		if (!call) return [theme.fg("accent", run.meta.name), "  No agent details.", "", theme.fg("dim", "esc/← back")];
		const textWidth = Math.max(1, width - 2);
		const section = (title: string, text: string, limit: number): string[] => {
			const wrapped = wrapText(text.trim() || "(empty)", textWidth);
			const shown = this.expanded ? wrapped : wrapped.slice(0, limit);
			const more = wrapped.length - shown.length;
			return [theme.fg("muted", title), ...shown.map((line) => `  ${line}`), ...(more ? [theme.fg("dim", `  … +${more} lines`)] : [])];
		};
		const calls = toolCalls(call.transcriptFile);
		const recent = this.expanded ? calls : calls.slice(-RECENT_TOOL_CALLS);
		const body = [
			...section("Prompt", call.prompt, PREVIEW_LINES),
			theme.fg("muted", `Tool calls${calls.length > recent.length ? ` (last ${recent.length} of ${calls.length})` : ""}`),
			...(recent.length ? recent.map((line) => theme.fg("dim", `  ⎿ ${line}`)) : [theme.fg("dim", call.state === "running" || call.state === "queued" ? "  (none yet)" : "  (none)")]),
			...section("Result", resultText(call), PREVIEW_LINES),
		];
		const rows = Math.max(1, (this.options.terminalRows?.() ?? DEFAULT_TERMINAL_ROWS) - 4);
		this.scroll = Math.max(0, Math.min(this.scroll, body.length - rows));
		const attempt = call.attempts > 1 ? ` · attempt ${call.attempts}` : "";
		return [
			`${theme.fg("accent", `${run.meta.name} › ${call.phase} › ${call.label}`)}  ${theme.fg("dim", `${call.state}${attempt}`)}`,
			...body.slice(this.scroll, this.scroll + rows),
			"",
			theme.fg("dim", `⏎ ${this.expanded ? "collapse" : "expand"} · j/k scroll · ${isWorkflowFinished(run.state) ? "" : "x stop · r restart · "}esc/← back`),
		];
	}
}
