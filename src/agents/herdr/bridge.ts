/**
 * Bidirectional Herdr Core bridge for in-process agents and workflows.
 * Publishes throttled, diff-coalesced `tachikoma.*` labels onto the parent Pi terminal
 * and executes inbound `tachikoma.cmd.<reqId>` actions with ack responses.
 */
import type { AgentRecord } from "../contracts.ts";
import type { WorkflowRecord } from "../core/workflow/run-record.ts";
import {
	ACK_PREFIX,
	buildDesiredLabels,
	encodeAck,
	hasStructuralDiff,
	parseCommandLabels,
	staleKeysOnReconcile,
	type HerdrCommandPayload,
} from "./protocol.ts";
import { createHerdrTransport, type HerdrTransport, type HerdrTransportOptions } from "./transport.ts";

const STRUCTURAL_FLUSH_MS = 30;
const METRICS_FLUSH_MS = 600;
const ACK_TTL_MS = 15_000;
const MAX_ACKS = 16;
const MAX_SEEN_COMMANDS = 256;
const SHUTDOWN_FLUSH_TIMEOUT_MS = 2_000;

export interface HerdrWorkflowActionOutcome {
	readonly status: string;
	readonly message?: string;
}

export interface HerdrBridgeHost {
	sessionId(): string;
	agents(): readonly AgentRecord[];
	workflows(): readonly WorkflowRecord[];
	openAgent(agentId: string): Promise<boolean>;
	openWorkflow(runId: string, agentIndex?: number): Promise<boolean>;
	stopAgent(agentId: string): Promise<void>;
	interruptAgent(agentId: string): Promise<void>;
	messageAgent(agentId: string, text: string): Promise<void>;
	dismissAgent(agentId: string): void;
	pauseWorkflow(runId: string): HerdrWorkflowActionOutcome;
	resumeWorkflow(runId: string): HerdrWorkflowActionOutcome;
	stopWorkflow(runId: string): Promise<HerdrWorkflowActionOutcome>;
	skipWorkflowAgent(runId: string, agentIndex: number): HerdrWorkflowActionOutcome;
	retryWorkflowAgent(runId: string, agentIndex: number): HerdrWorkflowActionOutcome;
}

export interface HerdrAgentBridgeOptions {
	readonly transport?: HerdrTransport;
	readonly transportOptions?: HerdrTransportOptions;
	readonly pid?: number;
	readonly now?: () => number;
	readonly structuralFlushMs?: number;
	readonly metricsFlushMs?: number;
	readonly ackTtlMs?: number;
}

export class HerdrAgentBridge {
	private readonly options: HerdrAgentBridgeOptions;
	private readonly pid: number;
	private readonly now: () => number;
	private readonly structuralFlushMs: number;
	private readonly metricsFlushMs: number;
	private readonly ackTtlMs: number;

	private transport: HerdrTransport | undefined;
	private host: HerdrBridgeHost | undefined;
	private sessionId: string | undefined;
	private startedAt = 0;
	private unsubscribeLabels: (() => void) | undefined;
	private reconciled = false;

	/** Desired meta + node labels (excluding acks). */
	private desiredNodes = new Map<string, string>();
	/** Short-lived ack labels keyed by `tachikoma.ack.<reqId>`. */
	private readonly acks = new Map<string, { value: string; timer: ReturnType<typeof setTimeout> }>();
	/** Keys known to be written on the terminal (tracks removals cleanly). */
	private applied = new Map<string, string>();
	/** Explicit deletions discovered from terminal reconciliation or consumed commands. */
	private readonly pendingDeletions = new Set<string>();
	/** Recently accepted command request IDs to ensure at-most-once execution. */
	private readonly seenCommands = new Set<string>();

	private flushTimer: ReturnType<typeof setTimeout> | undefined;
	private flushScheduledAt: number | undefined;
	private flushing: Promise<void> | undefined;
	private flushAgain = false;

