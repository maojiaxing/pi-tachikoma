/** Agent settings: environment variables first, then the `cockpit.agents` block of Pi's settings, then defaults. */

export type BackendPreference = "auto" | "in-process" | "herdr";

export interface AgentSettings {
	/** Temporary switch for the unified agent tools; removed once they replace the core_* tools. Read from the environment when extensions load. */
	suiteEnabled: boolean;
	backend: BackendPreference;
	/** Agent layers allowed below the main conversation. */
	maxDepth: number;
	maxConcurrentAgents: number;
	/** Short model names accepted by the Agent tool, mapped to exact `provider/model-id` values. */
	modelAliases: Record<string, string>;
}

export const DEFAULT_MAX_DEPTH = 3;
export const DEFAULT_MAX_CONCURRENT_AGENTS = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveInteger(...candidates: unknown[]): number | undefined {
	for (const candidate of candidates) {
		const value = typeof candidate === "string" && candidate.trim() ? Number(candidate) : candidate;
		if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
	}
	return undefined;
}

function enabled(value: unknown): boolean | undefined {
	if (value === true || value === "1" || value === "true") return true;
	if (value === false || value === "0" || value === "false") return false;
	return undefined;
}

export function readAgentSettings(environment: NodeJS.ProcessEnv, piSettings?: unknown): AgentSettings {
	const cockpit = isRecord(piSettings) && isRecord(piSettings.cockpit) ? piSettings.cockpit : undefined;
	const stored = cockpit && isRecord(cockpit.agents) ? cockpit.agents : {};
	const backend = [environment.PI_COCKPIT_AGENT_BACKEND, stored.backend].find((value): value is BackendPreference =>
		value === "auto" || value === "in-process" || value === "herdr");
	const aliases = isRecord(stored.modelAliases) ? stored.modelAliases : {};
	return {
		suiteEnabled: enabled(environment.PI_COCKPIT_AGENT_SUITE) ?? enabled(stored.suite) ?? false,
		backend: backend ?? "auto",
		maxDepth: positiveInteger(environment.PI_COCKPIT_MAX_SUBAGENT_DEPTH, stored.maxDepth) ?? DEFAULT_MAX_DEPTH,
		maxConcurrentAgents: positiveInteger(environment.PI_COCKPIT_MAX_CONCURRENT_SUBAGENTS, stored.maxConcurrentAgents) ?? DEFAULT_MAX_CONCURRENT_AGENTS,
		modelAliases: Object.fromEntries(Object.entries(aliases).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].includes("/"))),
	};
}
