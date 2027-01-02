/**
 * Lonewolf state model, asymmetric threshold evaluation, persistence, tool policy sync, and HUD sync.
 */
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { clearLonewolfHudState, setLonewolfHudState, type EnhancementPhase, type LonewolfHudSnapshot } from "../shared/lonewolf-hud.ts";
import { cloneChainGoal, parseChainGoal, summarizeGoalForHud, type ChainGoal } from "./goal.ts";
import { ENHANCEMENT_TEXT } from "./messages.ts";

export const LONEWOLF_STATE_ENTRY_TYPE = "pi-tachikoma:lonewolf-state";
export const LONEWOLF_PAUSE_ENTRY_TYPE = "pi-tachikoma:lonewolf-pause";
export const WRITE_HANDOFF_TOOL_NAME = "write_handoff";
export const ENHANCEMENT_TOOL_NAME = "enhance_prompt";
export const CONTINUATION_PLAN_TOOL_NAME = "plan_continuation";
export const UPDATE_GOAL_TOOL_NAME = "update_goal";

export const BUILTIN_MULTI_AGENT_TOOLS = [
	"Agent",
	"Workflow",
	"SendMessage",
	"TaskStop",
	"ListAgents",
	"TaskCreate",
	"TaskUpdate",
	"TaskGet",
	"TaskList",
] as const;

export const GOAL_STOPPED_READONLY_WHITELIST = new Set<string>([
	"read",
	"grep",
	"find",
	"ls",
]);

export const HANDOFF_READONLY_WHITELIST = new Set<string>([
	WRITE_HANDOFF_TOOL_NAME,
	"read",
	"grep",
	"find",
	"ls",
]);

export const SUBAGENT_TOOL_REGEX = /(sub[-_]?agent|spawn[-_]?agent|delegate|parallel[-_]?agent)/i;

export const NESTED_PI_COMMAND_REGEX =
	/(?:^|(?:&&|\|\||[;&|\r\n])\s*)pi(?:\.exe|\.cmd)?\s+(?:-p|--print|--headless|run)\b/i;

export type Phase = "idle" | "running" | "handoff_required" | "handoff_ready";
export type HandoffTriggerKind = "auto" | "manual";

export function isGoalLoopStopped(goal: ChainGoal | undefined, goalCorrupt?: boolean): boolean {
	return Boolean(goal && !goalCorrupt && (goal.loopStatus === "blocked" || goal.loopStatus === "paused"));
}

export interface LonewolfConfig {
	promptEnhancement: boolean;
	maxTokens: number;
	softWarnRatio: number;
	maxTurns: number;
	minHandoffTurns: number;
	minHandoffTokens: number;
	maxHandoffRetries: number;
	autoSwitch: boolean;
	keepLast: number;
	retentionDays: number;
	disallowSubagents: boolean;
	blockedSubagentTools: string[];
	redactToolResults: boolean;
	blockSensitiveFiles: boolean;
	allowedSensitivePaths: string[];
}

export const HARD_TURN_LIMIT = 85;

export const DEFAULT_CONFIG: LonewolfConfig = {
	promptEnhancement: true,
	maxTokens: 170_000,
	softWarnRatio: 0.9,
	maxTurns: 70,
	minHandoffTurns: 15,
	minHandoffTokens: 140_000,
	maxHandoffRetries: 2,
	autoSwitch: true,
	keepLast: 5,
	retentionDays: 7,
	disallowSubagents: true,
	blockedSubagentTools: [
		"Agent",
		"Workflow",
		"SendMessage",
		"TaskStop",
		"ListAgents",
		"TaskCreate",
		"TaskUpdate",
		"TaskGet",
		"TaskList",
		"subagent",
		"task",
		"delegate",
		"spawn_agent",
		"run_subagent",
	],
	redactToolResults: true,
	blockSensitiveFiles: true,
	allowedSensitivePaths: [],
};

export interface Enhancement {
	phase: EnhancementPhase;
	sessionId?: string;
	u1?: string;
	u1Timestamp?: number;
	awaitSettlement?: boolean;
	a1?: string;
	u2?: string;
	submission?: "enhanced" | "original";
	reason?: keyof typeof ENHANCEMENT_TEXT;
}

