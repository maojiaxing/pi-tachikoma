/** Owns a worker, its bounded agent queue, retries, durable progress and cancellation. */
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createWorkflowReplay, requireResumeStopped, saveWorkflowRecord } from "./journal.ts";
import { compileOutputSchema } from "./output-schema.ts";
import { isWorkflowFinished, type WorkflowAgentLauncher, type WorkflowAgentOptions, type WorkflowAgentProgress, type WorkflowAgentRecord, type WorkflowRecord, type WorkflowState } from "./run-record.ts";
import { parseWorkflowScript } from "./script-meta.ts";

const MAX_AGENTS = 1000;
const MAX_RESTARTS = 5;
const DEFAULT_STALL_MS = 120_000;
const OPTION_KEYS = ["label", "phase", "schema", "model", "effort", "isolation", "agentType", "stallMs"];
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function workflowConcurrency(configured?: number): number {
	if (configured === undefined) return Math.max(1, Math.min(16, availableParallelism() - 2));
	if (!Number.isInteger(configured) || configured < 1 || configured > 256) throw new Error("Workflow concurrency must be an integer from 1 to 256.");
	return configured;
}
function optionsOf(value: unknown): WorkflowAgentOptions {
	if (!object(value) || Object.keys(value).some((key) => !OPTION_KEYS.includes(key))) throw new Error("Unknown or invalid agent() options.");
	for (const key of ["label", "phase", "model", "agentType"]) if (value[key] !== undefined && typeof value[key] !== "string") throw new Error("agent() " + key + " must be a string.");
	if (value.effort !== undefined && !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(String(value.effort))) throw new Error("Invalid agent() effort.");
	if (value.isolation !== undefined && value.isolation !== "worktree") throw new Error("agent() isolation only supports worktree.");
	if (value.schema !== undefined && !object(value.schema)) throw new Error("agent() schema must be a JSON Schema object.");
	if (value.stallMs !== undefined && (typeof value.stallMs !== "number" || !Number.isFinite(value.stallMs) || value.stallMs < 1)) throw new Error("agent() stallMs must be a positive number.");
	return value as WorkflowAgentOptions;
}

export interface WorkflowEngineOptions {
	sessionId: string;
	directory: string;
	script: string;
	args?: unknown;
	concurrency?: number;
	previous?: WorkflowRecord;
	launch: WorkflowAgentLauncher;
	onChange?: (record: WorkflowRecord) => void;
}
interface Attempt { controller: AbortController; restart: boolean; }

