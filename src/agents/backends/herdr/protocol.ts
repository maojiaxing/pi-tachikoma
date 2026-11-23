/** Private artifacts shared by the Core host and its Pi child. */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { ThinkingLevel } from "../../contracts.ts";
import { THINKING_LEVELS } from "../../domain/policy.ts";

export type HerdrChildPhase = "starting" | "active" | "waiting" | "interrupted" | "finalizing";
export interface HerdrLaunch {
	version: 1;
	id: string;
	name: string;
	cwd: string;
	agentDir: string;
	cliPath: string;
	childExtensionPath: string;
	bootstrapSocket?: string;
	ownerSessionId?: string;
	binding?: string;
	resourceName?: string;
	sessionFile: string;
	taskFile: string;
	resultFile: string;
	activityFile: string;
	model: string;
	thinking: ThinkingLevel;
	tools: string[];
	autoExit: boolean;
	projectTrusted: boolean;
	systemPromptFile?: string;
	/** Messages from other agents are left here for the child to pick up. */
	inboxFile?: string;
}
export interface HerdrOutcome {
	version: 1;
	id: string;
	status: "completed" | "failed" | "ping" | "cancelled";
	summary: string;
	/** Set only by the host after an owned terminal reports finished. */
	exitConfirmed?: boolean;
	exitCode?: number;
}
export interface HerdrActivity {
	version: 1;
	id: string;
	phase: HerdrChildPhase;
	updatedAt: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readJson(path: string): unknown {
	return JSON.parse(readFileSync(path, "utf8"));
}

export function readLaunch(path: string): HerdrLaunch {
	const value = readJson(path);
	if (!isRecord(value) || value.version !== 1 || typeof value.id !== "string" || !/^[a-f0-9-]{36}$/.test(value.id)
		|| typeof value.name !== "string" || !value.name.trim()
		|| typeof value.model !== "string" || !value.model.includes("/")
		|| !THINKING_LEVELS.some((level) => level === value.thinking)
		|| !Array.isArray(value.tools) || !value.tools.every((tool) => typeof tool === "string")
		|| typeof value.autoExit !== "boolean" || typeof value.projectTrusted !== "boolean"
		|| !["cwd", "agentDir", "cliPath", "childExtensionPath", "sessionFile", "taskFile", "resultFile", "activityFile"].every((key) =>
			typeof value[key] === "string" && isAbsolute(value[key]))
		|| (value.bootstrapSocket !== undefined && (typeof value.bootstrapSocket !== "string" || !value.bootstrapSocket))
		|| ["ownerSessionId", "binding", "resourceName"].some((key) => value[key] !== undefined && (typeof value[key] !== "string" || !value[key]))
		|| ["systemPromptFile", "inboxFile"].some((key) => value[key] !== undefined && (typeof value[key] !== "string" || !isAbsolute(value[key])))) {
		throw new Error("Invalid pi-cockpit Core launch artifact");
	}
	return value as unknown as HerdrLaunch;
}

export function readOutcome(path: string, id: string): HerdrOutcome | undefined {
	try {
		const value = readJson(path);
		if (isRecord(value) && value.version === 1 && value.id === id && typeof value.summary === "string"
			&& (value.status === "completed" || value.status === "failed" || value.status === "ping" || value.status === "cancelled")) {
			return { version: 1, id, status: value.status, summary: value.summary, exitConfirmed: value.exitConfirmed === true, exitCode: typeof value.exitCode === "number" ? value.exitCode : undefined };
		}
	} catch {
		// Missing, incomplete or stale artifacts are not completion evidence.
	}
	return undefined;
}

export function writeArtifact(path: string, value: HerdrLaunch | HerdrOutcome | HerdrActivity): void {
	const temporaryPath = `${path}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporaryPath, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
		renameSync(temporaryPath, path);
	} finally {
		rmSync(temporaryPath, { force: true });
	}
}

export function redactDiagnostic(value: string): string {
	return value.replace(/(Bearer\s+)[^\s"']+/gi, "$1<REDACTED>")
		.replace(/\bsk[-_][a-z0-9_-]{8,}\b/gi, "<REDACTED>")
		.replace(/((?:api[_-]?key|access[_-]?token|secret|authorization)["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, "$1<REDACTED>");
}