export interface LonewolfState {
	goal?: ChainGoal;
	goalCorrupt?: boolean;
	enhancement?: Enhancement;
	enabled: boolean;
	phase: Phase;
	chainId?: string;
	handoffRoot?: string;
	withdrawnTools?: string[];
	turnCount: number;
	lastCountedEntryId?: string;
	awaitingNextTaskTurn?: true;
	chainIndex: number;
	softWarned: boolean;
	turnWarned: boolean;
	handoffRetryCount: number;
	consecutiveZeroTurnHandoffs?: number;
	handoffTriggerKind?: HandoffTriggerKind;
	lastHandoffPath?: string;
	triggerReason?: string;
	config: LonewolfConfig;
}

export type ThresholdOutcome =
	| { readonly kind: "handoff"; readonly reason: "hard_token_limit" | "hard_turn_limit" | "turn_and_min_tokens" }
	| { readonly kind: "soft_turn_warn"; readonly alreadyWarned: boolean }
	| { readonly kind: "soft_token_warn"; readonly alreadyWarned: boolean }
	| { readonly kind: "none" };

export function cloneConfig(config: LonewolfConfig): LonewolfConfig {
	return {
		...config,
		blockedSubagentTools: [...config.blockedSubagentTools],
		allowedSensitivePaths: [...config.allowedSensitivePaths],
	};
}

export function createIdleState(config: LonewolfConfig = DEFAULT_CONFIG): LonewolfState {
	return {
		enabled: false,
		phase: "idle",
		turnCount: 0,
		chainIndex: 0,
		softWarned: false,
		turnWarned: false,
		handoffRetryCount: 0,
		withdrawnTools: [],
		config: cloneConfig(config),
	};
}

/**
 * Converge minHandoffTokens when maxTokens is lowered without an explicit minHandoffTokens.
 * Always capped at maxTokens.
 */
export function resolveMinHandoffTokens(
	maxTokens: number,
	explicitMinHandoff: number | undefined,
	baseMinHandoff: number,
): number {
	const target =
		explicitMinHandoff !== undefined && explicitMinHandoff > 0
			? explicitMinHandoff
			: maxTokens < DEFAULT_CONFIG.maxTokens
				? Math.min(baseMinHandoff, Math.round(maxTokens * 0.8))
				: baseMinHandoff;
	return Math.max(1, Math.min(target, maxTokens));
}

/**
 * Asymmetric threshold matrix:
 * 0. Minimum turn floor (turnCount < minHandoffTurns) -> never hand off (highest priority; soft token warning only).
 * 1. Hard token or turn limit -> immediate handoff, even if context usage is unknown at turn 85.
 * 2. Combined trigger (turnCount >= maxTurns && tokens >= minHandoffTokens) -> handoff.
 * 3. Soft turn warning (turnCount >= maxTurns && (tokens === null || tokens < minHandoffTokens)) -> warn once, wait.
 * 4. Soft token warning (turnCount < maxTurns && tokens >= maxTokens * softWarnRatio) -> warn once.
 * 5. Otherwise -> none.
 */
export function evaluateThresholds(
	state: Pick<LonewolfState, "turnCount" | "softWarned" | "turnWarned" | "config">,
	tokens: number | null,
): ThresholdOutcome {
	const { maxTokens, softWarnRatio, maxTurns, minHandoffTurns, minHandoffTokens } = state.config;
	if (state.turnCount < minHandoffTurns) {
		if (tokens !== null && tokens >= maxTokens * softWarnRatio) {
			return { kind: "soft_token_warn", alreadyWarned: state.softWarned };
		}
		return { kind: "none" };
	}
	if (tokens !== null && tokens >= maxTokens) {
		return { kind: "handoff", reason: "hard_token_limit" };
	}
	if (state.turnCount >= HARD_TURN_LIMIT) return { kind: "handoff", reason: "hard_turn_limit" };
	if (state.turnCount >= maxTurns) {
		if (tokens !== null && tokens >= minHandoffTokens) {
			return { kind: "handoff", reason: "turn_and_min_tokens" };
		}
		return { kind: "soft_turn_warn", alreadyWarned: state.turnWarned };
	}
	if (tokens !== null && tokens >= maxTokens * softWarnRatio) {
		return { kind: "soft_token_warn", alreadyWarned: state.softWarned };
	}
	return { kind: "none" };
}

