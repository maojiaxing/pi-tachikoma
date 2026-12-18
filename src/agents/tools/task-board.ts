/** Claude Code task tools, shared by a lead and its teammates. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { TaskBoard } from "../core/team/task-board.ts";

export const BOARD_TOOLS = ["TaskCreate", "TaskUpdate", "TaskGet", "TaskList"];
const text = Type.String({ minLength: 1 });
const metadata = Type.Optional(Type.Record(Type.String(), Type.Unknown()));
function result<T>(value: T) { return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value }; }

export function registerBoardTools(api: ExtensionAPI, board: () => TaskBoard): void {
	api.registerTool({ name: "TaskCreate", label: "Create task", description: "Create a task on the shared board.",
		parameters: Type.Object({ subject: text, description: text, activeForm: Type.Optional(text), metadata }),
		async execute(_id, input) { const task = board().create(input); api.events.emit("tachikoma:task-created", task); return result(task); } });
	api.registerTool({ name: "TaskGet", label: "Get task", description: "Read a task by id.", parameters: Type.Object({ taskId: text }),
		async execute(_id, input) { return result(board().get(input.taskId)); } });
	api.registerTool({ name: "TaskList", label: "List tasks", description: "List shared tasks including owners, status and unfinished dependencies.", parameters: Type.Object({}),
		async execute() { return result(board().list()); } });
	api.registerTool({ name: "TaskUpdate", label: "Update task", description: "Claim, edit, complete or delete a task and manage its dependencies.",
		parameters: Type.Object({ taskId: text, status: Type.Optional(Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed"), Type.Literal("deleted")])),
			subject: Type.Optional(text), description: Type.Optional(text), activeForm: Type.Optional(text), owner: Type.Optional(Type.String()),
			addBlocks: Type.Optional(Type.Array(text)), addBlockedBy: Type.Optional(Type.Array(text)), metadata }),
		async execute(_id, { taskId, ...patch }) { const task = board().update(taskId, patch); if (patch.status === "completed") api.events.emit("tachikoma:task-completed", task); return result(task); } });
}
