/** Three levels of workflow progress in the initiating terminal, including Herdr parents. */
import { readFileSync } from "node:fs";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { WorkflowRecord } from "../../../domain/workflow/run-record.ts";
import { wrapText } from "./glyphs.ts";

const STATE_LABEL = { running: "运行中", paused: "已暂停", stopping: "停止中", completed: "已完成", failed: "失败", stopped: "已停止" };
export function workflowSummary(run: WorkflowRecord, width: number): string {
	const completed = run.agents.filter((call) => ["completed", "replayed"].includes(call.state)).length;
	return truncateToWidth(`${run.meta.name} · ${STATE_LABEL[run.state]} · ${completed}/${run.agents.length}${run.agents.length > 25 ? " · Large workflow" : ""}`, width);
}
export interface WorkflowViewActions {
	list(): WorkflowRecord[];
	pause(id: string): void;
	resume(id: string): void;
	stop(id: string): Promise<unknown>;
	stopAgent(id: string, index: number): void;
	restartAgent(id: string, index: number): void;
	save(id: string): Promise<void>;
}
export class WorkflowView {
	private selected = 0;
	private level: "runs" | "phases" | "agents" | "detail" = "runs";
	private runId: string | undefined;
	private phase: string | undefined;
	private agentIndex: number | undefined;
	private filter = false;
	private scroll = 0;
	private readonly options: { theme: Theme; actions: WorkflowViewActions; onClose(): void };
	constructor(options: { theme: Theme; actions: WorkflowViewActions; onClose(): void }) { this.options = options; }
	invalidate(): void {}
	private run(): WorkflowRecord | undefined { return this.options.actions.list().find((run) => run.id === this.runId); }
	private phases(): string[] { const run = this.run(); return run ? [...new Set([...run.meta.phases, ...run.agents.map((agent) => agent.phase)])] : []; }
	private agents() { return this.run()?.agents.filter((agent) => (!this.phase || agent.phase === this.phase) && (!this.filter || ["running", "queued", "failed"].includes(agent.state))) ?? []; }
	handleInput(key: string): void {
		const runs = this.options.actions.list();
		const run = this.run();
		if (matchesKey(key, "escape") || matchesKey(key, "left")) {
			if (this.level === "runs") this.options.onClose();
			else { this.level = this.level === "detail" ? "agents" : this.level === "agents" ? "phases" : "runs"; this.selected = 0; this.scroll = 0; }
		} else if (matchesKey(key, "up")) this.selected = Math.max(0, this.selected - 1);
		else if (matchesKey(key, "down")) this.selected++;
		else if (matchesKey(key, "enter") || matchesKey(key, "right")) {
			if (this.level === "runs" && runs.length) { this.runId = runs[Math.min(this.selected, runs.length - 1)].id; this.level = "phases"; }
			else if (this.level === "phases") { this.phase = this.phases()[Math.min(this.selected, this.phases().length - 1)]; this.level = "agents"; }
			else if (this.level === "agents" && this.agents().length) { this.agentIndex = this.agents()[Math.min(this.selected, this.agents().length - 1)].index; this.level = "detail"; }
			this.selected = 0; this.scroll = 0;
		} else if (key === "f") { this.filter = !this.filter; this.selected = 0; }
		else if (key === "j" && this.level === "detail") this.scroll++;
		else if (key === "k" && this.level === "detail") this.scroll = Math.max(0, this.scroll - 1);
		else if (key === "p") { const chosen = run ?? runs[this.selected]; if (chosen?.state === "paused") this.options.actions.resume(chosen.id); else if (chosen) this.options.actions.pause(chosen.id); }
		else if (key === "x") {
			const call = this.level === "detail" ? run?.agents[this.agentIndex ?? -1] : this.agents()[this.selected];
			if (run && call && ["agents", "detail"].includes(this.level)) this.options.actions.stopAgent(run.id, call.index);
			else { const chosen = run ?? runs[this.selected]; if (chosen) void this.options.actions.stop(chosen.id); }
		} else if (key === "r" && run) {
			const call = this.level === "detail" ? run.agents[this.agentIndex ?? -1] : this.agents()[this.selected];
			if (call?.state === "running") this.options.actions.restartAgent(run.id, call.index);
		} else if (key === "s") { const chosen = run ?? runs[this.selected]; if (chosen) void this.options.actions.save(chosen.id); }
	}
	render(width: number): string[] {
		const run = this.run();
		let lines: string[];
		if (this.level === "runs") lines = this.options.actions.list().map((record) => workflowSummary(record, width - 2));
		else if (this.level === "phases" && run) lines = this.phases().map((phase) => `${phase} · ${run.agents.filter((agent) => agent.phase === phase).length} agents`);
		else if (this.level === "agents") lines = this.agents().map((agent) => `${agent.label} · ${agent.state} · ${agent.toolCount} 工具 · ${agent.tokenCount} tokens${agent.state === "replayed" ? " · 已复用结果" : ""}`);
		else {
			const agent = run?.agents[this.agentIndex ?? -1];
			let transcript = "";
			if (agent?.transcriptFile) { try { transcript = readFileSync(agent.transcriptFile, "utf8"); } catch { /* The live transcript may not exist yet. */ } }
			const text = agent ? `${agent.label} · ${agent.state}\n\n${agent.error ?? ""}\n${typeof agent.result === "string" ? agent.result : JSON.stringify(agent.result ?? null, undefined, 2)}\n\n${transcript}` : "暂无 agent 详情。";
			lines = wrapText(text, Math.max(1, width - 2)).slice(this.scroll, this.scroll + 25);
		}
		if (!lines.length) lines = ["暂无 workflow 运行。"];
		this.selected = Math.min(this.selected, lines.length - 1);
		const title = run && this.level !== "runs" ? workflowSummary(run, width) : "Workflows";
		return [this.options.theme.fg("accent", title), ...lines.map((line, index) => `${this.level !== "detail" && index === this.selected ? "❯" : " "} ${line}`),
			this.options.theme.fg("dim", "↑↓ 选择 · ⏎ 进入 · esc 返回 · p 暂停 · x 停止 · r 重启 · s 保存 · f 过滤")].map((line) => truncateToWidth(line, Math.max(1, width)));
	}
}