export function isWaitingForMinTokens(state: LonewolfState, tokens: number | null): boolean {
	return (
		state.enabled &&
		state.phase === "running" &&
		state.turnCount >= state.config.minHandoffTurns &&
		state.turnCount >= state.config.maxTurns &&
		state.turnCount < HARD_TURN_LIMIT &&
		(tokens === null || tokens < state.config.minHandoffTokens)
	);
}

export function isBlockedSubagentTool(toolName: string, config: LonewolfConfig): boolean {
	const normalized = toolName.toLowerCase();
	for (const builtin of BUILTIN_MULTI_AGENT_TOOLS) {
		if (builtin.toLowerCase() === normalized) return true;
	}
	for (const blocked of config.blockedSubagentTools) {
		if (blocked.toLowerCase() === normalized) return true;
	}
	return SUBAGENT_TOOL_REGEX.test(toolName);
}

export function isNestedPiCommand(command: string): boolean {
	return NESTED_PI_COMMAND_REGEX.test(command);
}

export function persistState(pi: Pick<ExtensionAPI, "appendEntry">, state: LonewolfState): void {
	const snapshot: LonewolfState = {
		...(state.goal ? { goal: cloneChainGoal(state.goal) } : {}),
		...(state.goalCorrupt ? { goalCorrupt: true } : {}),
		...(state.enhancement ? { enhancement: { ...state.enhancement } } : {}),
		enabled: state.enabled,
		phase: state.phase,
		...(state.chainId !== undefined ? { chainId: state.chainId } : {}),
		...(state.handoffRoot !== undefined ? { handoffRoot: state.handoffRoot } : {}),
		...(state.withdrawnTools !== undefined ? { withdrawnTools: [...state.withdrawnTools] } : {}),
		turnCount: state.turnCount,
		...(state.lastCountedEntryId ? { lastCountedEntryId: state.lastCountedEntryId } : {}),
		...(state.awaitingNextTaskTurn ? { awaitingNextTaskTurn: true } : {}),
		chainIndex: state.chainIndex,
		softWarned: state.softWarned,
		turnWarned: state.turnWarned,
		handoffRetryCount: state.handoffRetryCount,
		...(typeof state.consecutiveZeroTurnHandoffs === "number" && state.consecutiveZeroTurnHandoffs > 0
			? { consecutiveZeroTurnHandoffs: state.consecutiveZeroTurnHandoffs }
			: {}),
		...(state.handoffTriggerKind ? { handoffTriggerKind: state.handoffTriggerKind } : {}),
		...(state.lastHandoffPath !== undefined ? { lastHandoffPath: state.lastHandoffPath } : {}),
		...(state.triggerReason !== undefined ? { triggerReason: state.triggerReason } : {}),
		config: cloneConfig(state.config),
	};
	pi.appendEntry(LONEWOLF_STATE_ENTRY_TYPE, snapshot);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPhase(value: unknown): value is Phase {
	return value === "idle" || value === "running" || value === "handoff_required" || value === "handoff_ready";
}

export function normalizeConfig(raw: unknown, fallback: LonewolfConfig): LonewolfConfig {
	if (!isRecord(raw)) return cloneConfig(fallback);
	const blockedRaw = Array.isArray(raw.blockedSubagentTools)
		? raw.blockedSubagentTools.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
		: fallback.blockedSubagentTools;
	const allowedSensitiveRaw = Array.isArray(raw.allowedSensitivePaths)
		? raw.allowedSensitivePaths.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
		: fallback.allowedSensitivePaths;
	return {
		promptEnhancement: typeof raw.promptEnhancement === "boolean" ? raw.promptEnhancement : fallback.promptEnhancement,
		maxTokens: typeof raw.maxTokens === "number" && Number.isInteger(raw.maxTokens) && raw.maxTokens > 0
			? raw.maxTokens
			: fallback.maxTokens,
		softWarnRatio: typeof raw.softWarnRatio === "number" && Number.isFinite(raw.softWarnRatio) && raw.softWarnRatio > 0 && raw.softWarnRatio <= 1
			? raw.softWarnRatio
			: fallback.softWarnRatio,
		maxTurns: typeof raw.maxTurns === "number" && Number.isInteger(raw.maxTurns) && raw.maxTurns > 0
			? raw.maxTurns
			: fallback.maxTurns,
		minHandoffTurns: typeof raw.minHandoffTurns === "number" && Number.isInteger(raw.minHandoffTurns) && raw.minHandoffTurns >= 0
			? raw.minHandoffTurns
			: fallback.minHandoffTurns,
		minHandoffTokens: typeof raw.minHandoffTokens === "number" && Number.isInteger(raw.minHandoffTokens) && raw.minHandoffTokens > 0
			? raw.minHandoffTokens
			: fallback.minHandoffTokens,
		maxHandoffRetries: typeof raw.maxHandoffRetries === "number" && Number.isInteger(raw.maxHandoffRetries) && raw.maxHandoffRetries >= 0
			? raw.maxHandoffRetries
			: fallback.maxHandoffRetries,
		autoSwitch: typeof raw.autoSwitch === "boolean" ? raw.autoSwitch : fallback.autoSwitch,
		keepLast: typeof raw.keepLast === "number" && Number.isInteger(raw.keepLast) && raw.keepLast >= 0
			? raw.keepLast
			: fallback.keepLast,
		retentionDays: typeof raw.retentionDays === "number" && Number.isInteger(raw.retentionDays) && raw.retentionDays >= 0
			? raw.retentionDays
			: fallback.retentionDays,
		disallowSubagents: typeof raw.disallowSubagents === "boolean" ? raw.disallowSubagents : fallback.disallowSubagents,
		blockedSubagentTools: [...blockedRaw],
		redactToolResults: typeof raw.redactToolResults === "boolean" ? raw.redactToolResults : fallback.redactToolResults,
		blockSensitiveFiles: typeof raw.blockSensitiveFiles === "boolean" ? raw.blockSensitiveFiles : fallback.blockSensitiveFiles,
		allowedSensitivePaths: [...allowedSensitiveRaw],
	};
}

function isSnapshot(entry: SessionEntry): entry is SessionEntry & {
	data: Record<string, unknown> & Pick<LonewolfState, "enabled" | "phase">;
} {
	return entry.type === "custom" && entry.customType === LONEWOLF_STATE_ENTRY_TYPE &&
		isRecord(entry.data) && typeof entry.data.enabled === "boolean" && isPhase(entry.data.phase);
}

function countsTurns(data: Record<string, unknown>): boolean {
	const stage = isRecord(data.enhancement) ? data.enhancement.phase : undefined;
	return data.phase === "running" && stage !== "enhancing" && stage !== "submitting";
}

function restoreEnhancement(entries: readonly SessionEntry[], tip: number, data: Record<string, unknown>): Enhancement | undefined {
	const raw = data.enhancement;
	if (!isRecord(raw)) return undefined;
	const saved: Enhancement = { phase: "executing" };
	for (const key of ["sessionId", "u1", "a1", "u2"] as const) {
		if (typeof raw[key] === "string") saved[key] = raw[key];
	}
	if (raw.submission === "original" || raw.submission === "enhanced") saved.submission = raw.submission;
	if (data.phase !== "running" || typeof data.chainIndex !== "number" || !Number.isInteger(data.chainIndex) || data.chainIndex < 1) return saved;
	if (raw.phase === "executing") {
		if (!saved.u2) return saved;
		const second = entries.findIndex(e => e.id === saved.u2 && e.type === "message" && e.message.role === "user");
		if (second < 0 || !entries.slice(second + 1).some(e => e.type === "message" && e.message.role === "assistant")) {
			saved.reason = "unknown";
		}
		return saved;
	}
	if (raw.phase === "awaiting_task" && !entries.slice(tip + 1).some(e => e.type === "message" && e.message.role === "user")) {
		return { phase: "awaiting_task" };
	}
	// A checkpoint is evidence of an attempt, never a durable outbox.
	saved.phase = raw.phase === "cancelled" ? "cancelled" : "submission_unconfirmed";
	saved.reason = typeof raw.reason === "string" && Object.hasOwn(ENHANCEMENT_TEXT, raw.reason)
		? raw.reason as Enhancement["reason"] : saved.phase === "cancelled" ? "cancelled" : "unconfirmed";
	return saved;
}

/** Only the counter falls back to an older checkpoint; settings and phase stay at the branch tip. */
function restoreTurns(entries: readonly SessionEntry[], tip: number, latest: Record<string, unknown>) {
	let turnCount = 0;
	let lastCountedEntryId: string | undefined;
	let start = tip;
	let running = countsTurns(latest);
	for (let i = tip; i >= 0; i--) {
		const entry = entries[i];
		if (lastCountedEntryId && entry.id === lastCountedEntryId && entry.type === "message" && entry.message.role === "assistant") {
			start = i;
			running = true;
			break;
		}
		if (!isSnapshot(entry)) continue;
		const data = entry.data;
		if (!data.enabled || data.phase === "idle" || data.chainId !== latest.chainId || data.chainIndex !== latest.chainIndex) break;
		if (lastCountedEntryId) continue;
		start = i;
		running = countsTurns(data);
		if (typeof data.turnCount !== "number" || !Number.isSafeInteger(data.turnCount) || data.turnCount < 0) continue;
		turnCount = data.turnCount;
		// Legacy snapshots already include all turns up to their position.
		if (!turnCount || typeof data.lastCountedEntryId !== "string" || !data.lastCountedEntryId) break;
		lastCountedEntryId = data.lastCountedEntryId;
	}

	let awaitingNextTaskTurn = latest.awaitingNextTaskTurn === true && latest.phase === "running";
	for (let i = start + 1; i < entries.length; i++) {
		const entry = entries[i];
		if (awaitingNextTaskTurn) {
			// Completion replies before the next user message are not execution turns.
			if (i > tip && entry.type === "message" && entry.message.role === "user") awaitingNextTaskTurn = false;
			continue;
		}
		if (entry.type === "custom" && entry.customType === LONEWOLF_PAUSE_ENTRY_TYPE) running = false;
		if (isSnapshot(entry)) running = countsTurns(entry.data);
		if (isRecord(latest.enhancement) && entry.id === latest.enhancement.a1) continue;
		if (!running || entry.type !== "message" || entry.message.role !== "assistant") continue;
		const reason = entry.message.stopReason;
		if (reason !== "stop" && reason !== "length" && reason !== "toolUse") continue;
		turnCount++;
		lastCountedEntryId = entry.id;
	}
	return {
		turnCount,
		...(lastCountedEntryId ? { lastCountedEntryId } : {}),
		...(awaitingNextTaskTurn ? { awaitingNextTaskTurn: true as const } : {}),
	};
}

/** Restore the latest lonewolf state from the current session branch (not full session entries). */
export function restoreState(
	branchEntries: readonly SessionEntry[],
	fallbackConfig: LonewolfConfig,
): (LonewolfState & { countingPaused?: true }) | undefined {
	let countingPaused = false;
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		const entry = branchEntries[i];
		if (entry.type === "custom" && entry.customType === LONEWOLF_PAUSE_ENTRY_TYPE) countingPaused = true;
		if (!isSnapshot(entry)) continue;
		const data = entry.data;
		const withdrawn = Array.isArray(data.withdrawnTools)
			? data.withdrawnTools.filter((item): item is string => typeof item === "string" && item.length > 0)
			: [];
		const enhancement = restoreEnhancement(branchEntries, i, data);
		const parsedGoal = parseChainGoal(data.goal);
		const goalCorrupt = data.goalCorrupt === true || (!parsedGoal.ok && parsedGoal.present);
		return {
			...(parsedGoal.ok ? { goal: cloneChainGoal(parsedGoal.goal) } : {}),
			...(goalCorrupt ? { goalCorrupt: true } : {}),
			...(enhancement ? { enhancement } : {}),
			...(countingPaused ? { countingPaused } : {}),
			enabled: data.enabled,
			phase: data.phase,
			...(typeof data.chainId === "string" && data.chainId.length > 0 ? { chainId: data.chainId } : {}),
			...(typeof data.handoffRoot === "string" && data.handoffRoot.length > 0 ? { handoffRoot: data.handoffRoot } : {}),
			withdrawnTools: withdrawn,
			...(data.enabled && data.phase !== "idle" && data.chainId ? restoreTurns(branchEntries, i, data) : { turnCount: 0 }),
			chainIndex: typeof data.chainIndex === "number" && Number.isInteger(data.chainIndex) && data.chainIndex >= 0 ? data.chainIndex : 0,
			softWarned: data.softWarned === true,
			turnWarned: data.turnWarned === true,
			handoffRetryCount: typeof data.handoffRetryCount === "number" && Number.isInteger(data.handoffRetryCount) && data.handoffRetryCount >= 0
				? data.handoffRetryCount
				: 0,
			...(typeof data.consecutiveZeroTurnHandoffs === "number" &&
			Number.isInteger(data.consecutiveZeroTurnHandoffs) &&
			data.consecutiveZeroTurnHandoffs > 0
				? { consecutiveZeroTurnHandoffs: data.consecutiveZeroTurnHandoffs }
				: {}),
			...(data.handoffTriggerKind === "auto" || data.handoffTriggerKind === "manual"
				? { handoffTriggerKind: data.handoffTriggerKind }
				: {}),
			...(typeof data.lastHandoffPath === "string" && data.lastHandoffPath.length > 0 ? { lastHandoffPath: data.lastHandoffPath } : {}),
			...(typeof data.triggerReason === "string" && data.triggerReason.length > 0 ? { triggerReason: data.triggerReason } : {}),
			config: normalizeConfig(data.config, fallbackConfig),
		};
	}
	return undefined;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

/**
 * Incrementally enforce tool visibility without overriding --tools, settings, or --agent narrowing.
 * Tracks only tools withdrawn by lonewolf itself so disable/complete restores only those tools.
 */
export function syncToolPolicy(
	pi: Pick<ExtensionAPI, "getActiveTools" | "getAllTools" | "setActiveTools">,
	state: LonewolfState,
	turnTool?: string,
	hasPendingGoal = false,
): void {
	let active: string[];
	let allToolNames: Set<string>;
	try {
		active = pi.getActiveTools();
		allToolNames = new Set(pi.getAllTools().map((tool) => tool.name));
	} catch {
		return;
	}

	const isLonewolfInternalTool = (tool: string): boolean =>
		tool === WRITE_HANDOFF_TOOL_NAME ||
		tool === ENHANCEMENT_TOOL_NAME ||
		tool === CONTINUATION_PLAN_TOOL_NAME ||
		tool === UPDATE_GOAL_TOOL_NAME;

	const next: string[] = [];
	if (!state.enabled || state.phase === "idle") {
		for (const tool of active) {
			if (!isLonewolfInternalTool(tool)) next.push(tool);
		}
		for (const restored of state.withdrawnTools ?? []) {
			if (allToolNames.has(restored) && !next.includes(restored)) {
				next.push(restored);
			}
		}
		state.withdrawnTools = [];
	} else {
		const withdrawn = new Set(state.withdrawnTools ?? []);
		for (const tool of active) {
			if (isLonewolfInternalTool(tool)) continue;
			if (state.config.disallowSubagents && isBlockedSubagentTool(tool, state.config)) {
				withdrawn.add(tool);
				continue;
			}
			next.push(tool);
		}
		// turn_start follows durable declarations but precedes Pi's executable snapshot.
		if (turnTool && allToolNames.has(turnTool)) next.push(turnTool);
		if ((turnTool || state.phase === "handoff_required") && allToolNames.has(WRITE_HANDOFF_TOOL_NAME)) {
			next.push(WRITE_HANDOFF_TOOL_NAME);
		}
		if (
			state.phase === "running" &&
			!turnTool &&
			!state.goalCorrupt &&
			!isGoalLoopStopped(state.goal, state.goalCorrupt) &&
			(state.goal || hasPendingGoal) &&
			allToolNames.has(UPDATE_GOAL_TOOL_NAME)
		) {
			next.push(UPDATE_GOAL_TOOL_NAME);
		}
		state.withdrawnTools = [...withdrawn];
	}

	if (!sameStringArray(active, next)) {
		pi.setActiveTools(next);
	}
}

function formatCompactTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) {
		const value = n / 1000;
		return `${n < 100_000 && n % 1000 !== 0 ? value.toFixed(1) : Math.round(value)}k`;
	}
	return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

