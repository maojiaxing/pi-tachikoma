/** Durable ordered calls: replay only the unchanged successful prefix. */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeFileAtomic } from "../../../shared/atomic-file.ts";
import { withFileLock } from "../../../shared/file-lock.ts";
import { isWorkflowFinished, type WorkflowAgentOptions, type WorkflowAgentRecord, type WorkflowRecord } from "./run-record.ts";

function canonical(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
	if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
	return "{" + Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => JSON.stringify(key) + ":" + canonical(item)).join(",") + "}";
}
export function sameWorkflowCall(record: WorkflowAgentRecord, prompt: string, options: WorkflowAgentOptions): boolean {
	return record.prompt === prompt && canonical(record.options) === canonical(options);
}
export function saveWorkflowRecord(record: WorkflowRecord): void {
	const path = join(record.directory, "run.json");
	withFileLock(path, () => writeFileAtomic(path, JSON.stringify(record, undefined, 2)));
}
export function readWorkflowRecord(directory: string, sessionId: string): WorkflowRecord {
	const path = join(directory, "run.json");
	if (!existsSync(path)) throw new Error("nothing to resume: no workflow journal exists.");
	const value = JSON.parse(readFileSync(path, "utf8")) as WorkflowRecord;
	if (value.version !== 1 || value.sessionId !== sessionId || !Array.isArray(value.agents) || !value.meta || typeof value.meta.name !== "string"
		|| !Number.isInteger(value.ownerPid) || value.ownerPid <= 0 || !["running", "paused", "stopping", "completed", "failed", "stopped"].includes(value.state)
		|| typeof value.id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.id)
		|| value.agents.some((call, index) => !call || call.index !== index || typeof call.prompt !== "string" || !call.options || typeof call.options !== "object")
		|| !validPresentationMetadata(value) || value.agents.some((call) => !validPresentationMetadata(call))) throw new Error("nothing to resume: the workflow journal does not belong to this session or is malformed.");
	// Optional presentation facts stay absent in old version-1 journals. Reading never recalculates stats or writes them back.
	// Artifact paths are determined by the owning journal, never trusted from serialized input.
	value.directory = resolve(directory);
	value.scriptPath = join(value.directory, "script.js");
	return value;
}
function validPresentationMetadata(value: WorkflowRecord | WorkflowAgentRecord): boolean {
	for (const key of ["pausedMs", "pausedSince"] as const) {
		const time = value[key];
		if (time !== undefined && (typeof time !== "number" || !Number.isFinite(time) || time < 0)) return false;
	}
	if (value.stopReason !== undefined && !["skipped", "stopped", "interrupted", "failed"].includes(value.stopReason)) return false;
	if ("index" in value) {
		if (value.attempts !== undefined && (!Number.isSafeInteger(value.attempts) || value.attempts < 0)) return false;
		if ((value.actualModel !== undefined && typeof value.actualModel !== "string") || (value.actualEffort !== undefined && typeof value.actualEffort !== "string")) return false;
		if (value.blockedReason !== undefined && typeof value.blockedReason !== "string") return false;
		if (value.worktree !== undefined) {
			const workspace = value.worktree;
			if (!workspace || typeof workspace !== "object" || ![workspace.path, workspace.branch, workspace.repository, workspace.baseCommit].every((field) => typeof field === "string")
				|| !["active", "retained", "removed"].includes(workspace.state)) return false;
		}
	}
	return true;
}
export function requireResumeStopped(record: WorkflowRecord): void {
	if (isWorkflowFinished(record.state)) return;
	try { process.kill(record.ownerPid, 0); }
	catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return; throw error; }
	throw new Error("The old workflow still owns live agents. Stop it and wait for their exits before resuming.");
}
export function createWorkflowReplay(previous: WorkflowRecord | undefined) {
	let validPrefix = Boolean(previous);
	return (index: number, prompt: string, options: WorkflowAgentOptions): { cached: true; value: unknown; record: WorkflowAgentRecord } | { cached: false } => {
		const prior = previous?.agents[index];
		if (validPrefix && prior && ["completed", "replayed"].includes(prior.state) && sameWorkflowCall(prior, prompt, options)) return { cached: true, value: prior.result, record: prior };
		validPrefix = false;
		return { cached: false };
	};
}
