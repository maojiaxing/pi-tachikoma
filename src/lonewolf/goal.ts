/**
 * Chain-scoped ChainGoal data model, validation, redaction, shared delta merging,
 * unified completion verification, and prompt/Markdown/status rendering.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Type, type Static } from "typebox";
import type { GoalLoopStatus, LonewolfGoalHud } from "../shared/lonewolf-hud.ts";
import { redactSecrets } from "./redaction.ts";

export const GOAL_SCHEMA_VERSION = 1;
export const MAX_GOAL_BYTES = 8 * 1024;
export const GOAL_RUNTIME_HEADROOM_BYTES = 1024;
export const MAX_LAST_NUDGE_ANCHOR_ID_CHARS = 256;
export const MAX_GOAL_CRITERIA = 10;

export const GOAL_LIMITS = {
	objective: 300,
	criterionText: 240,
	evidenceRef: 200,
	evidenceSummary: 300,
	constraint: 200,
	blockedCondition: 300,
	reason: 300,
	progressNote: 400,
	blockerTried: 200,
	blockerNeededInput: 300,
	maxConstraints: 12,
	maxBlockerTried: 8,
} as const;

export type GoalCriterionStatus = "pending" | "in_progress" | "verified" | "blocked" | "dropped";
export type GoalEvidenceKind = "command" | "file" | "git" | "observation";
export type GoalPauseReason = "user_abort" | "stagnant" | "gateway_blocked" | "all_dropped";
export type GoalLoopAction = "continue" | "blocked" | "complete";

export interface GoalEvidence {
	readonly kind: GoalEvidenceKind;
	readonly ref: string;
	readonly summary: string;
}

export interface GoalCriterion {
	readonly id: string;
	readonly text: string;
	status: GoalCriterionStatus;
	evidence?: GoalEvidence;
	reason?: string;
}

export interface GoalBlocker {
	readonly reason: string;
	readonly tried: readonly string[];
	readonly neededInput: string;
}

export interface ChainGoal {
	readonly schemaVersion: 1;
	objective: string;
	criteria: GoalCriterion[];
	constraints: string[];
	blockedCondition: string;
	loopStatus: GoalLoopStatus;
	segmentFocus?: string[];
	progressNote?: string;
	blocker?: GoalBlocker;
	pauseReason?: GoalPauseReason;
	stagnantCount: number;
	nudgesWithoutGoalDelta: number;
	lastNudgeAnchorId?: string;
}

export const GOAL_DRAFT_SCHEMA = Type.Object(
	{
		objective: Type.String({
			description: "Single-line desired end-state outcome for this task chain.",
		}),
		acceptanceCriteria: Type.Array(Type.String(), {
			minItems: 1,
			maxItems: MAX_GOAL_CRITERIA,
			description:
				"1-10 concrete, observable milestones paired with required verification evidence. IDs G1, G2, ... are assigned automatically.",
		}),
		constraints: Type.Array(Type.String(), {
			description: "Explicit scope boundaries, user restrictions, and invariants. Never add permissions.",
		}),
		blockedCondition: Type.String({
			description: "What missing input, environment gap, or permission ambiguity requires stopping to ask the user.",
		}),
	},
	{
		additionalProperties: false,
		description:
			"Optional compact chain goal for substantive multi-step tasks only. Omit for Q&A, discussion, read-only review, or trivial single-step requests. Never include secrets.",
	},
);
export type GoalDraft = Static<typeof GOAL_DRAFT_SCHEMA>;

export const GOAL_EVIDENCE_SCHEMA = Type.Object(
	{
		kind: Type.Union([
			Type.Literal("command"),
			Type.Literal("file"),
			Type.Literal("git"),
			Type.Literal("observation"),
		]),
		ref: Type.String({ description: "Traceable source: file path/line range, command run, or commit hash." }),
		summary: Type.String({ description: "Concrete observed result (no generic placeholders like 'done' or 'ok')." }),
	},
	{ additionalProperties: false },
);

export const GOAL_UPDATE_ITEM_SCHEMA = Type.Object(
	{
		id: Type.String({ description: "Existing criterion ID such as G1, G2, ..." }),
		status: Type.Union([
			Type.Literal("pending"),
			Type.Literal("in_progress"),
			Type.Literal("verified"),
			Type.Literal("blocked"),
			Type.Literal("dropped"),
		]),
		evidence: Type.Optional(GOAL_EVIDENCE_SCHEMA),
		reason: Type.Optional(Type.String({ description: "Required when status is blocked or dropped." })),
	},
	{ additionalProperties: false },
);

export const GOAL_BLOCKER_SCHEMA = Type.Object(
	{
		reason: Type.String({ description: "Why autonomous progress cannot continue safely." }),
		tried: Type.Array(Type.String(), { description: "Concrete checks or actions already attempted." }),
		neededInput: Type.String({ description: "Smallest decision, file, or input needed from the user." }),
	},
	{
		description: "Only include when loopAction is 'blocked'; omit when loopAction is 'continue' or 'complete'.",
	},
);

export const GOAL_UPDATES_SCHEMA = Type.Object({
	updates: Type.Optional(Type.Array(GOAL_UPDATE_ITEM_SCHEMA)),
	addCriteria: Type.Optional(
		Type.Array(Type.String(), {
			description: "Only when the user explicitly added new requirements mid-chain. Assigned next G# automatically.",
		}),
	),
	progressNote: Type.Optional(Type.String({ description: "Brief status note for this stage." })),
	blocker: Type.Optional(GOAL_BLOCKER_SCHEMA),
});

export const UPDATE_GOAL_PARAMS_SCHEMA = Type.Object({
	updates: Type.Optional(Type.Array(GOAL_UPDATE_ITEM_SCHEMA)),
	addCriteria: Type.Optional(
		Type.Array(Type.String(), {
			description: "Only when the user explicitly added new requirements mid-chain. Assigned next G# automatically.",
		}),
	),
	progressNote: Type.Optional(Type.String({ description: "Brief status note for this stage." })),
	loopAction: Type.Optional(
		Type.Union([Type.Literal("continue"), Type.Literal("blocked"), Type.Literal("complete")], {
			description: "Declare whether to continue, stop as blocked, or request completion verification.",
		}),
	),
	blocker: Type.Optional(GOAL_BLOCKER_SCHEMA),
});

export type GoalUpdateItem = Static<typeof GOAL_UPDATE_ITEM_SCHEMA>;
export type GoalUpdatesInput = Static<typeof UPDATE_GOAL_PARAMS_SCHEMA>;

export interface GoalApplyResult {
	readonly ok: boolean;
	readonly goal: ChainGoal;
	readonly changed: boolean;
	readonly substantiveChanged: boolean;
	readonly errors: readonly string[];
	readonly warnings: readonly string[];
	readonly rejectedAddCriteria?: readonly string[];
	readonly byteLimitRejected?: boolean;
}

export interface GoalCompletionResult {
	readonly complete: boolean;
	readonly gaps: readonly string[];
}

export type ParseChainGoalResult =
	| { readonly ok: true; readonly goal: ChainGoal }
	| { readonly ok: false; readonly present: false }
	| { readonly ok: false; readonly present: true; readonly error: string };

const CRITERION_ID_REGEX = /^G([1-9]\d*)$/;
const PLACEHOLDER_SUMMARY_REGEX =
	/^(?:done|ok|okay|yes|pass|passed|fixed|verified|complete|completed|finished|works|working|lgtm|good|green|true|n\/a|none|\.+|-+)$/i;
const PLACEHOLDER_BLOCKER_REGEX =
	/^(?:none|n\/a|na|null|nil|empty|无|没有|暂无|\.+|-+)$/i;

function isEmptyOrPlaceholderBlocker(raw: unknown, allowPlaceholderText: boolean): boolean {
	if (raw === null || raw === undefined) return true;
	if (!isRecord(raw)) return false;
	const isBlank = (value: unknown): boolean => {
		if (value === undefined || value === null) return true;
		if (typeof value !== "string") return false;
		const trimmed = value.trim();
		if (!trimmed) return true;
		return allowPlaceholderText && PLACEHOLDER_BLOCKER_REGEX.test(trimmed);
	};
	if (!isBlank(raw.reason) || !isBlank(raw.neededInput)) return false;
	if (raw.tried === undefined || raw.tried === null) return true;
	if (!Array.isArray(raw.tried)) return false;
	return raw.tried.every((item) => isBlank(item));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeSingleLine(raw: unknown, maxLen: number): string | undefined {
	if (typeof raw !== "string") return undefined;
	const collapsed = redactSecrets(raw).replace(/[\r\n]+/g, " ").trim();
	if (!collapsed) return undefined;
	return collapsed.length <= maxLen ? collapsed : `${collapsed.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

function sanitizeStrictLine(raw: unknown, maxLen: number): string | undefined {
	if (typeof raw !== "string") return undefined;
	const collapsed = redactSecrets(raw).replace(/[\r\n]+/g, " ").trim();
	if (!collapsed || collapsed.length > maxLen) return undefined;
	return collapsed;
}

function isValidEvidenceKind(value: unknown): value is GoalEvidenceKind {
	return value === "command" || value === "file" || value === "git" || value === "observation";
}

function isValidCriterionStatus(value: unknown): value is GoalCriterionStatus {
	return (
		value === "pending" ||
		value === "in_progress" ||
		value === "verified" ||
		value === "blocked" ||
		value === "dropped"
	);
}

function isValidLoopStatus(value: unknown): value is GoalLoopStatus {
	return value === "active" || value === "paused" || value === "blocked" || value === "completed";
}

export function isMeaningfulEvidenceSummary(summary: string): boolean {
	const trimmed = summary.trim();
	if (trimmed.length < 4) return false;
	return !PLACEHOLDER_SUMMARY_REGEX.test(trimmed);
}

function parseEvidence(raw: unknown, strictLength = false): GoalEvidence | undefined {
	if (!isRecord(raw) || !isValidEvidenceKind(raw.kind)) return undefined;
	const ref = strictLength
		? sanitizeStrictLine(raw.ref, GOAL_LIMITS.evidenceRef)
		: sanitizeSingleLine(raw.ref, GOAL_LIMITS.evidenceRef);
	const summary = strictLength
		? sanitizeStrictLine(raw.summary, GOAL_LIMITS.evidenceSummary)
		: sanitizeSingleLine(raw.summary, GOAL_LIMITS.evidenceSummary);
	if (!ref || !summary || !isMeaningfulEvidenceSummary(summary)) return undefined;
	return { kind: raw.kind, ref, summary };
}

function parseBlocker(raw: unknown, strictLength = false): GoalBlocker | undefined {
	if (!isRecord(raw)) return undefined;
	const clean = (value: unknown, maxLen: number) =>
		strictLength ? sanitizeStrictLine(value, maxLen) : sanitizeSingleLine(value, maxLen);
	const reason = clean(raw.reason, GOAL_LIMITS.reason);
	const neededInput = clean(raw.neededInput, GOAL_LIMITS.blockerNeededInput);
	if (!reason || !neededInput) return undefined;
	const triedRaw = Array.isArray(raw.tried) ? raw.tried : [];
	const tried: string[] = [];
	for (const item of triedRaw.slice(0, GOAL_LIMITS.maxBlockerTried)) {
		const cleaned = clean(item, GOAL_LIMITS.blockerTried);
		if (cleaned) tried.push(cleaned);
	}
	return { reason, tried, neededInput };
}

export function cloneChainGoal(goal: ChainGoal): ChainGoal {
	return {
		schemaVersion: 1,
		objective: goal.objective,
		criteria: goal.criteria.map((c) => ({
			id: c.id,
			text: c.text,
			status: c.status,
			...(c.evidence ? { evidence: { ...c.evidence } } : {}),
			...(c.reason !== undefined ? { reason: c.reason } : {}),
		})),
		constraints: [...goal.constraints],
		blockedCondition: goal.blockedCondition,
		loopStatus: goal.loopStatus,
		...(goal.segmentFocus ? { segmentFocus: [...goal.segmentFocus] } : {}),
		...(goal.progressNote !== undefined ? { progressNote: goal.progressNote } : {}),
		...(goal.blocker
			? { blocker: { reason: goal.blocker.reason, tried: [...goal.blocker.tried], neededInput: goal.blocker.neededInput } }
			: {}),
		...(goal.pauseReason !== undefined ? { pauseReason: goal.pauseReason } : {}),
		stagnantCount: goal.stagnantCount,
		nudgesWithoutGoalDelta: goal.nudgesWithoutGoalDelta,
		...(goal.lastNudgeAnchorId !== undefined ? { lastNudgeAnchorId: goal.lastNudgeAnchorId } : {}),
	};
}

export function normalizeNudgeAnchorId(anchorId: string | undefined): string | undefined {
	if (!anchorId) return undefined;
	if (anchorId.length <= MAX_LAST_NUDGE_ANCHOR_ID_CHARS) return anchorId;
	return `sha256:${createHash("sha256").update(anchorId).digest("hex")}`;
}

function goalContentPayload(goal: ChainGoal) {
	return {
		schemaVersion: goal.schemaVersion,
		objective: goal.objective,
		criteria: goal.criteria,
		constraints: goal.constraints,
		blockedCondition: goal.blockedCondition,
		...(goal.progressNote !== undefined ? { progressNote: goal.progressNote } : {}),
		...(goal.blocker !== undefined ? { blocker: goal.blocker } : {}),
	};
}

export function fitsGoalByteLimit(goal: ChainGoal): boolean {
	const contentBytes = Buffer.byteLength(JSON.stringify(goalContentPayload(goal)), "utf8");
	if (contentBytes > MAX_GOAL_BYTES) return false;
	const totalBytes = Buffer.byteLength(JSON.stringify(goal), "utf8");
	return totalBytes <= MAX_GOAL_BYTES + GOAL_RUNTIME_HEADROOM_BYTES;
}

export function createChainGoal(draft: unknown): ChainGoal | undefined {
	if (!isRecord(draft)) return undefined;
	const objective = sanitizeSingleLine(draft.objective, GOAL_LIMITS.objective);
	const blockedCondition = sanitizeSingleLine(draft.blockedCondition, GOAL_LIMITS.blockedCondition);
	if (!objective || !blockedCondition) return undefined;
	if (!Array.isArray(draft.acceptanceCriteria) || draft.acceptanceCriteria.length === 0) return undefined;

	const seenText = new Set<string>();
	const criteria: GoalCriterion[] = [];
	for (const rawCriterion of draft.acceptanceCriteria) {
		const text = sanitizeSingleLine(rawCriterion, GOAL_LIMITS.criterionText);
		if (!text) return undefined;
		const key = text.toLowerCase();
		if (seenText.has(key)) continue;
		seenText.add(key);
		if (criteria.length >= MAX_GOAL_CRITERIA) break;
		criteria.push({ id: `G${criteria.length + 1}`, text, status: "pending" });
	}
	if (criteria.length === 0) return undefined;

	const constraints: string[] = [];
	if (Array.isArray(draft.constraints)) {
		const seenConstraints = new Set<string>();
		for (const item of draft.constraints) {
			const cleaned = sanitizeSingleLine(item, GOAL_LIMITS.constraint);
			if (!cleaned) continue;
			const key = cleaned.toLowerCase();
			if (seenConstraints.has(key)) continue;
			seenConstraints.add(key);
			if (constraints.length >= GOAL_LIMITS.maxConstraints) break;
			constraints.push(cleaned);
		}
	}

	const goal: ChainGoal = {
		schemaVersion: GOAL_SCHEMA_VERSION,
		objective,
		criteria,
		constraints,
		blockedCondition,
		loopStatus: "active",
		stagnantCount: 0,
		nudgesWithoutGoalDelta: 0,
	};
	return fitsGoalByteLimit(goal) ? goal : undefined;
}

export function parseChainGoal(raw: unknown): ParseChainGoalResult {
	if (raw === undefined || raw === null) return { ok: false, present: false };
	if (!isRecord(raw)) return { ok: false, present: true, error: "Goal payload must be an object." };
	if (raw.schemaVersion !== GOAL_SCHEMA_VERSION) {
		return { ok: false, present: true, error: `Unsupported goal schemaVersion: ${String(raw.schemaVersion)}.` };
	}

	const objective = sanitizeStrictLine(raw.objective, GOAL_LIMITS.objective);
	const blockedCondition = sanitizeStrictLine(raw.blockedCondition, GOAL_LIMITS.blockedCondition);
	if (!objective || !blockedCondition) {
		return { ok: false, present: true, error: "Invalid goal objective or blockedCondition." };
	}
	if (!isValidLoopStatus(raw.loopStatus)) {
		return { ok: false, present: true, error: "Invalid goal loopStatus." };
	}
	if (!Array.isArray(raw.criteria) || raw.criteria.length === 0 || raw.criteria.length > MAX_GOAL_CRITERIA) {
		return { ok: false, present: true, error: "Goal criteria must contain 1-10 entries." };
	}

	const seenIds = new Set<string>();
	const criteria: GoalCriterion[] = [];
	for (const item of raw.criteria) {
		if (!isRecord(item) || typeof item.id !== "string" || !CRITERION_ID_REGEX.test(item.id) || seenIds.has(item.id)) {
			return { ok: false, present: true, error: "Invalid or duplicate goal criterion ID." };
		}
		seenIds.add(item.id);
		const text = sanitizeStrictLine(item.text, GOAL_LIMITS.criterionText);
		if (!text || !isValidCriterionStatus(item.status)) {
			return { ok: false, present: true, error: `Invalid criterion ${item.id}.` };
		}
		const evidence = item.evidence !== undefined ? parseEvidence(item.evidence, true) : undefined;
		if (item.evidence !== undefined && !evidence) {
			return { ok: false, present: true, error: `Invalid evidence on criterion ${item.id}.` };
		}
		if (item.status === "verified" && !evidence) {
			return { ok: false, present: true, error: `Verified criterion ${item.id} is missing valid evidence.` };
		}
		const reason = item.reason !== undefined ? sanitizeStrictLine(item.reason, GOAL_LIMITS.reason) : undefined;
		if (item.reason !== undefined && !reason) {
			return { ok: false, present: true, error: `Invalid reason on criterion ${item.id}.` };
		}
		if ((item.status === "blocked" || item.status === "dropped") && !reason) {
			return { ok: false, present: true, error: `Criterion ${item.id} with status ${item.status} requires a reason.` };
		}
		criteria.push({
			id: item.id,
			text,
			status: item.status,
			...(evidence ? { evidence } : {}),
			...(reason ? { reason } : {}),
		});
	}

	if (!Array.isArray(raw.constraints)) {
		return { ok: false, present: true, error: "Goal constraints must be an array." };
	}
	const constraints: string[] = [];
	for (const item of raw.constraints.slice(0, GOAL_LIMITS.maxConstraints)) {
		const cleaned = sanitizeStrictLine(item, GOAL_LIMITS.constraint);
		if (!cleaned) return { ok: false, present: true, error: "Invalid constraint entry." };
		constraints.push(cleaned);
	}

	let segmentFocus: string[] | undefined;
	if (raw.segmentFocus !== undefined) {
		if (!Array.isArray(raw.segmentFocus)) {
			return { ok: false, present: true, error: "Invalid segmentFocus." };
		}
		const validFocus: string[] = [];
		for (const id of raw.segmentFocus) {
			if (typeof id !== "string" || !seenIds.has(id)) {
				return { ok: false, present: true, error: `Unknown segmentFocus ID: ${String(id)}.` };
			}
			if (!validFocus.includes(id)) validFocus.push(id);
		}
		if (validFocus.length > 0) segmentFocus = validFocus;
	}

	const progressNote =
		raw.progressNote !== undefined ? sanitizeStrictLine(raw.progressNote, GOAL_LIMITS.progressNote) : undefined;
	if (raw.progressNote !== undefined && !progressNote) {
		return { ok: false, present: true, error: "Invalid progressNote." };
	}

	const blocker = raw.blocker !== undefined ? parseBlocker(raw.blocker, true) : undefined;
	if (raw.blocker !== undefined && !blocker) {
		return { ok: false, present: true, error: "Invalid goal blocker." };
	}

	const pauseReason =
		raw.pauseReason === "user_abort" ||
		raw.pauseReason === "stagnant" ||
		raw.pauseReason === "gateway_blocked" ||
		raw.pauseReason === "all_dropped"
			? raw.pauseReason
			: undefined;
	if (raw.pauseReason !== undefined && !pauseReason) {
		return { ok: false, present: true, error: "Invalid pauseReason." };
	}

	const stagnantCount =
		typeof raw.stagnantCount === "number" && Number.isInteger(raw.stagnantCount) && raw.stagnantCount >= 0
			? raw.stagnantCount
			: -1;
	const nudgesWithoutGoalDelta =
		typeof raw.nudgesWithoutGoalDelta === "number" &&
		Number.isInteger(raw.nudgesWithoutGoalDelta) &&
		raw.nudgesWithoutGoalDelta >= 0
			? raw.nudgesWithoutGoalDelta
			: -1;
	if (stagnantCount < 0 || nudgesWithoutGoalDelta < 0) {
		return { ok: false, present: true, error: "Invalid goal stagnation counters." };
	}

	const lastNudgeAnchorId =
		typeof raw.lastNudgeAnchorId === "string" &&
		raw.lastNudgeAnchorId.length > 0 &&
		raw.lastNudgeAnchorId.length <= MAX_LAST_NUDGE_ANCHOR_ID_CHARS
			? raw.lastNudgeAnchorId
			: undefined;
	if (raw.lastNudgeAnchorId !== undefined && !lastNudgeAnchorId) {
		return { ok: false, present: true, error: "Invalid lastNudgeAnchorId." };
	}

	const goal: ChainGoal = {
		schemaVersion: GOAL_SCHEMA_VERSION,
		objective,
		criteria,
		constraints,
		blockedCondition,
		loopStatus: raw.loopStatus,
		...(segmentFocus ? { segmentFocus } : {}),
		...(progressNote ? { progressNote } : {}),
		...(blocker ? { blocker } : {}),
		...(pauseReason ? { pauseReason } : {}),
		stagnantCount,
		nudgesWithoutGoalDelta,
		...(lastNudgeAnchorId ? { lastNudgeAnchorId } : {}),
	};

	if (!fitsGoalByteLimit(goal)) {
		return { ok: false, present: true, error: "Goal exceeds 8 KiB serialized size limit." };
	}
	return { ok: true, goal };
}

function nextCriterionNumber(goal: ChainGoal): number {
	let maxNum = 0;
	for (const criterion of goal.criteria) {
		const match = CRITERION_ID_REGEX.exec(criterion.id);
		if (match) {
			const num = Number(match[1]);
			if (num > maxNum) maxNum = num;
		}
	}
	return maxNum + 1;
}

export function applyGoalUpdates(
	current: ChainGoal,
	input: GoalUpdatesInput,
	options?: { strict?: boolean },
): GoalApplyResult {
	const strict = options?.strict ?? true;
	const next = cloneChainGoal(current);
	const errors: string[] = [];
	const warnings: string[] = [];

	const reportIssue = (message: string): void => {
		if (strict) errors.push(message);
		else warnings.push(message);
	};

	const byId = new Map<string, GoalCriterion>(next.criteria.map((c) => [c.id, c]));

	if (input.updates) {
		const seenInCall = new Set<string>();
		for (const item of input.updates) {
			if (seenInCall.has(item.id)) {
				reportIssue(`Duplicate update for criterion ${item.id} in the same call.`);
				continue;
			}
			seenInCall.add(item.id);
			const target = byId.get(item.id);
			if (!target) {
				reportIssue(`Unknown criterion ID "${item.id}".`);
				continue;
			}
			if (!isValidCriterionStatus(item.status)) {
				reportIssue(`Invalid status for criterion ${item.id}.`);
				continue;
			}

			if (item.status === "verified") {
				const evidence = parseEvidence(item.evidence);
				if (!evidence) {
					reportIssue(
						`Criterion ${item.id} cannot be marked verified without traceable evidence (kind, ref, and concrete non-placeholder summary).`,
					);
					continue;
				}
				target.status = "verified";
				target.evidence = evidence;
				delete target.reason;
				continue;
			}

			if (item.status === "blocked" || item.status === "dropped") {
				const reason = sanitizeSingleLine(item.reason, GOAL_LIMITS.reason);
				if (!reason) {
					reportIssue(`Criterion ${item.id} with status "${item.status}" requires a non-empty reason.`);
					continue;
				}
				target.status = item.status;
				target.reason = reason;
				if (item.status === "dropped") delete target.evidence;
				continue;
			}

			// pending / in_progress
			const evidence = item.evidence !== undefined ? parseEvidence(item.evidence) : undefined;
			const reason = item.reason !== undefined ? sanitizeSingleLine(item.reason, GOAL_LIMITS.reason) : undefined;
			target.status = item.status;
			if (evidence) target.evidence = evidence;
			else delete target.evidence;
			if (reason) target.reason = reason;
			else delete target.reason;
		}
	}

	const addedInCall: string[] = [];
	const rejectedAddCriteria: string[] = [];
	if (input.addCriteria) {
		let nextNum = nextCriterionNumber(next);
		const existingTexts = new Set(next.criteria.map((c) => c.text.toLowerCase()));
		let maxCriteriaReported = false;
		for (const rawText of input.addCriteria) {
			const text = sanitizeSingleLine(rawText, GOAL_LIMITS.criterionText);
			if (!text) {
				reportIssue("Added criterion text must be non-empty.");
				continue;
			}
			if (existingTexts.has(text.toLowerCase())) continue;
			if (next.criteria.length >= MAX_GOAL_CRITERIA) {
				if (!maxCriteriaReported) {
					reportIssue(`Cannot add more than ${MAX_GOAL_CRITERIA} criteria to a chain goal.`);
					maxCriteriaReported = true;
				}
				rejectedAddCriteria.push(text);
				existingTexts.add(text.toLowerCase());
				continue;
			}
			const created: GoalCriterion = { id: `G${nextNum++}`, text, status: "pending" };
			next.criteria.push(created);
			byId.set(created.id, created);
			existingTexts.add(text.toLowerCase());
			addedInCall.push(text);
		}
	}

	if (input.progressNote !== undefined) {
		const note = sanitizeSingleLine(input.progressNote, GOAL_LIMITS.progressNote);
		if (note) next.progressNote = note;
	}

	if (input.loopAction === "continue" || input.loopAction === "complete") {
		// Ignore incoming blocker payloads (such as empty/dummy objects emitted by strict schemas)
		// without clearing an existing unresolved blocker.
	} else if (input.blocker !== undefined && !isEmptyOrPlaceholderBlocker(input.blocker, true)) {
		if (strict && input.loopAction !== "blocked") {
			reportIssue("Recording a blocker requires loopAction='blocked'.");
		} else {
			const blocker = parseBlocker(input.blocker);
			if (!blocker) {
				reportIssue("Blocker must include non-empty reason and neededInput.");
			} else {
				next.blocker = blocker;
			}
		}
	}

	// Keep segmentFocus pruned to still-open criteria if it exists.
	if (next.segmentFocus) {
		const openFocus = next.segmentFocus.filter((id) => {
			const item = byId.get(id);
			return item && item.status !== "verified" && item.status !== "dropped";
		});
		if (openFocus.length > 0) next.segmentFocus = openFocus;
		else delete next.segmentFocus;
	}

	if (input.loopAction === "blocked") {
		const hasBlockedItem = next.criteria.some((c) => c.status === "blocked" && Boolean(c.reason));
		if (!next.blocker && !hasBlockedItem) {
			reportIssue("Marking loopAction='blocked' requires a blocker object or at least one blocked criterion with a reason.");
		} else {
			next.loopStatus = "blocked";
			delete next.pauseReason;
		}
	}

	if (strict && errors.length > 0) {
		return {
			ok: false,
			goal: current,
			changed: false,
			substantiveChanged: false,
			errors,
			warnings,
			...(rejectedAddCriteria.length > 0 ? { rejectedAddCriteria } : {}),
		};
	}

	if (!fitsGoalByteLimit(next)) {
		// Trim optional progressNote first if we are slightly over the 8 KiB budget.
		delete next.progressNote;
		if (!fitsGoalByteLimit(next)) {
			const msg = `Updated goal exceeds ${MAX_GOAL_BYTES}-byte limit; shorten summaries or notes.`;
			const allRejected = [...addedInCall, ...rejectedAddCriteria];
			if (strict) {
				return {
					ok: false,
					goal: current,
					changed: false,
					substantiveChanged: false,
					errors: [msg],
					warnings,
					...(allRejected.length > 0 ? { rejectedAddCriteria: allRejected } : {}),
					byteLimitRejected: true,
				};
			}
			warnings.push(msg);
			return {
				ok: true,
				goal: current,
				changed: false,
				substantiveChanged: false,
				errors: [],
				warnings,
				...(allRejected.length > 0 ? { rejectedAddCriteria: allRejected } : {}),
				byteLimitRejected: true,
			};
		}
	}

	const substantiveChanged =
		!isDeepStrictEqual(current.criteria, next.criteria) ||
		!isDeepStrictEqual(current.blocker, next.blocker) ||
		current.loopStatus !== next.loopStatus;
	const changed = substantiveChanged || current.progressNote !== next.progressNote;

	if (substantiveChanged) {
		next.stagnantCount = 0;
		next.nudgesWithoutGoalDelta = 0;
	}

	return {
		ok: true,
		goal: next,
		changed,
		substantiveChanged,
		errors: [],
		warnings,
		...(rejectedAddCriteria.length > 0 ? { rejectedAddCriteria } : {}),
	};
}

export function evaluateGoalCompletion(goal: ChainGoal): GoalCompletionResult {
	const gaps: string[] = [];
	const active = goal.criteria.filter((c) => c.status !== "dropped");
	if (active.length === 0) {
		gaps.push("No active acceptance criteria remain (at least one non-dropped verified criterion is required).");
	}
	for (const criterion of active) {
		if (criterion.status !== "verified") {
			const extra = criterion.reason ? ` (${criterion.reason})` : "";
			gaps.push(`${criterion.id} is ${criterion.status}${extra}: ${criterion.text}`);
		} else if (!criterion.evidence || !isMeaningfulEvidenceSummary(criterion.evidence.summary)) {
			gaps.push(`${criterion.id} is marked verified but lacks concrete traceable evidence.`);
		}
	}
	if (goal.blocker) {
		gaps.push(`Unresolved blocker: ${goal.blocker.reason} (needs: ${goal.blocker.neededInput})`);
	} else if (goal.loopStatus === "blocked") {
		gaps.push("Chain Goal is currently blocked awaiting user confirmation.");
	}
	return { complete: gaps.length === 0, gaps };
}

export function validateFocusCriteria(goal: ChainGoal, focusCriteria: readonly string[]): string[] | undefined {
	if (!Array.isArray(focusCriteria) || focusCriteria.length === 0) return undefined;
	const byId = new Map(goal.criteria.map((c) => [c.id, c]));
	const valid: string[] = [];
	for (const rawId of focusCriteria) {
		const id = typeof rawId === "string" ? rawId.trim() : "";
		const item = byId.get(id);
		if (!item || item.status === "verified" || item.status === "dropped") return undefined;
		if (!valid.includes(id)) valid.push(id);
	}
	return valid.length > 0 ? valid : undefined;
}

export function applyBlockerWithinLimit(
	goal: ChainGoal,
	blocker: GoalBlocker,
): { readonly goal: ChainGoal; readonly blockerStored: boolean } {
	const parsed = parseBlocker(blocker);
	const candidate = cloneChainGoal(goal);
	candidate.loopStatus = "blocked";
	delete candidate.pauseReason;
	if (!parsed) {
		return { goal: candidate, blockerStored: false };
	}

	candidate.blocker = parsed;
	if (fitsGoalByteLimit(candidate)) {
		return { goal: candidate, blockerStored: true };
	}

	delete candidate.progressNote;
	if (fitsGoalByteLimit(candidate)) {
		return { goal: candidate, blockerStored: true };
	}

	const compact = parseBlocker({
		reason: "Unapplied goal update during handoff",
		tried: [],
		neededInput: "Inspect handoff blockers for unrecorded requirements",
	});
	if (compact) {
		candidate.blocker = compact;
		if (fitsGoalByteLimit(candidate)) {
			return { goal: candidate, blockerStored: true };
		}
	}

	const minimal = parseBlocker({
		reason: "Unapplied update",
		tried: [],
		neededInput: "See handoff",
	});
	if (minimal) {
		candidate.blocker = minimal;
		if (fitsGoalByteLimit(candidate)) {
			return { goal: candidate, blockerStored: true };
		}
	}

	const fallback = cloneChainGoal(goal);
	fallback.loopStatus = "blocked";
	delete fallback.pauseReason;
	return { goal: fallback, blockerStored: false };
}

export interface OverflowDowngradeResult {
	readonly goal: ChainGoal;
	readonly downgradedIds: readonly string[];
	readonly usedPendingFallback: boolean;
}

export function downgradeGoalForOverflowWithInfo(goal: ChainGoal): OverflowDowngradeResult {
	const next = cloneChainGoal(goal);
	const downgraded: GoalCriterion[] = [];
	const originalReasons = new Map<string, string | undefined>();
	for (const criterion of next.criteria) {
		if (criterion.status === "in_progress") {
			originalReasons.set(criterion.id, criterion.reason);
			criterion.status = "blocked";
			criterion.reason = "Context overflow before verification; re-check workspace and Git diff.";
			downgraded.push(criterion);
		}
	}
	const downgradedIds = downgraded.map((c) => c.id);
	if (downgraded.length === 0) {
		return { goal: next, downgradedIds, usedPendingFallback: false };
	}
	if (!fitsGoalByteLimit(next)) {
		delete next.progressNote;
	}
	if (!fitsGoalByteLimit(next)) {
		for (const criterion of downgraded) {
			criterion.reason = "Overflow; re-verify.";
		}
	}
	if (!fitsGoalByteLimit(next)) {
		for (const criterion of downgraded) {
			criterion.reason = "Overflow";
		}
	}
	if (fitsGoalByteLimit(next)) {
		return { goal: next, downgradedIds, usedPendingFallback: false };
	}

	// Fallback: "pending" (7 bytes, no required reason) is strictly shorter than "in_progress" (11 bytes),
	// preserving all criteria and verified evidence without exceeding the 8 KiB serialized limit.
	const pendingFallback = cloneChainGoal(goal);
	for (const criterion of pendingFallback.criteria) {
		if (criterion.status === "in_progress") {
			criterion.status = "pending";
			const prevReason = originalReasons.get(criterion.id);
			if (prevReason !== undefined) criterion.reason = prevReason;
			else delete criterion.reason;
		}
	}
	if (fitsGoalByteLimit(pendingFallback)) {
		return { goal: pendingFallback, downgradedIds, usedPendingFallback: true };
	}
	delete pendingFallback.progressNote;
	if (fitsGoalByteLimit(pendingFallback)) {
		return { goal: pendingFallback, downgradedIds, usedPendingFallback: true };
	}
	return { goal: cloneChainGoal(goal), downgradedIds, usedPendingFallback: true };
}

export function downgradeGoalForOverflow(goal: ChainGoal): ChainGoal {
	return downgradeGoalForOverflowWithInfo(goal).goal;
}

export function criterionMark(status: GoalCriterionStatus): string {
	switch (status) {
		case "verified":
			return "x";
		case "in_progress":
			return "~";
		case "blocked":
			return "!";
		case "dropped":
			return "-";
		default:
			return " ";
	}
}

export function summarizeGoalForHud(goal: ChainGoal): LonewolfGoalHud {
	const active = goal.criteria.filter((c) => c.status !== "dropped");
	const verified = active.filter((c) => c.status === "verified").length;
	const focus =
		goal.segmentFocus?.find((id) => {
			const item = active.find((c) => c.id === id);
			return item && item.status !== "verified";
		}) ??
		active.find((c) => c.status === "in_progress")?.id ??
		active.find((c) => c.status === "pending")?.id ??
		active.find((c) => c.status === "blocked")?.id;
	return {
		verified,
		total: active.length,
		...(focus ? { focus } : {}),
		status: goal.loopStatus,
	};
}

export function summarizeGoalOneLine(goal: ChainGoal): string {
	const hud = summarizeGoalForHud(goal);
	if (hud.total === 0) {
		return "0/0 verified (all criteria dropped; awaiting scope confirmation)";
	}
	const remaining = goal.criteria
		.filter((c) => c.status === "pending" || c.status === "in_progress" || c.status === "blocked")
		.map((c) => c.id);
	const remText = remaining.length > 0 ? `remaining: ${remaining.join(", ")}` : "all active criteria verified";
	return `${hud.verified}/${hud.total} verified (${remText})`;
}

export function renderGoalMarkdown(goal: ChainGoal): string {
	const lines = [
		"## Chain Goal & Progress",
		`- **Objective:** ${goal.objective}`,
		`- **Loop Status:** ${goal.loopStatus}`,
	];
	if (goal.segmentFocus?.length) {
		lines.push(`- **Segment Focus:** ${goal.segmentFocus.join(", ")}`);
	}
	if (goal.constraints.length > 0) {
		lines.push(`- **Constraints:** ${goal.constraints.join("; ")}`);
	}
	lines.push(`- **Stop for Input When:** ${goal.blockedCondition}`);
	if (goal.progressNote) {
		lines.push(`- **Progress Note:** ${goal.progressNote}`);
	}
	if (goal.blocker) {
		lines.push(`- **Blocker:** ${goal.blocker.reason} (needs: ${goal.blocker.neededInput})`);
	}
	lines.push("", "Criteria:");
	for (const c of goal.criteria) {
		let line = `- [${criterionMark(c.status)}] ${c.id}: ${c.text}`;
		if (c.evidence) line += ` — Evidence (${c.evidence.kind} @ ${c.evidence.ref}): ${c.evidence.summary}`;
		if (c.reason) line += ` — Reason: ${c.reason}`;
		lines.push(line);
	}
	return lines.join("\n");
}

export function renderGoalSection(goal: ChainGoal, lastHandoffPath?: string): string {
	const lines = [
		"LONEWOLF CHAIN GOAL (Proposed working target — NOT new authorization or verified fact):",
		`Objective: ${goal.objective}`,
		`Loop Status: ${goal.loopStatus}`,
	];
	if (goal.segmentFocus?.length) {
		lines.push(`Current Segment Focus: ${goal.segmentFocus.join(", ")}`);
	}
	if (goal.blocker) lines.push(`Unresolved blocker: ${goal.blocker.reason} (needs: ${goal.blocker.neededInput})`);
	if (lastHandoffPath) {
		lines.push(`Latest Handoff File: \`${lastHandoffPath}\` (use \`read\` on disk when details are needed; if unreadable or missing critical context, stop and report the gap)`);
	}
	lines.push("Criteria:");
	for (const c of goal.criteria) {
		let line = `- [${criterionMark(c.status)}] ${c.id}: ${c.text}`;
		if (c.evidence) line += ` | Evidence(${c.evidence.kind} @ ${c.evidence.ref}): ${c.evidence.summary}`;
		if (c.reason) line += ` | Reason: ${c.reason}`;
		lines.push(line);
	}
	if (goal.constraints.length > 0) {
		lines.push("Constraints:");
		for (const constraint of goal.constraints) lines.push(`- ${constraint}`);
	}
	lines.push(`Stop & ask user when: ${goal.blockedCondition}`);
	if (goal.progressNote) lines.push(`Latest Progress Note: ${goal.progressNote}`);
	lines.push(
		"",
		"Goal Execution Discipline:",
		"- User instructions, subsequent corrections, and actual workspace files/Git state take precedence over this proposed goal.",
		"- Keep working autonomously until every non-dropped criterion is verified with real evidence; do not stop early after partial progress.",
		"- Call `update_goal` when you verify a criterion with evidence, hit a blocker, need to drop/add criteria per user instructions, or are ready to finish (`loopAction: \"complete\"`).",
		"- Never claim completion without concrete per-criterion evidence (a bare 'done' or unrelated green tests are not proof). If blocked on user input, call `update_goal` with `loopAction: \"blocked\"`.",
	);
	return lines.join("\n");
}

export function renderGoalStatusDetails(goal: ChainGoal): string {
	const hud = summarizeGoalForHud(goal);
	const lines = [
		`Goal: ${goal.objective}`,
		`Goal Loop: ${goal.loopStatus} (${hud.verified}/${hud.total} verified)${goal.pauseReason ? ` · reason=${goal.pauseReason}` : ""}`,
	];
	if (goal.segmentFocus?.length) lines.push(`Segment Focus: ${goal.segmentFocus.join(", ")}`);
	if (goal.progressNote) lines.push(`Progress: ${goal.progressNote}`);
	if (goal.blocker) {
		lines.push(`Blocker: ${goal.blocker.reason}`);
		lines.push(`Needed Input: ${goal.blocker.neededInput}`);
	}
	for (const c of goal.criteria) {
		let line = `  [${criterionMark(c.status)}] ${c.id}: ${c.text}`;
		if (c.evidence) line += ` (${c.evidence.kind} @ ${c.evidence.ref}: ${c.evidence.summary})`;
		if (c.reason) line += ` (${c.reason})`;
		lines.push(line);
	}
	return lines.join("\n");
}