export function formatFooterStatus(state: LonewolfState, tokens: number | null): string | undefined {
	if (!state.enabled || state.phase === "idle" || !state.chainId) return undefined;
	const maxLabel = formatCompactTokens(state.config.maxTokens);
	const tokLabel = tokens === null ? "?" : formatCompactTokens(tokens);
	if (state.phase === "handoff_ready") {
		return `LONEWOLF READY #${state.chainIndex} | switching...`;
	}
	if (state.phase === "handoff_required") {
		return `LONEWOLF HANDOFF #${state.chainIndex} | ${state.turnCount}/${state.config.maxTurns}t | ${tokLabel}/${maxLabel}`;
	}
	const stage = state.enhancement?.phase;
	if (stage && stage !== "executing") return `LONEWOLF · ${stage.replaceAll("_", " ").toUpperCase()} | ${tokLabel}/${maxLabel}`;
	if (isWaitingForMinTokens(state, tokens)) {
		const minLabel = formatCompactTokens(state.config.minHandoffTokens);
		return `LONEWOLF [${state.chainId}] #${state.chainIndex} | ${state.turnCount}/${state.config.maxTurns}t (wait ${minLabel}) | ${tokLabel}/${maxLabel}`;
	}
	if (state.goal) {
		const hudGoal = summarizeGoalForHud(state.goal);
		if (hudGoal.status === "blocked" || hudGoal.status === "paused") {
			return `LONEWOLF [${state.chainId}] #${state.chainIndex} | ${hudGoal.status.toUpperCase()} (${hudGoal.verified}/${hudGoal.total}) | ${tokLabel}/${maxLabel}`;
		}
		const focusPart = hudGoal.focus ? `${hudGoal.focus} ` : "";
		return `LONEWOLF [${state.chainId}] #${state.chainIndex} | ${state.turnCount}/${state.config.maxTurns}t · ${focusPart}(${hudGoal.verified}/${hudGoal.total}) | ${tokLabel}/${maxLabel}`;
	}
	return `LONEWOLF [${state.chainId}] #${state.chainIndex} | ${state.turnCount}/${state.config.maxTurns}t | ${tokLabel}/${maxLabel}`;
}

