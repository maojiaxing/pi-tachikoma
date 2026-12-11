/** Reloads only metadata in this parent's session directories. Live processes are recovered by their executor. */
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AgentRecord } from "../contracts.ts";
import { isMcpAccess } from "./mcp/access.ts";

const STATES = ["starting", "running", "idle", "interrupted", "completed", "failed", "stopped"];
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

function sameDirectory(left: string, right: string): boolean {
	if (resolve(left) === resolve(right)) return true;
	try { return realpathSync(left) === realpathSync(right); } catch { return false; }
}

function validRecord(value: unknown, directory: string, id: string): value is AgentRecord {
	if (!isRecord(value) || value.version !== 1 || value.id !== id || !STATES.includes(String(value.state))
		|| !["in-process", "herdr"].includes(String(value.backend)) || !["subagent", "fork", "teammate", "workflow-agent"].includes(String(value.kind))
		|| !["name", "definitionName", "description", "model", "thinkingLevel", "cwd", "directory", "outputFile"].every((key) => typeof value[key] === "string")
		|| !Array.isArray(value.tools) || !value.tools.every((tool) => typeof tool === "string")
		|| !["depth", "startedAt", "toolCount", "tokenCount"].every((key) => typeof value[key] === "number" && Number.isFinite(value[key]))
		|| typeof value.foreground !== "boolean" || typeof value.projectTrusted !== "boolean"
		|| (value.sessionFile !== undefined && typeof value.sessionFile !== "string")
		|| (value.mcp !== undefined && !isMcpAccess(value.mcp))) return false;
	return sameDirectory(value.directory as string, directory)
		&& resolve(value.outputFile as string) === resolve(value.directory as string, `agent-${id}.output.md`);
}

/** Symlinks never widen the set of directories scanned for a parent's records. Corrupt metadata is skipped. */
export function readAgentRecords(sessionDirectory: string, sessionId: string): AgentRecord[] {
	if (!/^[\w-]+$/.test(sessionId)) return [];
	let root: string;
	try { root = realpathSync(sessionDirectory); }
	catch { return []; }
	const directories: string[] = [];
	const add = (path: string): void => {
		try {
			if (existsSync(path) && lstatSync(path).isDirectory() && !lstatSync(path).isSymbolicLink() && realpathSync(path) === resolve(path)) directories.push(path);
		} catch { /* A directory may disappear while a session is being restored. */ }
	};
	add(join(root, "subagents", sessionId));
	const workflows = join(root, "workflows", sessionId);
	try {
		if (existsSync(workflows) && lstatSync(workflows).isDirectory() && !lstatSync(workflows).isSymbolicLink()) {
			for (const entry of readdirSync(workflows, { withFileTypes: true })) if (entry.isDirectory() && !entry.isSymbolicLink()) add(join(workflows, entry.name, "agents"));
		}
	} catch { /* Workflow history is optional when its directory is gone. */ }
	const records: AgentRecord[] = [];
	const filenames = (directory: string): string[] => { try { return readdirSync(directory); } catch { return []; } };
	for (const directory of directories) for (const filename of filenames(directory)) {
		const id = /^agent-([a-f0-9]{8})\.meta\.json$/.exec(filename)?.[1];
		if (!id) continue;
		try {
			const path = join(directory, filename);
			if (lstatSync(path).isSymbolicLink()) continue;
			const value: unknown = JSON.parse(readFileSync(path, "utf8"));
			if (validRecord(value, directory, id)) records.push(value);
		} catch { /* A partial write cannot prevent the parent session from opening. */ }
	}
	return records;
}
