/**
 * Lonewolf extension registration: Pi lifecycle hooks, write_handoff tool,
 * /lonewolf command routing & argument completions, and cross-session handoff switching.
 */
import { existsSync, readFileSync } from "node:fs";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { activeBackgroundWorkCount } from "../shared/background-activity.ts";
import { clearLonewolfHudState } from "../shared/lonewolf-hud.ts";
import {
	buildEmergencyOverflowHandoff,
	cleanupAllUnlockedChains,
	cleanupCompletedArchives,
	cleanupExpiredChains,
	collectGitSnapshot,
	commitHandoff,
} from "./handoff.ts";
import {
	acquireChainLock,
	generateChainId,
	getHandoffRoot,
	hasLiveChainLock,
	listOtherActiveLocks,
	listPendingChains,
	readChainLock,
	readChainMeta,
	releaseChainLock,
	updateChainMeta,
	validateChainId,
	writeChainMeta,
	type ChainMeta,
} from "./lock.ts";
import {
	buildHandoffUserPrompt,
	buildKickoffPrompt,
	COMMAND_TEXT,
	GUARD_TEXT,
	HANDOFF_RETRY_PROMPT,
	HANDOFF_TOOL_TEXT,
	LIFECYCLE_TEXT,
	renderHandoffMarkdown,
} from "./messages.ts";
import { readLonewolfSettings } from "./settings.ts";
import {
	cloneConfig,
	createIdleState,
	DEFAULT_CONFIG,
	evaluateThresholds,
	HANDOFF_READONLY_WHITELIST,
	isBlockedSubagentTool,
	isNestedPiCommand,
	persistState,
	resolveMinHandoffTokens,
	restoreState,
	syncHudAndStatus,
	syncToolPolicy,
	WRITE_HANDOFF_TOOL_NAME,
	type LonewolfConfig,
	type LonewolfState,
} from "./state.ts";

const PENDING_HANDOFF_KEY = Symbol.for("pi-tachikoma:pending-lonewolf-handoff");

interface PendingHandoffSnapshot {
	readonly chainId: string;
	readonly handoffRoot: string;
	readonly nextChainIndex: number;
	readonly handoffPath: string;
	readonly config: LonewolfConfig;
	readonly model?: ExtensionContext["model"];
	readonly thinkingLevel?: ReturnType<ExtensionAPI["getThinkingLevel"]>;
}

const shared = globalThis as typeof globalThis & {
	[PENDING_HANDOFF_KEY]?: PendingHandoffSnapshot;
};

const SUBCOMMANDS = [
	{ name: "on", description: "Enable lonewolf mode or update active thresholds" },
	{ name: "off", description: "Disable lonewolf mode and complete active chain" },
	{ name: "status", description: "Show current lonewolf chain status" },
	{ name: "handoff", description: "Trigger a manual handoff now" },
	{ name: "next", description: "Switch to a fresh session using the latest handoff" },
	{ name: "resume", description: "Resume an unlocked pending handoff chain" },
	{ name: "clean", description: "Clean archived handoffs (--all for unlocked chains)" },
] as const;

const ON_FLAGS = [
	{ flag: "--max-tokens", description: "Hard context token limit (default 190000)" },
	{ flag: "--max-turns", description: "Soft turn limit (default 70)" },
	{ flag: "--min-handoff-tokens", description: "Min context tokens for turn handoff (default 120000)" },
	{ flag: "--auto-switch", description: "Auto-switch on handoff ready (on|off)" },
] as const;

export interface ParsedOnArgs {
	readonly name?: string;
	readonly maxTokens?: number;
	readonly maxTurns?: number;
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

	// Backward-compatible positional syntax: [name] [maxTokens] [maxTurns] [minHandoffTokens]
	// If the first positional is a pure integer, treat it as maxTokens to avoid ambiguity.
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
		minHandoffTokens !== undefined ||
		autoSwitch !== undefined;

