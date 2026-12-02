/** Collapse arguments for the tool header. This is a display projection; never modify the supplied arguments. */
import { buildBashCommandPresentation } from "../bash/command.ts";
import { detectBashFileEdit } from "../bash/file-edit.ts";
import { cleanIntentLabel } from "../bash/intent.ts";
import { extractApplyPatchFiles } from "../diff/model.ts";
import { shortPath, stripAnsi } from "../render/text.ts";
import type { ToolRenderEnvironment } from "./environment.ts";

export const fields = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function arg(args: Record<string, unknown>, ...keys: string[]): string {
	for (const key of keys) if (typeof args[key] === "string") return args[key] as string;
	return "";
}
function brief(value: string, max = 72): string {
	const text = stripAnsi(value).replace(/\s+/g, " ").trim();
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
function list(values: unknown, unit: string): string {
	const strings = Array.isArray(values) ? values.filter((value): value is string => typeof value === "string") : [];
	return !strings.length ? "" : `${brief(strings[0])}${strings.length > 1 ? ` (+${strings.length - 1} ${unit})` : ""}`;
}
function summary(args: Record<string, unknown>): string {
	return brief(Object.entries(args).slice(0, 3).map(([key, value]) => {
		const repr = typeof value === "string" ? value : typeof value === "object" ? (Array.isArray(value) ? `[${value.length}]` : "{…}") : String(value);
		return `${key}=${brief(repr, 48)}`;
	}).join(", "));
}
function leadingCommentSummary(code: string): string {
	for (const raw of code.replace(/\r\n/g, "\n").split("\n")) {
		const line = raw.trim();
		if (!line) continue;
		if (/^\/\/\s*@options\b/i.test(line)) continue;
		if (line.startsWith("//")) return cleanIntentLabel(line.slice(2)) ?? "";
		return "";
	}
	return "";
}
export function callLabel(name: string, value: unknown, cwd: string, env: ToolRenderEnvironment, ready: boolean): [string, string] {
	const args = fields(value), path = shortPath(cwd, arg(args, "path", "file_path"));
	if (name === "read") {
		const pieces = path.split(/[\\/]/);
		if (pieces.at(-1) === "SKILL.md") return ["[skill]", pieces.at(-2) || "SKILL.md"];
		const range = ["offset", "limit"].filter((k) => typeof args[k] === "number").map((k) => `${k}=${args[k]}`);
		return ["Read", path + (range.length ? ` (${range.join(", ")})` : "")];
	}
	if (name === "write" || name === "edit") return [name === "write" ? "Write" : "Edit", path];
	if (name === "ls") return ["List", path || "."];
	if (name === "grep" || name === "find") return [name === "grep" ? "Grep" : "Find", `"${brief(arg(args, "pattern"), 40)}"${path ? ` in ${path}` : ""}`];
	if (name === "bash") {
		const command = arg(args, "command"), edit = ready ? detectBashFileEdit(command) : undefined;
		const label = env.preferences.bashIntent === "model" ? cleanIntentLabel(args.displaySummary) : env.localIntents?.labelFor(command);
		if (edit) return [edit.kind === "write" ? "Write" : "Edit", `${list(edit.paths, "files")} (${edit.via})${label ? ` — ${label}` : ""}`];
		return ["Bash", label || buildBashCommandPresentation(command).headline];
	}
	if (name === "codemode") {
		const summaryText = cleanIntentLabel(args.displaySummary) || leadingCommentSummary(arg(args, "code"));
		return ["Codemode", summaryText];
	}
	if (name === "apply_patch") return ["Apply Patch", list(extractApplyPatchFiles(arg(args, "patchText", "patch_text", "patch", "input")), "files") || "patch"];
	const direct = /^mcp__(.+?)__(.+)$/.exec(name);
	if (direct) return ["MCP", `${direct[1]}:${direct[2]} ${summary(args)}`.trim()];
	if (name === "mcp") return ["MCP", args.tool ? [arg(args, "server"), arg(args, "tool")].filter(Boolean).join(":") : args.connect ? `connect ${arg(args, "connect")}` : arg(args, "search", "describe", "server", "action") || "status"];
	const title = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").split(/[_\s-]+/).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
	const keys: Record<string, string[]> = { webfetch: ["url"], fetch_content: ["url"], web_search: ["query"], get_search_content: ["responseId", "response_id"],
		code_search: ["query"], question: ["question"], context_tag: ["name"], context_checkout: ["target"], annotate: ["url"], alpha_search: ["query"],
		alpha_get_paper: ["paper"], alpha_ask_paper: ["paper"], alpha_annotate_paper: ["paper"], alpha_read_code: ["githubUrl", "github_url"], Skill: ["name"],
		TaskCreate: ["subject"], TaskGet: ["taskId", "task_id"], TaskUpdate: ["taskId", "task_id"], TaskOutput: ["task_id", "taskId"], TaskStop: ["task_id", "taskId"],
		get_subagent_result: ["agent_id"], steer_subagent: ["agent_id"] };
	const many = name === "fetch_content" ? list(args.urls, "urls") : name === "web_search" ? list(args.queries, "queries") : name === "TaskExecute" ? list(args.task_ids ?? args.taskIds, "tasks") : "";
	return [title, brief(arg(args, ...(keys[name] ?? [])) || many || summary(args))];
}
