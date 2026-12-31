import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	estimateTokens,
	type ContextWithSystemEvent,
	type ExtensionAPI,
	type ExtensionContext,
	type ExtensionToolContext,
	type InputEvent,
	type SessionEntry,
	type TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { getCurrentTools, type UserMessage } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import {
	cloneChainGoal,
	createChainGoal,
	GOAL_DRAFT_SCHEMA,
	validateFocusCriteria,
	type ChainGoal,
} from "./goal.ts";
import { buildPlanningHandoffContext, resolveTrustedHandoffPath } from "./handoff.ts";
import { readChainLock, readChainMeta, updateChainMeta } from "./lock.ts";
import {
	buildContinuationPlanFallback,
	CONTINUATION_EXECUTION_GUARD,
	CONTINUATION_PLAN_PROMPT,
	CONTINUATION_PLAN_TOOL_TEXT,
	ENHANCEMENT_PROMPT,
	ENHANCEMENT_TEXT,
	EXECUTION_GUARD,
	kickoffPromptPrefix,
	MAX_CONTINUATION_PLAN_BYTES,
	renderContinuationPlanMarkdown,
	type ContinuationPlanInput,
} from "./messages.ts";
import {
	CONTINUATION_PLAN_TOOL_NAME,
	ENHANCEMENT_TOOL_NAME,
	evaluateThresholds,
	isGoalLoopStopped,
	persistState,
	syncHudAndStatus,
	syncToolPolicy,
	WRITE_HANDOFF_TOOL_NAME,
	type Enhancement,
	type LonewolfState,
	type ThresholdOutcome,
} from "./state.ts";

type Messages = ContextWithSystemEvent["messages"];
type Images = NonNullable<InputEvent["images"]>;
type Failure = Exclude<keyof typeof ENHANCEMENT_TEXT, "blocked" | "fallback">;
type EnhancementMode = "prompt_enhancement" | "continuation_plan";

interface Attempt {
	state: LonewolfState;
	mode: EnhancementMode;
	sessionId: string;
	cwd: string;
	model: string;
	anchor: string;
	text: string;
	originalText: string;
	pendingGoal?: ChainGoal;
	pendingFocus?: string[];
	omittedPointers?: string[];
	handoffPath?: string;
	handoffFocus?: string;
	emergencyOverflow?: boolean;
	toolCallId?: string;
	toolStarted?: boolean;
	toolAccepted?: boolean;
	imageCount: number;
	toolTokens: number;
	estimatedTokens: number;
	interrupted?: boolean;
	retry?: boolean;
	started?: boolean;
	input?: Images;
	deadline?: NodeJS.Timeout;
}

function userText(message: UserMessage): string {
	return typeof message.content === "string"
		? message.content
		: message.content.map((p) => (p.type === "text" ? p.text : "")).join("");
}

function userAt(entries: readonly SessionEntry[], id?: string): UserMessage | undefined {
	const entry = entries.find((e) => e.id === id);
	return entry?.type === "message" && entry.message.role === "user" ? entry.message : undefined;
}

function after(entries: readonly SessionEntry[], anchor: string) {
	const index = entries.findIndex((e) => e.id === anchor);
	if (index < 0) return undefined;
	return entries.slice(index + 1).filter((e) => e.type === "message" && e.message.role !== "system");
}

function sameUser(message: Messages[number] | undefined, user: UserMessage) {
	return message?.role === "user" && message.timestamp === user.timestamp && isDeepStrictEqual(message.content, user.content);
}

function textTokens(text: string): number {
	return estimateTokens({ role: "user", content: text, timestamp: 0 });
}

