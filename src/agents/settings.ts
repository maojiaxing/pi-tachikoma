/** Agent settings: environment variables first, then the `tachikoma.agents` block of Pi's settings, then defaults. */

export interface AgentSettings {
	teams: boolean;
	tasks: boolean;
	/** Agent layers allowed below the main conversation. */
	maxDepth: number;
	maxConcurrentAgents: number;
	defaultModel: string;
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

export function readAgentSettings(environment: NodeJS.ProcessEnv, piSettings?: unknown): AgentSettings {
	const tachikoma = isRecord(piSettings) && isRecord(piSettings.tachikoma) ? piSettings.tachikoma : undefined;
	const stored = tachikoma && isRecord(tachikoma.agents) ? tachikoma.agents : {};
	const aliases = isRecord(stored.modelAliases) ? stored.modelAliases : {};
	return {
		teams: environment.PI_TACHIKOMA_AGENT_TEAMS === undefined ? stored.teams === true : environment.PI_TACHIKOMA_AGENT_TEAMS === "1",
		tasks: stored.tasks === true,
		maxDepth: positiveInteger(environment.PI_TACHIKOMA_MAX_SUBAGENT_DEPTH, stored.maxDepth) ?? DEFAULT_MAX_DEPTH,
		maxConcurrentAgents: positiveInteger(environment.PI_TACHIKOMA_MAX_CONCURRENT_SUBAGENTS, stored.maxConcurrentAgents) ?? DEFAULT_MAX_CONCURRENT_AGENTS,
		defaultModel: environment.PI_TACHIKOMA_SUBAGENT_MODEL?.trim() || (typeof stored.defaultModel === "string" && stored.defaultModel.trim()) || "inherit",
		modelAliases: Object.fromEntries(Object.entries(aliases).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].includes("/"))),
	};
}
