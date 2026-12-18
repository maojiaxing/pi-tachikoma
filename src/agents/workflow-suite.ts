/** Workflow composition root: workers orchestrate, and the shared suite executes each agent. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentSuite } from "./suite.ts";
import type { WorkflowEngine } from "./core/workflow/engine.ts";
import { readWorkflowRecord } from "./core/workflow/journal.ts";
import { discoverSavedWorkflows, resolveWorkflowSource, saveWorkflow, type SavedWorkflow } from "./core/workflow/saved-workflows.ts";
import { readWorkflowSettings } from "./core/workflow/settings.ts";
import { isWorkflowFinished, type WorkflowAgentLauncher, type WorkflowAgentRecord, type WorkflowRecord } from "./core/workflow/run-record.ts";
import { WorkflowTranscriptSource, type TranscriptSource } from "./presentation/workflow/transcript-source.ts";
import { setBackgroundWorkflowCount } from "../shared/background-activity.ts";

function activeWorkflowCount(records: Iterable<WorkflowRecord>): number {
	let count = 0;
	for (const run of records) {
		if (run.state === "running" || run.state === "stopping" || run.agents.some((agent) => agent.state === "running")) count++;
	}
	return count;
}

interface WorkflowSession {
	runs: Map<string, WorkflowEngine>; records: Map<string, WorkflowRecord>; pendingResults?: WorkflowRecord[];
	listeners?: Set<() => void>;
	transcripts?: Map<string, WorkflowTranscriptSource>;
	/** Relay for live engines created by an older composition root before /reload. */
	onChange?: () => void;
	api?: ExtensionAPI; agents?: AgentSuite; context?: ExtensionContext; shuttingDown?: boolean;
}
function notify(state: WorkflowSession): void {
	for (const listener of [...state.listeners ?? []]) {
		try {
			const result: unknown = listener();
			if (result instanceof Promise) void result.catch(() => {});
		} catch { /* One broken view cannot block scheduling, delivery or other views. */ }
	}
}
const WORKFLOWS_KEY = Symbol.for("pi-tachikoma:workflows");
const globals = globalThis as typeof globalThis & { [WORKFLOWS_KEY]?: Map<string, WorkflowSession> };
const sessions = globals[WORKFLOWS_KEY] ??= new Map();
export interface StartWorkflowRequest { script?: string; scriptPath?: string; name?: string; args?: unknown; resumeFromRunId?: string; }
export type WorkflowAction = "pause" | "resume" | "stopWorkflow" | "skipAgent" | "retryAgent" | "saveWorkflow";
export type WorkflowActionFailureStatus = "finished" | "missing-run" | "missing-agent" | "unavailable" | "invalid-state" | "non-retryable" | "error";
export type WorkflowActionResult =
	| { status: "applied"; action: WorkflowAction; runId: string; agentIndex?: number; saved?: SavedWorkflow }
	| { status: WorkflowActionFailureStatus; action: WorkflowAction; runId: string; agentIndex?: number; message: string };
interface ActionTarget { record: WorkflowRecord; run: WorkflowEngine; agent?: WorkflowAgentRecord; }
function actionFailure(action: WorkflowAction, runId: string, status: WorkflowActionFailureStatus, message: string, agentIndex?: number): WorkflowActionResult {
	return { status, action, runId, ...(agentIndex !== undefined ? { agentIndex } : {}), message };
}