export function syncHudAndStatus(
	pi: Pick<ExtensionAPI, "events">,
	ctx: ExtensionContext,
	state: LonewolfState,
	tokensOverride?: number | null,
): void {
	let tokens: number | null = tokensOverride !== undefined ? tokensOverride : null;
	if (tokensOverride === undefined) {
		try {
			tokens = ctx.getContextUsage()?.tokens ?? null;
		} catch {
			tokens = null;
		}
	}
	let sessionId = "";
	try {
		sessionId = ctx.sessionManager?.getSessionId?.() ?? "";
	} catch {
		sessionId = "";
	}

	if (!state.enabled || state.phase === "idle" || !state.chainId) {
		clearLonewolfHudState(sessionId, pi.events);
		try { ctx.ui.setStatus("lonewolf", undefined); } catch { /* Best-effort UI cleanup. */ }
		return;
	}

	const snapshot: LonewolfHudSnapshot = {
		...(state.enhancement ? { enhancement: state.enhancement.phase } : {}),
		...(state.goal ? { goal: summarizeGoalForHud(state.goal) } : {}),
		phase: state.phase,
		chainId: state.chainId,
		chainIndex: state.chainIndex,
		turnCount: state.turnCount,
		maxTurns: state.config.maxTurns,
		minHandoffTokens: state.config.minHandoffTokens,
		maxTokens: state.config.maxTokens,
		waitingForMinTokens: isWaitingForMinTokens(state, tokens),
	};
	setLonewolfHudState(sessionId, snapshot, pi.events);
	try {
		ctx.ui.setStatus("lonewolf", formatFooterStatus(state, tokens));
	} catch {
		/* Best-effort status fallback. */
	}
}
