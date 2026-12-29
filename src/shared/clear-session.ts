/** /clear spans two extension runtimes. The command owns the snapshot until newSession returns. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface ClearSnapshot {
	readonly sourceSessionId?: string;
	readonly model?: ExtensionContext["model"];
	readonly thinkingLevel?: ReturnType<ExtensionAPI["getThinkingLevel"]>;
	lonewolfConfig?: unknown;
}

export const PENDING_CLEAR_KEY = Symbol.for("pi-tachikoma:pending-clear-state");
export const clearGlobals = globalThis as typeof globalThis & { [PENDING_CLEAR_KEY]?: ClearSnapshot };
