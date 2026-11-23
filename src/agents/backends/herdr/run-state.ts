/** Tracked Core children of one Pi parent; the table survives /reload on globalThis. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { CoreLaunch, CoreOutcome } from "./protocol.ts";
import { RUNTIMES_GLOBAL_KEY } from "../../../shared/legacy-names.ts";

export interface CoreTerminal { address: string; state: "live" | "finished"; exitCode?: number; }
export interface CoreRun {
	launch: CoreLaunch;
	resourceName: string;
	terminal?: string;
	status: string;
	cancelled: boolean;
	cancellationDispatched?: boolean;
	outcome?: CoreOutcome;
	delivered?: boolean;
	rmAttempted?: boolean;
	cleanupWarning?: string;
	reservationFile?: string;
	monitorGeneration?: number;
	finishedAt?: number;
	interruptedAt?: number;
	timer?: ReturnType<typeof setTimeout>;
	closeBootstrap?: () => void;
}
export interface CoreRuntime {
	id: string;
	binding: string;
	environment: NodeJS.ProcessEnv;
	executable?: string;
	api?: ExtensionAPI;
	deliver: boolean;
	runs: Map<string, CoreRun>;
}

const globalState = globalThis as typeof globalThis & { [RUNTIMES_GLOBAL_KEY]?: Map<string, CoreRuntime> };
export const runtimes = globalState[RUNTIMES_GLOBAL_KEY] ??= new Map<string, CoreRuntime>();
