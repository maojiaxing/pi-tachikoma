/** Windows Core execution inside pi-cockpit. Reference: 0xRichardH/pi-herdr-subagents's CLI transport. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentEvent, AgentExecutor, AgentHandle, AgentMessage, AgentOutcome, AgentState } from "../../contracts.ts";
import { appendInbox, formatAgentMessage, takeInbox } from "../../domain/mailbox.ts";
import { missingTerminal, nativeBinding, runHc } from "./hc-cli.ts";
import { createLauncher } from "./launch.ts";
import { startMonitor } from "./monitor.ts";
import type { HerdrOutcome } from "./protocol.ts";
import { readResumableLaunch } from "./resume.ts";
import { runtimes, type HerdrRun, type HerdrRuntime } from "./run-state.ts";
import { ownedTerminal } from "./terminal-ownership.ts";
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

const STATE_POLL_INTERVAL_MS = 1000;

/** What the monitor's status text means for the suite. Transitional texts keep the previous state. */
function stateOf(status: string): AgentState | undefined {
	if (status === "starting") return "starting";
	if (status === "active" || status === "running") return "running";
	if (status === "waiting") return "idle";
	if (status === "interrupted") return "interrupted";
	return undefined;
}

function outcomeOf(outcome: HerdrOutcome): AgentOutcome {
	const exit = { exitConfirmed: outcome.exitConfirmed === true, exitCode: outcome.exitCode };
	if (outcome.status === "cancelled") return { status: "stopped", text: outcome.summary, ...exit };
	// A child that asked its caller for help ended its run; the question is its result.
	if (outcome.status === "completed" || outcome.status === "ping") return { status: "completed", text: outcome.summary, ...exit };
	return { status: "failed", text: "", error: outcome.summary, ...exit };
}

/** Control over one agent that runs as a Pi process in an owned Core terminal. */
export class HerdrHandle implements AgentHandle {
	readonly id: string;
	readonly settled: Promise<AgentOutcome>;
	private readonly listeners = new Set<(event: AgentEvent) => void>();
	private readonly replayed = new Map<string, AgentEvent>();
	private resolveSettled!: (outcome: AgentOutcome) => void;
	private runtime: HerdrRuntime | undefined;
	private run: HerdrRun | undefined;
	private pollTimer: ReturnType<typeof setInterval> | undefined;
	private lastState: AgentState | undefined;

	constructor(id: string) {
		this.id = id;
		this.settled = new Promise((resolve) => { this.resolveSettled = resolve; });
	}

	/** The terminal to show for this agent, once Core has confirmed it. */
	get terminalAddress(): string | undefined {
		return this.run?.terminal;
	}

	attach(runtime: HerdrRuntime, run: HerdrRun): void {
		this.runtime = runtime;
		this.run = run;
		this.emit({ type: "session", sessionFile: run.launch.sessionFile });
		this.pollTimer = setInterval(() => {
			const state = stateOf(run.status);
			if (state && state !== this.lastState) this.emit({ type: "state", state: this.lastState = state });
		}, STATE_POLL_INTERVAL_MS);
		this.pollTimer.unref();
	}

	/** Called by the monitor once Core has confirmed the child's exit. */
	complete(outcome: HerdrOutcome): void {
		if (this.pollTimer) clearInterval(this.pollTimer);
		const unreadMessages = this.run?.launch.inboxFile ? takeInbox(this.run.launch.inboxFile) : [];
		this.resolveSettled({ ...outcomeOf(outcome), ...(unreadMessages.length ? { unreadMessages } : {}) });
	}

	/** A listener that subscribes after the agent has started still learns its transcript and current state. */
	onEvent(listener: (event: AgentEvent) => void): () => void {
		this.listeners.add(listener);
		for (const event of this.replayed.values()) listener(event);
		return () => { this.listeners.delete(listener); };
	}

	async deliver(message: AgentMessage): Promise<void> {
		const { runtime, run } = this.bound();
		if (run.outcome || !run.launch.inboxFile || (await ownedTerminal(runtime, run)).state !== "live") throw new Error("The agent has already finished.");
		appendInbox(run.launch.inboxFile, message);
	}

	async interrupt(): Promise<void> {
		const { runtime, run } = this.bound();
		if (run.cancelled || run.outcome) return;
		const terminal = await ownedTerminal(runtime, run);
		if (terminal.state !== "live") return;
		await runHc(runtime, ["keys", terminal.address, "esc"]);
		run.interruptedAt = Date.now();
		run.status = "interrupted";
	}

	async stop(): Promise<void> {
		const { runtime, run } = this.bound();
		if (!run.outcome) {
			run.cancelled = true;
			run.status = "cancelling";
			try {
				const terminal = await ownedTerminal(runtime, run);
				if (terminal.state === "live") {
					run.cancellationDispatched = true;
					await runHc(runtime, ["kill", terminal.address]);
				}
			} catch (error) {
				// An unconfirmed launch has no terminal yet; the monitor ends it once its identity is known.
				if (run.terminal || !missingTerminal(error)) throw error;
			}
		}
		await this.settled;
	}

	private emit(event: AgentEvent): void {
		if (event.type === "state" || event.type === "session") this.replayed.set(event.type, event);
		for (const listener of [...this.listeners]) listener(event);
	}

	private bound(): { runtime: HerdrRuntime; run: HerdrRun } {
		if (!this.runtime || !this.run) throw new Error("The agent's terminal has not been acquired.");
		return { runtime: this.runtime, run: this.run };
	}
}

/** Functional abstraction over the Core host: every agent is a Pi process in its own owned terminal. */
export function createHerdrExecutor(host: ReturnType<typeof createHerdrHost>): AgentExecutor {
	const track = (handle: HerdrHandle, context: ExtensionContext, launchId: string): HerdrHandle => {
		const runtime = host.runtimeFor(context);
		const run = runtime.runs.get(launchId);
		if (!run) throw new Error("The Core child was not tracked after its launch.");
		handle.attach(runtime, run);
		return handle;
	};
	return {
		backend: "herdr",
		async start(spec, context) {
			const handle = new HerdrHandle(spec.id);
			const launched = await host.launch({
				name: spec.name, task: spec.prompt, model: spec.model, thinking: spec.thinkingLevel, tools: spec.tools.join(","),
				systemPrompt: spec.instructions, cwd: spec.cwd, interactive: spec.kind === "teammate",
			}, context, undefined, { onOutcome: (outcome) => handle.complete(outcome) });
			return track(handle, context, launched.details.id);
		},
		async resume(record, message, context) {
			if (!record.sessionFile) throw new Error(`Agent ${record.id} has no saved conversation to resume.`);
			const previous = await readResumableLaunch(host.runtimeFor(context), context.cwd, record.sessionFile);
			const handle = new HerdrHandle(record.id);
			const launched = await host.launch({ name: record.name, task: formatAgentMessage(message), interactive: record.kind === "teammate" },
				context, previous, { onOutcome: (outcome) => handle.complete(outcome) });
			return track(handle, context, launched.details.id);
		},
	};
}