export class WorkflowEngine {
	readonly record: WorkflowRecord;
	readonly settled: Promise<WorkflowRecord>;
	private resolveSettled!: (record: WorkflowRecord) => void;
	private readonly worker: Worker;
	private readonly launch: WorkflowAgentLauncher;
	private readonly onChange: WorkflowEngineOptions["onChange"];
	private readonly concurrency: number;
	private readonly replay: ReturnType<typeof createWorkflowReplay>;
	private readonly attempts = new Map<number, Attempt>();
	private readonly pending = new Set<Promise<void>>();
	private readonly waiters = new Set<() => void>();
	private active = 0;
	private finishing = false;
	private readonly replies: unknown[] = [];
	private replyTimer: ReturnType<typeof setImmediate> | undefined;
	private persistTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(options: WorkflowEngineOptions) {
		const script = parseWorkflowScript(options.script);
		this.concurrency = workflowConcurrency(options.concurrency);
		if (options.previous) {
			if (options.previous.sessionId !== options.sessionId) throw new Error("nothing to resume: the old run belongs to a different Pi session.");
			requireResumeStopped(options.previous);
		}
		const args = JSON.parse(JSON.stringify(options.args ?? null));
		if (Buffer.byteLength(JSON.stringify(args)) > 1_048_576) throw new Error("Workflow args are limited to 1 MiB.");
		const id = randomUUID();
		const directory = join(options.directory, id);
		mkdirSync(directory, { recursive: true });
		const scriptPath = join(directory, "script.js");
		writeFileSync(scriptPath, options.script);
		this.record = { version: 1, id, taskId: "workflow-" + id, sessionId: options.sessionId, ownerPid: process.pid,
			meta: script.meta, state: "running", directory, scriptPath, args, resumeFromRunId: options.previous?.id,
			startedAt: Date.now(), pausedMs: 0, agents: [], logs: [] };
		this.launch = options.launch;
		this.onChange = options.onChange;
		this.replay = createWorkflowReplay(options.previous);
		this.settled = new Promise((resolve) => { this.resolveSettled = resolve; });
		// Durable launch admission precedes worker startup, so a failed disk write cannot leak a worker.
		saveWorkflowRecord(this.record);
		// Do not inherit --single-threaded, --test or inspection flags into the workflow isolate.
		this.worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { body: script.body, args },
			execArgv: ["--experimental-strip-types"], resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 } });
		this.worker.on("message", (message: unknown) => {
			try { this.receive(message); } catch (error) { void this.finish("failed", undefined, error instanceof Error ? error.message : String(error)); }
		});
		this.worker.on("error", (error) => { void this.finish("failed", undefined, error.message); });
		this.worker.on("exit", (code) => { if (!this.finishing) void this.finish("failed", undefined, "Workflow worker exited before producing a result (" + code + ")."); });
		this.changed();
	}

	pause(): void {
		if (this.record.state !== "running") return;
		this.record.state = "paused";
		const now = Date.now();
		this.record.pausedSince = now;
		for (const call of this.record.agents) if (["queued", "running"].includes(call.state)) call.pausedSince = now;
		this.changed(true);
	}
	resume(): void {
		if (this.record.state !== "paused") return;
		const now = Date.now();
		this.endPause(this.record, now);
		for (const call of this.record.agents) if (["queued", "running"].includes(call.state)) this.endPause(call, now);
		this.record.state = "running";
		this.wake();
		this.changed(true);
	}
	async stop(): Promise<WorkflowRecord> { await this.finish("stopped"); return this.settled; }
	stopAgent(index: number, reason: "stopped" | "skipped" = "stopped"): void {
		const call = this.record.agents.find((agent) => agent.index === index);
		if (!call || !["queued", "running"].includes(call.state)) return;
		call.state = "stopped";
		call.stopReason = reason;
		call.endedAt = Date.now();
		this.endPause(call, call.endedAt);
		this.attempts.get(index)?.controller.abort();
		this.wake();
		this.changed(true);
	}
	restartAgent(index: number): void {
		const attempt = this.attempts.get(index);
		const call = this.record.agents.find((agent) => agent.index === index);
		if (!attempt || !call || call.state !== "running") throw new Error("Only a running workflow agent can be restarted.");
		if ((call.attempts ?? 0) > MAX_RESTARTS) throw new Error("A workflow agent can restart at most five times.");
		attempt.restart = true;
		attempt.controller.abort();
	}

	private receive(message: unknown): void {
		if (this.finishing || !object(message)) return;
		if (message.type === "completed") { void this.finish("completed", message.value); return; }
		if (message.type === "failed") { void this.finish("failed", undefined, String(message.error)); return; }
		if (message.type === "log") {
			if (typeof message.text !== "string") throw new Error("Invalid workflow log.");
			this.record.logs.push({ at: Date.now(), text: message.text.slice(0, 16_000) });
			if (this.record.logs.length > 1000) this.record.logs.shift();
			this.changed(); return;
		}
		if (message.type === "phase") {
			if (typeof message.name !== "string" || !message.name.trim()) throw new Error("Invalid workflow phase.");
			if (!this.record.meta.phases.includes(message.name)) this.record.meta.phases.push(message.name);
			this.changed(); return;
		}
		if (message.type !== "agent" || typeof message.prompt !== "string" || !message.prompt.trim() || !Number.isInteger(message.seq)
			|| message.seq !== this.record.agents.length + 1 || this.record.agents.length >= MAX_AGENTS) throw new Error("Workflow agent requests exceed the ordered 1000-agent limit.");
		const index = this.record.agents.length;
		const options = optionsOf(message.options);
		// Reject contradictions before any agent starts for this call.
		if (options.schema) compileOutputSchema(options.schema);
		const call: WorkflowAgentRecord = { index, prompt: message.prompt, options, label: options.label || "agent-" + (index + 1),
			phase: options.phase || "Agents", state: "queued", attempts: 0, pausedMs: 0, toolCount: 0, tokenCount: 0 };
		if (this.record.state === "paused") call.pausedSince = Date.now();
		this.record.agents.push(call);
		const cached = this.replay(index, call.prompt, options);
		if (!this.record.meta.phases.includes(call.phase)) this.record.meta.phases.push(call.phase);
		if (cached.cached) {
			// A replay is historical work, not a new zero-token attempt with a newly estimated duration.
			this.record.agents[index] = { ...cached.record, index, prompt: call.prompt, options: call.options,
				label: call.label, phase: call.phase, state: "replayed",
				...(cached.record.worktree ? { worktree: { ...cached.record.worktree } } : {}) };
			this.reply({ seq: message.seq, value: cached.value });
			this.changed(); return;
		}
		const job = this.execute(call).then(
			(value) => { if (!this.finishing) this.reply({ seq: message.seq, value }); },
			(error: unknown) => { if (!this.finishing) this.reply({ seq: message.seq, error: error instanceof Error ? error.message : String(error) }); },
		).finally(() => { this.pending.delete(job); });
		this.pending.add(job);
		this.changed();
	}

	private reply(message: unknown): void {
		this.replies.push(message);
		if (this.replyTimer) return;
		this.replyTimer = setImmediate(() => {
			this.replyTimer = undefined;
			if (!this.finishing) this.worker.postMessage(this.replies.splice(0));
		});
	}
	private async acquire(call: WorkflowAgentRecord): Promise<boolean> {
		while (!this.finishing && call.state !== "stopped") {
			if (this.record.state === "running" && this.active < this.concurrency) { this.active++; return true; }
			await new Promise<void>((resolve) => { this.waiters.add(resolve); });
		}
		return false;
	}
	private wake(): void { for (const resolve of this.waiters) resolve(); this.waiters.clear(); }
	private async execute(call: WorkflowAgentRecord): Promise<unknown> {
		if (!await this.acquire(call)) return null;
		const schema = call.options.schema ? compileOutputSchema(call.options.schema) : undefined;
		try {
			for (let attemptIndex = 0; attemptIndex <= MAX_RESTARTS; attemptIndex++) {
				if (this.finishing || call.state === "stopped") return null;
				call.state = "running";
				delete call.stopReason;
				call.startedAt ??= Date.now();
				call.attempts = (call.attempts ?? 0) + 1;
				let lastActivity = Date.now(), waitingOnTool = false, stalled = false;
				const attempt: Attempt = { controller: new AbortController(), restart: false };
				this.attempts.set(call.index, attempt);
				const window = call.options.stallMs ?? DEFAULT_STALL_MS;
				const timer = setInterval(() => {
					if (waitingOnTool || this.record.state === "paused") { lastActivity = Date.now(); return; }
					if (Date.now() - lastActivity >= window) { stalled = true; attempt.controller.abort(); }
				}, Math.min(1000, Math.max(5, window / 4)));
				const progress = (event: WorkflowAgentProgress): void => {
					if (event.activity || event.waitingOnTool === false) lastActivity = Date.now();
					if (event.waitingOnTool !== undefined) waitingOnTool = event.waitingOnTool;
					if (this.attempts.get(call.index) !== attempt) return;
					for (const key of ["agentId", "transcriptFile", "toolCount", "tokenCount", "actualModel", "actualEffort"] as const) if (event[key] !== undefined) Object.assign(call, { [key]: event[key] });
					if (event.worktree) call.worktree = { ...event.worktree };
					if (event.stopReason && call.state !== "stopped") call.stopReason = event.stopReason;
					this.changed();
				};
				try {
					const answer = await this.launch(call.prompt, call.options, attempt.controller.signal, progress);
					if (this.finishing || (call.state as string) === "stopped") return null;
					if (stalled || attempt.restart) throw new Error("Agent attempt was restarted.");
					const issue = schema && answer.value === undefined ? "The agent must call StructuredOutput with its final JSON value." : schema?.check(answer.value);
					if (issue) { call.error = "Output schema validation failed: " + issue; if (attemptIndex < MAX_RESTARTS) continue; throw new Error(call.error); }
					call.state = "completed"; call.result = answer.value; call.endedAt = Date.now(); call.error = undefined;
					delete call.stopReason;
					this.endPause(call, call.endedAt);
					this.changed();
					return answer.value;
				} catch (error) {
					if (this.finishing || (call.state as string) === "stopped") return null;
					if ((stalled || attempt.restart) && attemptIndex < MAX_RESTARTS) continue;
					call.state = "failed"; call.endedAt = Date.now();
					call.stopReason ??= "failed";
					this.endPause(call, call.endedAt);
					call.error = stalled ? "agent stalled on all 6 attempts" : error instanceof Error ? error.message : String(error);
					this.changed(true);
					throw new Error(call.error);
				} finally { clearInterval(timer); this.attempts.delete(call.index); }
			}
			return null;
		} finally { this.active--; this.wake(); }
	}

	private endPause(record: WorkflowRecord | WorkflowAgentRecord, now: number): void {
		if (record.pausedSince === undefined) return;
		record.pausedMs = (record.pausedMs ?? 0) + Math.max(0, now - record.pausedSince);
		delete record.pausedSince;
	}
	private async finish(state: WorkflowState, value?: unknown, error?: string): Promise<void> {
		if (this.finishing || isWorkflowFinished(this.record.state)) return;
		this.finishing = true;
		if (this.replyTimer) clearImmediate(this.replyTimer);
		this.replyTimer = undefined;
		this.replies.length = 0;
		const stoppingAt = Date.now();
		this.endPause(this.record, stoppingAt);
		for (const call of this.record.agents) if (["queued", "running"].includes(call.state)) this.endPause(call, stoppingAt);
		this.record.state = "stopping";
		this.wake();
		for (const attempt of this.attempts.values()) attempt.controller.abort();
		await this.worker.terminate();
		await Promise.allSettled([...this.pending]);
		for (const call of this.record.agents) if (["running", "queued"].includes(call.state)) {
			call.state = "stopped"; call.endedAt = Date.now();
			call.stopReason = state === "stopped" ? "stopped" : "interrupted";
			this.endPause(call, call.endedAt);
		}
		this.record.state = state;
		if (state === "stopped" || state === "failed") this.record.stopReason = state;
		this.record.result = value;
		this.record.error = error;
		this.record.endedAt = Date.now();
		this.changed(true);
		this.resolveSettled(this.record);
	}
	private changed(immediate = false): void {
		try { this.onChange?.(this.record); } catch { /* A presenter cannot break workflow execution. */ }
		if (!immediate && this.persistTimer) return;
		if (this.persistTimer) clearTimeout(this.persistTimer);
		const publish = (): void => {
			this.persistTimer = undefined;
			try { saveWorkflowRecord(this.record); }
			catch (error) {
				const text = "Workflow journal write failed: " + (error instanceof Error ? error.message : String(error));
				if (!this.finishing) void this.finish("failed", undefined, text);
				else { this.record.error = text; if (this.record.state !== "stopped") this.record.state = "failed"; }
			}
		};
		if (immediate) publish(); else this.persistTimer = setTimeout(publish, 250);
	}
}
