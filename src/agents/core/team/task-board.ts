/** A session's task board. Dependencies and owners change in one locked transaction. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { withFileLock } from "../../../shared/file-lock.ts";
import { writeFileAtomic } from "../../../shared/atomic-file.ts";

export type TaskStatus = "pending" | "in_progress" | "completed";
export interface NewTask { subject: string; description: string; activeForm?: string; metadata?: Record<string, unknown>; }
export interface BoardTask extends NewTask { id: string; status: TaskStatus; owner?: string; blockedBy: string[]; }
export interface TaskPatch extends Partial<NewTask> {
	status?: TaskStatus | "deleted"; owner?: string; addBlocks?: string[]; addBlockedBy?: string[];
}
interface Board { next: number; tasks: BoardTask[]; }
export class TaskBoard {
	private readonly file: string;
	constructor(directory: string) { this.file = join(directory, "tasks.json"); }
	private read(): Board { return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : { next: 1, tasks: [] }; }
	private change<T>(fn: (board: Board) => T): T {
		return withFileLock(this.file, () => { const board = this.read(); const result = fn(board); writeFileAtomic(this.file, JSON.stringify(board)); return result; });
	}
	list(): BoardTask[] { return this.read().tasks; }
	get(id: string): BoardTask { return requireTask(this.list(), id); }
	create(input: NewTask): BoardTask {
		return this.change((board) => {
			const task: BoardTask = { ...input, id: String(board.next++), status: "pending", blockedBy: [] };
			board.tasks.push(task);
			return task;
		});
	}
	update(id: string, patch: TaskPatch): BoardTask {
		return this.change(({ tasks }) => {
			const task = requireTask(tasks, id);
			if (patch.status === "deleted") {
				tasks.splice(tasks.indexOf(task), 1);
			} else {
				if (patch.owner && task.owner && task.owner !== patch.owner) throw new Error(`Task ${id} is already owned by ${task.owner}. Release it before reassigning it.`);
				for (const blocker of patch.addBlockedBy ?? []) link(tasks, id, blocker);
				for (const dependent of patch.addBlocks ?? []) link(tasks, dependent, id);
				if ((patch.status === "in_progress" || patch.status === "completed" || patch.owner) && task.blockedBy.length) throw new Error(`Task ${id} is blocked by ${task.blockedBy.join(", ")}.`);
				if (patch.owner !== undefined) task.owner = patch.owner || undefined;
				if (patch.status) task.status = patch.status;
				if (patch.subject !== undefined) task.subject = patch.subject;
				if (patch.description !== undefined) task.description = patch.description;
				if (patch.activeForm !== undefined) task.activeForm = patch.activeForm;
				if (patch.metadata) {
					task.metadata = { ...task.metadata, ...patch.metadata };
					for (const key of Object.keys(task.metadata)) if (task.metadata[key] === null) delete task.metadata[key];
				}
			}
			if (patch.status === "completed" || patch.status === "deleted") for (const other of tasks) other.blockedBy = other.blockedBy.filter((blocker) => blocker !== id);
			return task;
		});
	}
	claimNext(owner: string): BoardTask | undefined {
		return this.change(({ tasks }) => {
			if (tasks.some((t) => t.owner === owner && t.status === "in_progress")) return;
			const next = tasks.find((t) => t.status === "pending" && !t.blockedBy.length && (!t.owner || t.owner === owner));
			if (next) { next.owner = owner; next.status = "in_progress"; }
			return next;
		});
	}
}
function requireTask(tasks: BoardTask[], id: string): BoardTask {
	const found = tasks.find((t) => t.id === id);
	if (!found) throw new Error(`Unknown task ${id}.`);
	return found;
}
function link(tasks: BoardTask[], dependent: string, blocker: string): void {
	const task = requireTask(tasks, dependent);
	const before = requireTask(tasks, blocker);
	if (before.status === "completed" || task.blockedBy.includes(blocker)) return;
	const queue = [blocker];
	const seen = new Set<string>();
	for (const id of queue) {
		if (id === dependent) throw new Error("Task dependencies cannot contain a cycle.");
		if (seen.has(id)) continue;
		seen.add(id);
		queue.push(...requireTask(tasks, id).blockedBy);
	}
	task.blockedBy.push(blocker);
}
