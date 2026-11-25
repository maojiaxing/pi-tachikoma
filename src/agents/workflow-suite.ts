/** Workflow composition root: workers orchestrate, and the shared suite executes each agent. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentSuite } from "./suite.ts";
import type { WorkflowEngine } from "./domain/workflow/engine.ts";
import { readWorkflowRecord } from "./domain/workflow/journal.ts";
import { discoverSavedWorkflows, resolveWorkflowSource, saveWorkflow, type SavedWorkflow } from "./domain/workflow/saved-workflows.ts";
import { readWorkflowSettings } from "./domain/workflow/settings.ts";
import type { WorkflowAgentLauncher, WorkflowRecord } from "./domain/workflow/run-record.ts";

interface WorkflowSession { runs: Map<string, WorkflowEngine>; records: Map<string, WorkflowRecord>; pendingResults?: WorkflowRecord[]; onChange?: () => void; api?: ExtensionAPI; agents?: AgentSuite; context?: ExtensionContext; shuttingDown?: boolean; }
const WORKFLOWS_KEY = Symbol.for("pi-cockpit:workflows");
const globals = globalThis as typeof globalThis & { [WORKFLOWS_KEY]?: Map<string, WorkflowSession> };
const sessions = globals[WORKFLOWS_KEY] ??= new Map();
export interface StartWorkflowRequest { script?: string; scriptPath?: string; name?: string; args?: unknown; resumeFromRunId?: string; }

export class WorkflowSuite {
	private context: ExtensionContext | undefined;
	private state: WorkflowSession | undefined;
	private readonly api: ExtensionAPI;
	private readonly agents: AgentSuite;
	constructor(api: ExtensionAPI, agents: AgentSuite) { this.api = api; this.agents = agents; }
	bind(context: ExtensionContext): void {
		this.context = context;
		const id = context.sessionManager.getSessionId();
		const state: WorkflowSession = sessions.get(id) ?? { runs: new Map(), records: new Map() };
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
						catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") record.state = "stopped"; }
					}
					state.records.set(record.id, record);
				} catch { /* One corrupt journal does not prevent the initiating Pi session from loading. */ }
			}
		}
		this.state = state;
		sessions.set(id, state);
		for (const record of state.pendingResults?.splice(0) ?? []) this.deliverResult(state, record);
	}
	async unbind(reason: string): Promise<void> {
		if (this.state) {
			this.state.shuttingDown = reason !== "reload";
			this.state.api = undefined;
			this.state.agents = undefined;
			this.state.context = undefined;
		}
		if (reason !== "reload") await Promise.all([...this.state?.runs.values() ?? []].map((run) => run.stop()));
		if (this.state) this.state.onChange = undefined;
		this.context = undefined;
		this.state = undefined;
	}
	onChange(listener: () => void): void { if (this.state) this.state.onChange = listener; }
	list(): WorkflowRecord[] { return [...this.state?.records.values() ?? []]; }
	find(target: string): WorkflowEngine | undefined { return [...this.state?.runs.values() ?? []].find((run) => run.record.id === target || run.record.taskId === target); }
	async stop(target: string): Promise<WorkflowRecord> { const run = this.find(target); if (!run) throw new Error("Unknown workflow run: " + target); return run.stop(); }
	async start(input: StartWorkflowRequest, context: ExtensionContext): Promise<WorkflowRecord> {
		const settings = readWorkflowSettings(this.api.getSettings());
		if (!settings.enabled) throw new Error("Workflows are disabled in Pi settings or PI_COCKPIT_DISABLE_WORKFLOWS.");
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
		const { WorkflowEngine } = await import("./domain/workflow/engine.ts");
		if (state.shuttingDown || !state.context || !state.agents) throw new Error("Workflow launch was cancelled by session replacement.");
		const run = new WorkflowEngine({ sessionId: context.sessionManager.getSessionId(), directory, script: script.source, args: input.args,
			concurrency: settings.concurrency, previous, launch, onChange: (record) => { state.records.set(record.id, record); state.onChange?.(); } });
		transcriptDirectory = join(run.record.directory, "agents");
		state.runs.set(run.record.id, run);
		state.records.set(run.record.id, run.record);
		void run.settled.then((record) => {
			state.onChange?.();
			if (state.api) this.deliverResult(state, record);
			else if (!state.shuttingDown) (state.pendingResults ??= []).push(record);
		});
		this.api.events.emit("cockpit:workflow-start", { id: run.record.id, name: run.record.meta.name });
		return run.record;
	}
	private deliverResult(state: WorkflowSession, record: WorkflowRecord): void {
		state.api?.events.emit("cockpit:workflow-stop", { id: record.id, state: record.state });
		const send = (): void => {
			try { state.api?.sendMessage({ customType: "pi-cockpit:workflow-result", display: true,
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
