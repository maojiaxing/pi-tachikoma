/**
 * Lonewolf configuration loader.
 * Priority: CLI arguments (handled in command parser) > PI_TACHIKOMA_LONEWOLF_* env > settings.json tachikoma.lonewolf > DEFAULT_CONFIG.
 */
import { DEFAULT_CONFIG, resolveMinHandoffTokens, type LonewolfConfig } from "./state.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parsePositiveInteger(...candidates: unknown[]): number | undefined {
	for (const candidate of candidates) {
		if (candidate === undefined || candidate === null || candidate === "") continue;
		const parsed = typeof candidate === "string" ? Number(candidate.trim()) : candidate;
		if (typeof parsed === "number" && Number.isInteger(parsed) && parsed > 0) return parsed;
	}
	return undefined;
}

function parseNonNegativeInteger(...candidates: unknown[]): number | undefined {
	for (const candidate of candidates) {
		if (candidate === undefined || candidate === null || candidate === "") continue;
		const parsed = typeof candidate === "string" ? Number(candidate.trim()) : candidate;
		if (typeof parsed === "number" && Number.isInteger(parsed) && parsed >= 0) return parsed;
	}
	return undefined;
}

function parseRatio(candidate: unknown): number | undefined {
	if (typeof candidate !== "number" || !Number.isFinite(candidate)) return undefined;
	if (candidate <= 0 || candidate > 1) return undefined;
	return candidate;
}

/**
 * Case-insensitive boolean parser for env vars:
 * "1" | "true" | "on" -> true
 * "0" | "false" | "off" -> false
 * Anything else -> undefined (fall back to next priority).
 */
export function parseBooleanEnv(value: string | undefined): boolean | undefined {
	if (value === undefined) return undefined;
	const normalized = value.trim().toLowerCase();
	if (normalized === "1" || normalized === "true" || normalized === "on") return true;
	if (normalized === "0" || normalized === "false" || normalized === "off") return false;
	return undefined;
}

function parseBooleanSetting(value: unknown): boolean | undefined {
	return typeof value === "boolean" ? value : undefined;
}

function mergeBlockedSubagentTools(defaults: readonly string[], configured: unknown): string[] {
	const merged: string[] = [];
	const seen = new Set<string>();
	const add = (name: string): void => {
		const trimmed = name.trim();
		if (!trimmed) return;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		merged.push(trimmed);
	};
	for (const item of defaults) add(item);
	if (Array.isArray(configured)) {
		for (const item of configured) {
			if (typeof item === "string") add(item);
		}
	}
	return merged;
}

function normalizeStringList(configured: unknown): string[] {
	const merged: string[] = [];
	const seen = new Set<string>();
	if (!Array.isArray(configured)) return merged;
	for (const item of configured) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		merged.push(trimmed);
	}
	return merged;
}

export function readLonewolfSettings(
	environment: NodeJS.ProcessEnv,
	piSettings?: unknown,
): LonewolfConfig {
	const tachikoma = isRecord(piSettings) && isRecord(piSettings.tachikoma) ? piSettings.tachikoma : undefined;
	const stored = tachikoma && isRecord(tachikoma.lonewolf) ? tachikoma.lonewolf : {};

	const maxTokens =
		parsePositiveInteger(environment.PI_TACHIKOMA_LONEWOLF_MAX_TOKENS, stored.maxTokens) ??
		DEFAULT_CONFIG.maxTokens;
	const maxTurns =
		parsePositiveInteger(environment.PI_TACHIKOMA_LONEWOLF_MAX_TURNS, stored.maxTurns) ??
		DEFAULT_CONFIG.maxTurns;
	const minHandoffTurns =
		parseNonNegativeInteger(environment.PI_TACHIKOMA_LONEWOLF_MIN_HANDOFF_TURNS, stored.minHandoffTurns) ??
		DEFAULT_CONFIG.minHandoffTurns;
	const explicitMinHandoff = parsePositiveInteger(
		environment.PI_TACHIKOMA_LONEWOLF_MIN_HANDOFF_TOKENS,
		stored.minHandoffTokens,
	);
	const minHandoffTokens = resolveMinHandoffTokens(
		maxTokens,
		explicitMinHandoff,
		DEFAULT_CONFIG.minHandoffTokens,
	);
	const autoSwitch =
		parseBooleanEnv(environment.PI_TACHIKOMA_LONEWOLF_AUTO_SWITCH) ??
		parseBooleanSetting(stored.autoSwitch) ??
		DEFAULT_CONFIG.autoSwitch;
	const disallowSubagents =
		parseBooleanEnv(environment.PI_TACHIKOMA_LONEWOLF_DISALLOW_SUBAGENTS) ??
		parseBooleanSetting(stored.disallowSubagents) ??
		DEFAULT_CONFIG.disallowSubagents;
	const redactToolResults =
		parseBooleanEnv(environment.PI_TACHIKOMA_LONEWOLF_REDACT_TOOL_RESULTS) ??
		parseBooleanSetting(stored.redactToolResults) ??
		DEFAULT_CONFIG.redactToolResults;
	const blockSensitiveFiles =
		parseBooleanEnv(environment.PI_TACHIKOMA_LONEWOLF_BLOCK_SENSITIVE_FILES) ??
		parseBooleanSetting(stored.blockSensitiveFiles) ??
		DEFAULT_CONFIG.blockSensitiveFiles;

	return {
		promptEnhancement: parseBooleanSetting(stored.promptEnhancement) ?? DEFAULT_CONFIG.promptEnhancement,
		maxTokens,
		softWarnRatio: parseRatio(stored.softWarnRatio) ?? DEFAULT_CONFIG.softWarnRatio,
		maxTurns,
		minHandoffTurns,
		minHandoffTokens,
		maxHandoffRetries: parseNonNegativeInteger(stored.maxHandoffRetries) ?? DEFAULT_CONFIG.maxHandoffRetries,
		autoSwitch,
		keepLast: parseNonNegativeInteger(stored.keepLast) ?? DEFAULT_CONFIG.keepLast,
		retentionDays: parseNonNegativeInteger(stored.retentionDays) ?? DEFAULT_CONFIG.retentionDays,
		disallowSubagents,
		blockedSubagentTools: mergeBlockedSubagentTools(
			DEFAULT_CONFIG.blockedSubagentTools,
			stored.blockedSubagentTools,
		),
		redactToolResults,
		blockSensitiveFiles,
		allowedSensitivePaths: normalizeStringList(stored.allowedSensitivePaths),
	};
}
