/** Shared tasks inside the initiating Pi terminal; the same board serves both execution backends. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth } from "@earendil-works/pi-tui";
import type { SuiteSnapshot } from "../../../contracts.ts";
import { wrapText } from "./glyphs.ts";

const STATUS_LABEL = { pending: "待认领", in_progress: "进行中", completed: "已完成" };
export function taskLines(snapshot: SuiteSnapshot, width: number, selectedId?: string): string[] {
	const tasks = snapshot.tasks ?? [];
	if (!tasks.length) return ["暂无共享任务。"];
	return tasks.map((task) => truncateToWidth(`${task.id === selectedId ? "❯" : " "} #${task.id} ${STATUS_LABEL[task.status]} · ${task.subject}${task.owner ? ` · ${task.owner}` : ""}${task.blockedBy.length ? ` · 等待 #${task.blockedBy.join(", #")}` : ""}`, width));
}

export class TaskList {
	private selected = 0;
	private expanded = false;
	private readonly options: { theme: Theme; snapshot(): SuiteSnapshot; onClose(): void };
	constructor(options: { theme: Theme; snapshot(): SuiteSnapshot; onClose(): void }) { this.options = options; }
	invalidate(): void {}
	handleInput(key: string): void {
		const tasks = this.options.snapshot().tasks ?? [];
		if (matchesKey(key, "escape")) { if (this.expanded) this.expanded = false; else this.options.onClose(); }
		else if (matchesKey(key, "up")) this.selected = Math.max(0, this.selected - 1);
		else if (matchesKey(key, "down")) this.selected = Math.min(Math.max(0, tasks.length - 1), this.selected + 1);
		else if (matchesKey(key, "enter")) this.expanded = !this.expanded;
	}
	render(width: number): string[] {
		const snapshot = this.options.snapshot();
		const task = snapshot.tasks?.[this.selected];
		const body = this.expanded && task ? [`#${task.id} ${task.subject}`, ...wrapText(task.description, Math.max(1, width - 2))] : taskLines(snapshot, Math.max(1, width - 2), task?.id);
		return [this.options.theme.fg("accent", "共享任务"), ...body, this.options.theme.fg("dim", "↑↓ 选择 · ⏎ 详情 · esc 返回")].map((line) => truncateToWidth(line, width));
	}
}