	constructor(options: HerdrAgentBridgeOptions = {}) {
		this.options = options;
		this.pid = options.pid ?? process.pid;
		this.now = options.now ?? Date.now;
		this.structuralFlushMs = options.structuralFlushMs ?? STRUCTURAL_FLUSH_MS;
		this.metricsFlushMs = options.metricsFlushMs ?? METRICS_FLUSH_MS;
		this.ackTtlMs = options.ackTtlMs ?? ACK_TTL_MS;
	}

	/** Whether the bridge is actively bound to a Herdr Core terminal transport. */
	isActive(): boolean {
		return this.transport !== undefined && this.host !== undefined;
	}

	/** Starts syncing and command listening for a root session. No-op outside Herdr. */
	bind(host: HerdrBridgeHost): void {
		this.resetLocalState();
		const transport = this.options.transport ?? createHerdrTransport(this.options.transportOptions);
		if (!transport) return;
		this.transport = transport;
		this.host = host;
		this.sessionId = host.sessionId();
		this.startedAt = this.now();
		this.reconciled = false;
		this.desiredNodes = this.computeDesired();

		this.unsubscribeLabels = transport.subscribeLabels((labels) => {
			this.onTerminalLabels(labels);
		});
		// Also probe once via getLabels in case subscription is unavailable (CLI-only fallback).
		void transport.getLabels().then((labels) => {
			if (labels && this.transport === transport && !this.reconciled) {
				this.onTerminalLabels(labels);
			}
		}).catch(() => undefined);

		this.scheduleFlush(0);
	}

	/** Recomputes labels from the current suite & workflow snapshots and schedules a diff write. */
	sync(): void {
		if (!this.host || !this.transport || !this.sessionId) return;
		const next = this.computeDesired();
		const structural = hasStructuralDiff(this.desiredNodes, next);
		const changed = structural || mapsDiffer(this.desiredNodes, next);
		this.desiredNodes = next;
		if (!changed) return;
		this.scheduleFlush(structural ? this.structuralFlushMs : this.metricsFlushMs);
	}

	/** Wait for any scheduled/in-flight label write to finish (useful in tests and shutdown). */
	async flushNow(): Promise<void> {
		this.clearFlushTimer();
		await this.runFlush();
	}

