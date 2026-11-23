/** Tracked Core children of one Pi parent; the table survives /reload on globalThis. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { HerdrLaunch, HerdrOutcome } from "./protocol.ts";
import { RUNTIMES_GLOBAL_KEY } from "../../../shared/legacy-names.ts";

export interface HerdrTerminal { address: string; state: "live" | "finished"; exitCode?: number; }
export interface HerdrRun {
	launch: HerdrLaunch;
	resourceName: string;
	terminal?: string;
	status: string;
	cancelled: boolean;
	cancellationDispatched?: boolean;
	outcome?: HerdrOutcome;
	delivered?: boolean;
	rmAttempted?: boolean;
	cleanupWarning?: string;
	reservationFile?: string;
	monitorGeneration?: number;
	finishedAt?: number;
	interruptedAt?: number;
	timer?: ReturnType<typeof setTimeout>;
	closeBootstrap?: () => void;
	/** Set for agents of the unified suite: receives the outcome in place of the legacy result message. */
	onOutcome?: (outcome: HerdrOutcome) => void;
}
export interface HerdrRuntime {
	id: string;
	binding: string;
	environment: NodeJS.ProcessEnv;
	executable?: string;
	api?: ExtensionAPI;
	deliver: boolean;
	runs: Map<string, HerdrRun>;
}

const globalState = globalThis as typeof globalThis & { [RUNTIMES_GLOBAL_KEY]?: Map<string, HerdrRuntime> };
export const runtimes = globalState[RUNTIMES_GLOBAL_KEY] ??= new Map<string, HerdrRuntime>();
