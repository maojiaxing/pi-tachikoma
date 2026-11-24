/** Agent settings: environment variables first, then the `cockpit.agents` block of Pi's settings, then defaults. */

export type BackendPreference = "auto" | "in-process" | "herdr";
export type TeammateMode = "auto" | "in-process" | "split-pane";

export interface AgentSettings {
	backend: BackendPreference;
	teams: boolean;
	tasks: boolean;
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

export function readAgentSettings(environment: NodeJS.ProcessEnv, piSettings?: unknown): AgentSettings {
	const cockpit = isRecord(piSettings) && isRecord(piSettings.cockpit) ? piSettings.cockpit : undefined;
	const stored = cockpit && isRecord(cockpit.agents) ? cockpit.agents : {};
	const mode = environment.PI_COCKPIT_TEAMMATE_MODE;
	const selectedMode = mode === "in-process" ? "in-process" : mode === "split-pane" ? "herdr" : undefined;
	const backend = [selectedMode, environment.PI_COCKPIT_AGENT_BACKEND, stored.backend].find((value): value is BackendPreference =>
		value === "auto" || value === "in-process" || value === "herdr");
	const aliases = isRecord(stored.modelAliases) ? stored.modelAliases : {};
	return {
		teams: environment.PI_COCKPIT_AGENT_TEAMS === undefined ? stored.teams === true : environment.PI_COCKPIT_AGENT_TEAMS === "1",
		tasks: stored.tasks === true,
		backend: backend ?? "auto",
		maxDepth: positiveInteger(environment.PI_COCKPIT_MAX_SUBAGENT_DEPTH, stored.maxDepth) ?? DEFAULT_MAX_DEPTH,
		maxConcurrentAgents: positiveInteger(environment.PI_COCKPIT_MAX_CONCURRENT_SUBAGENTS, stored.maxConcurrentAgents) ?? DEFAULT_MAX_CONCURRENT_AGENTS,
		modelAliases: Object.fromEntries(Object.entries(aliases).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].includes("/"))),
	};
}
