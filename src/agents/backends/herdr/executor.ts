/** Windows Core execution inside pi-cockpit. Reference: 0xRichardH/pi-herdr-subagents's CLI transport. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { nativeBinding } from "./hc-cli.ts";
import { createLauncher } from "./launch.ts";
import { startMonitor } from "./monitor.ts";
import { runtimes, type HerdrRuntime } from "./run-state.ts";
import { FORMER_AGENT_WIDGET_KEY } from "../../../shared/legacy-names.ts";

/** Binds the tracked runs to the current session and keeps their monitors alive across /reload. */
export function createHerdrHost(extensionApi: ExtensionAPI) {
	let currentRuntime: HerdrRuntime | undefined;
	const runtimeFor = (context: ExtensionContext): HerdrRuntime => {
		const id = context.sessionManager.getSessionId();
		let runtime = runtimes.get(id);
		if (runtime && runtime.binding !== nativeBinding()) throw new Error("Core identity changed; restart Pi before launching or controlling children");
		if (!runtime) {
			runtime = { id, binding: nativeBinding(), environment: { ...process.env }, deliver: true, runs: new Map() };
			runtimes.set(id, runtime);
		}
		runtime.api = extensionApi;
		currentRuntime = runtime;
		return runtime;
	};

	extensionApi.on("session_start", (_event, context) => {
		// The native Agents sidebar owns this list. Remove any widget left by an older load.
		if (context.hasUI && context.mode === "tui") context.ui.setWidget(FORMER_AGENT_WIDGET_KEY, undefined);
		const runtime = runtimeFor(context);
		runtime.deliver = true;
		for (const run of runtime.runs.values()) startMonitor(runtime, run);
	});
	extensionApi.on("session_shutdown", (event) => {
		if (!currentRuntime) return;
		for (const run of currentRuntime.runs.values()) {
			if (run.timer) clearTimeout(run.timer);
			run.timer = undefined;
			run.monitorGeneration = (run.monitorGeneration ?? 0) + 1;
			if (event.reason === "quit") run.closeBootstrap?.();
		}
		currentRuntime.api = undefined;
		if (!currentRuntime.runs.size) runtimes.delete(currentRuntime.id);
	});
	return { runtimeFor, launch: createLauncher(extensionApi, runtimeFor) };
}
