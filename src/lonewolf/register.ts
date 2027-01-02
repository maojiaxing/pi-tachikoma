/**
 * Lonewolf extension registration: Pi lifecycle hooks, update_goal & write_handoff tools,
 * /lonewolf command routing & argument completions, pi-goal continuation loop, and cross-session handoff switching.
 */
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { activeBackgroundWorkCount } from "../shared/background-activity.ts";
import { pendingClears } from "../shared/clear-session.ts";
import { clearLonewolfHudState } from "../shared/lonewolf-hud.ts";
import {
	applyBlockerWithinLimit,
	applyGoalUpdates,
	cloneChainGoal,
	evaluateGoalCompletion,
	GOAL_UPDATES_SCHEMA,
	normalizeNudgeAnchorId,
	renderGoalSection,
	renderGoalStatusDetails,
	summarizeGoalOneLine,
	UPDATE_GOAL_PARAMS_SCHEMA,
} from "./goal.ts";
import {
	buildEmergencyOverflowHandoff,
	cleanupAllUnlockedChains,
	cleanupCompletedArchives,
	cleanupExpiredChains,
	collectGitSnapshot,
	commitHandoff,
	resolveTrustedHandoffPath,
} from "./handoff.ts";
import {
	isSensitiveDumpCommand,
	isSensitiveFilePath,
	redactContextMessages,
	redactJsonValue,
	redactSecrets,
} from "./redaction.ts";
import {
	acquireChainLock,
	claimRestoredChain,
	generateChainId,
	getHandoffRoot,
	hasLiveChainLock,
	listOtherActiveLocks,
	listPendingChains,
	readChainLock,
	readChainMeta,
	releaseChainLock,
	reserveChainId,
	updateChainMeta,
	validateChainId,
	writeChainMeta,
} from "./lock.ts";
import {
	buildGoalContinuePrompt,
	buildHandoffUserPrompt,
	buildKickoffPrompt,
	COMMAND_TEXT,
	ENHANCEMENT_TEXT,
	GOAL_CONTINUE_CUSTOM_TYPE,
	GUARD_TEXT,
	HANDOFF_RETRY_PROMPT,
	HANDOFF_TOOL_TEXT,
	LIFECYCLE_TEXT,
	normalizeChecklist,
	renderHandoffMarkdown,
	UPDATE_GOAL_TOOL_TEXT,
} from "./messages.ts";
import { registerEnhancement } from "./enhancement.ts";
import { readLonewolfSettings } from "./settings.ts";
import {
	cloneConfig,
	createIdleState,
	DEFAULT_CONFIG,
	evaluateThresholds,
	GOAL_STOPPED_READONLY_WHITELIST,
	HANDOFF_READONLY_WHITELIST,
	HARD_TURN_LIMIT,
	type HandoffTriggerKind,
	type ThresholdOutcome,
	isBlockedSubagentTool,
	isGoalLoopStopped,
	isNestedPiCommand,
	LONEWOLF_PAUSE_ENTRY_TYPE,
	normalizeConfig,
	persistState,
	resolveMinHandoffTokens,
	restoreState,
	syncHudAndStatus,
	syncToolPolicy,
	UPDATE_GOAL_TOOL_NAME,
	WRITE_HANDOFF_TOOL_NAME,
	type LonewolfConfig,
	type LonewolfState,
} from "./state.ts";

const PENDING_HANDOFF_KEY = Symbol.for("pi-tachikoma:pending-lonewolf-handoffs");
const FAST_STAGNANT_LIMIT = 2;
const SLOW_NUDGE_LIMIT = 5;
const ZERO_TURN_HANDOFF_LIMIT = 2;

interface PendingHandoffSnapshot {
	readonly chainId: string;
	readonly handoffRoot: string;
	readonly nextChainIndex: number;
	readonly handoffPath: string;
	readonly config: LonewolfConfig;
	readonly model?: ExtensionContext["model"];
	readonly thinkingLevel?: ReturnType<ExtensionAPI["getThinkingLevel"]>;
	rollback?: () => void;
}

const shared = globalThis as typeof globalThis & {
	[PENDING_HANDOFF_KEY]?: WeakMap<ExtensionContext["sessionManager"], PendingHandoffSnapshot>;
};
const pendingHandoffs = shared[PENDING_HANDOFF_KEY] ??= new WeakMap<ExtensionContext["sessionManager"], PendingHandoffSnapshot>();

const SUBCOMMANDS = [
	{ name: "on", description: "Enable lonewolf mode or update active thresholds" },
	{ name: "off", description: "Disable lonewolf mode and stop active chain" },
	{ name: "status", description: "Show current lonewolf chain status" },
	{ name: "handoff", description: "Trigger a manual handoff now" },
	{ name: "next", description: "Switch to a fresh session using the latest handoff" },
	{ name: "resume", description: "Resume an unlocked pending handoff chain" },
	{ name: "clean", description: "Clean archived handoffs (--all for unlocked chains)" },
] as const;

const ON_FLAGS = [
	{ flag: "--max-tokens", description: `Hard context token limit (default ${DEFAULT_CONFIG.maxTokens})` },
	{ flag: "--max-turns", description: `Soft turn limit (default ${DEFAULT_CONFIG.maxTurns}; hard cap ${HARD_TURN_LIMIT})` },
	{ flag: "--min-handoff-turns", description: `Min turns before handoff is allowed (default ${DEFAULT_CONFIG.minHandoffTurns})` },
	{ flag: "--min-handoff-tokens", description: `Min context tokens for turn handoff (default ${DEFAULT_CONFIG.minHandoffTokens})` },
	{ flag: "--auto-switch", description: "Auto-switch on handoff ready (on|off)" },
] as const;

export interface ParsedOnArgs {
	readonly name?: string;
	readonly maxTokens?: number;
	readonly maxTurns?: number;
	readonly minHandoffTurns?: number;
	readonly minHandoffTokens?: number;
	readonly autoSwitch?: boolean;
	readonly hasConfigUpdate: boolean;
}

export type ParseOnArgsResult =
	| { readonly ok: true; readonly value: ParsedOnArgs }
	| { readonly ok: false; readonly error: string };

function parsePositiveIntStrict(raw: string | undefined): number | undefined {
	if (!raw || !/^\d+$/.test(raw)) return undefined;
	const num = Number(raw);
	return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

function parseNonNegativeIntStrict(raw: string | undefined): number | undefined {
	if (!raw || !/^\d+$/.test(raw)) return undefined;
	const num = Number(raw);
	return Number.isSafeInteger(num) && num >= 0 ? num : undefined;
}

function parseAutoSwitchStrict(raw: string | undefined): boolean | undefined {
	if (!raw) return undefined;
	const lower = raw.toLowerCase();
	if (lower === "on" || lower === "true") return true;
	if (lower === "off" || lower === "false") return false;
	return undefined;
}

export function parseOnArgs(rest: string): ParseOnArgsResult {
	const tokens = rest.trim().split(/\s+/).filter(Boolean);
	let name: string | undefined;
	let maxTokens: number | undefined;
	let maxTurns: number | undefined;
	let minHandoffTurns: number | undefined;
	let minHandoffTokens: number | undefined;
	let autoSwitch: boolean | undefined;
	const positionals: string[] = [];

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (!token.startsWith("--")) {
			positionals.push(token);
			continue;
		}
		const eqIdx = token.indexOf("=");
		const flag = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
		const value = eqIdx >= 0 ? token.slice(eqIdx + 1) : tokens[++i];

		switch (flag) {
			case "--max-tokens": {
				const parsed = parsePositiveIntStrict(value);
				if (parsed === undefined) return { ok: false, error: COMMAND_TEXT.invalidNumber(flag, value) };
				maxTokens = parsed;
				break;
			}
			case "--max-turns": {
				const parsed = parsePositiveIntStrict(value);
				if (parsed === undefined) return { ok: false, error: COMMAND_TEXT.invalidNumber(flag, value) };
				maxTurns = parsed;
				break;
			}
			case "--min-handoff-turns": {
				const parsed = parseNonNegativeIntStrict(value);
				if (parsed === undefined) return { ok: false, error: COMMAND_TEXT.invalidNonNegativeNumber(flag, value) };
				minHandoffTurns = parsed;
				break;
			}
			case "--min-handoff-tokens": {
				const parsed = parsePositiveIntStrict(value);
				if (parsed === undefined) return { ok: false, error: COMMAND_TEXT.invalidNumber(flag, value) };
				minHandoffTokens = parsed;
				break;
			}
			case "--auto-switch": {
				const parsed = parseAutoSwitchStrict(value);
				if (parsed === undefined) return { ok: false, error: COMMAND_TEXT.invalidAutoSwitch(value) };
				autoSwitch = parsed;
				break;
			}
			default:
				return { ok: false, error: COMMAND_TEXT.invalidFlag(flag) };
		}
	}

	if (positionals.length > 0) {
		let idx = 0;
		if (!/^\d+$/.test(positionals[0])) {
			name = positionals[0];
			idx = 1;
		}
		const numericPositionals = positionals.slice(idx);
		if (numericPositionals.length > 3) {
			return { ok: false, error: COMMAND_TEXT.usage };
		}
		const targets: Array<{ label: string; set: (n: number) => void; alreadySet: boolean }> = [
			{ label: "maxTokens", set: (n) => { maxTokens = n; }, alreadySet: maxTokens !== undefined },
			{ label: "maxTurns", set: (n) => { maxTurns = n; }, alreadySet: maxTurns !== undefined },
			{ label: "minHandoffTokens", set: (n) => { minHandoffTokens = n; }, alreadySet: minHandoffTokens !== undefined },
		];
		for (let j = 0; j < numericPositionals.length; j++) {
			const parsed = parsePositiveIntStrict(numericPositionals[j]);
			if (parsed === undefined) {
				return { ok: false, error: COMMAND_TEXT.invalidNumber(targets[j].label, numericPositionals[j]) };
			}
			if (!targets[j].alreadySet) targets[j].set(parsed);
		}
	}

	const hasConfigUpdate =
		maxTokens !== undefined ||
		maxTurns !== undefined ||
		minHandoffTurns !== undefined ||
		minHandoffTokens !== undefined ||
		autoSwitch !== undefined;

	return {
		ok: true,
		value: { name, maxTokens, maxTurns, minHandoffTurns, minHandoffTokens, autoSwitch, hasConfigUpdate },
	};
}

function safeGetSettings(pi: ExtensionAPI): unknown {
	try {
		return typeof pi.getSettings === "function" ? pi.getSettings() : undefined;
	} catch {
		return undefined;
	}
}

function safeGetThinkingLevel(pi: ExtensionAPI): ReturnType<ExtensionAPI["getThinkingLevel"]> | undefined {
	try {
		return typeof pi.getThinkingLevel === "function" ? pi.getThinkingLevel() : undefined;
	} catch {
		return undefined;
	}
}