export class WorkflowSuite {
	private context: ExtensionContext | undefined;
	private state: WorkflowSession | undefined;
	private readonly api: ExtensionAPI;
	private readonly agents: AgentSuite;
	private readonly subscriptions = new Set<() => void>();
	private compatibilitySubscription: (() => void) | undefined;
	constructor(api: ExtensionAPI, agents: AgentSuite) { this.api = api; this.agents = agents; }
	bind(context: ExtensionContext): void {
		this.context = context;
		const id = context.sessionManager.getSessionId();
		const state: WorkflowSession = sessions.get(id) ?? { runs: new Map(), records: new Map() };
		if (this.state && this.state !== state) for (const listener of this.subscriptions) this.state.listeners?.delete(listener);
		state.listeners ??= new Set();
		for (const listener of this.subscriptions) state.listeners.add(listener);
		state.onChange = () => notify(state);
		state.api = this.api;
		state.agents = this.agents;
		state.context = context;
		state.shuttingDown = false;
		const directory = join(context.sessionManager.getSessionDir(), "workflows", id);
		if (existsSync(directory)) {
			for (const entry of readdirSync(directory, { withFileTypes: true })) {
				if (!entry.isDirectory() || state.records.has(entry.name)) continue;
				try {
					const record = readWorkflowRecord(join(directory, entry.name), id);
					if (!["completed", "failed", "stopped"].includes(record.state)) {
						try { process.kill(record.ownerPid, 0); }
						catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") { record.state = "stopped"; record.stopReason = "interrupted"; } }
					}
					state.records.set(record.id, record);
				} catch { /* One corrupt journal does not prevent the initiating Pi session from loading. */ }
			}
		}
		this.state = state;
		sessions.set(id, state);
		setBackgroundWorkflowCount(id, activeWorkflowCount(state.records.values()), this.api.events);
		for (const record of state.pendingResults?.splice(0) ?? []) this.deliverResult(state, record);
	}
	async unbind(reason: string): Promise<void> {
		const sessionId = this.context?.sessionManager.getSessionId();
		if (this.state) {
			this.state.shuttingDown = reason !== "reload";
			this.state.api = undefined;
			this.state.agents = undefined;
			this.state.context = undefined;
		}
		if (reason !== "reload") {
			await Promise.all([...this.state?.runs.values() ?? []].map((run) => run.stop()));
			if (sessionId) {
				setBackgroundWorkflowCount(sessionId, 0, this.api.events);
				sessions.delete(sessionId);
			}
		}
		for (const listener of this.subscriptions) this.state?.listeners?.delete(listener);
		this.subscriptions.clear();
		this.compatibilitySubscription = undefined;
		this.context = undefined;
		this.state = undefined;
	}
	subscribe(listener: () => void): () => void {
		// Distinct registrations of the same function can still be disposed independently.
		const registration = (): void => listener();
		this.subscriptions.add(registration);
		this.state?.listeners?.add(registration);
		return () => { this.subscriptions.delete(registration); this.state?.listeners?.delete(registration); };
	}
	onChange(listener: () => void): () => void {
		this.compatibilitySubscription?.();
		return this.compatibilitySubscription = this.subscribe(listener);
	}
	list(): WorkflowRecord[] { return [...this.state?.records.values() ?? []]; }
	find(target: string): WorkflowEngine | undefined { return [...this.state?.runs.values() ?? []].find((run) => run.record.id === target || run.record.taskId === target); }
	async stop(target: string): Promise<WorkflowRecord> { const run = this.find(target); if (!run) throw new Error("Unknown workflow run: " + target); return run.stop(); }
	/** Lazily resolves the selected agent's cache, including historical runs. refresh() is the caller's update step. */
	transcriptSource(runId: string, agentIndex: number): TranscriptSource | undefined {
		const state = this.state;
		const path = state?.records.get(runId)?.agents.find((call) => call.index === agentIndex)?.transcriptFile;
		if (!state || !path) return undefined;
		const sources = state.transcripts ??= new Map();
		const key = resolve(path);
		let source = sources.get(key);
		if (!source) { source = new WorkflowTranscriptSource(path); sources.set(key, source); }
		return source;
	}
	private actionTarget(action: WorkflowAction, runId: string, agentIndex?: number): ActionTarget | WorkflowActionResult {
		const record = this.state?.records.get(runId);
		if (!record) return actionFailure(action, runId, "missing-run", "The workflow record is no longer available.", agentIndex);
		if (isWorkflowFinished(record.state)) return actionFailure(action, runId, "finished", "This workflow has already finished.", agentIndex);
		if (record.state === "stopping") return actionFailure(action, runId, "invalid-state", "This workflow is already stopping.", agentIndex);
		const run = this.state?.runs.get(runId);
		if (!run) return actionFailure(action, runId, "unavailable", "This journal is readable, but its live workflow engine is unavailable.", agentIndex);
		if (agentIndex !== undefined) {
			const agent = Number.isSafeInteger(agentIndex) ? record.agents.find((call) => call.index === agentIndex) : undefined;
			if (!agent) return actionFailure(action, runId, "missing-agent", "The selected workflow agent is no longer available.", agentIndex);
			return { record, run, agent };
		}
		return { record, run };
	}
	pause(runId: string): WorkflowActionResult {
		const target = this.actionTarget("pause", runId);
		if ("status" in target) return target;
		if (target.record.state !== "running") return actionFailure("pause", runId, "invalid-state", "Only a running workflow can be paused.");
		target.run.pause();
		return { status: "applied", action: "pause", runId };
	}
	resume(runId: string): WorkflowActionResult {
		const target = this.actionTarget("resume", runId);
		if ("status" in target) return target;
		if (target.record.state !== "paused") return actionFailure("resume", runId, "invalid-state", "Only a paused workflow can be resumed.");
		target.run.resume();
		return { status: "applied", action: "resume", runId };
	}
	async stopWorkflow(runId: string): Promise<WorkflowActionResult> {
		const target = this.actionTarget("stopWorkflow", runId);
		if ("status" in target) return target;
		try { await target.run.stop(); return { status: "applied", action: "stopWorkflow", runId }; }
		catch (error) { return actionFailure("stopWorkflow", runId, "error", error instanceof Error ? error.message : String(error)); }
	}
	skipAgent(runId: string, agentIndex: number): WorkflowActionResult {
		const target = this.actionTarget("skipAgent", runId, agentIndex);
		if ("status" in target) return target;
		if (!target.agent || !["queued", "running"].includes(target.agent.state)) return actionFailure("skipAgent", runId, "invalid-state", "Only a queued or running agent can be skipped.", agentIndex);
		target.run.stopAgent(agentIndex, "skipped");
		return { status: "applied", action: "skipAgent", runId, agentIndex };
	}
	retryAgent(runId: string, agentIndex: number): WorkflowActionResult {
		const target = this.actionTarget("retryAgent", runId, agentIndex);
		if ("status" in target) return target;
		if (!target.agent || target.agent.state !== "running" || (target.agent.attempts ?? 0) >= 6) return actionFailure("retryAgent", runId, "non-retryable", "Only a running agent with retries remaining can be retried.", agentIndex);
		try { target.run.restartAgent(agentIndex); return { status: "applied", action: "retryAgent", runId, agentIndex }; }
		catch (error) { return actionFailure("retryAgent", runId, "non-retryable", error instanceof Error ? error.message : String(error), agentIndex); }
	}
	saveWorkflow(runId: string, source: SavedWorkflow["source"], context: ExtensionContext | undefined = this.context): WorkflowActionResult {
		// Saving is deliberately allowed for historical/finished runs and does not require a live engine.
		const record = this.state?.records.get(runId);
		if (!record) return actionFailure("saveWorkflow", runId, "missing-run", "The workflow record is no longer available.");
		if (!context || context.sessionManager.getSessionId() !== this.context?.sessionManager.getSessionId()) return actionFailure("saveWorkflow", runId, "unavailable", "The workflow's owning session is unavailable.");
		try {
			const saved = this.save(runId, context, source);
			return { status: "applied", action: "saveWorkflow", runId, saved };
		} catch (error) { return actionFailure("saveWorkflow", runId, "error", error instanceof Error ? error.message : String(error)); }
	}
	async start(input: StartWorkflowRequest, context: ExtensionContext): Promise<WorkflowRecord> {
		const settings = readWorkflowSettings(this.api.getSettings());
		if (!settings.enabled) throw new Error("Workflows are disabled in Pi settings or PI_TACHIKOMA_DISABLE_WORKFLOWS.");
		if (!this.api.getActiveTools().includes("Workflow")) throw new Error("The current Pi tool settings do not allow Workflow.");
		const state = this.state;
		if (!state || !this.context || context.sessionManager.getSessionId() !== this.context.sessionManager.getSessionId()) throw new Error("No active workflow session.");
		const script = resolveWorkflowSource(input, context, this.api.getActiveTools());
		const directory = join(context.sessionManager.getSessionDir(), "workflows", context.sessionManager.getSessionId());
		let previous: WorkflowRecord | undefined;
		if (input.resumeFromRunId) {
			if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(input.resumeFromRunId)) throw new Error("Invalid workflow resume run ID.");
			previous = state.records.get(input.resumeFromRunId) ?? readWorkflowRecord(join(directory, input.resumeFromRunId), context.sessionManager.getSessionId());
		}
		let transcriptDirectory = directory;
		const launch: WorkflowAgentLauncher = async (prompt, options, signal, progress) => {
			// /reload replaces the composition roots. Rebind later stages rather than closing over a stale suite.
			while (!state.agents || !state.context) {
				if (signal.aborted || state.shuttingDown) throw new Error("Workflow cancelled while its session was unavailable.");
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
			const result = await state.agents.spawn({ description: options.label ?? "Workflow agent", prompt, kind: "workflow-agent", background: false,
				definitionName: options.agentType, model: options.model, effort: options.effort, isolation: options.isolation,
				workflow: { directory: transcriptDirectory, schema: options.schema, onProgress: progress } }, state.context, signal);
			if (result.launched) throw new Error("Workflow agents must return their result in process.");
			if (result.outcome.status !== "completed") throw new Error(result.outcome.error ?? "Workflow agent stopped before producing a result.");
			if (options.schema) {
				return { value: result.outcome.structuredOutput };
			}
			return { value: result.outcome.text };
		};
		const { WorkflowEngine } = await import("./core/workflow/engine.ts");
		if (state.shuttingDown || !state.context || !state.agents) throw new Error("Workflow launch was cancelled by session replacement.");
		const sessionId = context.sessionManager.getSessionId();
		const run = new WorkflowEngine({ sessionId, directory, script: script.source, args: input.args,
			concurrency: settings.concurrency, previous, launch, onChange: (record) => {
				state.records.set(record.id, record);
				setBackgroundWorkflowCount(sessionId, activeWorkflowCount(state.records.values()), state.api?.events);
				notify(state);
			} });
		transcriptDirectory = join(run.record.directory, "agents");
		state.runs.set(run.record.id, run);
		state.records.set(run.record.id, run.record);
		setBackgroundWorkflowCount(sessionId, activeWorkflowCount(state.records.values()), this.api.events);
		void run.settled.then((record) => {
			setBackgroundWorkflowCount(sessionId, activeWorkflowCount(state.records.values()), state.api?.events);
			notify(state);
			if (state.api) this.deliverResult(state, record);
			else if (!state.shuttingDown) (state.pendingResults ??= []).push(record);
		});
		this.api.events.emit("tachikoma:workflow-start", { id: run.record.id, name: run.record.meta.name });
		return run.record;
	}
	private deliverResult(state: WorkflowSession, record: WorkflowRecord): void {
		state.api?.events.emit("tachikoma:workflow-stop", { id: record.id, state: record.state });
		const send = (): void => {
			try { state.api?.sendMessage({ customType: "pi-tachikoma:workflow-result", display: true,
				content: record.meta.name + " " + record.state + ".\n\n" + (record.error ?? (typeof record.result === "string" ? record.result : JSON.stringify(record.result ?? null))),
				details: { runId: record.id, taskId: record.taskId, transcriptDir: record.directory, state: record.state, workflowName: record.meta.name, agentCount: record.agents.length, durationMs: (record.endedAt ?? Date.now()) - record.startedAt } }, { triggerTurn: true, deliverAs: "followUp" }); }
			catch { /* Durable results remain available if Pi invalidated the initiating conversation. */ }
		};
		// The suite bound to this conversation knows whether its run is ending; a workflow that outlived a reload sees the new suite.
		if (state.agents) state.agents.wake.send(send);
		else send();
	}
	saved(context: ExtensionContext): SavedWorkflow[] { return discoverSavedWorkflows(context); }
	save(target: string, context: ExtensionContext, source: SavedWorkflow["source"]): SavedWorkflow {
		const record = this.list().find((run) => run.id === target || run.taskId === target); if (!record || !existsSync(record.scriptPath)) throw new Error("No workflow script to save.");
		return saveWorkflow(readFileSync(record.scriptPath, "utf8"), context, source);
	}
	summary(): string {
		const records = this.list();
		if (!records.length) return "No workflow runs.";
		return records.map((run) => run.meta.name + " · " + run.state + " · " + run.agents.filter((call) => ["completed", "replayed"].includes(call.state)).length + "/" + run.agents.length + " · " + run.taskId).join("\n");
	}
}