// Conservatively keep the original when the user asks for review-only or forbids edits/writes/commits.
function reviewOnly(text: string): boolean {
	return (
		/只(?:做|进行)?(?:读|评审|审查|分析|讨论)/.test(text) ||
		/(?:不(?:要|允许)?|禁止|切勿)(?:进行)?(?:任何)?(?:修改|编辑|改动|写入|提交|推送|删除)(?:任何)?(?:(?:代码|文件)(?:[和或及、](?:代码|文件))*|改动|变更|更改)?(?=\s*(?:$|[，。；！？,.;!?]))/.test(
			text,
		) ||
		/\b(?:read[- ]only|review[- ]only|no (?:edits|changes|writes|commits|pushes))\b/i.test(text) ||
		/\b(?:do not|don['’]t) (?:make (?:any )?(?:changes?|edits?)|(?:edit|modify|write|change|commit|push|delete)\b(?:\s+(?:any\s+)?(?:files?|code|changes?|anything))?)(?=\s*(?:$|[.,;!?])|\s+(?:or|and)\b)/i.test(
			text,
		)
	);
}

function toolNameForMode(mode: EnhancementMode): string {
	return mode === "continuation_plan" ? CONTINUATION_PLAN_TOOL_NAME : ENHANCEMENT_TOOL_NAME;
}

export function validateContinuationPlan(text: string | undefined, maxBytes = MAX_CONTINUATION_PLAN_BYTES): string | undefined {
	if (typeof text !== "string" || !text.trim() || Buffer.byteLength(text, "utf8") > maxBytes) return undefined;
	return text;
}

function mergeReadRefs(
	modelRefs: readonly string[] | undefined,
	omittedPointers: readonly string[] | undefined,
	handoffPath: string | undefined,
	emergencyRecovery: boolean,
): string[] {
	const merged: string[] = [];
	const pushUnique = (ref: string): void => {
		const cleaned = ref.trim();
		if (!cleaned) return;
		if (!merged.some((existing) => existing.toLowerCase() === cleaned.toLowerCase())) {
			merged.push(cleaned);
		}
	};
	for (const ref of modelRefs ?? []) pushUnique(ref);
	for (const omitted of omittedPointers ?? []) {
		const lineTag = omitted.match(/L\d+-L\d+/)?.[0];
		const alreadyCovered = lineTag ? merged.some((ref) => ref.includes(lineTag)) : false;
		if (!alreadyCovered) pushUnique(omitted);
	}
	if (emergencyRecovery && handoffPath) {
		const fileName = basename(handoffPath);
		if (!merged.some((ref) => ref.includes(fileName))) {
			pushUnique(`${fileName} (emergency overflow recovery)`);
		}
	}
	return merged;
}

export function validateContinuationPlanInput(
	input: ContinuationPlanInput,
	options?: {
		goal?: ChainGoal;
		handoffPath?: string;
		omittedPointers?: readonly string[];
		emergencyOverflow?: boolean;
	},
): { text: string; focusCriteria?: string[] } | undefined {
	const steps = input.executionSteps.map((step) => step.trim()).filter(Boolean);
	if (steps.length === 0) return undefined;

	const emergencyRecovery = input.emergencyRecovery === true || options?.emergencyOverflow === true;
	const mergedReadRefs = mergeReadRefs(input.readRefs, options?.omittedPointers, options?.handoffPath, emergencyRecovery);

	if (options?.goal) {
		const validFocus = validateFocusCriteria(options.goal, input.focusCriteria ?? []);
		if (!validFocus) return undefined;
		const rendered = renderContinuationPlanMarkdown(
			{ ...input, focusCriteria: validFocus, emergencyRecovery },
			{ handoffPath: options.handoffPath, goal: options.goal, mergedReadRefs },
		);
		const valid = validateContinuationPlan(rendered, MAX_CONTINUATION_PLAN_BYTES);
		return valid ? { text: valid, focusCriteria: validFocus } : undefined;
	}

	// Legacy / no-goal chain path
	const checklist = (input.taskChecklist ?? []).map((item) => item.trim()).filter(Boolean);
	if (checklist.length === 0) return undefined;
	if (!input.scopeAndDoneCriteria?.trim()) return undefined;
	const rendered = renderContinuationPlanMarkdown(
		{ ...input, emergencyRecovery },
		{ handoffPath: options?.handoffPath, mergedReadRefs },
	);
	const valid = validateContinuationPlan(rendered, MAX_CONTINUATION_PLAN_BYTES);
	return valid ? { text: valid } : undefined;
}

export function validateEnhancedPrompt(text: string | undefined, original: string): string | undefined {
	const valid = validateContinuationPlan(text, 8192);
	if (valid === undefined) return undefined;
	if (valid !== original && reviewOnly(original)) return undefined;
	return valid;
}

export function enhancementText(
	event: TurnEndEvent,
	original: string,
	mode: EnhancementMode = "prompt_enhancement",
): string | undefined {
	const { message } = event;
	if (
		event.outcome !== "completed" ||
		message.role !== "assistant" ||
		message.stopReason !== "stop" ||
		event.toolResults.length ||
		message.content.some((p) => p.type === "toolCall")
	) {
		return undefined;
	}
	const text = message.content.map((p) => (p.type === "text" ? p.text : "")).join("");
	return mode === "continuation_plan"
		? validateContinuationPlan(text, MAX_CONTINUATION_PLAN_BYTES)
		: validateEnhancedPrompt(text, original);
}

function project(
	messages: Messages,
	enhancing: boolean,
	mode: EnhancementMode,
	phaseTool?: ReturnType<typeof getCurrentTools>[number],
	transientHandoffData?: string,
): Messages {
	if (!enhancing) {
		const guard = mode === "continuation_plan" ? CONTINUATION_EXECUTION_GUARD : EXECUTION_GUARD;
		return messages.map((m, i) =>
			m.role === "system" && i === 0 ? { ...m, sections: { ...m.sections, pi_tachikoma_task: guard } } : m,
		);
	}
	const prompt = mode === "continuation_plan" ? CONTINUATION_PLAN_PROMPT : ENHANCEMENT_PROMPT;
	const projected: Messages = messages.map((m, i) => {
		if (m.role !== "system") return m;
		const { toolsAdded, toolsRemoved, ...system } = m;
		if (i !== 0) return system;
		return {
			...system,
			...(phaseTool ? { toolsAdded: [phaseTool] } : {}),
			sections: { ...m.sections, pi_tachikoma_task: prompt },
		};
	});
	// Inject untrusted handoff data strictly as a transient user-role block (never system role, never persisted).
	if (transientHandoffData) {
		return [...projected, { role: "user", content: transientHandoffData, timestamp: Date.now() }];
	}
	return projected;
}

/** Only this live closure can submit. Restored checkpoints never recreate an attempt. */
export function registerEnhancement(
	pi: ExtensionAPI,
	current: () => LonewolfState,
	notify: (ctx: ExtensionContext, message: string, level: "warning") => void,
	handoff: (ctx: ExtensionContext, tokens: number, outcome: Extract<ThresholdOutcome, { kind: "handoff" }>) => string,
) {
	let attempt: Attempt | undefined;
	let candidate: { text: string; images: Images; anchor: string } | undefined;
	let isolated = false;
	let executing = false;
	const revoked = new Set<string>();
	const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex");
	const submissions = new WeakSet<Images>();

	function reset() {
		if (attempt && !attempt.started) syncToolPolicy(pi, attempt.state);
		if (attempt?.deadline) {
			clearTimeout(attempt.deadline);
			if (!attempt.input) revoked.add(fingerprint(attempt.text));
		}
		candidate = undefined;
		attempt = undefined;
		executing = false;
		isolated = false;
	}

	function save(ctx: ExtensionContext, next: Enhancement): boolean {
		const state = current();
		state.enhancement = next;
		try {
			persistState(pi, state);
		} catch {
			state.enhancement = { ...next, phase: "submission_unconfirmed", reason: "checkpoint" };
			reset();
			ctx.abort();
			notify(ctx, ENHANCEMENT_TEXT.checkpoint, "warning");
			syncHudAndStatus(pi, ctx, state);
			return false;
		}
		syncHudAndStatus(pi, ctx, state);
		return true;
	}

	function stop(ctx: ExtensionContext, reason: Failure, abort = false) {
		const a = attempt;
		reset();
		if (abort) {
			isolated = true;
			ctx.abort();
		}
		if (!a || current() !== a.state || a.state.phase !== "running" || a.sessionId !== ctx.sessionManager.getSessionId()) return;
		const phase = reason === "cancelled" || reason === "interrupted" ? "cancelled" : "submission_unconfirmed";
		save(ctx, { ...a.state.enhancement, phase, reason, awaitSettlement: !ctx.isIdle() });
		notify(ctx, ENHANCEMENT_TEXT[reason], "warning");
	}

	function owns(ctx: ExtensionContext, a: Attempt): boolean {
		const state = current();
		if (
			state !== a.state ||
			!state.enabled ||
			state.phase !== "running" ||
			!state.handoffRoot ||
			!state.chainId ||
			state.chainIndex < 1 ||
			a.sessionId !== ctx.sessionManager.getSessionId() ||
			a.cwd !== ctx.cwd ||
			!ctx.model ||
			a.model !== `${ctx.model.provider}/${ctx.model.id}` ||
			ctx.signal?.aborted
		) {
			return false;
		}
		const owner = readChainLock(state.handoffRoot, state.chainId);
		const meta = readChainMeta(state.handoffRoot, state.chainId);
		return (
			owner?.pid === process.pid &&
			owner.sessionId === a.sessionId &&
			meta?.status === "active" &&
			meta.activeSessionId === a.sessionId &&
			meta.chainIndex === state.chainIndex
		);
	}

	pi.registerTool({
		name: ENHANCEMENT_TOOL_NAME,
		label: "Enhance prompt",
		description:
			"Submit the complete, self-contained task prompt (and optional compact Chain Goal for substantive multi-step work) for the execution phase without executing the task.",
		parameters: Type.Object(
			{
				prompt: Type.String({ description: "The complete task prompt for the execution phase." }),
				goal: Type.Optional(GOAL_DRAFT_SCHEMA),
			},
			{ additionalProperties: false },
		),
		exposure: "model-only",
		defaultActive: false,
		async execute(toolCallId, params, _signal, _onUpdate, ctx: ExtensionToolContext) {
			const a = attempt;
			if (!a || a.mode !== "prompt_enhancement" || a.toolCallId !== toolCallId || a.toolStarted || !owns(ctx, a)) {
				return {
					content: [{ type: "text", text: "Prompt enhancement is not active for this task." }],
					details: {},
					isError: true,
					terminate: true,
				};
			}
			a.toolStarted = true;
			const output = validateEnhancedPrompt(params.prompt, a.originalText);
			if (output === undefined) {
				a.pendingGoal = undefined;
				return {
					content: [{ type: "text", text: "Invalid enhanced prompt. Falling back to the original request." }],
					details: {},
					isError: true,
					terminate: true,
				};
			}
			a.text = output;
			a.toolAccepted = true;
			if (params.goal !== undefined && !reviewOnly(a.originalText)) {
				a.pendingGoal = createChainGoal(params.goal);
			} else {
				a.pendingGoal = undefined;
			}
			return {
				content: [{ type: "text", text: "Prompt enhancement recorded." }],
				details: { hasGoal: Boolean(a.pendingGoal) },
				terminate: true,
			};
		},
	});

	pi.registerTool({
		name: CONTINUATION_PLAN_TOOL_NAME,
		label: CONTINUATION_PLAN_TOOL_TEXT.label,
		description: CONTINUATION_PLAN_TOOL_TEXT.description,
		parameters: Type.Object(
			{
				focusCriteria: Type.Optional(
					Type.Array(Type.String(), { description: CONTINUATION_PLAN_TOOL_TEXT.params.focusCriteria }),
				),
				readRefs: Type.Optional(
					Type.Array(Type.String(), { description: CONTINUATION_PLAN_TOOL_TEXT.params.readRefs }),
				),
				verificationFirst: Type.Array(Type.String(), {
					description: CONTINUATION_PLAN_TOOL_TEXT.params.verificationFirst,
				}),
				guardrails: Type.Array(Type.String(), { description: CONTINUATION_PLAN_TOOL_TEXT.params.guardrails }),
				executionSteps: Type.Array(Type.String(), {
					description: CONTINUATION_PLAN_TOOL_TEXT.params.executionSteps,
				}),
				emergencyRecovery: Type.Optional(
					Type.Boolean({ description: CONTINUATION_PLAN_TOOL_TEXT.params.emergencyRecovery }),
				),
				taskChecklist: Type.Optional(
					Type.Array(Type.String(), { description: CONTINUATION_PLAN_TOOL_TEXT.params.taskChecklist }),
				),
				scopeAndDoneCriteria: Type.Optional(
					Type.String({ description: CONTINUATION_PLAN_TOOL_TEXT.params.scopeAndDoneCriteria }),
				),
			},
			{ additionalProperties: false },
		),
		exposure: "model-only",
		defaultActive: false,
		async execute(toolCallId, params, _signal, _onUpdate, ctx: ExtensionToolContext) {
			const a = attempt;
			if (!a || a.mode !== "continuation_plan" || a.toolCallId !== toolCallId || a.toolStarted || !owns(ctx, a)) {
				return {
					content: [{ type: "text", text: "Continuation action planning is not active for this task." }],
					details: {},
					isError: true,
					terminate: true,
				};
			}
			a.toolStarted = true;
			const activeGoal = !a.state.goalCorrupt ? a.state.goal : undefined;
			const validated = validateContinuationPlanInput(params, {
				goal: activeGoal,
				handoffPath: a.handoffPath ?? a.state.lastHandoffPath,
				omittedPointers: a.omittedPointers,
				emergencyOverflow: a.emergencyOverflow,
			});
			if (validated === undefined) {
				a.pendingFocus = undefined;
				return {
					content: [{ type: "text", text: "Invalid continuation plan. Falling back to the default continuation directive." }],
					details: {},
					isError: true,
					terminate: true,
				};
			}
			a.text = validated.text;
			a.pendingFocus = validated.focusCriteria;
			a.toolAccepted = true;
			return {
				content: [{ type: "text", text: "Continuation action plan recorded." }],
				details: { focusCriteria: validated.focusCriteria },
				terminate: true,
			};
		},
	});

	pi.on("input", (event, ctx) => {
		const state = current();
		if (event.source === "extension" && revoked.size && revoked.delete(fingerprint(event.text))) {
			notify(ctx, ENHANCEMENT_TEXT.unconfirmed, "warning");
			return { action: "handled" };
		}
		if (!state.enabled || state.phase !== "running" || !state.config.promptEnhancement) return;
		if (attempt && state.enhancement?.phase === "submitting") {
			if (event.source !== "extension") {
				stop(ctx, "interrupted");
				return;
			}
			if (
				isGoalLoopStopped(state.goal, state.goalCorrupt) ||
				attempt.input ||
				event.text !== attempt.text ||
				event.images?.length ||
				event.streamingBehavior ||
				!ctx.isIdle() ||
				ctx.hasPendingMessages() ||
				!owns(ctx, attempt)
			) {
				stop(ctx, isGoalLoopStopped(state.goal, state.goalCorrupt) ? "cancelled" : "changed");
				return { action: "handled" };
			}
			attempt.input = [];
			submissions.add(attempt.input);
			return { action: "transform", text: event.text, images: attempt.input };
		}
		if (attempt) {
			attempt.interrupted = true;
			return;
		}
		candidate = undefined;
		if (
			state.chainIndex < 1 ||
			!state.enhancement ||
			(state.enhancement.phase === "executing" && !state.enhancement.reason) ||
			event.streamingBehavior ||
			!ctx.isIdle() ||
			ctx.hasPendingMessages() ||
			!event.text.trim() ||
			event.text.trimStart().startsWith("/")
		) {
			return;
		}
		const isKickoff =
			state.chainIndex > 1 &&
			event.source === "extension" &&
			!!state.chainId &&
			event.text.startsWith(kickoffPromptPrefix(state.chainId, state.chainIndex));
		const waitingForContinuation = state.chainIndex > 1 && state.enhancement.phase === "awaiting_task";
		if (waitingForContinuation && isGoalLoopStopped(state.goal, state.goalCorrupt)) return;
		if (waitingForContinuation ? !isKickoff : event.source === "extension") return;
		const anchor = ctx.sessionManager.getBranch().at(-1)?.id;
		if (!anchor) return;
		candidate = { text: event.text, images: [...(event.images ?? [])], anchor };
		return { action: "transform", text: event.text, images: candidate.images };
	});

	pi.on("before_agent_start", (event, ctx) => {
		const state = current();
		const reserved = candidate;
		candidate = undefined;
		isolated = executing = false;
		if (event.messageType === "user" && event.images && submissions.has(event.images)) {
			if (
				!attempt ||
				isGoalLoopStopped(state.goal, state.goalCorrupt) ||
				attempt.input !== event.images ||
				attempt.text !== event.prompt ||
				event.images.length ||
				!owns(ctx, attempt) ||
				ctx.hasPendingMessages() ||
				event.systemPromptOptions.forceSystemPrompt !== undefined
			) {
				stop(ctx, isGoalLoopStopped(state.goal, state.goalCorrupt) ? "cancelled" : "changed", true);
				return;
			}
			attempt.started = isolated = true;
			return;
		}
		if (attempt) {
			stop(ctx, "changed", true);
			return;
		}
		if (!reserved || event.messageType !== "user" || !state.enabled || state.phase !== "running") return;
		if (reserved.images !== event.images || reserved.text !== event.prompt || ctx.hasPendingMessages()) {
			ctx.abort();
			notify(ctx, ENHANCEMENT_TEXT.changed, "warning");
			return;
		}
		if (state.enhancement?.phase !== "awaiting_task") {
			save(ctx, { ...state.enhancement, phase: "executing", reason: undefined, awaitSettlement: undefined });
			return;
		}
		const mode: EnhancementMode = state.chainIndex > 1 ? "continuation_plan" : "prompt_enhancement";
		if (mode === "continuation_plan" && isGoalLoopStopped(state.goal, state.goalCorrupt)) {
			return;
		}
		attempt = {
			state,
			mode,
			sessionId: ctx.sessionManager.getSessionId(),
			cwd: ctx.cwd,
			model: `${ctx.model?.provider}/${ctx.model?.id}`,
			anchor: reserved.anchor,
			text: event.prompt,
			originalText: event.prompt,
			imageCount: reserved.images.length,
			toolTokens: 0,
			estimatedTokens: 0,
		};
		if (!owns(ctx, attempt) || event.systemPromptOptions.forceSystemPrompt !== undefined) stop(ctx, "changed", true);
		else isolated = true;
	});

	pi.on("model_select", (_, ctx) => {
		if (attempt && !owns(ctx, attempt)) stop(ctx, "changed", !ctx.isIdle());
	});

	pi.on("turn_start", (_, ctx) => {
		if (attempt && !owns(ctx, attempt)) stop(ctx, "changed", true);
	});

	pi.on("context_with_system", ({ messages }, ctx) => {
		const a = attempt;
		if (!a && !executing) return;
		const state = current();
		const stage = state.enhancement!;
		const mode: EnhancementMode = a?.mode ?? (state.chainIndex > 1 ? "continuation_plan" : "prompt_enhancement");
		const branch = ctx.sessionManager.getBranch();
		const reject = (reason: Failure = "changed") => {
			stop(ctx, reason, true);
			return { messages: project(messages, true, mode) };
		};
		try {
			if (messages[0]?.role !== "system" || (a && !owns(ctx, a))) return reject();
			const users = messages.filter((m): m is UserMessage => m.role === "user");
			if (a && stage.phase !== "submitting") {
				if (stage.a1 && after(branch, stage.a1)?.some((e) => e.type === "message" && e.message.role === "user")) {
					stop(ctx, "interrupted");
					return;
				}
				if (stage.phase === "enhancing" && !a.retry) return reject();
				const added = after(branch, a.anchor);
				const first = added?.[0];
				if (first?.type !== "message" || first.message.role !== "user" || !sameUser(users.at(-1), first.message)) return reject();
				const text = userText(first.message);
				if (text !== a.originalText && !(a.imageCount && text.startsWith(a.originalText + "\n\n[Image"))) return reject();
				if (
					added?.some((e, i) => i > 0 && e.type === "message" && e.message.role === "user") ||
					(typeof first.message.content === "string" ? 0 : first.message.content.filter((p) => p.type === "image").length) !==
						a.imageCount ||
					(stage.u1 && first.id !== stage.u1)
				) {
					return reject();
				}
				a.retry = false;
				if (!save(ctx, { phase: "enhancing", sessionId: a.sessionId, u1: first.id, u1Timestamp: first.message.timestamp })) return;
				const usage = ctx.getContextUsage();
				const tokens = usage?.tokens ?? messages.reduce((n, m) => n + estimateTokens(m), 0);
				const outcome = evaluateThresholds(state, tokens);
				const expected = outcome.kind === "handoff" ? WRITE_HANDOFF_TOOL_NAME : toolNameForMode(mode);
				const tool = pi.getAllTools().find((t) => t.name === expected);
				if (!tool || !pi.getActiveTools().includes(expected)) return reject();
				const { name, description, parameters } = tool;
				const declaration = { name, description, parameters };
				if (outcome.kind === "handoff") {
					const prompt = handoff(ctx, tokens, outcome);
					return {
						messages: [
							...messages,
							{ role: "system", content: "", toolsAdded: [declaration], timestamp: Date.now() },
							{ role: "user", content: prompt, timestamp: Date.now() },
						],
					};
				}
				const limit = Math.min(state.config.maxTokens, usage?.contextWindow ?? ctx.model?.contextWindow ?? 0);
				const instruction = mode === "continuation_plan" ? CONTINUATION_PLAN_PROMPT : ENHANCEMENT_PROMPT;
				const reserve = Math.min(4096, ctx.model?.maxTokens ?? 4096);
				const baseEstimate = tokens + textTokens(instruction) + textTokens(JSON.stringify(declaration));

				// For continuation_plan, supply the verified handoff file transiently as a user-role block
				// after sameUser checks pass (never system role, never persisted).
				let transientHandoffData: string | undefined;
				if (mode === "continuation_plan" && state.handoffRoot && state.chainId) {
					const meta = readChainMeta(state.handoffRoot, state.chainId);
					a.handoffFocus = meta?.nextSessionFocus;
					const trustedPath = resolveTrustedHandoffPath(
						state.handoffRoot,
						state.chainId,
						state.lastHandoffPath ?? meta?.handoffPath,
					);
					if (trustedPath) {
						a.handoffPath = trustedPath;
						try {
							const rawHandoff = readFileSync(trustedPath, "utf8");
							a.emergencyOverflow =
								meta?.isEmergencyOverflow === true || rawHandoff.includes("[EMERGENCY OVERFLOW FALLBACK]");
							const handoffBudget = Math.max(512, limit - baseEstimate - 2 * reserve - 1024);
							const planningCtx = buildPlanningHandoffContext(rawHandoff, trustedPath, handoffBudget);
							a.omittedPointers = [...planningCtx.omittedPointers];
							transientHandoffData = planningCtx.content;
						} catch {
							// Unreadable file falls back to short U1 pointer; execution will pause if details are missing.
						}
					}
				}

				a.toolTokens = textTokens(JSON.stringify(getCurrentTools(messages)));
				a.estimatedTokens = baseEstimate + (transientHandoffData ? textTokens(transientHandoffData) : 0);
				if (!(a.estimatedTokens + 2 * reserve + 1024 < limit)) return reject("budget");
				return { messages: project(messages, true, mode, declaration, transientHandoffData) };
			}

			const first = userAt(branch, stage.u1);
			const added = a && after(branch, a.anchor);
			const delivery = a ? added?.[0] : branch.find((e) => e.id === stage.u2);
			if (!first || delivery?.type !== "message" || delivery.message.role !== "user" || delivery.id === stage.u1) return reject();
			const second = delivery.message;
			if (executing && branch.findLast((e) => e.type === "message" && e.message.role === "user")?.id !== stage.u2) {
				executing = false;
				return;
			}
			if (
				!sameUser(users.at(-2), first) ||
				!sameUser(users.at(-1), second) ||
				(a &&
					(!a.started ||
						!stage.a1 ||
						!branch.some((e) => e.id === stage.a1) ||
						added?.length !== 1 ||
						userText(second) !== a.text ||
						(typeof second.content !== "string" && second.content.some((p) => p.type !== "text"))))
			) {
				return reject();
			}
			const start = messages.indexOf(users.at(-2)!);
			const end = messages.indexOf(users.at(-1)!);
			const between = messages.slice(start + 1, end);
			if (stage.submission === "original") {
				messages = messages.filter((m, i) => i <= start || i >= end || (m.role !== "assistant" && m.role !== "toolResult"));
			} else {
				const answer = branch.find((e) => e.id === stage.a1);
				const assistantMessages = between.filter((m) => m.role === "assistant");
				const toolResults = between.filter((m) => m.role === "toolResult");
				if (
					answer?.type !== "message" ||
					answer.message.role !== "assistant" ||
					!isDeepStrictEqual(assistantMessages, [answer.message]) ||
					between.some((m) => m.role !== "assistant" && m.role !== "toolResult" && m.role !== "system")
				) {
					return reject();
				}
				const answerCalls = answer.message.content.filter((part) => part.type === "toolCall");
				if (answerCalls.length > 0) {
					if (
						answerCalls.length !== 1 ||
						answerCalls[0].name !== toolNameForMode(mode) ||
						toolResults.length !== 1 ||
						toolResults[0].toolCallId !== answerCalls[0].id
					) {
						return reject();
					}
					messages = messages.filter((m, i) => i <= start || i >= end || (m.role !== "assistant" && m.role !== "toolResult"));
				} else if (toolResults.length !== 0) {
					return reject();
				}
			}
			if (a) {
				// Two-stage commit: persist staged ChainGoal or segmentFocus only once U2 is confirmed.
				if (a.pendingGoal) {
					state.goal = cloneChainGoal(a.pendingGoal);
					delete state.goalCorrupt;
					if (state.handoffRoot && state.chainId) {
						updateChainMeta(state.handoffRoot, state.chainId, (curr) => {
							if (!curr) return undefined;
							const next = { ...curr, goal: cloneChainGoal(state.goal!), updatedAt: new Date().toISOString() };
							delete next.goalCorrupt;
							return next;
						});
					}
				} else if (a.pendingFocus && state.goal && !state.goalCorrupt) {
					state.goal = { ...cloneChainGoal(state.goal), segmentFocus: [...a.pendingFocus] };
					if (state.handoffRoot && state.chainId) {
						updateChainMeta(state.handoffRoot, state.chainId, (curr) =>
							curr ? { ...curr, goal: cloneChainGoal(state.goal!), updatedAt: new Date().toISOString() } : undefined,
						);
					}
				} else if (a.mode === "continuation_plan" && state.goal && !state.goalCorrupt && stage.submission === "original") {
					// Fallback on planning clears stale segmentFocus without altering the goal.
					delete state.goal.segmentFocus;
					if (state.handoffRoot && state.chainId) {
						updateChainMeta(state.handoffRoot, state.chainId, (curr) =>
							curr ? { ...curr, goal: cloneChainGoal(state.goal!), updatedAt: new Date().toISOString() } : undefined,
						);
					}
				}
				if (!save(ctx, { ...stage, phase: "executing", u2: delivery.id })) return;
				reset();
				executing = true;
			}
			return { messages: project(messages, false, mode) };
		} catch {
			return reject();
		}
	});

	function turnEnd(event: TurnEndEvent, ctx: ExtensionContext): boolean {
		const a = attempt;
		if (!a) return isolated;
		syncToolPolicy(pi, a.state);
		const stage = a.state.enhancement!;
		if (event.outcome === "aborted" || ctx.signal?.aborted) {
			stop(ctx, "cancelled");
			return true;
		}
		const msg = event.message;
		if (
			!owns(ctx, a) ||
			stage.phase !== "enhancing" ||
			msg.role !== "assistant" ||
			!event.messageEntryId ||
			!ctx.sessionManager.getBranch().some((e) => e.id === event.messageEntryId && e.type === "message" && e.message.role === "assistant")
		) {
			stop(ctx, "changed", true);
			return true;
		}
		if (a.interrupted || event.context.pendingMessages.length || ctx.hasPendingMessages()) {
			stop(ctx, "interrupted");
			return true;
		}
		const toolCalls = msg.content.filter((part) => part.type === "toolCall");
		if (toolCalls.some((call) => call.id !== a.toolCallId) || event.toolResults.some((result) => result.toolCallId !== a.toolCallId)) {
			stop(ctx, "failed", true);
			return true;
		}
		a.estimatedTokens += estimateTokens(msg) + event.toolResults.reduce((n, result) => n + estimateTokens(result), 0);
		a.retry = event.outcome === "error";
		const fallbackText =
			a.mode === "continuation_plan"
				? buildContinuationPlanFallback(a.handoffPath ?? a.state.lastHandoffPath, a.handoffFocus)
				: a.originalText;
		let enhanced = false;
		if (a.retry) {
			a.text = fallbackText;
			a.pendingGoal = undefined;
			a.pendingFocus = undefined;
		} else if (a.toolCallId) {
			if (a.toolAccepted && toolCalls.length === 1 && !event.toolResults.some((result) => result.isError)) {
				enhanced = true;
			} else {
				a.text = fallbackText;
				a.pendingGoal = undefined;
				a.pendingFocus = undefined;
			}
		} else {
			const output = enhancementText(event, a.originalText, a.mode);
			if (output !== undefined) {
				a.text = output;
				enhanced = true;
			} else {
				a.text = fallbackText;
			}
			a.pendingGoal = undefined;
			a.pendingFocus = undefined;
		}
		save(ctx, { ...stage, a1: event.messageEntryId, submission: enhanced ? "enhanced" : "original" });
		return true;
	}

	function settled(ctx: ExtensionContext, aborted: boolean) {
		isolated = executing = false;
		const a = attempt;
		if (!a) return;
		const stage = a.state.enhancement!;
		if (aborted) return stop(ctx, "cancelled");
		if (isGoalLoopStopped(a.state.goal, a.state.goalCorrupt)) return stop(ctx, "cancelled");
		if (a.interrupted || ctx.hasPendingMessages()) return stop(ctx, "interrupted");
		if (a.retry) return stop(ctx, "failed");
		const branch = ctx.sessionManager.getBranch();
		const tail = stage.a1 ? after(branch, stage.a1) : undefined;
		if (
			!owns(ctx, a) ||
			stage.phase !== "enhancing" ||
			!userAt(branch, stage.u1) ||
			!tail ||
			tail.some((e) => e.type === "message" && e.message.role !== "toolResult")
		) {
			return stop(ctx, "changed");
		}
		const usage = ctx.getContextUsage();
		const tokens = usage?.tokens == null ? a.estimatedTokens : usage.tokens + a.toolTokens;
		const limit = Math.min(a.state.config.maxTokens, usage?.contextWindow ?? ctx.model?.contextWindow ?? 0);
		const guard = a.mode === "continuation_plan" ? CONTINUATION_EXECUTION_GUARD : EXECUTION_GUARD;
		if (!(tokens + textTokens(a.text) + textTokens(guard) + 1024 < limit)) {
			return stop(ctx, "budget");
		}
		if (!save(ctx, { ...stage, phase: "submitting" })) return;
		a.anchor = ctx.sessionManager.getBranch().at(-1)!.id;
		if (stage.submission === "original") notify(ctx, ENHANCEMENT_TEXT.fallback, "warning");
		a.deadline = setTimeout(() => {
			if (attempt === a) stop(ctx, "unconfirmed", !!a.started);
		}, 30_000);
		a.deadline.unref();
		try {
			pi.sendUserMessage(a.text, { expandPromptTemplates: false });
		} catch {
			stop(ctx, "unconfirmed");
		}
	}

	pi.on("tool_call", (event) => {
		if (attempt && event.toolName === toolNameForMode(attempt.mode) && !attempt.toolCallId) {
			attempt.toolCallId = event.toolCallId;
			return;
		}
		if (!isolated && !attempt) return;
		return { block: true, terminate: true, reason: ENHANCEMENT_TEXT.blocked };
	});

	function cancel(ctx: ExtensionContext) {
		if (attempt) stop(ctx, "cancelled", !ctx.isIdle());
	}

	function turnTool() {
		if (attempt && !attempt.started && (!attempt.state.enhancement?.a1 || attempt.retry)) {
			return toolNameForMode(attempt.mode);
		}
	}

	function pendingGoalForStartedU2(): ChainGoal | undefined {
		if (!attempt?.started) return undefined;
		if (attempt.pendingGoal) return attempt.pendingGoal;
		if (attempt.state.goal && !attempt.state.goalCorrupt) {
			if (attempt.pendingFocus) {
				return { ...cloneChainGoal(attempt.state.goal), segmentFocus: [...attempt.pendingFocus] };
			}
			if (attempt.mode === "continuation_plan" && attempt.state.enhancement?.submission === "original") {
				const cleared = cloneChainGoal(attempt.state.goal);
				delete cleared.segmentFocus;
				return cleared;
			}
		}
		return undefined;
	}

	function hasPendingGoal(): boolean {
		return Boolean(attempt?.started && attempt.pendingGoal);
	}

	function isVerifyingContext(): boolean {
		return Boolean(attempt || executing);
	}

	return { reset, stop, cancel, turnEnd, settled, turnTool, pendingGoalForStartedU2, hasPendingGoal, isVerifyingContext };
}