	return {
		ok: true,
		value: { name, maxTokens, maxTurns, minHandoffTokens, autoSwitch, hasConfigUpdate },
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

export function registerLonewolf(pi: ExtensionAPI): void {
	let state: LonewolfState = createIdleState(DEFAULT_CONFIG);
	let pendingHandoffPrompt = false;
	let switchingChainId: string | undefined;
	let lastCwd = "";

	const loadBaseConfig = (): LonewolfConfig => readLonewolfSettings(process.env, safeGetSettings(pi));

	const enterHandoffRequired = (ctx: ExtensionContext, reason: string): void => {
		state.phase = "handoff_required";
		state.triggerReason = reason;
		state.handoffRetryCount = 0;
		syncToolPolicy(pi, state);
		persistState(pi, state);
		syncHudAndStatus(pi, ctx, state);
	};

	const deliverHandoffPrompt = async (
		ctx: ExtensionContext,
		reason: string,
		focus: string | undefined,
		steer: boolean,
	): Promise<void> => {
		const hadPending = ctx.hasPendingMessages();
		pi.sendUserMessage(buildHandoffUserPrompt(reason, focus), steer ? { deliverAs: "steer" } : undefined);
		if (!steer) return;
		// pi.sendUserMessage() is fire-and-forget async (awaits input hooks before _queueSteer).
		// Wait briefly so agent.steer() enqueues before turn_end / session_before_compact returns.
		if (!hadPending) {
			const deadline = Date.now() + 50;
			while (!ctx.hasPendingMessages() && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 1));
			}
		} else {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	};

	const resetToIdle = (ctx: ExtensionContext, baseConfig: LonewolfConfig, keepLastPath?: string): void => {
		const prevWithdrawn = state.withdrawnTools ? [...state.withdrawnTools] : [];
		state = createIdleState(baseConfig);
		if (keepLastPath) state.lastHandoffPath = keepLastPath;
		state.withdrawnTools = prevWithdrawn;
		syncToolPolicy(pi, state);
		persistState(pi, state);
		syncHudAndStatus(pi, ctx, state);
	};

	const restoreFromBranch = (ctx: ExtensionContext, reason: string): void => {
		const baseConfig = loadBaseConfig();
		const branchEntries = ctx.sessionManager.getBranch();
		const restored = restoreState(branchEntries, baseConfig);

		// Forked sessions never share the parent's chainId or active.lock.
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

		if (restored && restored.enabled && restored.chainId) {
			const root = restored.handoffRoot ?? getHandoffRoot(ctx.cwd);
			const lockResult = acquireChainLock(root, restored.chainId, safeSessionId(ctx));
			if (!lockResult.ok) {
				state = createIdleState(baseConfig);
				state.withdrawnTools = restored.withdrawnTools ? [...restored.withdrawnTools] : [];
				syncToolPolicy(pi, state);
				persistState(pi, state);
				syncHudAndStatus(pi, ctx, state);
				safeNotify(ctx, LIFECYCLE_TEXT.lockLostFallback(restored.chainId, lockResult.ownerPid), "warning");
				return;
			}
			state = { ...restored, handoffRoot: root };
			syncToolPolicy(pi, state);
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
		target: {
			readonly chainId: string;
			readonly handoffRoot: string;
			readonly nextChainIndex: number;
			readonly handoffPath: string;
			readonly config: LonewolfConfig;
		},
	): Promise<void> => {
		if (!existsSync(target.handoffPath)) {
			safeNotify(ctx, COMMAND_TEXT.handoffFileMissing(target.handoffPath), "error");
			return;
		}
		const handoffContent = readFileSync(target.handoffPath, "utf8");
		const parentSession = ctx.sessionManager.getSessionFile();
		const thinkingLevel = safeGetThinkingLevel(pi);

		updateChainMeta(target.handoffRoot, target.chainId, (current) => ({
			status: "active",
			handoffPath: target.handoffPath,
			chainIndex: current?.chainIndex ?? Math.max(1, target.nextChainIndex - 1),
			...(current?.nextSessionFocus ? { nextSessionFocus: current.nextSessionFocus } : {}),
			config: cloneConfig(target.config),
			updatedAt: new Date().toISOString(),
		}));

		const snapshot: PendingHandoffSnapshot = {
			chainId: target.chainId,
			handoffRoot: target.handoffRoot,
			nextChainIndex: target.nextChainIndex,
			handoffPath: target.handoffPath,
			config: cloneConfig(target.config),
			model: ctx.model,
			thinkingLevel,
		};

		switchingChainId = target.chainId;
		shared[PENDING_HANDOFF_KEY] = snapshot;

		const revertMetaToPending = (): void => {
			updateChainMeta(target.handoffRoot, target.chainId, (current) =>
				current
					? { ...current, status: "pending", updatedAt: new Date().toISOString() }
					: {
							status: "pending",
							handoffPath: target.handoffPath,
							chainIndex: Math.max(1, target.nextChainIndex - 1),
							config: cloneConfig(target.config),
							updatedAt: new Date().toISOString(),
						},
			);
		};

		try {
			const result = await ctx.newSession({
				parentSession,
				withSession: async (replacementCtx) => {
					const kickoffPrompt = buildKickoffPrompt(
						target.chainId,
						target.nextChainIndex,
						target.handoffPath,
						handoffContent,
					);
					try {
						await replacementCtx.sendUserMessage(kickoffPrompt);
					} catch (error) {
						revertMetaToPending();
						const errorMessage = error instanceof Error ? error.message : String(error);
						try {
							replacementCtx.ui.notify(
								LIFECYCLE_TEXT.kickoffFailedFallback(target.handoffPath, errorMessage),
								"error",
							);
						} catch {
							// Best-effort UI notification on replacement context.
						}
					}
				},
			});

			if (result.cancelled) {
				revertMetaToPending();
				safeNotify(ctx, COMMAND_TEXT.switchCancelled, "info");
			}
		} catch (error) {
			revertMetaToPending();
			throw error;
		} finally {
			switchingChainId = undefined;
			if (shared[PENDING_HANDOFF_KEY] === snapshot) {
				delete shared[PENDING_HANDOFF_KEY];
			}
		}
	};

	// --- Lifecycle Hooks ---

	pi.on("session_start", async (event, ctx) => {
		lastCwd = ctx.cwd;
		pendingHandoffPrompt = false;

		if (event.reason === "new" && shared[PENDING_HANDOFF_KEY]) {
			const pending = shared[PENDING_HANDOFF_KEY];
			delete shared[PENDING_HANDOFF_KEY];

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

			acquireChainLock(pending.handoffRoot, pending.chainId, safeSessionId(ctx));
			state = {
				enabled: true,
				phase: "running",
				chainId: pending.chainId,
				handoffRoot: pending.handoffRoot,
				withdrawnTools: [],
				turnCount: 0,
				chainIndex: pending.nextChainIndex,
				softWarned: false,
				turnWarned: false,
				handoffRetryCount: 0,
				lastHandoffPath: pending.handoffPath,
				config: cloneConfig(pending.config),
			};
			syncToolPolicy(pi, state);
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state);
			cleanupExpiredChains(pending.handoffRoot, state.config.retentionDays);
			return;
		}

		restoreFromBranch(ctx, event.reason);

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
		lastCwd = ctx.cwd;
		pendingHandoffPrompt = false;
		const prevEnabled = state.enabled;
		const prevChainId = state.chainId;
		const prevRoot = state.handoffRoot;

		const baseConfig = loadBaseConfig();
		const restored = restoreState(ctx.sessionManager.getBranch(), baseConfig);
		const nextChainId = restored?.enabled ? restored.chainId : undefined;

		if (prevEnabled && prevChainId && prevRoot && prevChainId !== nextChainId) {
			releaseChainLock(prevRoot, prevChainId);
		}

		restoreFromBranch(ctx, "tree");
	});

	pi.on("before_agent_start", (event) => {
		if (!state.enabled) return;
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

		if (state.phase === "handoff_required") {
			if (!opts.selectedTools.includes(WRITE_HANDOFF_TOOL_NAME)) {
				opts.selectedTools = [...opts.selectedTools, WRITE_HANDOFF_TOOL_NAME];
			}
		} else {
			opts.selectedTools = opts.selectedTools.filter((name) => name !== WRITE_HANDOFF_TOOL_NAME);
		}
	});

	pi.on("turn_start", () => {
		if (!state.enabled) return;
		syncToolPolicy(pi, state);
	});

	pi.on("tool_call", (event) => {
		if (!state.enabled || state.phase === "idle") return;

		// Priority 1: Multi-agent / subagent & nested Pi CLI blocking across all active lonewolf phases.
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

		// Priority 2: handoff_required only allows write_handoff + read-only built-ins.
		if (state.phase === "handoff_required") {
			if (!HANDOFF_READONLY_WHITELIST.has(event.toolName)) {
				return { block: true, reason: GUARD_TEXT.handoffRequiredBlocked(event.toolName) };
			}
		}

		// Priority 3: handoff_ready blocks every tool while waiting to switch sessions.
		if (state.phase === "handoff_ready") {
			return { block: true, reason: GUARD_TEXT.handoffReadyBlocked(event.toolName) };
		}
	});

	pi.on("turn_end", async (event, ctx) => {
		if (!state.enabled || state.phase !== "running" || event.outcome !== "completed") return;

		state.turnCount += 1;
		const tokens = safeContextTokens(ctx);
		const outcome = evaluateThresholds(state, tokens);

		if (outcome.kind === "handoff") {
			const reason =
				outcome.reason === "hard_token_limit"
					? LIFECYCLE_TEXT.hardTokenLimitReason(tokens!, state.config.maxTokens)
					: LIFECYCLE_TEXT.combinedThresholdReason(
							state.turnCount,
							state.config.maxTurns,
							tokens!,
							state.config.minHandoffTokens,
						);
			enterHandoffRequired(ctx, reason);

			const loopWillContinue =
				event.toolResults.length > 0 ||
				(event.context?.pendingMessages?.length ?? 0) > 0 ||
				ctx.hasPendingMessages();
			if (loopWillContinue) {
				pendingHandoffPrompt = false;
				await deliverHandoffPrompt(ctx, reason, undefined, true);
			} else {
				pendingHandoffPrompt = true;
			}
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
				safeNotify(ctx, LIFECYCLE_TEXT.softTokenWarn(tokens!, state.config.maxTokens), "warning");
			}
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state, tokens);
			return;
		}

		persistState(pi, state);
		syncHudAndStatus(pi, ctx, state, tokens);
	});

	pi.on("session_before_compact", async (event, ctx) => {
		if (!state.enabled || state.phase === "idle") return;

		if (event.reason === "manual") {
			return;
		}

		// Once in handoff_required or handoff_ready, never let threshold compaction wipe context before handoff completes.
		if (state.phase === "handoff_ready") {
			return { cancel: true };
		}

		if (state.phase === "handoff_required") {
			if (event.reason === "threshold") {
				return { cancel: true };
			}
			if (event.reason === "overflow") {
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
				state.phase = "handoff_ready";
				state.lastHandoffPath = result.handoffPath;
				state.triggerReason = LIFECYCLE_TEXT.overflowEmergencyReason;
				pendingHandoffPrompt = false;
				syncToolPolicy(pi, state);
				persistState(pi, state);
				syncHudAndStatus(pi, ctx, state);
				safeNotify(ctx, LIFECYCLE_TEXT.overflowEmergencyNotice(result.handoffPath), "warning");
				return { cancel: true };
			}
			return;
		}

		if (event.reason === "threshold") {
			enterHandoffRequired(ctx, LIFECYCLE_TEXT.compactInterceptReason);
			safeNotify(ctx, LIFECYCLE_TEXT.compactInterceptReason, "info");
			if (!ctx.isIdle()) {
				// Auto-compaction runs mid-run (_compactBeforeNextAssistantResponse / _prepareRun / _handlePostAgentRun).
				// Steer immediately so the very next LLM call receives the user handoff prompt.
				pendingHandoffPrompt = false;
				await deliverHandoffPrompt(ctx, LIFECYCLE_TEXT.compactInterceptReason, undefined, true);
			} else {
				pendingHandoffPrompt = true;
			}
			return { cancel: true };
		}

		if (event.reason === "overflow") {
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
			state.phase = "handoff_ready";
			state.lastHandoffPath = result.handoffPath;
			state.triggerReason = LIFECYCLE_TEXT.overflowEmergencyReason;
			pendingHandoffPrompt = false;
			syncToolPolicy(pi, state);
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state);
			safeNotify(ctx, LIFECYCLE_TEXT.overflowEmergencyNotice(result.handoffPath), "warning");
			return { cancel: true };
		}
	});

	pi.on("agent_settled", async (event, ctx) => {
		if (!state.enabled || state.phase === "idle") return;

		if (event.aborted) {
			pendingHandoffPrompt = false;
			if (state.phase === "handoff_required" || state.phase === "handoff_ready") {
				safeNotify(ctx, LIFECYCLE_TEXT.abortedDuringHandoff(state.phase), "warning");
			}
			return;
		}

		if (state.phase === "handoff_required") {
			if (pendingHandoffPrompt) {
				pendingHandoffPrompt = false;
				await deliverHandoffPrompt(
					ctx,
					state.triggerReason ?? LIFECYCLE_TEXT.manualHandoffReason(),
					undefined,
					false,
				);
				return;
			}
			if (state.handoffRetryCount < state.config.maxHandoffRetries) {
				state.handoffRetryCount += 1;
				persistState(pi, state);
				pi.sendUserMessage(HANDOFF_RETRY_PROMPT);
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
			if (state.chainIndex >= state.config.maxChains) {
				const chainId = state.chainId ?? "";
				const chainIndex = state.chainIndex;
				const maxChains = state.config.maxChains;
				const root = state.handoffRoot;
				const lastPath = state.lastHandoffPath;
				// Keep meta.json as "pending" so manual /lonewolf resume works, and release active.lock.
				if (chainId && root) releaseChainLock(root, chainId);
				resetToIdle(ctx, loadBaseConfig(), lastPath);
				safeNotify(ctx, LIFECYCLE_TEXT.maxChainsReached(chainIndex, maxChains, chainId), "warning");
				return;
			}

			if (state.config.autoSwitch) {
				pi.sendUserMessage("/lonewolf next", { expandPromptTemplates: true });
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
		const sessionId = safeSessionId(ctx);
		clearLonewolfHudState(sessionId, pi.events);
		try { ctx.ui.setStatus("lonewolf", undefined); } catch { /* Best-effort UI cleanup. */ }

		if (state.chainId && state.handoffRoot) {
			const shouldRelease =
				event.reason === "quit" ||
				(event.reason !== "reload" && switchingChainId !== state.chainId);
			if (shouldRelease) {
				releaseChainLock(state.handoffRoot, state.chainId);
			}
		}
	});

	// --- write_handoff tool ---

	const writeHandoffParameters = Type.Object({
		nextSessionFocus: Type.String({ description: HANDOFF_TOOL_TEXT.params.nextSessionFocus }),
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
			const chainId = state.chainId ?? generateChainId();
			const handoffRoot = state.handoffRoot ?? getHandoffRoot(ctx.cwd);
			const chainIndex = Math.max(1, state.chainIndex || 1);
			state.chainId = chainId;
			state.handoffRoot = handoffRoot;
			state.chainIndex = chainIndex;

			const gitSnapshot = await collectGitSnapshot(pi, ctx.cwd, { signal });
			const sourceSession = ctx.sessionManager.getSessionFile() ?? "(in-memory)";
			const markdown = renderHandoffMarkdown({
				chainId,
				chainIndex,
				createdAt: new Date().toISOString(),
				triggerReason: state.triggerReason ?? LIFECYCLE_TEXT.manualHandoffReason(),
				sourceSession,
				nextSessionFocus: params.nextSessionFocus,
				verifiedState: params.verifiedState,
				uncertaintiesAndBlockers: params.uncertaintiesAndBlockers,
				rejectedAlternatives: params.rejectedAlternatives,
				artifactRefs: params.artifactRefs,
				nextActions: params.nextActions,
				suggestedSkills: params.suggestedSkills,
				gitSnapshot,
			});

			const isTaskComplete = params.isTaskComplete === true;
			const committed = commitHandoff({
				handoffRoot,
				chainId,
				chainIndex,
				nextSessionFocus: params.nextSessionFocus,
				markdown,
				config: state.config,
				isTaskComplete,
			});

			pendingHandoffPrompt = false;

			if (isTaskComplete) {
				resetToIdle(ctx, loadBaseConfig(), committed.handoffPath);
				safeNotify(ctx, LIFECYCLE_TEXT.taskCompleted(chainId, chainIndex), "info");
				return {
					content: [
						{
							type: "text",
							text: HANDOFF_TOOL_TEXT.writtenComplete(committed.handoffPath, chainId, chainIndex),
						},
					],
					details: {
						chainId,
						chainIndex,
						handoffPath: committed.handoffPath,
						isTaskComplete: true,
					},
				};
			}

			state.phase = "handoff_ready";
			state.lastHandoffPath = committed.handoffPath;
			syncToolPolicy(pi, state);
			persistState(pi, state);
			syncHudAndStatus(pi, ctx, state);

			return {
				content: [
					{
						type: "text",
						text: HANDOFF_TOOL_TEXT.writtenContinue(committed.handoffPath, chainId, chainIndex),
					},
				],
				details: {
					chainId,
					chainIndex,
					handoffPath: committed.handoffPath,
					isTaskComplete: false,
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
				case "on": {
					const parsed = parseOnArgs(rest);
					if (!parsed.ok) {
						safeNotify(ctx, parsed.error, "error");
						return;
					}
					const { name, maxTokens, maxTurns, minHandoffTokens, autoSwitch, hasConfigUpdate } = parsed.value;

					// Already enabled: allow in-place threshold updates only in running phase.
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
							minHandoffTokens: nextMinHandoff,
							autoSwitch: nextAutoSwitch,
						};
						if (state.chainId && state.handoffRoot) {
							updateChainMeta(state.handoffRoot, state.chainId, (current) => ({
								status: current?.status ?? "active",
								...(current?.handoffPath ? { handoffPath: current.handoffPath } : {}),
								chainIndex: current?.chainIndex ?? state.chainIndex,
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
								state.config.minHandoffTokens,
								state.config.autoSwitch,
							),
							"info",
						);

						// Immediately re-evaluate thresholds after updating config in place.
						const outcome = evaluateThresholds(state, tokens);
						if (outcome.kind === "handoff") {
							const reason =
								outcome.reason === "hard_token_limit"
									? LIFECYCLE_TEXT.hardTokenLimitReason(tokens!, state.config.maxTokens)
									: LIFECYCLE_TEXT.combinedThresholdReason(
											state.turnCount,
											state.config.maxTurns,
											tokens!,
											state.config.minHandoffTokens,
										);
							enterHandoffRequired(ctx, reason);
							await deliverHandoffPrompt(ctx, reason, undefined, !ctx.isIdle());
						} else if (outcome.kind === "soft_turn_warn" && !outcome.alreadyWarned) {
							state.turnWarned = true;
							persistState(pi, state);
							safeNotify(
								ctx,
								LIFECYCLE_TEXT.softTurnWarn(
									state.turnCount,
									state.config.maxTurns,
									state.config.minHandoffTokens,
								),
								"warning",
							);
						} else if (outcome.kind === "soft_token_warn" && !outcome.alreadyWarned) {
							state.softWarned = true;
							persistState(pi, state);
							safeNotify(ctx, LIFECYCLE_TEXT.softTokenWarn(tokens!, state.config.maxTokens), "warning");
						}
						return;
					}

					// Warn if background agents/workflows are already running.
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

					const baseConfig = loadBaseConfig();
					const effMaxTokens = maxTokens ?? baseConfig.maxTokens;
					const effMaxTurns = maxTurns ?? baseConfig.maxTurns;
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
						minHandoffTokens: effMinHandoff,
						autoSwitch: effAutoSwitch,
					};

					const chainId = generateChainId(name);
					const lockResult = acquireChainLock(handoffRoot, chainId, sessionId);
					if (!lockResult.ok) {
						safeNotify(ctx, COMMAND_TEXT.lockBusy(chainId, lockResult.ownerPid), "error");
						return;
					}

					state = {
						enabled: true,
						phase: "running",
						chainId,
						handoffRoot,
						withdrawnTools: [],
						turnCount: 0,
						chainIndex: 1,
						softWarned: false,
						turnWarned: false,
						handoffRetryCount: 0,
						config: effectiveConfig,
					};

					const meta: ChainMeta = {
						status: "active",
						chainIndex: 1,
						config: cloneConfig(effectiveConfig),
						updatedAt: new Date().toISOString(),
					};
					writeChainMeta(handoffRoot, chainId, meta);
					syncToolPolicy(pi, state);
					persistState(pi, state);
					syncHudAndStatus(pi, ctx, state);
					safeNotify(
						ctx,
						COMMAND_TEXT.enabled(
							chainId,
							1,
							effectiveConfig.maxTokens,
							effectiveConfig.maxTurns,
							effectiveConfig.minHandoffTokens,
							effectiveConfig.autoSwitch,
						),
						"info",
					);
					return;
				}

				case "off": {
					if (!state.enabled && state.phase === "idle") {
						safeNotify(ctx, COMMAND_TEXT.notEnabled, "info");
						return;
					}
					const prevChainId = state.chainId;
					const prevRoot = state.handoffRoot;
					const prevLastPath = state.lastHandoffPath;
					if (prevChainId && prevRoot) {
						updateChainMeta(prevRoot, prevChainId, (current) =>
							current ? { ...current, status: "completed", updatedAt: new Date().toISOString() } : undefined,
						);
						releaseChainLock(prevRoot, prevChainId);
					}
					pendingHandoffPrompt = false;
					resetToIdle(ctx, loadBaseConfig(), prevLastPath);
					safeNotify(ctx, COMMAND_TEXT.disabled(prevChainId), "info");
					return;
				}

				case "status": {
					const config = state.enabled ? state.config : loadBaseConfig();
					safeNotify(
						ctx,
						COMMAND_TEXT.statusSummary({
							enabled: state.enabled,
							phase: state.phase,
							chainId: state.chainId,
							chainIndex: state.chainIndex,
							turnCount: state.turnCount,
							maxTurns: config.maxTurns,
							minHandoffTokens: config.minHandoffTokens,
							tokens: safeContextTokens(ctx),
							maxTokens: config.maxTokens,
							autoSwitch: config.autoSwitch,
							lastHandoffPath: state.lastHandoffPath,
						}),
						"info",
					);
					return;
				}

				case "handoff": {
					const focus = rest || undefined;
					if (!state.enabled) {
						const handoffRoot = getHandoffRoot(ctx.cwd);
						const chainId = generateChainId();
						const lockResult = acquireChainLock(handoffRoot, chainId, safeSessionId(ctx));
						if (!lockResult.ok) {
							safeNotify(ctx, COMMAND_TEXT.lockBusy(chainId, lockResult.ownerPid), "error");
							return;
						}
						const config = loadBaseConfig();
						state = {
							enabled: true,
							phase: "running",
							chainId,
							handoffRoot,
							withdrawnTools: [],
							turnCount: 0,
							chainIndex: 1,
							softWarned: false,
							turnWarned: false,
							handoffRetryCount: 0,
							config,
						};
						writeChainMeta(handoffRoot, chainId, {
							status: "active",
							chainIndex: 1,
							config: cloneConfig(config),
							updatedAt: new Date().toISOString(),
						});
					}
					const reason = LIFECYCLE_TEXT.manualHandoffReason(focus);
					enterHandoffRequired(ctx, reason);
					pendingHandoffPrompt = false;
					safeNotify(ctx, COMMAND_TEXT.manualHandoffTriggered(state.chainId!, focus), "info");
					await deliverHandoffPrompt(ctx, reason, focus, !ctx.isIdle());
					return;
				}

				case "next": {
					if (!ctx.isIdle()) {
						await ctx.waitForIdle();
					}
					const chainId = state.chainId;
					const handoffRoot = state.handoffRoot ?? getHandoffRoot(ctx.cwd);
					const meta = chainId ? readChainMeta(handoffRoot, chainId) : undefined;
					const handoffPath = state.lastHandoffPath ?? meta?.handoffPath;
					if (!chainId || !handoffPath) {
						safeNotify(ctx, COMMAND_TEXT.noActiveHandoff(chainId), "warning");
						return;
					}
					if (!existsSync(handoffPath)) {
						safeNotify(ctx, COMMAND_TEXT.handoffFileMissing(handoffPath), "error");
						return;
					}
					const nextChainIndex = Math.max(state.chainIndex, meta?.chainIndex ?? 0) + 1;
					await switchToHandoffSession(ctx, {
						chainId,
						handoffRoot,
						nextChainIndex,
						handoffPath,
						config: state.config,
					});
					return;
				}

				case "resume": {
					if (!ctx.isIdle()) {
						await ctx.waitForIdle();
					}
					const handoffRoot = getHandoffRoot(ctx.cwd);
					let chosen: { chainId: string; meta: ChainMeta } | undefined;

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
						if (!existsSync(meta.handoffPath)) {
							safeNotify(ctx, COMMAND_TEXT.handoffFileMissing(meta.handoffPath), "error");
							return;
						}
						chosen = { chainId: rest, meta };
					} else {
						const pending = listPendingChains(handoffRoot);
						if (pending.length === 0) {
							safeNotify(ctx, COMMAND_TEXT.noPendingChains, "info");
							return;
						}
						if (pending.length === 1) {
							chosen = pending[0];
						} else if (ctx.hasUI && ctx.mode === "tui") {
							const options = pending.map(
								(item) =>
									`${item.chainId} — Chain #${item.meta.chainIndex} · ${item.meta.nextSessionFocus || "(no focus)"}`,
							);
							const picked = await ctx.ui.select(COMMAND_TEXT.selectPendingTitle, options);
							if (!picked) return;
							const idx = options.indexOf(picked);
							chosen = idx >= 0 ? pending[idx] : undefined;
							if (!chosen) return;
						} else {
							safeNotify(
								ctx,
								COMMAND_TEXT.nonTuiMultiplePending(pending.map((item) => item.chainId)),
								"info",
							);
							return;
						}
					}

					const lockResult = acquireChainLock(handoffRoot, chosen.chainId, safeSessionId(ctx));
					if (!lockResult.ok) {
						safeNotify(ctx, COMMAND_TEXT.lockBusy(chosen.chainId, lockResult.ownerPid), "error");
						return;
					}

					// Release previous chain lock if switching to a different chain.
					if (state.chainId && state.handoffRoot && state.chainId !== chosen.chainId) {
						releaseChainLock(state.handoffRoot, state.chainId);
					}

					await switchToHandoffSession(ctx, {
						chainId: chosen.chainId,
						handoffRoot,
						nextChainIndex: chosen.meta.chainIndex + 1,
						handoffPath: chosen.meta.handoffPath!,
						config: chosen.meta.config,
					});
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
