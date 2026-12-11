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
function summary(args: Record<string, unknown>, max = 72, maxEntries = 3): string {
	return brief(Object.entries(args).slice(0, maxEntries).map(([key, value]) => {
		const repr = typeof value === "string" ? value : typeof value === "object" ? (Array.isArray(value) ? `[${value.length}]` : "{…}") : String(value);
		return `${key}=${brief(repr, max > 72 ? 120 : 48)}`;
	}).join(", "), max);
}
const PRIMARY_ARG_KEYS: Record<string, string[]> = {
	webfetch: ["url"], fetch_content: ["url"], web_search: ["query"], get_search_content: ["responseId", "response_id"],
	code_search: ["query"], question: ["question"], context_tag: ["name"], context_checkout: ["target"], annotate: ["url"], alpha_search: ["query"],
	alpha_get_paper: ["paper"], alpha_ask_paper: ["paper"], alpha_annotate_paper: ["paper"], alpha_read_code: ["githubUrl", "github_url"], Skill: ["name"],
	TaskCreate: ["subject"], TaskGet: ["taskId", "task_id"], TaskUpdate: ["taskId", "task_id"], TaskOutput: ["task_id", "taskId"], TaskStop: ["task_id", "taskId"],
	get_subagent_result: ["agent_id"], steer_subagent: ["agent_id"],
};
function decodeJsonString(raw: string, start: number): { value: string; next: number; complete: boolean } | undefined {
	if (raw[start] !== "\"") return undefined;
	let out = "";
	let i = start + 1;
	while (i < raw.length) {
		const ch = raw[i];
		if (ch === "\"") return { value: out, next: i + 1, complete: true };
		if (ch === "\\") {
			if (i + 1 >= raw.length) return { value: out, next: raw.length, complete: false };
			const esc = raw[i + 1];
			if (esc === "\"" || esc === "\\" || esc === "/") { out += esc; i += 2; continue; }
			if (esc === "b") { out += "\b"; i += 2; continue; }
			if (esc === "f") { out += "\f"; i += 2; continue; }
			if (esc === "n") { out += "\n"; i += 2; continue; }
			if (esc === "r") { out += "\r"; i += 2; continue; }
			if (esc === "t") { out += "\t"; i += 2; continue; }
			if (esc === "u") {
				const hex = raw.slice(i + 2, i + 6);
				if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 6; continue; }
				return { value: raw.endsWith("...") && !out.endsWith("...") ? `${out}...` : out, next: raw.length, complete: false };
			}
			if (raw.slice(i + 1) === "...") return { value: `${out}...`, next: raw.length, complete: false };
			out += esc; i += 2; continue;
		}
		out += ch;
		i++;
	}
	return { value: out, next: raw.length, complete: false };
}
function skipJsonContainer(raw: string, start: number): number {
	let depth = 0;
	let i = start;
	while (i < raw.length) {
		const ch = raw[i];
		if (ch === "\"") {
			const str = decodeJsonString(raw, i);
			if (!str || !str.complete) return raw.length;
			i = str.next;
			continue;
		}
		if (ch === "{" || ch === "[") depth++;
		else if (ch === "}" || ch === "]") {
			depth--;
			if (depth === 0) return i + 1;
		}
		i++;
	}
	return raw.length;
}
/** Parses compact JSON arguments, including Pi's truncated `previewArgs()` JSON prefixes. */
function parseJsonFields(raw: string): Record<string, unknown> | undefined {
	const trimmed = raw.trim();
	if (!trimmed.startsWith("{")) return undefined;
	try {
		const parsed: unknown = JSON.parse(trimmed);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
	} catch { /* fall through to truncated-JSON scanner */ }
	const result: Record<string, unknown> = {};
	let count = 0;
	let i = 1;
	const skipWs = () => { while (i < trimmed.length && /\s/.test(trimmed[i])) i++; };
	while (i < trimmed.length) {
		skipWs();
		if (i >= trimmed.length || trimmed[i] === "}") break;
		if (trimmed[i] === ",") { i++; continue; }
		const key = decodeJsonString(trimmed, i);
		if (!key || !key.complete) break;
		i = key.next;
		skipWs();
		if (trimmed[i] !== ":") break;
		i++;
		skipWs();
		if (i >= trimmed.length) break;
		const ch = trimmed[i];
		if (ch === "\"") {
			const val = decodeJsonString(trimmed, i);
			if (!val) break;
			result[key.value] = val.value;
			count++;
			if (!val.complete) break;
			i = val.next;
		} else if (ch === "{" || ch === "[") {
			const end = skipJsonContainer(trimmed, i);
			result[key.value] = ch === "[" ? [] : {};
			count++;
			i = end;
		} else {
			const rest = trimmed.slice(i);
			const num = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?=\s*(?:[,}]|$))/.exec(rest);
			if (num) { result[key.value] = Number(num[0]); count++; i += num[0].length; continue; }
			const lit = /^(?:true|false|null)(?=\s*(?:[,}]|$))/.exec(rest);
			if (lit) { result[key.value] = lit[0] === "true" ? true : lit[0] === "false" ? false : null; count++; i += lit[0].length; continue; }
			break;
		}
	}
	return count > 0 ? result : undefined;
}
/** Projects a codemode nested call's JSON `args` preview into concise human-readable text. */
export function formatCodemodeCallArgs(name: string, rawArgs: string | undefined, cwd: string, expanded: boolean): string {
	if (typeof rawArgs !== "string" || !rawArgs.trim()) return "";
	const args = parseJsonFields(rawArgs);
	if (!args) return stripAnsi(rawArgs).replace(/\s+/g, " ").trim();
	const path = shortPath(cwd, arg(args, "path", "file_path"));
	if (name === "bash") {
		const command = arg(args, "command");
		if (command) return expanded ? stripAnsi(command).replace(/\s+/g, " ").trim() : buildBashCommandPresentation(command).headline;
	}
	if (name === "read") {
		const range = ["offset", "limit"].filter((k) => typeof args[k] === "number").map((k) => `${k}=${args[k]}`);
		if (path) return path + (range.length ? ` (${range.join(", ")})` : "");
	}
	if (name === "write" || name === "edit") {
		if (path) return path;
	}
	if (name === "ls") return path || ".";
	if (name === "grep" || name === "find") {
		const pattern = arg(args, "pattern");
		if (pattern) return `"${brief(pattern, expanded ? 160 : 40)}"${path ? ` in ${path}` : ""}`;
		if (path) return path;
	}
	if (name === "apply_patch") {
		return list(extractApplyPatchFiles(arg(args, "patchText", "patch_text", "patch", "input")), "files") || path || "patch";
	}
	if (name === "mcp") {
		return args.tool ? [arg(args, "server"), arg(args, "tool")].filter(Boolean).join(":")
			: args.connect ? `connect ${arg(args, "connect")}`
				: arg(args, "search", "describe", "server", "action") || summary(args, expanded ? 200 : 72, expanded ? 6 : 3);
	}
	const many = name === "fetch_content" ? list(args.urls, "urls") : name === "web_search" ? list(args.queries, "queries") : name === "TaskExecute" ? list(args.task_ids ?? args.taskIds, "tasks") : "";
	const primary = arg(args, ...(PRIMARY_ARG_KEYS[name] ?? [])) || many;
	if (primary) return stripAnsi(primary).replace(/\s+/g, " ").trim();
	return Object.keys(args).length ? summary(args, expanded ? 200 : 72, expanded ? 6 : 3) : "";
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
export function isSkillReadArgs(value: unknown): boolean {
	const raw = arg(fields(value), "path", "file_path").trim();
	if (!raw) return false;
	return raw.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) === "SKILL.md";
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
	const many = name === "fetch_content" ? list(args.urls, "urls") : name === "web_search" ? list(args.queries, "queries") : name === "TaskExecute" ? list(args.task_ids ?? args.taskIds, "tasks") : "";
	return [title, brief(arg(args, ...(PRIMARY_ARG_KEYS[name] ?? [])) || many || summary(args))];
}
