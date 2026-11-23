/** Which backend runs an agent. Presentation follows execution: the backend that runs an agent also shows it. */
import type { AgentKind, BackendKind } from "../contracts.ts";
import type { BackendPreference } from "../settings.ts";

/** A Windows Herdr Core terminal, where this package's own Herdr backend can open child terminals. */
export function isHerdrAvailable(environment: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
	return platform === "win32" && Boolean(environment.HC_TERMINAL_ID && (environment.HC_TERMINAL_SOCKET || environment.HC_SOCKET));
}

/**
 * Forks and workflow agents always run in process: a fork needs the parent's conversation in memory,
 * and a workflow starts far more agents than there should be terminals.
 */
export function selectBackend(preference: BackendPreference, herdrAvailable: boolean, kind: AgentKind): BackendKind {
	if (kind === "fork" || kind === "workflow-agent" || preference === "in-process") return "in-process";
	if (preference === "herdr" && !herdrAvailable) throw new Error("The Herdr backend was requested, but this is not a Windows Herdr Core terminal.");
	return herdrAvailable ? "herdr" : "in-process";
}
