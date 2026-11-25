/** Tracked Core children of one Pi parent; the table survives /reload on globalThis. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { dirname, join } from "node:path";
import { writeArtifact, type HerdrCliDetection, type HerdrLaunch, type HerdrOutcome, type HerdrStartup } from "./protocol.ts";
import { RUNTIMES_GLOBAL_KEY } from "../../../shared/legacy-names.ts";

export interface HerdrTerminal { address: string; state: "live" | "finished"; exitCode?: number; }
export interface HerdrRun {
	launch: HerdrLaunch;
	startup?: HerdrStartup;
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
	cliDetection?: HerdrCliDetection;
	api?: ExtensionAPI;
	deliver: boolean;
	runs: Map<string, HerdrRun>;
}

/** Diagnostics must never change dispatch/control semantics if their artifact cannot be written. */
export function persistStartup(run: HerdrRun): void {
	if (!run.startup) return;
	try { writeArtifact(join(dirname(run.launch.taskFile), "startup.json"), run.startup); }
	catch { /* Startup evidence is best effort, ownership and outcomes remain authoritative. */ }
}

const globalState = globalThis as typeof globalThis & { [RUNTIMES_GLOBAL_KEY]?: Map<string, HerdrRuntime> };
export const runtimes = globalState[RUNTIMES_GLOBAL_KEY] ??= new Map<string, HerdrRuntime>();
