/** Windows Core execution inside pi-cockpit. Reference: 0xRichardH/pi-herdr-subagents's CLI transport. */
import { resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentEvent, AgentExecutor, AgentHandle, AgentMessage, AgentOutcome, AgentState } from "../../contracts.ts";
import { appendInbox, formatAgentMessage, takeInbox } from "../../domain/mailbox.ts";
import { missingTerminal, nativeBinding, runHc } from "./hc-cli.ts";
import { createLauncher } from "./launch.ts";
import { startMonitor } from "./monitor.ts";
import { isRecord, readJson, readLaunch, type HerdrOutcome } from "./protocol.ts";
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
	extensionApi.on("session_shutdown", async (event) => {
		if (!currentRuntime) return;
		if (event.reason !== "reload") {
			for (const run of currentRuntime.runs.values()) {
				if (run.launch.kind !== "teammate" || run.outcome) continue;
				run.cancelled = true;
				const terminal = await ownedTerminal(currentRuntime, run);
				if (terminal.state === "live") await runHc(currentRuntime, ["kill", terminal.address]);
				const finished = await ownedTerminal(currentRuntime, run);
				if (finished.state !== "finished") throw new Error("Teammate exit was not confirmed during parent shutdown.");
				startMonitor(currentRuntime, run);
			}
		}
		for (const run of currentRuntime.runs.values()) {
			if (event.reason !== "reload" && run.launch.kind === "teammate" && !run.outcome) continue;
			if (run.timer) clearTimeout(run.timer);
			run.timer = undefined;
			run.monitorGeneration = (run.monitorGeneration ?? 0) + 1;
			if (event.reason === "quit") run.closeBootstrap?.();
		}
		if (!currentRuntime.runs.size || ![...currentRuntime.runs.values()].some((run) => run.launch.kind === "teammate" && !run.outcome)) currentRuntime.api = undefined;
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
	if (outcome.status === "completed" || outcome.status === "ping") return { status: "completed", text: outcome.summary, partial: outcome.partial, ...exit };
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
	private lastIdleAt: number | undefined;
	private readonly previousToolCount: number;
	private readonly previousTokenCount: number;

	constructor(id: string, previousToolCount = 0, previousTokenCount = 0) {
		this.id = id;
		this.previousToolCount = previousToolCount;
		this.previousTokenCount = previousTokenCount;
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
		let lastStatus: string | undefined;
		let statusShown = false;
		const report = (): void => {
			this.reportActivity();
			if (run.status === lastStatus) return;
			lastStatus = run.status;
			const state = stateOf(run.status);
			if (!state) {
				// A status without a state of its own, such as an unconfirmed launch, is shown as what the agent is doing.
				statusShown = true;
				this.emit({ type: "activity", activity: run.status });
				return;
			}
			if (state !== this.lastState) this.emit({ type: "state", state: this.lastState = state });
			if (statusShown) {
				statusShown = false;
				this.emit({ type: "activity", activity: "" });
			}
		};
		report();
		this.pollTimer = setInterval(report, STATE_POLL_INTERVAL_MS);
		this.pollTimer.unref();
	}

	/** Called by the monitor once Core has confirmed the child's exit. */
	complete(outcome: HerdrOutcome): void {
		if (this.pollTimer) clearInterval(this.pollTimer);
		this.reportActivity();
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
			const previous = { cancelled: run.cancelled, status: run.status };
			run.cancelled = true;
			run.status = "cancelling";
			try {
				const terminal = await ownedTerminal(runtime, run);
				if (terminal.state === "live") {
					run.cancellationDispatched = true;
					await runHc(runtime, ["kill", terminal.address]);
				}
			} catch (error) {
				if (run.terminal || !missingTerminal(error)) {
					// A refused stop has no lasting effect: the child is not ended later behind the caller's back.
					if (!run.cancellationDispatched) Object.assign(run, previous);
					throw error;
				}
				// An unconfirmed launch has no terminal to end. The monitor ends the child if it ever appears; there is nothing to wait for now.
				return;
			}
		}
		await this.settled;
	}

	private reportActivity(): void {
		if (!this.run) return;
		try {
			const activity = readJson(this.run.launch.activityFile);
			if (!isRecord(activity) || activity.id !== this.run.launch.id) return;
			if (typeof activity.toolCount === "number" && typeof activity.tokenCount === "number") {
				this.emit({ type: "usage", toolCount: this.previousToolCount + activity.toolCount, tokenCount: this.previousTokenCount + activity.tokenCount });
			}
			if (activity.phase === "waiting" && typeof activity.reply === "string" && typeof activity.updatedAt === "number" && this.lastIdleAt !== activity.updatedAt) {
				this.lastIdleAt = activity.updatedAt;
				this.emit({ type: "idle", text: activity.reply });
			}
			if (typeof activity.activity === "string") this.emit({ type: "activity", activity: activity.activity });
		} catch { /* The child has not published activity yet. */ }
	}

	private emit(event: AgentEvent): void {
		// Everything but a tool call describes the present, so the latest of each kind is enough for a late listener.
		if (event.type !== "tool") this.replayed.set(event.type, event);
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
		async recover(record, context) {
			if (!record.sessionFile) throw new Error(`Agent ${record.id} has no saved Core launch.`);
			const launch = readLaunch(`${record.sessionFile}.core.json`);
			const runtime = host.runtimeFor(context);
			if (launch.ownerSessionId !== runtime.id || launch.binding !== runtime.binding || !launch.resourceName
				|| launch.agentId !== record.id || resolve(launch.sessionFile) !== resolve(record.sessionFile)) {
				throw new Error("Saved Core agent does not belong to this parent and terminal binding.");
			}
			const handle = new HerdrHandle(record.id);
			let run = runtime.runs.get(launch.id);
			if (!run) {
				run = { launch, resourceName: launch.resourceName, status: "starting", cancelled: record.stoppedByUser === true,
					reservationFile: `${record.sessionFile}.core.lock`, onOutcome: (outcome) => handle.complete(outcome) };
				runtime.runs.set(launch.id, run);
			} else run.onOutcome = (outcome) => handle.complete(outcome);
			// Inspection retains ownership checks and uncertain acquisition; recovery never dispatches `hc run`.
			startMonitor(runtime, run);
			return track(handle, context, launch.id);
		},
		async start(spec, context) {
			const handle = new HerdrHandle(spec.id);
			const launched = await host.launch({
				name: spec.name, task: spec.prompt, model: spec.model, thinking: spec.thinkingLevel, tools: spec.tools.join(","),
				omitContextFiles: spec.omitContextFiles, skills: spec.skills, team: spec.team, teamMemberName: spec.name,
				maxDepth: spec.maxDepth, agentId: spec.id, sessionDefinitions: spec.sessionDefinitions, mcp: spec.mcp,
				systemPrompt: spec.instructions, cwd: spec.cwd, interactive: spec.kind === "teammate", kind: spec.kind, depth: spec.depth, maxTurns: spec.maxTurns,
			}, context, undefined, { onOutcome: (outcome) => handle.complete(outcome) });
			return track(handle, context, launched.details.id);
		},
		async resume(record, message, context) {
			if (!record.sessionFile) throw new Error(`Agent ${record.id} has no saved conversation to resume.`);
			const previous = await readResumableLaunch(host.runtimeFor(context), context.cwd, record.sessionFile);
			const handle = new HerdrHandle(record.id, record.toolCount, record.tokenCount);
			const launched = await host.launch({ name: record.name, task: formatAgentMessage(message), interactive: record.kind === "teammate" },
				context, previous, { onOutcome: (outcome) => handle.complete(outcome) });
			return track(handle, context, launched.details.id);
		},
	};
}