function safeNotify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui.notify(message, type);
	} catch {
		// Best-effort feedback on non-UI or transitioning contexts.
	}
}

function safeSessionId(ctx: ExtensionContext): string {
	try {
		return ctx.sessionManager?.getSessionId?.() ?? "";
	} catch {
		return "";
	}
}

function safeContextTokens(ctx: ExtensionContext): number | null {
	try {
		return ctx.getContextUsage()?.tokens ?? null;
	} catch {
		return null;
	}
}

function isLonewolfBlockedToolResult(result: { isError?: boolean; content?: unknown }): boolean {
	if (!result.isError) return false;
	const text = typeof result.content === "string"
		? result.content
		: Array.isArray(result.content)
			? result.content
				.map((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text" ? String((part as { text?: unknown }).text ?? "") : ""))
				.join("")
			: "";
	return text.startsWith("Blocked by lonewolf") || text.startsWith("Lonewolf: tools are disabled");
}

function isGatewayRiskError(message: unknown): string | undefined {
	if (!message || typeof message !== "object") return undefined;
	const err = (message as { errorMessage?: unknown }).errorMessage;
	if (typeof err !== "string" || !err.trim()) return undefined;
	const lower = err.toLowerCase();
	if (
		lower.includes("403") ||
		lower.includes("content_filter") ||
		lower.includes("content filter") ||
		lower.includes("policy violation") ||
		lower.includes("blocked by") ||
		lower.includes("dlp") ||
		lower.includes("waf") ||
		lower.includes("风控") ||
		lower.includes("敏感")
	) {
		return err.trim().slice(0, 200);
	}
	return undefined;
}

export function registerLonewolf(pi: ExtensionAPI): void {
	let state: LonewolfState = createIdleState(DEFAULT_CONFIG);
	let pendingHandoffPrompt: string | undefined;
	let pauseOnTurn = false;
	let switchingChainId: string | undefined;
	let lastCwd = "";
	let pendingUserResume = false;
	let hasToolActionSinceLastNudge = false;
	let hasGoalDeltaSinceLastNudge = false;
	const noOpGoalCallIds = new Set<string>();

	const resetNudgeTracking = (): void => {
		hasToolActionSinceLastNudge = false;
		hasGoalDeltaSinceLastNudge = false;
		noOpGoalCallIds.clear();
	};

	const syncGoalToMeta = (): void => {
		if (!state.chainId || !state.handoffRoot) return;
		updateChainMeta(state.handoffRoot, state.chainId, (current) => {
			if (!current) return undefined;
			const next = {
				...current,
				updatedAt: new Date().toISOString(),
			};
			if (state.goal && !state.goalCorrupt) {
				next.goal = cloneChainGoal(state.goal);
				delete next.goalCorrupt;
			} else if (state.goalCorrupt) {
				delete next.goal;
				next.goalCorrupt = true;
			}
			return next;
		});
	};

	const loadBaseConfig = (): LonewolfConfig => readLonewolfSettings(process.env, safeGetSettings(pi));

	const thresholdReason = (outcome: Extract<ThresholdOutcome, { kind: "handoff" }>, tokens: number | null): string => {
		if (outcome.reason === "hard_turn_limit") return LIFECYCLE_TEXT.hardTurnLimitReason(state.turnCount, HARD_TURN_LIMIT);
		if (outcome.reason === "hard_token_limit") return LIFECYCLE_TEXT.hardTokenLimitReason(tokens!, state.config.maxTokens);
		return LIFECYCLE_TEXT.combinedThresholdReason(state.turnCount, state.config.maxTurns, tokens!, state.config.minHandoffTokens);
	};

	const enhancement = registerEnhancement(pi, () => state, safeNotify, (ctx, tokens, outcome) => {
		const reason = thresholdReason(outcome, tokens);
		enterHandoffRequired(ctx, reason, "auto");
		return buildHandoffUserPrompt(reason, undefined, state.goal);
	});

	const enterHandoffRequired = (ctx: ExtensionContext, reason: string, triggerKind: HandoffTriggerKind = "auto"): void => {
		enhancement.reset();
		resetNudgeTracking();
		state.phase = "handoff_required";
		state.triggerReason = reason;
		state.handoffTriggerKind = triggerKind;
		state.handoffRetryCount = 0;
		syncToolPolicy(pi, state);
		persistState(pi, state);
		syncHudAndStatus(pi, ctx, state);
	};

	const requestHandoff = (ctx: ExtensionContext, reason: string, focus?: string): void => {
		const prompt = buildHandoffUserPrompt(reason, focus, state.goal);
		if (ctx.isIdle()) pi.sendUserMessage(prompt);
		else pendingHandoffPrompt = prompt;
	};

	const resetToIdle = (ctx: ExtensionContext, baseConfig: LonewolfConfig, keepLastPath?: string): void => {
		enhancement.reset();
		resetNudgeTracking();
		pendingUserResume = false;
		const prevWithdrawn = state.withdrawnTools ? [...state.withdrawnTools] : [];
		state = createIdleState(baseConfig);
		if (keepLastPath) state.lastHandoffPath = keepLastPath;
		state.withdrawnTools = prevWithdrawn;
		syncToolPolicy(pi, state);
		syncHudAndStatus(pi, ctx, state);
		persistState(pi, state);
	};

	const continueInLonewolfAfterCompletion = (
		ctx: ExtensionContext,
		handoffRoot: string,
	): string | undefined => {
		const sessionId = safeSessionId(ctx);
		const preservedConfig = cloneConfig(state.config);
		const prevWithdrawn = state.withdrawnTools ? [...state.withdrawnTools] : [];
		let lockedChainId: string | undefined;
		try {
			const nextChainId = reserveChainId(handoffRoot);
			const lock = acquireChainLock(handoffRoot, nextChainId, sessionId);
			if (!lock.ok) {
				resetToIdle(ctx, preservedConfig);
				safeNotify(ctx, COMMAND_TEXT.lockBusy(nextChainId, lock.ownerPid), "error");
				return undefined;
			}
			lockedChainId = nextChainId;
			enhancement.reset();
			resetNudgeTracking();
			pendingUserResume = false;
			pendingHandoffPrompt = undefined;
			state = {
				...createIdleState(preservedConfig),
				// A new goal in the same session still uses the current turn budget.
				turnCount: state.turnCount,
				lastCountedEntryId: state.lastCountedEntryId,
				turnWarned: state.turnWarned,
				awaitingNextTaskTurn: true,
				enabled: true,
				phase: "running",
				enhancement: { phase: preservedConfig.promptEnhancement ? "awaiting_task" : "executing" },
				chainId: nextChainId,
				handoffRoot,
				chainIndex: 1,
				withdrawnTools: prevWithdrawn,
			};
			syncToolPolicy(pi, state);
			persistState(pi, state);
			writeChainMeta(handoffRoot, nextChainId, {
				status: "active",
				activeSessionId: sessionId,
				chainIndex: 1,
				config: state.config,
				updatedAt: new Date().toISOString(),
			});
			syncHudAndStatus(pi, ctx, state);
			return nextChainId;
		} catch (error) {
			if (lockedChainId) releaseChainLock(handoffRoot, lockedChainId);
			// The previous chain is final. Even a second checkpoint failure must not revive it or mask the first error.
			try { resetToIdle(ctx, preservedConfig); } catch { /* Best-effort idle checkpoint. */ }
			throw error;
		}
	};

	const startFreshChain = (
		ctx: ExtensionContext,
		config: LonewolfConfig,
		name?: string,
		triggerReason?: string,
		triggerKind?: HandoffTriggerKind,
	): void => {
		const sessionId = safeSessionId(ctx);
		const bgCount = activeBackgroundWorkCount(sessionId);
		if (bgCount > 0) {
			safeNotify(ctx, COMMAND_TEXT.backgroundWorkWarning(bgCount), "warning");
		}

		const handoffRoot = getHandoffRoot(ctx.cwd);
		const otherLocks = listOtherActiveLocks(handoffRoot);
		if (otherLocks.length > 0) {
			safeNotify(ctx, COMMAND_TEXT.worktreeWarning(otherLocks), "warning");
		}

		const previousTools = pi.getActiveTools();
		const chainId = reserveChainId(handoffRoot, name);
		const lock = acquireChainLock(handoffRoot, chainId, sessionId);
		if (!lock.ok) {
			safeNotify(ctx, COMMAND_TEXT.lockBusy(chainId, lock.ownerPid), "error");
			return;
		}

		const previous = state;
		let checkpointed = false;
		try {
			resetNudgeTracking();
			pendingUserResume = false;
			state = {
				...createIdleState(config),
				enabled: true,
				phase: triggerReason ? "handoff_required" : "running",
				enhancement: { phase: config.promptEnhancement && !triggerReason ? "awaiting_task" : "executing" },
				triggerReason,
				...(triggerReason ? { handoffTriggerKind: triggerKind ?? "manual" } : {}),
				chainId,
				handoffRoot,
				chainIndex: 1,
			};
			syncToolPolicy(pi, state);
			persistState(pi, state);
			checkpointed = true;
			writeChainMeta(handoffRoot, chainId, {
				status: "active",
				activeSessionId: sessionId,
				chainIndex: state.chainIndex,
				config: state.config,
				updatedAt: new Date().toISOString(),
			});
			syncHudAndStatus(pi, ctx, state);
		} catch (error) {
			releaseChainLock(handoffRoot, chainId);
			state = previous;
			pi.setActiveTools(previousTools);
			syncHudAndStatus(pi, ctx, state);
			if (checkpointed) persistState(pi, state);
			throw error;
		}
		pauseOnTurn = false;
		if (triggerReason) return;
		safeNotify(ctx, COMMAND_TEXT.enabled(
			chainId, state.chainIndex, config.maxTokens, config.maxTurns, config.minHandoffTurns, config.minHandoffTokens, config.autoSwitch,
		), "info");
	};

	const restoreFromBranch = (ctx: ExtensionContext, reason: string): void => {
		const baseConfig = loadBaseConfig();
		const restored = restoreState(ctx.sessionManager.getBranch(), baseConfig);
		pauseOnTurn = false;
		resetNudgeTracking();
		pendingUserResume = false;
		if (reason === "tree" && state.enabled && state.chainId && state.handoffRoot &&
			(!restored?.enabled || restored.chainId !== state.chainId || restored.handoffRoot !== state.handoffRoot)) {
			releaseChainLock(state.handoffRoot, state.chainId);
		}

		// Forked sessions never share the parent's chainId, goal, or active.lock.
		if (reason === "fork" && restored?.enabled) {
			const previousChainId = restored.chainId;
			state = createIdleState(baseConfig);
			state.withdrawnTools = restored.withdrawnTools ? [...restored.withdrawnTools] : [];
			syncToolPolicy(pi, state);
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state);
			safeNotify(ctx, LIFECYCLE_TEXT.forkDisabled(previousChainId), "info");
			return;
		}

		if (restored?.enabled && restored.phase !== "idle" && restored.chainId) {
			const root = restored.handoffRoot ?? getHandoffRoot(ctx.cwd);
			const lockResult = claimRestoredChain(root, safeSessionId(ctx), restored);
			if (!lockResult.ok) {
				state = createIdleState(baseConfig);
				state.withdrawnTools = restored.withdrawnTools ? [...restored.withdrawnTools] : [];
				syncToolPolicy(pi, state);
				pauseOnTurn = restored.phase === "running" && !restored.countingPaused && !("stale" in lockResult);
				syncHudAndStatus(pi, ctx, state);
				safeNotify(ctx, "stale" in lockResult
					? LIFECYCLE_TEXT.staleSession(restored.chainId)
					: LIFECYCLE_TEXT.lockLostFallback(restored.chainId, lockResult.ownerPid), "warning");
				return;
			}
			const diskMeta = readChainMeta(root, restored.chainId);
			const goalCorrupt = restored.goalCorrupt === true || diskMeta?.goalCorrupt === true;
			state = {
				...restored,
				handoffRoot: root,
				...(goalCorrupt ? { goal: undefined, goalCorrupt: true } : {}),
			};
			if (goalCorrupt) {
				safeNotify(ctx, LIFECYCLE_TEXT.goalCorruptWarning(restored.chainId), "warning");
			} else if (state.goal) {
				// Same-session restore treats the branch's LonewolfState as authoritative and syncs to meta.json.
				syncGoalToMeta();
			}
			syncToolPolicy(pi, state);
			if (restored.countingPaused || state.enhancement?.phase === "submission_unconfirmed") persistState(pi, state);
			if (state.enhancement?.phase === "submission_unconfirmed") safeNotify(ctx, ENHANCEMENT_TEXT.unconfirmed, "warning");
			if (state.enhancement?.reason === "unknown") safeNotify(ctx, ENHANCEMENT_TEXT.unknown, "warning");
			syncHudAndStatus(pi, ctx, state);
			return;
		}

		const prevWithdrawn = state.withdrawnTools ? [...state.withdrawnTools] : [];
		state = restored ? { ...restored, enabled: false, phase: "idle" } : createIdleState(baseConfig);
		if (prevWithdrawn.length > 0) {
			state.withdrawnTools = [...new Set([...(state.withdrawnTools ?? []), ...prevWithdrawn])];
		}
		syncToolPolicy(pi, state);
		syncHudAndStatus(pi, ctx, state);
	};

	const switchToHandoffSession = async (
		ctx: ExtensionCommandContext,
		handoffRoot: string,
		chainId: string,
	): Promise<void> => {
		const sameChain = state.enabled && state.chainId === chainId && state.handoffRoot === handoffRoot;
		const sessionId = safeSessionId(ctx);
		const current = readChainLock(handoffRoot, chainId);
		if (current?.pid === process.pid && current.sessionId !== sessionId) {
			safeNotify(ctx, COMMAND_TEXT.lockBusy(chainId, current.pid), "error");
			return;
		}
		const lock = acquireChainLock(handoffRoot, chainId, sessionId);
		if (!lock.ok) {
			safeNotify(ctx, COMMAND_TEXT.lockBusy(chainId, lock.ownerPid), "error");
			return;
		}

		let snapshot: PendingHandoffSnapshot | undefined;
		let target: ExtensionContext["sessionManager"] | undefined;
		let delivered = false;
		switchingChainId = sameChain ? chainId : undefined;
		try {
			const meta = readChainMeta(handoffRoot, chainId);
			if (meta?.status !== "pending" || !meta.handoffPath) {
				safeNotify(ctx, COMMAND_TEXT.pendingChainNotFound(chainId), "warning");
				return;
			}
			const trustedPath = resolveTrustedHandoffPath(handoffRoot, chainId, meta.handoffPath);
			if (!trustedPath) {
				safeNotify(ctx, COMMAND_TEXT.handoffFileMissing(meta.handoffPath), "error");
				return;
			}
			const pending: PendingHandoffSnapshot = {
				chainId,
				handoffRoot,
				handoffPath: meta.handoffPath,
				nextChainIndex: meta.chainIndex + 1,
				config: normalizeConfig(meta.config, loadBaseConfig()),
				model: ctx.model,
				thinkingLevel: safeGetThinkingLevel(pi),
			};
			const goalStopped = isGoalLoopStopped(meta.goal, meta.goalCorrupt);
			const goalCorrupt = meta.goalCorrupt === true;
			const kickoffPrompt = buildKickoffPrompt({
				chainId,
				nextChainIndex: pending.nextChainIndex,
				handoffPath: meta.handoffPath,
				nextSessionFocus: meta.nextSessionFocus ?? "",
				goalSummary: meta.goal && !meta.goalCorrupt ? summarizeGoalOneLine(meta.goal) : undefined,
				isEmergencyOverflow: meta.isEmergencyOverflow,
			});
			snapshot = pending;
			const result = await ctx.newSession({
				parentSession: ctx.sessionManager.getSessionFile(),
				async setup(manager) {
					target = manager;
					pendingHandoffs.set(manager, pending);
				},
				withSession: async (replacementCtx) => {
					if (!pending.rollback || target !== replacementCtx.sessionManager) return;
					if (goalCorrupt || goalStopped) {
						// SDK setup entries alone do not create a session file. Keep rollback until shutdown.
						pendingHandoffs.set(target, pending);
						delivered = true;
					}
					if (goalCorrupt) {
						safeNotify(
							replacementCtx,
							LIFECYCLE_TEXT.goalCorruptSessionSwitched(
								chainId,
								pending.nextChainIndex,
								pending.handoffPath,
							),
							"warning",
						);
						return;
					}
					if (goalStopped) {
						const neededInput =
							meta.goal?.blocker?.neededInput ??
							meta.goal?.criteria
								.filter((c) => c.status === "blocked")
								.map((c) => `${c.id}: ${c.reason ?? "blocked"}`)
								.join("; ");
						safeNotify(
							replacementCtx,
							LIFECYCLE_TEXT.goalStoppedSessionSwitched(
								chainId,
								pending.nextChainIndex,
								meta.goal!.loopStatus,
								pending.handoffPath,
								neededInput || undefined,
							),
							"warning",
						);
						return;
					}
					try {
						const start = target.getBranch().length;
						await replacementCtx.sendUserMessage(kickoffPrompt);
						delivered = target.getBranch().slice(start).some((entry) => {
							if (entry.type !== "message" || entry.message.role !== "user") return false;
							const content = entry.message.content;
							return typeof content === "string"
								? content.includes(kickoffPrompt)
								: content.some((part) => part.type === "text" && part.text.includes(kickoffPrompt));
						});
						if (!delivered) throw new Error(LIFECYCLE_TEXT.kickoffNotRecorded);
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						safeNotify(replacementCtx, LIFECYCLE_TEXT.kickoffFailedFallback(pending.handoffPath, message), "error");
					}
				},
			});
			if (result.cancelled) safeNotify(ctx, COMMAND_TEXT.switchCancelled, "info");
		} finally {
			const sourceStillOwnsLock = switchingChainId === chainId;
			switchingChainId = undefined;
			if (!delivered) {
				if (target) pendingHandoffs.delete(target);
				if (snapshot?.rollback) snapshot.rollback();
				else if (!sourceStillOwnsLock) releaseChainLock(handoffRoot, chainId);
			}
		}
	};

	// --- Lifecycle Hooks ---

	// Track genuine interactive user messages only (never extension-sent kickoff U1 or enhancement U2).
	pi.on("input", (event) => {
		if (event.source !== "extension" && event.text.trim() && !event.text.trimStart().startsWith("/")) {
			pendingUserResume = true;
		}
	});

	pi.on("session_start", async (event, ctx) => {
		enhancement.reset();
		resetNudgeTracking();
		pendingUserResume = false;
		lastCwd = ctx.cwd;
		pendingHandoffPrompt = undefined;

		const pending = event.reason === "new" ? pendingHandoffs.get(ctx.sessionManager) : undefined;
		if (pending) {
			pendingHandoffs.delete(ctx.sessionManager);

			if (
				pending.model &&
				(ctx.model?.provider !== pending.model.provider || ctx.model?.id !== pending.model.id)
			) {
				const model =
					ctx.modelRegistry?.find?.(pending.model.provider, pending.model.id) ?? pending.model;
				try {
					await pi.setModel(model);
				} catch {
					// Keep the replacement session usable if auth/model changed.
				}
			}
			if (pending.thinkingLevel) {
				try {
					if (pi.getThinkingLevel() !== pending.thinkingLevel) {
						pi.setThinkingLevel(pending.thinkingLevel);
					}
				} catch {
					// Ignore hosts that do not expose thinking level.
				}
			}

			const { handoffRoot, chainId } = pending;
			const sessionId = safeSessionId(ctx);
			const lock = acquireChainLock(handoffRoot, chainId, sessionId);
			if (!lock.ok) {
				safeNotify(ctx, COMMAND_TEXT.lockBusy(chainId, lock.ownerPid), "error");
				return;
			}
			const previous = readChainMeta(handoffRoot, chainId);
			if (previous?.status !== "pending" || previous.chainIndex + 1 !== pending.nextChainIndex || previous.handoffPath !== pending.handoffPath) {
				safeNotify(ctx, COMMAND_TEXT.pendingChainNotFound(chainId), "warning");
				return;
			}
			const rollback = () => {
				const owner = readChainLock(handoffRoot, chainId);
				if (owner?.pid !== process.pid || owner.sessionId !== sessionId) return;
				try {
					writeChainMeta(handoffRoot, chainId, previous);
				} finally {
					releaseChainLock(handoffRoot, chainId);
					resetToIdle(ctx, loadBaseConfig());
				}
			};
			// Cross-session handoff treats meta.json as authoritative; preserve blocked/paused loopStatus across segments.
			const restoredGoal = previous.goal && !previous.goalCorrupt ? cloneChainGoal(previous.goal) : undefined;
			if (restoredGoal) {
				delete restoredGoal.lastNudgeAnchorId;
				delete restoredGoal.segmentFocus;
			}
			const restoredGoalStopped = isGoalLoopStopped(restoredGoal, previous.goalCorrupt);
			const zeroTurnStreak = previous.consecutiveZeroTurnHandoffs ?? 0;
			state = {
				...createIdleState(pending.config),
				enabled: true,
				phase: "running",
				chainId,
				handoffRoot,
				chainIndex: pending.nextChainIndex,
				...(zeroTurnStreak > 0 ? { consecutiveZeroTurnHandoffs: zeroTurnStreak } : {}),
				...(restoredGoal ? { goal: restoredGoal } : {}),
				...(previous.goalCorrupt ? { goalCorrupt: true } : {}),
				enhancement: {
					phase:
						pending.config.promptEnhancement && !restoredGoalStopped && !previous.goalCorrupt
							? "awaiting_task"
							: "executing",
				},
				lastHandoffPath: pending.handoffPath,
			};
			if (previous.goalCorrupt) {
				safeNotify(ctx, LIFECYCLE_TEXT.goalCorruptWarning(chainId), "warning");
			}
			try {
				syncToolPolicy(pi, state);
				persistState(pi, state);
				const nextMeta = {
					...previous,
					status: "active" as const,
					chainIndex: state.chainIndex,
					config: state.config,
					...(restoredGoal ? { goal: cloneChainGoal(restoredGoal) } : {}),
					...(previous.goalCorrupt ? { goalCorrupt: true } : {}),
					...(zeroTurnStreak > 0 ? { consecutiveZeroTurnHandoffs: zeroTurnStreak } : {}),
					activeSessionId: sessionId,
					updatedAt: new Date().toISOString(),
				};
				if (previous.goalCorrupt) delete nextMeta.goal;
				writeChainMeta(handoffRoot, chainId, nextMeta);
				syncHudAndStatus(pi, ctx, state);
				pending.rollback = rollback;
			} catch (error) {
				rollback();
				throw error;
			}
			cleanupExpiredChains(pending.handoffRoot, state.config.retentionDays);
			return;
		}

		const clear = pendingClears.get(ctx.sessionManager);
		if (event.reason === "new" && clear?.lonewolfConfig) {
			const config = normalizeConfig(clear.lonewolfConfig, loadBaseConfig());
			delete clear.lonewolfConfig;
			startFreshChain(ctx, config);
		} else {
			restoreFromBranch(ctx, event.reason);
		}

		const cleanupRoot = state.handoffRoot ?? getHandoffRoot(ctx.cwd);
		cleanupExpiredChains(cleanupRoot, state.config.retentionDays);

		if (!state.enabled) {
			const pendingChains = listPendingChains(cleanupRoot);
			if (pendingChains.length > 0) {
				safeNotify(
					ctx,
					LIFECYCLE_TEXT.pendingFound(pendingChains.length, pendingChains[0].chainId),
					"info",
				);
			}
		}
	});

	pi.on("session_tree", (_event, ctx) => {
		enhancement.reset();
		resetNudgeTracking();
		pendingUserResume = false;
		lastCwd = ctx.cwd;
		pendingHandoffPrompt = undefined;
		restoreFromBranch(ctx, "tree");
	});

	pi.on("before_agent_start", async (event, ctx) => {
		const interactiveUserStart = pendingUserResume && event.messageType === "user";
		pendingUserResume = false;
		if (event.messageType === "user") delete state.awaitingNextTaskTurn;

		if (!state.enabled) return;

		// Natural resume on genuine interactive user input only (never on Chain #2 kickoff U1 or U2).
		if (interactiveUserStart && state.phase === "running" && state.goal && !state.goalCorrupt) {
			resetNudgeTracking();
			const goal = state.goal;
			const blocker = goal.blocker;
			const resume = blocker ? ctx.hasUI && await ctx.ui.confirm(
				"Has this Lonewolf blocker been resolved?",
				`${blocker.reason}\n${blocker.neededInput}\nConfirm to clear the blocker and resume execution.`,
			).catch(() => false) : isGoalLoopStopped(goal);
			if (!state.enabled) return;
			if (resume && state.phase === "running" && state.goal === goal && goal.blocker === blocker) {
				goal.loopStatus = "active";
				goal.stagnantCount = 0;
				goal.nudgesWithoutGoalDelta = 0;
				delete goal.pauseReason;
				delete goal.blocker;
				delete goal.lastNudgeAnchorId;
				persistState(pi, state);
				syncGoalToMeta();
				syncHudAndStatus(pi, ctx, state);
			}
		}

		const opts = event.systemPromptOptions;
		if (!opts) return;

		if (state.config.disallowSubagents) {
			opts.sections.pi_tachikoma_lonewolf = GUARD_TEXT.systemPromptConstraint;
			delete opts.sections.pi_tachikoma_agents;
			delete opts.sections.pi_tachikoma_workflow;
			opts.selectedTools = opts.selectedTools.filter(
				(toolName) => !isBlockedSubagentTool(toolName, state.config),
			);
		}

		const effectiveGoal = !state.goalCorrupt ? (enhancement.pendingGoalForStartedU2() ?? state.goal) : undefined;
		if (state.phase === "running" && effectiveGoal) {
			opts.sections.pi_tachikoma_goal = renderGoalSection(effectiveGoal, state.lastHandoffPath);
		} else if (state.phase === "running" && state.lastHandoffPath) {
			opts.sections.pi_tachikoma_goal =
				`Latest Lonewolf handoff file on disk: \`${state.lastHandoffPath}\`. ` +
				"Read it with `read` before editing if details are needed; if unreadable or missing critical context, pause and report the gap.";
		} else {
			delete opts.sections.pi_tachikoma_goal;
		}

		if (state.phase === "handoff_required") {
			if (!opts.selectedTools.includes(WRITE_HANDOFF_TOOL_NAME)) {
				opts.selectedTools = [...opts.selectedTools, WRITE_HANDOFF_TOOL_NAME];
			}
		} else {
			opts.selectedTools = opts.selectedTools.filter((name) => name !== WRITE_HANDOFF_TOOL_NAME);
		}

		const goalStopped = state.phase === "running" && isGoalLoopStopped(effectiveGoal, state.goalCorrupt);
		if (goalStopped) {
			opts.selectedTools = opts.selectedTools.filter((toolName) => GOAL_STOPPED_READONLY_WHITELIST.has(toolName));
		}

		const allowUpdateGoal =
			state.phase === "running" && !goalStopped && !enhancement.turnTool() && Boolean(effectiveGoal);
		if (allowUpdateGoal) {
			if (!opts.selectedTools.includes(UPDATE_GOAL_TOOL_NAME)) {
				opts.selectedTools = [...opts.selectedTools, UPDATE_GOAL_TOOL_NAME];
			}
		} else {
			opts.selectedTools = opts.selectedTools.filter((name) => name !== UPDATE_GOAL_TOOL_NAME);
		}
	});

	pi.on("turn_start", () => {
		if (pauseOnTurn) {
			pi.appendEntry(LONEWOLF_PAUSE_ENTRY_TYPE);
			pauseOnTurn = false;
		}
		if (state.enabled) syncToolPolicy(pi, state, enhancement.turnTool(), enhancement.hasPendingGoal());
	});

	pi.on("context", (event) => {
		if (pendingHandoffPrompt && state.phase === "handoff_required") {
			event.messages.push({ role: "user", content: pendingHandoffPrompt, timestamp: Date.now() });
			pendingHandoffPrompt = undefined;
		}
		if (
			!state.enabled ||
			state.phase === "idle" ||
			!state.config.redactToolResults ||
			enhancement.isVerifyingContext() ||
			state.enhancement?.phase === "enhancing" ||
			state.enhancement?.phase === "submitting"
		) {
			return;
		}
		const res = redactContextMessages(event.messages);
		if (res.changed) return { messages: res.messages };
	});

	pi.on("context_with_system", (event) => {
		if (!state.enabled || state.phase === "idle" || !state.config.redactToolResults) {
			return;
		}
		const res = redactContextMessages(event.messages);
		if (res.changed) return { messages: res.messages };
	});

	pi.on("tool_call", (event) => {
		if (!state.enabled || state.phase === "idle") return;

		if (state.config.disallowSubagents) {
			if (isBlockedSubagentTool(event.toolName, state.config)) {
				return { block: true, reason: GUARD_TEXT.subagentBlocked(event.toolName) };
			}
			if (event.toolName === "bash" || event.toolName === "powershell") {
				const command =
					event.input && typeof (event.input as { command?: unknown }).command === "string"
						? (event.input as { command: string }).command
						: "";
				if (isNestedPiCommand(command)) {
					return { block: true, reason: GUARD_TEXT.nestedPiBlocked(event.toolName) };
				}
			}
		}

		if (state.config.blockSensitiveFiles) {
			if (event.toolName === "read" || event.toolName === "grep") {
				const filePath =
					event.input && typeof (event.input as { path?: unknown }).path === "string"
						? (event.input as { path: string }).path
						: "";
				const category = isSensitiveFilePath(filePath, state.config.allowedSensitivePaths);
				if (category) {
					return { block: true, reason: GUARD_TEXT.sensitiveFileBlocked(filePath, category) };
				}
			} else if (event.toolName === "bash" || event.toolName === "powershell") {
				const command =
					event.input && typeof (event.input as { command?: unknown }).command === "string"
						? (event.input as { command: string }).command
						: "";
				const dumpReason = isSensitiveDumpCommand(command, state.config.allowedSensitivePaths);
				if (dumpReason) {
					return { block: true, reason: GUARD_TEXT.sensitiveCommandBlocked(dumpReason) };
				}
			}
		}

		if (state.phase === "running" && isGoalLoopStopped(state.goal, state.goalCorrupt)) {
			if (!GOAL_STOPPED_READONLY_WHITELIST.has(event.toolName)) {
				return {
					block: true,
					reason: GUARD_TEXT.goalStoppedToolBlocked(event.toolName, state.goal!.loopStatus),
				};
			}
		}

		if (state.phase === "handoff_required") {
			if (!HANDOFF_READONLY_WHITELIST.has(event.toolName)) {
				return { block: true, reason: GUARD_TEXT.handoffRequiredBlocked(event.toolName) };
			}
		}

		if (state.phase === "handoff_ready") {
			return { block: true, reason: GUARD_TEXT.handoffReadyBlocked(event.toolName) };
		}
	});

	pi.on("tool_result", (event) => {
		if (!state.enabled || state.phase === "idle" || !state.config.redactToolResults) return;
		let contentChanged = false;
		const nextContent = event.content.map((part) => {
			if (part.type !== "text") return part;
			const redacted = redactSecrets(part.text);
			if (redacted === part.text) return part;
			contentChanged = true;
			return { ...part, text: redacted };
		});
		const structuredResult =
			event.structuredContent !== undefined ? redactJsonValue(event.structuredContent) : undefined;
		if (!contentChanged && !structuredResult?.changed) return;
		const withNotice = [...nextContent, { type: "text" as const, text: GUARD_TEXT.toolResultRedactedNotice }];
		return {
			content: withNotice,
			...(structuredResult ? { structuredContent: structuredResult.value } : {}),
		};
	});

	pi.on("turn_end", (event, ctx) => {
		if (!state.enabled || state.phase !== "running") return;
		const enhancing = enhancement.turnEnd(event, ctx);
		if (event.outcome === "error" && !enhancing && state.goal && !state.goalCorrupt && state.goal.loopStatus === "active") {
			const gatewayError = isGatewayRiskError(event.message);
			if (gatewayError) {
				state.goal.loopStatus = "paused";
				state.goal.pauseReason = "gateway_blocked";
				resetNudgeTracking();
				persistState(pi, state);
				syncGoalToMeta();
				syncHudAndStatus(pi, ctx, state);
				safeNotify(ctx, LIFECYCLE_TEXT.goalPausedGateway(state.chainId ?? "", gatewayError), "warning");
			}
			return;
		}
		if (event.outcome !== "completed") return;
		if (state.awaitingNextTaskTurn) {
			if (!enhancing && event.messageEntryId && event.messageEntryId !== state.lastCountedEntryId) {
				state.lastCountedEntryId = event.messageEntryId;
				persistState(pi, state);
			}
			syncHudAndStatus(pi, ctx, state);
			return;
		}
		if (!enhancing) {
			if (event.messageEntryId && event.messageEntryId === state.lastCountedEntryId) return;
			state.lastCountedEntryId = event.messageEntryId;
			state.turnCount += 1;
			state.consecutiveZeroTurnHandoffs = 0;
			if (event.toolResults.length > 0) {
				const hasRealTool = event.toolResults.some(
					(result) => !noOpGoalCallIds.has(result.toolCallId) && !isLonewolfBlockedToolResult(result),
				);
				if (hasRealTool) hasToolActionSinceLastNudge = true;
			}
		}
		const tokens = safeContextTokens(ctx);
		if (isGoalLoopStopped(state.goal, state.goalCorrupt)) {
			if (!enhancing) persistState(pi, state);
			syncHudAndStatus(pi, ctx, state, tokens);
			return;
		}
		const outcome = evaluateThresholds(state, tokens);

		if (outcome.kind === "handoff") {
			const reason = thresholdReason(outcome, tokens);
			enterHandoffRequired(ctx, reason, "auto");

			const loopWillContinue =
				event.toolResults.length > 0 ||
				(event.context?.pendingMessages?.length ?? 0) > 0 ||
				ctx.hasPendingMessages();
			const content = buildHandoffUserPrompt(reason, undefined, state.goal);
			if (loopWillContinue) {
				return {
					entries: [{ type: "custom_message", customType: "pi-tachikoma:lonewolf-handoff", content, display: true }],
					continue: true,
				};
			}
			pendingHandoffPrompt = content;
			return;
		}

		if (outcome.kind === "soft_turn_warn") {
			if (!outcome.alreadyWarned) {
				state.turnWarned = true;
				safeNotify(
					ctx,
					LIFECYCLE_TEXT.softTurnWarn(
						state.turnCount,
						state.config.maxTurns,
						state.config.minHandoffTokens,
						HARD_TURN_LIMIT,
					),
					"warning",
				);
			}
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state, tokens);
			return;
		}

		if (outcome.kind === "soft_token_warn") {
			if (!outcome.alreadyWarned) {
				state.softWarned = true;
				safeNotify(
					ctx,
					LIFECYCLE_TEXT.softTokenWarn(tokens!, state.config.maxTokens, state.turnCount, state.config.minHandoffTurns),
					"warning",
				);
			}
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state, tokens);
			return;
		}

		if (!enhancing) persistState(pi, state);
		syncHudAndStatus(pi, ctx, state, tokens);
	});

	pi.on("session_before_compact", async (event, ctx) => {
		if (!state.enabled || state.phase === "idle") return;
		if (event.reason === "manual") {
			enhancement.stop(ctx, "changed");
			return;
		}
		if (state.phase === "running" && state.awaitingNextTaskTurn) return;
		if (state.phase === "handoff_ready") return { cancel: true };
		// Minimum handoff turns takes priority over compaction-triggered handoffs; allow native compaction instead.
		if (state.phase === "running" && state.turnCount < state.config.minHandoffTurns) return;

		if (event.reason === "threshold") {
			if (state.phase === "running" && !isGoalLoopStopped(state.goal, state.goalCorrupt)) {
				enterHandoffRequired(ctx, LIFECYCLE_TEXT.compactInterceptReason, "auto");
				safeNotify(ctx, LIFECYCLE_TEXT.compactInterceptReason, "info");
				pendingHandoffPrompt = buildHandoffUserPrompt(LIFECYCLE_TEXT.compactInterceptReason, undefined, state.goal);
			}
			return { cancel: true };
		}

		if (event.reason === "overflow") {
			enhancement.reset();
			resetNudgeTracking();
			if (!state.chainId) state.chainId = generateChainId();
			const root = state.handoffRoot ?? getHandoffRoot(ctx.cwd);
			state.handoffRoot = root;
			const result = await buildEmergencyOverflowHandoff(
				pi,
				ctx,
				state,
				root,
				event.branchEntries,
				event.signal,
			);
			if (result.meta.goalCorrupt) {
				delete state.goal;
				state.goalCorrupt = true;
			} else if (result.meta.goal) {
				state.goal = cloneChainGoal(result.meta.goal);
			}
			state.phase = "handoff_ready";
			state.handoffTriggerKind = "auto";
			state.consecutiveZeroTurnHandoffs = result.meta.consecutiveZeroTurnHandoffs ?? 0;
			state.lastHandoffPath = result.handoffPath;
			state.triggerReason = LIFECYCLE_TEXT.overflowEmergencyReason;
			pendingHandoffPrompt = undefined;
			syncToolPolicy(pi, state);
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state);
			safeNotify(ctx, LIFECYCLE_TEXT.overflowEmergencyNotice(result.handoffPath), "warning");
			return { cancel: true };
		}
	});

	// --- pi-goal autonomous continuation boundary ---

	pi.on("agent_before_settle", (event, ctx) => {
		// Gate 1: active running execution with valid active ChainGoal only.
		if (
			!state.enabled ||
			state.phase !== "running" ||
			state.enhancement?.phase !== "executing" ||
			!state.goal ||
			state.goalCorrupt ||
			state.goal.loopStatus !== "active"
		) {
			return;
		}
		// Gate 2: normal completion with no other continuation or queued messages.
		// Note: event.context.canContinue is false before we append our custom_message (because finalRole === "assistant");
		// Pi re-evaluates finalContext.canContinue after our custom_message draft is appended.
		if (
			event.outcome !== "completed" ||
			event.continue ||
			event.context.pendingMessages.length > 0 ||
			ctx.hasPendingMessages()
		) {
			return;
		}
		// Gate 3: chain lock ownership must still be valid.
		if (!state.handoffRoot || !state.chainId) return;
		const owner = readChainLock(state.handoffRoot, state.chainId);
		if (!owner || owner.pid !== process.pid || owner.sessionId !== safeSessionId(ctx)) return;

		// Gate 4: check all-dropped scope or blocked-only state.
		const active = state.goal.criteria.filter((c) => c.status !== "dropped");
		if (active.length === 0) {
			state.goal.loopStatus = "paused";
			state.goal.pauseReason = "all_dropped";
			resetNudgeTracking();
			persistState(pi, state);
			syncGoalToMeta();
			syncHudAndStatus(pi, ctx, state);
			safeNotify(ctx, LIFECYCLE_TEXT.goalPausedAllDropped(state.chainId), "warning");
			return;
		}
		const remaining = active.filter((c) => c.status === "pending" || c.status === "in_progress");
		const blockedItems = active.filter((c) => c.status === "blocked");
		if (remaining.length === 0 && (blockedItems.length > 0 || Boolean(state.goal.blocker))) {
			state.goal.loopStatus = "blocked";
			resetNudgeTracking();
			persistState(pi, state);
			syncGoalToMeta();
			syncHudAndStatus(pi, ctx, state);
			const needed =
				state.goal.blocker?.neededInput ??
				blockedItems.map((b) => `${b.id}: ${b.reason ?? "blocked"}`).join("; ");
			safeNotify(ctx, LIFECYCLE_TEXT.goalBlocked(state.chainId, needed), "warning");
			return;
		}

		// Gate 5: fast & slow two-tier deterministic circuit breaker.
		if (!hasToolActionSinceLastNudge && !hasGoalDeltaSinceLastNudge) {
			state.goal.stagnantCount += 1;
		} else {
			state.goal.stagnantCount = 0;
		}
		if (!hasGoalDeltaSinceLastNudge) {
			state.goal.nudgesWithoutGoalDelta += 1;
		} else {
			state.goal.nudgesWithoutGoalDelta = 0;
		}

		if (state.goal.stagnantCount >= FAST_STAGNANT_LIMIT || state.goal.nudgesWithoutGoalDelta >= SLOW_NUDGE_LIMIT) {
			const reason =
				state.goal.stagnantCount >= FAST_STAGNANT_LIMIT
					? `${FAST_STAGNANT_LIMIT} consecutive stops without tool calls or goal progress`
					: `${SLOW_NUDGE_LIMIT} consecutive continuations without Chain Goal progress`;
			state.goal.loopStatus = "paused";
			state.goal.pauseReason = "stagnant";
			resetNudgeTracking();
			persistState(pi, state);
			syncGoalToMeta();
			syncHudAndStatus(pi, ctx, state);
			safeNotify(ctx, LIFECYCLE_TEXT.goalPausedStagnant(state.chainId, reason), "warning");
			return;
		}

		// Gate 6: boundary deduplication & hidden continuation prompt injection.
		const anchorId = normalizeNudgeAnchorId(ctx.sessionManager.getBranch().at(-1)?.id);
		if (anchorId && anchorId === state.goal.lastNudgeAnchorId) return;
		state.goal.lastNudgeAnchorId = anchorId;
		resetNudgeTracking();
		persistState(pi, state);
		syncGoalToMeta();

		return {
			entries: [
				...event.entries,
				{
					type: "custom_message",
					customType: GOAL_CONTINUE_CUSTOM_TYPE,
					content: buildGoalContinuePrompt(state.goal),
					display: false,
				},
			],
			continue: true,
		};
	});

	pi.on("agent_settled", (event, ctx) => {
		enhancement.settled(ctx, event.aborted);
		if (!state.enabled || state.phase === "idle") return;

		if (event.aborted) {
			pendingHandoffPrompt = undefined;
			resetNudgeTracking();
			if (state.phase === "running" && state.goal && !state.goalCorrupt && state.goal.loopStatus === "active") {
				state.goal.loopStatus = "paused";
				state.goal.pauseReason = "user_abort";
				persistState(pi, state);
				syncGoalToMeta();
				syncHudAndStatus(pi, ctx, state);
				safeNotify(ctx, LIFECYCLE_TEXT.goalPausedAbort(state.chainId ?? ""), "warning");
			}
			if (state.phase === "handoff_required" || state.phase === "handoff_ready") {
				safeNotify(ctx, LIFECYCLE_TEXT.abortedDuringHandoff(state.phase), "warning");
			}
			return;
		}

		const deferHandoff = (prompt: string, next = false) => {
			pi.sendUserMessage(prompt, next ? { expandPromptTemplates: true } : undefined);
			if (ctx.mode === "rpc") {
				pi.appendEntry("pi-tachikoma:lonewolf-deferred", {
					sessionId: safeSessionId(ctx),
					chainId: state.chainId,
					chainIndex: state.chainIndex + (next ? 1 : 0),
				});
			}
		};
		if (state.phase === "handoff_required") {
			if (pendingHandoffPrompt) {
				const prompt = pendingHandoffPrompt;
				pendingHandoffPrompt = undefined;
				deferHandoff(prompt);
				return;
			}
			if (state.handoffRetryCount < state.config.maxHandoffRetries) {
				state.handoffRetryCount += 1;
				persistState(pi, state);
				deferHandoff(HANDOFF_RETRY_PROMPT);
			} else {
				safeNotify(
					ctx,
					LIFECYCLE_TEXT.handoffRetryExhausted(state.config.maxHandoffRetries),
					"warning",
				);
			}
			return;
		}

		if (state.phase === "handoff_ready") {
			if (state.goalCorrupt) {
				safeNotify(
					ctx,
					LIFECYCLE_TEXT.goalCorruptAutoSwitchPaused(state.chainId ?? "", state.chainIndex),
					"warning",
				);
				return;
			}
			if (isGoalLoopStopped(state.goal, state.goalCorrupt)) {
				const neededInput =
					state.goal?.blocker?.neededInput ??
					state.goal?.criteria
						.filter((c) => c.status === "blocked")
						.map((c) => `${c.id}: ${c.reason ?? "blocked"}`)
						.join("; ");
				safeNotify(
					ctx,
					LIFECYCLE_TEXT.goalStoppedAutoSwitchPaused(
						state.chainId ?? "",
						state.chainIndex,
						state.goal!.loopStatus,
						neededInput || undefined,
					),
					"warning",
				);
				return;
			}
			const zeroTurnStreak = state.consecutiveZeroTurnHandoffs ?? 0;
			if (state.config.autoSwitch && zeroTurnStreak >= ZERO_TURN_HANDOFF_LIMIT) {
				safeNotify(
					ctx,
					LIFECYCLE_TEXT.zeroTurnAutoSwitchPaused(
						state.chainId ?? "",
						state.chainIndex,
						zeroTurnStreak,
						state.config.maxTokens,
					),
					"warning",
				);
				return;
			}
			if (state.config.autoSwitch) {
				deferHandoff("/lonewolf next", true);
			} else {
				const isTui = ctx.hasUI && ctx.mode === "tui";
				if (isTui) {
					try { ctx.ui.setEditorText("/lonewolf next"); } catch { /* Best-effort prefill. */ }
				}
				safeNotify(
					ctx,
					LIFECYCLE_TEXT.semiAutoNextReady(state.chainId ?? "", state.chainIndex, isTui),
					"info",
				);
			}
		}
	});

	pi.on("session_shutdown", (event, ctx) => {
		enhancement.reset();
		resetNudgeTracking();
		pendingUserResume = false;
		const sessionId = safeSessionId(ctx);
		const clear = pendingClears.get(ctx.sessionManager);
		if (event.reason === "new" && clear && state.enabled && state.phase !== "idle") {
			clear.lonewolfConfig = cloneConfig(state.config);
		}
		clearLonewolfHudState(sessionId, pi.events);
		try { ctx.ui.setStatus("lonewolf", undefined); } catch { /* Best-effort UI cleanup. */ }

		if (state.enabled && state.chainId && state.handoffRoot) {
			const shouldRelease =
				event.reason === "quit" ||
				(event.reason !== "reload" && switchingChainId !== state.chainId);
			if (shouldRelease) {
				const pending = pendingHandoffs.get(ctx.sessionManager);
				pendingHandoffs.delete(ctx.sessionManager);
				if (
					pending?.rollback && pending.chainId === state.chainId && pending.handoffRoot === state.handoffRoot &&
					pending.nextChainIndex === state.chainIndex && state.phase !== "handoff_ready" &&
					!ctx.sessionManager.getEntries().some(e => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"))
				) {
					pending.rollback();
				} else {
					releaseChainLock(state.handoffRoot, state.chainId);
				}
			}
		}
		switchingChainId = undefined;
	});

	// --- update_goal tool ---

	pi.registerTool({
		name: UPDATE_GOAL_TOOL_NAME,
		label: UPDATE_GOAL_TOOL_TEXT.label,
		description: UPDATE_GOAL_TOOL_TEXT.description,
		parameters: UPDATE_GOAL_PARAMS_SCHEMA,
		exposure: "model-only",
		defaultActive: false,
		executionMode: "sequential",
		async execute(toolCallId, params, _signal, _onUpdate, ctx) {
			if (state.goalCorrupt) {
				noOpGoalCallIds.add(toolCallId);
				return {
					content: [{ type: "text", text: UPDATE_GOAL_TOOL_TEXT.corrupt }],
					details: { ok: false, corrupt: true },
					isError: true,
				};
			}
			if (
				!state.enabled ||
				state.phase !== "running" ||
				state.enhancement?.phase !== "executing" ||
				!state.goal ||
				!state.chainId ||
				!state.handoffRoot
			) {
				noOpGoalCallIds.add(toolCallId);
				return {
					content: [{ type: "text", text: UPDATE_GOAL_TOOL_TEXT.notActive }],
					details: { ok: false },
					isError: true,
				};
			}
			const owner = readChainLock(state.handoffRoot, state.chainId);
			if (!owner || owner.pid !== process.pid || owner.sessionId !== safeSessionId(ctx)) {
				noOpGoalCallIds.add(toolCallId);
				return {
					content: [{ type: "text", text: UPDATE_GOAL_TOOL_TEXT.notActive }],
					details: { ok: false, ownershipLost: true },
					isError: true,
				};
			}

			const applied = applyGoalUpdates(state.goal, params, { strict: true });
			if (!applied.ok) {
				noOpGoalCallIds.add(toolCallId);
				return {
					content: [{ type: "text", text: `Goal update rejected:\n${applied.errors.map((e) => `- ${e}`).join("\n")}` }],
					details: { ok: false, errors: applied.errors },
					isError: true,
				};
			}

			state.goal = applied.goal;
			if (applied.substantiveChanged) {
				hasGoalDeltaSinceLastNudge = true;
			} else {
				noOpGoalCallIds.add(toolCallId);
			}

			if (params.loopAction === "complete") {
				const completion = evaluateGoalCompletion(state.goal);
				if (!completion.complete) {
					if (applied.changed) {
						persistState(pi, state);
						syncGoalToMeta();
						syncHudAndStatus(pi, ctx, state);
					}
					return {
						content: [{ type: "text", text: UPDATE_GOAL_TOOL_TEXT.incomplete(completion.gaps) }],
						details: { ok: true, complete: false, changed: applied.changed, gaps: completion.gaps },
					};
				}

				const completedChainId = state.chainId;
				const completedChainIndex = state.chainIndex;
				const completedRoot = state.handoffRoot;
				state.goal.loopStatus = "completed";
				delete state.goal.blocker;
				delete state.goal.pauseReason;
				const finalGoal = cloneChainGoal(state.goal);

				updateChainMeta(completedRoot, completedChainId, (curr) =>
					curr
						? { ...curr, status: "completed", goal: finalGoal, updatedAt: new Date().toISOString() }
						: undefined,
				);
				releaseChainLock(completedRoot, completedChainId);
				const nextChainId = continueInLonewolfAfterCompletion(ctx, completedRoot);
				safeNotify(ctx, LIFECYCLE_TEXT.taskCompleted(completedChainId, completedChainIndex, nextChainId), "info");

				return {
					content: [{ type: "text", text: UPDATE_GOAL_TOOL_TEXT.completed(completedChainId, completedChainIndex, nextChainId) }],
					details: {
						ok: true,
						complete: true,
						chainId: completedChainId,
						chainIndex: completedChainIndex,
						...(nextChainId ? { nextChainId } : {}),
					},
				};
			}

			if (applied.changed) {
				persistState(pi, state);
				syncGoalToMeta();
				syncHudAndStatus(pi, ctx, state);
			}

			if (params.loopAction === "blocked") {
				syncToolPolicy(pi, state);
				const reason = state.goal.blocker?.reason ?? "Blocked on user input";
				const needed =
					state.goal.blocker?.neededInput ??
					state.goal.criteria.filter((c) => c.status === "blocked").map((c) => `${c.id}: ${c.reason}`).join("; ");
				safeNotify(ctx, LIFECYCLE_TEXT.goalBlocked(state.chainId, needed), "warning");
				return {
					content: [{ type: "text", text: UPDATE_GOAL_TOOL_TEXT.blocked(reason, needed) }],
					details: { ok: true, blocked: true, changed: applied.changed },
				};
			}

			const summary = summarizeGoalOneLine(state.goal);
			return {
				content: [
					{
						type: "text",
						text: applied.substantiveChanged
							? `Goal updated (${summary}).`
							: applied.changed
								? `Progress note recorded (${summary}); no criterion status changed.`
								: `No new goal changes recorded (${summary}).`,
					},
				],
				details: { ok: true, changed: applied.changed, substantiveChanged: applied.substantiveChanged, summary },
			};
		},
	});

	// --- write_handoff tool ---

	const writeHandoffParameters = Type.Object({
		nextSessionFocus: Type.String({ description: HANDOFF_TOOL_TEXT.params.nextSessionFocus }),
		goalUpdates: Type.Optional(GOAL_UPDATES_SCHEMA),
		taskChecklist: Type.Optional(
			Type.Array(Type.String(), { description: HANDOFF_TOOL_TEXT.params.taskChecklist }),
		),
		verifiedState: Type.Array(Type.String(), { description: HANDOFF_TOOL_TEXT.params.verifiedState }),
		uncertaintiesAndBlockers: Type.Array(Type.String(), {
			description: HANDOFF_TOOL_TEXT.params.uncertaintiesAndBlockers,
		}),
		rejectedAlternatives: Type.Array(Type.String(), {
			description: HANDOFF_TOOL_TEXT.params.rejectedAlternatives,
		}),
		artifactRefs: Type.Array(Type.String(), { description: HANDOFF_TOOL_TEXT.params.artifactRefs }),
		nextActions: Type.Array(Type.String(), { description: HANDOFF_TOOL_TEXT.params.nextActions }),
		suggestedSkills: Type.Optional(
			Type.Array(Type.String(), { description: HANDOFF_TOOL_TEXT.params.suggestedSkills }),
		),
		isTaskComplete: Type.Optional(
			Type.Boolean({ description: HANDOFF_TOOL_TEXT.params.isTaskComplete }),
		),
	});

	pi.registerTool({
		name: WRITE_HANDOFF_TOOL_NAME,
		label: HANDOFF_TOOL_TEXT.label,
		description: HANDOFF_TOOL_TEXT.description,
		parameters: writeHandoffParameters,
		exposure: "model-only",
		defaultActive: false,
		executionMode: "sequential",
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const original = state;
			const { chainId, handoffRoot, chainIndex } = original;
			const sessionId = safeSessionId(ctx);
			const gitSnapshot = await collectGitSnapshot(pi, ctx.cwd, { signal });
			// Extension commands can stop or replace the chain while Git runs.
			const owner = handoffRoot && chainId ? readChainLock(handoffRoot, chainId) : undefined;
			if (
				!chainId || !handoffRoot || state !== original || !state.enabled || state.phase !== "handoff_required" ||
				state.chainId !== chainId || state.handoffRoot !== handoffRoot || state.chainIndex !== chainIndex ||
				owner?.pid !== process.pid || owner.sessionId !== sessionId
			) throw new Error("Lonewolf handoff is no longer active for this session.");

			let goalWarnings: readonly string[] = [];
			let rejectedAddCriteria: readonly string[] = [];
			let byteLimitRejected = false;
			let completionGaps: readonly string[] = [];
			let isTaskComplete = false;

			if (state.goal && !state.goalCorrupt) {
				if (params.goalUpdates) {
					const applied = applyGoalUpdates(state.goal, params.goalUpdates, { strict: false });
					state.goal = applied.goal;
					goalWarnings = applied.warnings;
					rejectedAddCriteria = applied.rejectedAddCriteria ?? [];
					byteLimitRejected = applied.byteLimitRejected === true;
				}
				if (rejectedAddCriteria.length > 0 || byteLimitRejected) {
					const existingBlocker = state.goal.blocker;
					const unrecordedText =
						rejectedAddCriteria.length > 0
							? `Confirm scope or how to handle unrecorded requirement(s): ${rejectedAddCriteria.join("; ")}`
							: "Shorten goal summaries/notes or inspect handoff blockers before continuing";
					const blockerResult = applyBlockerWithinLimit(state.goal, {
						reason:
							existingBlocker?.reason ??
							(rejectedAddCriteria.length > 0
								? "New acceptance criteria could not be recorded in Chain Goal"
								: "Goal updates exceeded the 8 KiB serialized limit during handoff"),
						tried: [
							...(existingBlocker?.tried ?? []),
							"Attempted to apply goalUpdates during write_handoff",
						],
						neededInput: existingBlocker
							? `${existingBlocker.neededInput}; ${unrecordedText}`
							: unrecordedText,
					});
					state.goal = blockerResult.goal;
				}
				if (params.isTaskComplete === true) {
					const completion = evaluateGoalCompletion(state.goal);
					if (completion.complete && goalWarnings.length === 0) {
						state.goal.loopStatus = "completed";
						delete state.goal.blocker;
						delete state.goal.pauseReason;
						isTaskComplete = true;
					} else {
						completionGaps = [
							...completion.gaps,
							...goalWarnings.map((warning) => `Unresolved goal update warning: ${warning}`),
						];
						isTaskComplete = false;
					}
				}
				if (!isTaskComplete && state.goal.loopStatus === "active") {
					const active = state.goal.criteria.filter((c) => c.status !== "dropped");
					const remaining = active.filter((c) => c.status === "pending" || c.status === "in_progress");
					const blockedItems = active.filter((c) => c.status === "blocked");
					if (state.goal.blocker || (remaining.length === 0 && blockedItems.length > 0)) {
						state.goal.loopStatus = "blocked";
						delete state.goal.pauseReason;
					} else if (active.length === 0) {
						state.goal.loopStatus = "paused";
						state.goal.pauseReason = "all_dropped";
					}
				}
			} else if (!state.goalCorrupt && params.isTaskComplete === true) {
				if (params.taskChecklist !== undefined) {
					const normalized = normalizeChecklist(params.taskChecklist);
					isTaskComplete = normalized.length > 0 && normalized.every((item) => item.mark === "x");
					if (!isTaskComplete) {
						completionGaps = ["All milestone taskChecklist items must be non-empty and marked [x] to complete."];
					}
				} else {
					isTaskComplete = params.verifiedState.some((item) => item.trim().length > 0);
					if (!isTaskComplete) {
						completionGaps = ["At least one verifiedState observation is required to complete without a checklist."];
					}
				}
			} else if (state.goalCorrupt && params.isTaskComplete === true) {
				completionGaps = ["Goal metadata is corrupted; refusing automatic completion."];
				isTaskComplete = false;
			}

			const handoffUncertainties = [
				...params.uncertaintiesAndBlockers,
				...rejectedAddCriteria.map(
					(criterion) => `Unrecorded acceptance criterion (not persisted in Chain Goal): ${criterion}`,
				),
				...goalWarnings.map((warning) => `Goal update warning during handoff: ${warning}`),
			];

			const sourceSession = ctx.sessionManager.getSessionFile() ?? "(in-memory)";
			const markdown = renderHandoffMarkdown({
				chainId,
				chainIndex,
				createdAt: new Date().toISOString(),
				triggerReason: state.triggerReason ?? LIFECYCLE_TEXT.manualHandoffReason(),
				sourceSession,
				nextSessionFocus: params.nextSessionFocus,
				goal: !state.goalCorrupt ? state.goal : undefined,
				taskChecklist: !state.goal ? params.taskChecklist : undefined,
				verifiedState: params.verifiedState,
				uncertaintiesAndBlockers: handoffUncertainties,
				rejectedAlternatives: params.rejectedAlternatives,
				artifactRefs: params.artifactRefs,
				nextActions: params.nextActions,
				suggestedSkills: params.suggestedSkills,
				gitSnapshot,
			});

			const isAutoZeroTurn = !isTaskComplete && state.turnCount === 0 && state.handoffTriggerKind !== "manual";
			const nextZeroTurnHandoffs = isAutoZeroTurn ? (state.consecutiveZeroTurnHandoffs ?? 0) + 1 : 0;

			const committed = commitHandoff({
				handoffRoot,
				chainId,
				chainIndex,
				nextSessionFocus: params.nextSessionFocus,
				markdown,
				goal: !state.goalCorrupt ? state.goal : undefined,
				goalCorrupt: state.goalCorrupt,
				consecutiveZeroTurnHandoffs: nextZeroTurnHandoffs,
				config: state.config,
				isTaskComplete,
			});

			pendingHandoffPrompt = undefined;

			if (isTaskComplete) {
				const nextChainId = continueInLonewolfAfterCompletion(ctx, handoffRoot);
				safeNotify(ctx, LIFECYCLE_TEXT.taskCompleted(chainId, chainIndex, nextChainId), "info");
				return {
					content: [
						{
							type: "text",
							text: HANDOFF_TOOL_TEXT.writtenComplete(committed.handoffPath, chainId, chainIndex, nextChainId),
						},
					],
					details: {
						chainId,
						chainIndex,
						handoffPath: committed.handoffPath,
						isTaskComplete: true,
						...(nextChainId ? { nextChainId } : {}),
					},
				};
			}

			state.phase = "handoff_ready";
			state.consecutiveZeroTurnHandoffs = nextZeroTurnHandoffs;
			state.lastHandoffPath = committed.handoffPath;
			syncToolPolicy(pi, state);
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state);

			return {
				content: [
					{
						type: "text",
						text: HANDOFF_TOOL_TEXT.writtenContinue(
							committed.handoffPath,
							chainId,
							chainIndex,
							completionGaps,
							goalWarnings,
						),
					},
				],
				details: {
					chainId,
					chainIndex,
					handoffPath: committed.handoffPath,
					isTaskComplete: false,
					...(completionGaps.length > 0 ? { gaps: completionGaps } : {}),
					...(goalWarnings.length > 0 ? { warnings: goalWarnings } : {}),
				},
			};
		},
	});

	// --- /lonewolf command ---

	const getCompletions = (argumentPrefix: string): AutocompleteItem[] | null => {
		const trimmedStart = argumentPrefix.trimStart();
		const firstSpace = trimmedStart.indexOf(" ");

		if (firstSpace === -1) {
			const lower = trimmedStart.toLowerCase();
			const items = SUBCOMMANDS.filter((sub) => sub.name.startsWith(lower)).map((sub) => ({
				value: sub.name === "off" || sub.name === "status" || sub.name === "next" ? sub.name : `${sub.name} `,
				label: sub.name,
				description: sub.description,
			}));
			return items.length > 0 ? items : null;
		}

		const sub = trimmedStart.slice(0, firstSpace).toLowerCase();
		const afterSub = trimmedStart.slice(firstSpace + 1);

		if (sub === "on") {
			const lastSpace = afterSub.lastIndexOf(" ");
			const beforeCurrent = lastSpace >= 0 ? afterSub.slice(0, lastSpace + 1) : "";
			const currentToken = lastSpace >= 0 ? afterSub.slice(lastSpace + 1) : afterSub;
			const lower = currentToken.toLowerCase();
			const items = ON_FLAGS.filter((entry) => entry.flag.startsWith(lower)).map((entry) => ({
				value: `on ${beforeCurrent}${entry.flag} `,
				label: entry.flag,
				description: entry.description,
			}));
			return items.length > 0 ? items : null;
		}

		if (sub === "clean") {
			const lower = afterSub.trim().toLowerCase();
			if ("--all".startsWith(lower)) {
				return [{ value: "clean --all", label: "--all", description: "Remove all unlocked chain directories" }];
			}
			return null;
		}

		if (sub === "resume") {
			const cwd = lastCwd || process.cwd();
			const root = getHandoffRoot(cwd);
			const prefix = afterSub.trim().toLowerCase();
			const pending = listPendingChains(root)
				.filter((item) => item.chainId.startsWith(prefix))
				.map((item) => ({
					value: `resume ${item.chainId}`,
					label: item.chainId,
					description: `Chain #${item.meta.chainIndex} · ${item.meta.nextSessionFocus || "pending"}`,
				}));
			return pending.length > 0 ? pending : null;
		}

		return null;
	};

	pi.registerCommand("lonewolf", {
		description: COMMAND_TEXT.description,
		getArgumentCompletions: getCompletions,
		handler: async (args, ctx) => {
			lastCwd = ctx.cwd;
			const trimmed = args.trim();
			const firstSpace = trimmed.indexOf(" ");
			const sub = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase() || "status";
			const rest = firstSpace === -1 ? "" : trimmed.slice(firstSpace + 1).trim();

			switch (sub) {
				case "cancel-submission": {
					const stage = state.enhancement;
					if (ctx.mode === "rpc" && stage?.u1 && rest === `${state.chainId} ${state.chainIndex} ${stage.u1}` &&
						(stage.phase === "enhancing" || stage.phase === "submitting")) {
						enhancement.cancel(ctx);
					}
					return;
				}
				case "on": {
					const parsed = parseOnArgs(rest);
					if (!parsed.ok) {
						safeNotify(ctx, parsed.error, "error");
						return;
					}
					const { name, maxTokens, maxTurns, minHandoffTurns, minHandoffTokens, autoSwitch, hasConfigUpdate } = parsed.value;

					if (state.enabled) {
						if (state.phase !== "running") {
							safeNotify(
								ctx,
								COMMAND_TEXT.cannotUpdateInPhase(state.phase, state.chainId ?? ""),
								"warning",
							);
							return;
						}
						if (!hasConfigUpdate) {
							safeNotify(ctx, COMMAND_TEXT.alreadyRunningNoUpdates(state.chainId ?? ""), "info");
							return;
						}
						const nextMaxTokens = maxTokens ?? state.config.maxTokens;
						const nextMaxTurns = maxTurns ?? state.config.maxTurns;
						const nextMinHandoffTurns = minHandoffTurns ?? state.config.minHandoffTurns;
						const nextMinHandoff = resolveMinHandoffTokens(
							nextMaxTokens,
							minHandoffTokens,
							state.config.minHandoffTokens,
						);
						const nextAutoSwitch = autoSwitch ?? state.config.autoSwitch;

						state.config = {
							...state.config,
							maxTokens: nextMaxTokens,
							maxTurns: nextMaxTurns,
							minHandoffTurns: nextMinHandoffTurns,
							minHandoffTokens: nextMinHandoff,
							autoSwitch: nextAutoSwitch,
						};
						state.consecutiveZeroTurnHandoffs = 0;
						if (state.chainId && state.handoffRoot) {
							updateChainMeta(state.handoffRoot, state.chainId, (current) => ({
								status: current?.status ?? "active",
								...(state.goal && !state.goalCorrupt ? { goal: cloneChainGoal(state.goal) } : {}),
								...(state.goalCorrupt ? { goalCorrupt: true } : {}),
								...(current?.handoffPath ? { handoffPath: current.handoffPath } : {}),
								chainIndex: state.chainIndex,
								activeSessionId: safeSessionId(ctx),
								...(current?.nextSessionFocus ? { nextSessionFocus: current.nextSessionFocus } : {}),
								config: cloneConfig(state.config),
								updatedAt: new Date().toISOString(),
							}));
						}
						persistState(pi, state);
						const tokens = safeContextTokens(ctx);
						syncHudAndStatus(pi, ctx, state, tokens);
						safeNotify(
							ctx,
							COMMAND_TEXT.configUpdated(
								state.chainId ?? "",
								state.config.maxTokens,
								state.config.maxTurns,
								state.config.minHandoffTurns,
								state.config.minHandoffTokens,
								state.config.autoSwitch,
							),
							"info",
						);

						if (!isGoalLoopStopped(state.goal, state.goalCorrupt)) {
							const outcome = evaluateThresholds(state, tokens);
							if (outcome.kind === "handoff") {
								const reason = thresholdReason(outcome, tokens);
								enterHandoffRequired(ctx, reason, "auto");
								requestHandoff(ctx, reason);
							} else if (outcome.kind === "soft_turn_warn" && !outcome.alreadyWarned) {
								state.turnWarned = true;
								persistState(pi, state);
								safeNotify(
									ctx,
									LIFECYCLE_TEXT.softTurnWarn(
										state.turnCount,
										state.config.maxTurns,
										state.config.minHandoffTokens,
										HARD_TURN_LIMIT,
									),
									"warning",
								);
							} else if (outcome.kind === "soft_token_warn" && !outcome.alreadyWarned) {
								state.softWarned = true;
								persistState(pi, state);
								safeNotify(
									ctx,
									LIFECYCLE_TEXT.softTokenWarn(tokens!, state.config.maxTokens, state.turnCount, state.config.minHandoffTurns),
									"warning",
								);
							}
						}
						return;
					}

					const baseConfig = loadBaseConfig();
					const effMaxTokens = maxTokens ?? baseConfig.maxTokens;
					const effMaxTurns = maxTurns ?? baseConfig.maxTurns;
					const effMinHandoffTurns = minHandoffTurns ?? baseConfig.minHandoffTurns;
					const effMinHandoff = resolveMinHandoffTokens(
						effMaxTokens,
						minHandoffTokens,
						baseConfig.minHandoffTokens,
					);
					const effAutoSwitch = autoSwitch ?? baseConfig.autoSwitch;
					const effectiveConfig: LonewolfConfig = {
						...baseConfig,
						maxTokens: effMaxTokens,
						maxTurns: effMaxTurns,
						minHandoffTurns: effMinHandoffTurns,
						minHandoffTokens: effMinHandoff,
						autoSwitch: effAutoSwitch,
					};

					startFreshChain(ctx, effectiveConfig, name);
					return;
				}

				case "off": {
					if (!state.enabled && state.phase === "idle") {
						safeNotify(ctx, COMMAND_TEXT.notEnabled, "info");
						return;
					}
					enhancement.cancel(ctx);
					const prevChainId = state.chainId;
					const prevRoot = state.handoffRoot;
					const prevLastPath = state.lastHandoffPath;
					if (prevChainId && prevRoot) {
						updateChainMeta(prevRoot, prevChainId, (current) =>
							current ? { ...current, status: "stopped", updatedAt: new Date().toISOString() } : undefined,
						);
						releaseChainLock(prevRoot, prevChainId);
					}
					pendingHandoffPrompt = undefined;
					resetToIdle(ctx, loadBaseConfig(), prevLastPath);
					safeNotify(ctx, COMMAND_TEXT.disabled(prevChainId), "info");
					return;
				}

				case "status": {
					const config = state.enabled ? state.config : loadBaseConfig();
					safeNotify(
						ctx,
						COMMAND_TEXT.statusSummary({
							promptEnhancement: config.promptEnhancement,
							enhancementPhase: state.phase === "running" ? state.enhancement?.phase : undefined,
							enhancementReason: state.enhancement?.reason && ENHANCEMENT_TEXT[state.enhancement.reason],
							enabled: state.enabled,
							phase: state.phase,
							chainId: state.chainId,
							chainIndex: state.chainIndex,
							turnCount: state.turnCount,
							maxTurns: config.maxTurns,
							minHandoffTurns: config.minHandoffTurns,
							hardTurnLimit: HARD_TURN_LIMIT,
							minHandoffTokens: config.minHandoffTokens,
							tokens: safeContextTokens(ctx),
							maxTokens: config.maxTokens,
							autoSwitch: config.autoSwitch,
							lastHandoffPath: state.lastHandoffPath,
							goalDetails: state.goal && !state.goalCorrupt ? renderGoalStatusDetails(state.goal) : undefined,
							goalCorrupt: state.goalCorrupt,
						}),
						"info",
					);
					return;
				}

				case "handoff": {
					if (state.phase === "handoff_ready") {
						safeNotify(ctx, COMMAND_TEXT.handoffAlreadyReady, "warning");
						return;
					}
					const effectiveMinTurns = state.enabled ? state.config.minHandoffTurns : loadBaseConfig().minHandoffTurns;
					if (state.phase !== "handoff_required" && state.turnCount < effectiveMinTurns) {
						safeNotify(ctx, COMMAND_TEXT.minHandoffTurnsNotReached(state.turnCount, effectiveMinTurns), "warning");
						return;
					}
					const focus = rest || undefined;
					const reason = LIFECYCLE_TEXT.manualHandoffReason(focus);
					if (!state.enabled) {
						startFreshChain(ctx, loadBaseConfig(), undefined, reason, "manual");
						if (!state.enabled) return;
					} else {
						enterHandoffRequired(ctx, reason, "manual");
					}
					pendingHandoffPrompt = undefined;
					safeNotify(ctx, COMMAND_TEXT.manualHandoffTriggered(state.chainId!, focus), "info");
					requestHandoff(ctx, reason, focus);
					return;
				}

				case "next": {
					if (!ctx.isIdle()) {
						await ctx.waitForIdle();
					}
					const chainId = state.chainId;
					const handoffRoot = state.handoffRoot ?? getHandoffRoot(ctx.cwd);
					if (!chainId || state.phase !== "handoff_ready") {
						safeNotify(ctx, COMMAND_TEXT.noActiveHandoff(chainId), "warning");
						return;
					}
					await switchToHandoffSession(ctx, handoffRoot, chainId);
					return;
				}

				case "resume": {
					if (!ctx.isIdle()) {
						await ctx.waitForIdle();
					}
					const handoffRoot = getHandoffRoot(ctx.cwd);
					let chosen: string;

					if (rest) {
						if (!validateChainId(rest)) {
							safeNotify(ctx, COMMAND_TEXT.invalidChainId(rest), "error");
							return;
						}
						if (hasLiveChainLock(handoffRoot, rest)) {
							const lock = readChainLock(handoffRoot, rest);
							if (lock && lock.pid !== process.pid) {
								safeNotify(ctx, COMMAND_TEXT.lockBusy(rest, lock.pid), "error");
								return;
							}
						}
						const meta = readChainMeta(handoffRoot, rest);
						if (!meta || meta.status !== "pending" || !meta.handoffPath) {
							safeNotify(ctx, COMMAND_TEXT.pendingChainNotFound(rest), "warning");
							return;
						}
						chosen = rest;
					} else {
						const pending = listPendingChains(handoffRoot);
						if (pending.length === 0) {
							safeNotify(ctx, COMMAND_TEXT.noPendingChains, "info");
							return;
						}
						if (pending.length === 1) {
							chosen = pending[0].chainId;
						} else if (ctx.hasUI && ctx.mode === "tui") {
							const options = pending.map(
								(item) =>
									`${item.chainId} — Chain #${item.meta.chainIndex} · ${item.meta.nextSessionFocus || "(no focus)"}`,
							);
							const picked = await ctx.ui.select(COMMAND_TEXT.selectPendingTitle, options);
							if (!picked) return;
							const idx = options.indexOf(picked);
							if (idx < 0) return;
							chosen = pending[idx].chainId;
						} else {
							safeNotify(
								ctx,
								COMMAND_TEXT.nonTuiMultiplePending(pending.map((item) => item.chainId)),
								"info",
							);
							return;
						}
					}

					await switchToHandoffSession(ctx, handoffRoot, chosen);
					return;
				}

				case "clean": {
					if (rest && rest !== "--all") {
						safeNotify(ctx, COMMAND_TEXT.usage, "error");
						return;
					}
					const handoffRoot = state.handoffRoot ?? getHandoffRoot(ctx.cwd);
					const result =
						rest === "--all"
							? cleanupAllUnlockedChains(handoffRoot)
							: cleanupCompletedArchives(handoffRoot);
					safeNotify(
						ctx,
						COMMAND_TEXT.cleanSummary(
							result.removedArchives,
							result.removedChains,
							result.skippedLocked,
						),
						"info",
					);
					return;
				}

				default: {
					safeNotify(ctx, COMMAND_TEXT.unknownSubcommand(sub), "error");
				}
			}
		},
	});
}
