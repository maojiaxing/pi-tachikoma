/** Pi passes the same manager to newSession.setup and the replacement's session_start. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface ClearSnapshot {
	readonly model?: ExtensionContext["model"];
	readonly thinkingLevel?: ReturnType<ExtensionAPI["getThinkingLevel"]>;
	lonewolfConfig?: unknown;
}

const key = Symbol.for("pi-tachikoma:pending-clears");
const shared = globalThis as typeof globalThis & { [key]?: WeakMap<ExtensionContext["sessionManager"], ClearSnapshot> };
export const pendingClears = shared[key] ??= new WeakMap<ExtensionContext["sessionManager"], ClearSnapshot>();
