/** Private artifacts shared by the Core host and its Pi child. */
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { AgentKind, McpAccess, TeamContext, ThinkingLevel } from "../../contracts.ts";
import { isMcpAccess } from "../../domain/mcp-access.ts";
import { THINKING_LEVELS } from "../../domain/policy.ts";

export type HerdrChildPhase = "starting" | "active" | "waiting" | "interrupted" | "finalizing";
export interface HerdrLaunch {
	version: 1 | 2;
	/** Version 2 describes the suite agent; version 1 remains resumable. */
	kind?: AgentKind;
	depth?: number;
	maxDepth?: number;
	agentId?: string;
	maxTurns?: number;
	team?: TeamContext;
	teamMemberName?: string;
	omitContextFiles?: boolean;
	skills?: string[];
	/** The parent session's `--agents` JSON, for a child that may delegate. */
	sessionDefinitions?: string;
	/** MCP servers and tools the agent's definition gives it. The child registers the servers and applies the policy. */
	mcp?: McpAccess;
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
	partial?: boolean;
	/** Set only by the host after an owned terminal reports finished. */
	exitConfirmed?: boolean;
	exitCode?: number;
}
export interface HerdrCliFailure {
	kind: "timeout" | "not_found" | "aborted" | "other";
	code?: string | number;
	signal?: string;
	stderrKind?: "not_found";
	stderrPresent: boolean;
}
export interface HerdrCliDetection {
	startedAt: number;
	elapsedMs: number;
	attempts: Array<{ candidate: "hc" | "herdr-core"; elapsedMs: number; failure?: HerdrCliFailure }>;
}
/** Safe startup evidence. No argv, task text, environment, raw errors or raw stderr. */
export interface HerdrStartup {
	version: 1;
	id: string;
	startedAt: number;
	cliDetection?: HerdrCliDetection;
	cliCached: boolean;
	dispatch?: { startedAt: number; elapsedMs: number; outcome: "acknowledged" | "unconfirmed"; failure?: HerdrCliFailure };
	confirmationFailure?: "invalid_reply" | "identity_mismatch" | "inspection_failed";
	inspectionFailure?: HerdrCliFailure;
	ownedMatchAt?: number;
	heartbeatAt?: number;
	heartbeatObservedAt?: number;
	firstActiveAt?: number;
	firstActiveObservedAt?: number;
}

export interface HerdrActivity {
	version: 1;
	id: string;
	phase: HerdrChildPhase;
	updatedAt: number;
	/** Retained across overwritten activity artifacts so polling cannot lose startup milestones. */
	firstHeartbeatAt?: number;
	firstActiveAt?: number;
	toolCount?: number;
	tokenCount?: number;
	activity?: string;
	reply?: string;
}

function isTeamContext(value: unknown): value is TeamContext {
	return isRecord(value) && ["name", "sessionId", "directory", "tasks"].every((key) => typeof value[key] === "string");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readJson(path: string): unknown {
	return JSON.parse(readFileSync(path, "utf8"));
}

const AGENT_KINDS: readonly AgentKind[] = ["subagent", "fork", "teammate", "workflow-agent"];

export function readLaunch(path: string): HerdrLaunch {
	const value = readJson(path);
	if (!isRecord(value) || (value.version !== 1 && value.version !== 2) || typeof value.id !== "string" || !/^[a-f0-9-]{36}$/.test(value.id)
		|| (value.version === 2 && (!AGENT_KINDS.includes(value.kind as AgentKind) || !Number.isInteger(value.depth) || Number(value.depth) < 1))
		|| (value.maxDepth !== undefined && (!Number.isInteger(value.maxDepth) || Number(value.maxDepth) < 1))
		|| (value.agentId !== undefined && (typeof value.agentId !== "string" || !/^[a-f0-9]{8}$/.test(value.agentId)))
		|| (value.omitContextFiles !== undefined && typeof value.omitContextFiles !== "boolean")
		|| (value.sessionDefinitions !== undefined && typeof value.sessionDefinitions !== "string")
		|| (value.mcp !== undefined && !isMcpAccess(value.mcp))
		|| (value.skills !== undefined && (!Array.isArray(value.skills) || !value.skills.every((skill) => typeof skill === "string")))
		|| (value.maxTurns !== undefined && (!Number.isInteger(value.maxTurns) || Number(value.maxTurns) < 1))
		|| typeof value.name !== "string" || !value.name.trim()
		|| typeof value.model !== "string" || !value.model.includes("/")
		|| !THINKING_LEVELS.some((level) => level === value.thinking)
		|| !Array.isArray(value.tools) || !value.tools.every((tool) => typeof tool === "string")
		|| typeof value.autoExit !== "boolean" || typeof value.projectTrusted !== "boolean"
		|| !["cwd", "agentDir", "cliPath", "childExtensionPath", "sessionFile", "taskFile", "resultFile", "activityFile"].every((key) =>
			typeof value[key] === "string" && isAbsolute(value[key]))
		|| (value.bootstrapSocket !== undefined && (typeof value.bootstrapSocket !== "string" || !value.bootstrapSocket))
		|| ["ownerSessionId", "binding", "resourceName"].some((key) => value[key] !== undefined && (typeof value[key] !== "string" || !value[key]))
		|| (value.team !== undefined && !isTeamContext(value.team))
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
			return { version: 1, id, status: value.status, summary: value.summary, partial: value.partial === true || undefined, exitConfirmed: value.exitConfirmed === true, exitCode: typeof value.exitCode === "number" ? value.exitCode : undefined };
		}
	} catch {
		// Missing, incomplete or stale artifacts are not completion evidence.
	}
	return undefined;
}

export function writeArtifact(path: string, value: HerdrLaunch | HerdrOutcome | HerdrActivity | HerdrStartup): void {
	if ("phase" in value) {
		// Only the child writes activity. Preserve the first events even if the host polls after they were overwritten.
		let previous: Record<string, unknown> | undefined;
		try {
			const candidate = readJson(path);
			if (isRecord(candidate) && candidate.version === 1 && candidate.id === value.id) previous = candidate;
		} catch { /* This is the first heartbeat, or an incomplete/stale artifact. */ }
		const timestamp = (candidate: unknown): number | undefined => typeof candidate === "number" && Number.isFinite(candidate) ? candidate : undefined;
		value = { ...value, firstHeartbeatAt: timestamp(previous?.firstHeartbeatAt) ?? value.updatedAt,
			firstActiveAt: timestamp(previous?.firstActiveAt) ?? (value.phase === "active" ? value.updatedAt : undefined) };
	}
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