	/**
	 * Tears down the bridge. On `/reload`, keeps active labels intact so the next module load
	 * reconciles them seamlessly; on quit or session switch, strips all owned `tachikoma.*` labels.
	 */
	async unbind(reason: string): Promise<void> {
		const transport = this.transport;
		this.unsubscribeLabels?.();
		this.unsubscribeLabels = undefined;
		this.clearFlushTimer();
		this.clearAckTimers();
		this.host = undefined;
		this.sessionId = undefined;

		if (transport && reason !== "reload") {
			const keysToClear = new Set<string>([
				...this.desiredNodes.keys(),
				...this.applied.keys(),
				...this.acks.keys(),
				...this.pendingDeletions,
			]);
			this.desiredNodes.clear();
			this.acks.clear();
			this.pendingDeletions.clear();
			for (const key of keysToClear) this.pendingDeletions.add(key);
			const clearAttempt = this.runFlush();
			const timeout = new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, SHUTDOWN_FLUSH_TIMEOUT_MS);
				timer.unref();
			});
			await Promise.race([clearAttempt, timeout]).catch(() => undefined);
		}

		this.resetLocalState();
		if (transport && !this.options.transport) transport.dispose();
	}

	private resetLocalState(): void {
		this.unsubscribeLabels?.();
		this.unsubscribeLabels = undefined;
		this.clearFlushTimer();
		this.clearAckTimers();
		this.transport = undefined;
		this.host = undefined;
		this.sessionId = undefined;
		this.reconciled = false;
		this.desiredNodes.clear();
		this.acks.clear();
		this.applied.clear();
		this.pendingDeletions.clear();
		this.seenCommands.clear();
		this.flushAgain = false;
	}

	private computeDesired(): Map<string, string> {
		if (!this.host || !this.sessionId) return new Map();
		return buildDesiredLabels({
			sessionId: this.sessionId,
			pid: this.pid,
			startedAt: this.startedAt,
			agents: this.host.agents(),
			workflows: this.host.workflows(),
		});
	}

	private onTerminalLabels(labels: Record<string, string>): void {
		const sessionId = this.sessionId;
		if (!sessionId || !this.host) return;

		if (!this.reconciled) {
			this.reconciled = true;
			const desiredKeys = new Set<string>([...this.desiredNodes.keys(), ...this.acks.keys()]);
			const stale = staleKeysOnReconcile(labels, desiredKeys, sessionId);
			for (const key of stale) this.pendingDeletions.add(key);
			// Seed applied from existing non-stale desired keys so unchanged /reload labels avoid redundant writes.
			for (const [key, value] of Object.entries(labels)) {
				if (desiredKeys.has(key)) this.applied.set(key, value);
			}
			if (stale.length > 0) this.scheduleFlush(0);
		}

		const { commands, malformedKeys } = parseCommandLabels(labels, sessionId);
		if (malformedKeys.length > 0) {
			for (const key of malformedKeys) this.pendingDeletions.add(key);
			this.scheduleFlush(0);
		}

		for (const item of commands) {
			if (this.seenCommands.has(item.reqId)) {
				// Command label still lingering on terminal; ensure deletion is queued.
				this.pendingDeletions.add(item.key);
				this.scheduleFlush(0);
				continue;
			}
			this.rememberCommand(item.reqId);
			this.pendingDeletions.add(item.key);
			this.scheduleFlush(0);
			void this.executeCommand(item.reqId, item.command);
		}
	}

	private rememberCommand(reqId: string): void {
		this.seenCommands.add(reqId);
		if (this.seenCommands.size > MAX_SEEN_COMMANDS) {
			const oldest = this.seenCommands.values().next().value;
			if (oldest !== undefined) this.seenCommands.delete(oldest);
		}
	}

	private async executeCommand(reqId: string, command: HerdrCommandPayload): Promise<void> {
		const host = this.host;
		const sessionId = this.sessionId;
		if (!host || !sessionId) return;
		let outcome: { ok: boolean; message?: string; error?: string };
		try {
			outcome = await this.dispatchCommand(host, command);
		} catch (error) {
			outcome = { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
		if (this.sessionId !== sessionId) return;
		this.recordAck(reqId, encodeAck(sessionId, outcome, this.now()));
		this.sync();
		this.scheduleFlush(0);
	}

	private async dispatchCommand(host: HerdrBridgeHost, command: HerdrCommandPayload): Promise<{ ok: boolean; message?: string; error?: string }> {
		const { action, target } = command;
		if (target.kind === "agent") {
			if (action === "open") {
				const opened = await host.openAgent(target.id);
				return opened ? { ok: true, message: "Opened agent transcript" } : { ok: false, error: "Could not open agent view in this host." };
			}
			if (action === "stop") {
				await host.stopAgent(target.id);
				return { ok: true, message: "Agent stopped" };
			}
			if (action === "interrupt") {
				await host.interruptAgent(target.id);
				return { ok: true, message: "Agent interrupted" };
			}
			if (action === "message") {
				await host.messageAgent(target.id, command.text ?? "");
				return { ok: true, message: "Message delivered" };
			}
			if (action === "dismiss") {
				host.dismissAgent(target.id);
				return { ok: true, message: "Agent dismissed" };
			}
		}
		if (target.kind === "workflow") {
			if (action === "open") {
				const opened = await host.openWorkflow(target.runId, target.agentIndex);
				return opened ? { ok: true, message: "Opened workflow view" } : { ok: false, error: "Could not open workflow view in this host." };
			}
			const result = action === "workflow.pause" ? host.pauseWorkflow(target.runId)
				: action === "workflow.resume" ? host.resumeWorkflow(target.runId)
				: action === "workflow.stop" ? await host.stopWorkflow(target.runId)
				: action === "workflow.skip" ? host.skipWorkflowAgent(target.runId, target.agentIndex!)
				: host.retryWorkflowAgent(target.runId, target.agentIndex!);
			return result.status === "applied"
				? { ok: true, message: `Applied ${action}` }
				: { ok: false, error: result.message ?? `Workflow action failed (${result.status})` };
		}
		return { ok: false, error: `Unsupported command ${action}` };
	}

	private recordAck(reqId: string, value: string): void {
		const key = `${ACK_PREFIX}${reqId}`;
		const existing = this.acks.get(key);
		if (existing) clearTimeout(existing.timer);
		const timer = setTimeout(() => {
			if (this.acks.get(key)?.timer === timer) {
				this.acks.delete(key);
				this.scheduleFlush(0);
			}
		}, this.ackTtlMs);
		timer.unref();
		this.acks.set(key, { value, timer });
		while (this.acks.size > MAX_ACKS) {
			const oldestKey = this.acks.keys().next().value;
			if (!oldestKey) break;
			const oldest = this.acks.get(oldestKey);
			if (oldest) clearTimeout(oldest.timer);
			this.acks.delete(oldestKey);
		}
	}

	private clearAckTimers(): void {
		for (const entry of this.acks.values()) clearTimeout(entry.timer);
	}

	private clearFlushTimer(): void {
		if (this.flushTimer) clearTimeout(this.flushTimer);
		this.flushTimer = undefined;
		this.flushScheduledAt = undefined;
	}

	private scheduleFlush(delayMs: number): void {
		if (!this.transport) return;
		const due = this.now() + delayMs;
		if (this.flushTimer && this.flushScheduledAt !== undefined && this.flushScheduledAt <= due) return;
		this.clearFlushTimer();
		this.flushScheduledAt = due;
		this.flushTimer = setTimeout(() => {
			this.flushTimer = undefined;
			this.flushScheduledAt = undefined;
			void this.runFlush();
		}, delayMs);
		this.flushTimer.unref();
	}

	private runFlush(): Promise<void> {
		if (this.flushing) {
			this.flushAgain = true;
			return this.flushing;
		}
		const transport = this.transport;
		if (!transport) return Promise.resolve();
		const loop = (async () => {
			do {
				this.flushAgain = false;
				const desired = new Map<string, string>(this.desiredNodes);
				for (const [key, entry] of this.acks) desired.set(key, entry.value);

				const patch: Record<string, string> = {};
				const removedFromPending: string[] = [];
				for (const [key, value] of desired) {
					if (this.applied.get(key) !== value) patch[key] = value;
				}
				for (const key of this.applied.keys()) {
					if (!desired.has(key)) patch[key] = "";
				}
				for (const key of this.pendingDeletions) {
					if (!desired.has(key)) {
						patch[key] = "";
						removedFromPending.push(key);
					} else {
						removedFromPending.push(key);
					}
				}
				if (Object.keys(patch).length === 0) continue;

				const ok = await transport.setLabels(patch);
				if (ok) {
					for (const [key, value] of Object.entries(patch)) {
						if (value === "") this.applied.delete(key);
						else this.applied.set(key, value);
					}
					for (const key of removedFromPending) this.pendingDeletions.delete(key);
				}
			} while (this.flushAgain && this.transport === transport);
		})().finally(() => {
			if (this.flushing === loop) this.flushing = undefined;
		});
		this.flushing = loop;
		return loop;
	}
}

function mapsDiffer(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
	if (left.size !== right.size) return true;
	for (const [key, value] of left) {
		if (right.get(key) !== value) return true;
	}
	return false;
}
