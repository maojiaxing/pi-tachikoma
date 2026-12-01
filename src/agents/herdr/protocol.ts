/**
 * Wire protocol for reporting in-process Pi agents/workflows to Herdr Core terminal labels
 * and receiving bidirectional control commands from custom Herdr mods.
 * Pure data & codecs only: no I/O, no UI dependencies.
 */
import type { AgentKind, AgentRecord, AgentState } from "../contracts.ts";
import { isTerminal } from "../core/registry.ts";
import { isWorkflowFinished, type WorkflowRecord, type WorkflowState } from "../core/workflow/run-record.ts";

export const TACHIKOMA_PREFIX = "tachikoma.";
export const META_KEY = "tachikoma.meta";
export const NODE_PREFIX = "tachikoma.node.";
export const CMD_PREFIX = "tachikoma.cmd.";
export const ACK_PREFIX = "tachikoma.ack.";
export const PROTOCOL_VERSION = 1 as const;

export const BRIDGE_CAPABILITIES = ["open", "stop", "interrupt", "message", "dismiss", "workflow"] as const;

const MAX_NAME_LEN = 48;
const MAX_DESC_LEN = 120;
const MAX_ACTIVITY_LEN = 80;
const MAX_MESSAGE_LEN = 16_384;
const MAX_ACK_TEXT_LEN = 200;

export interface HerdrMetaPayload {
	readonly v: typeof PROTOCOL_VERSION;
	readonly s: string;
	readonly pid: number;
	readonly at: number;
	readonly caps: readonly string[];
}

export interface HerdrAgentNodePayload {
	readonly v: typeof PROTOCOL_VERSION;
	readonly s: string;
	readonly kind: Exclude<AgentKind, "workflow-agent">;
	readonly id: string;
	readonly name: string;
	readonly role: string;
	readonly desc?: string;
	readonly state: Exclude<AgentState, "completed" | "failed" | "stopped">;
	readonly parent?: string;
	readonly at: number;
	readonly idleAt?: number;
	readonly act?: string;
	readonly tools: number;
	readonly tokens: number;
	readonly file?: string;
	readonly wt?: string;
}

export interface HerdrWorkflowNodePayload {
	readonly v: typeof PROTOCOL_VERSION;
	readonly s: string;
	readonly kind: "workflow";
	readonly id: string;
	readonly runId: string;
	readonly name: string;
	readonly state: Exclude<WorkflowState, "completed" | "failed" | "stopped">;
	readonly stage?: string;
	readonly done: number;
	readonly total: number;
	readonly running: number;
	readonly at: number;
	readonly tokens: number;
	readonly dir?: string;
}

export interface HerdrWorkflowAgentNodePayload {
	readonly v: typeof PROTOCOL_VERSION;
	readonly s: string;
	readonly kind: "workflow-agent";
	readonly id: string;
	readonly runId: string;
	readonly index: number;
	readonly parent: string;
	readonly name: string;
	readonly role?: string;
	readonly stage?: string;
	readonly state: "running";
	readonly at: number;
	readonly act?: string;
	readonly tools: number;
	readonly tokens: number;
	readonly file?: string;
	readonly wt?: string;
}

export type HerdrNodePayload = HerdrAgentNodePayload | HerdrWorkflowNodePayload | HerdrWorkflowAgentNodePayload;

export type HerdrCommandAction =
	| "open"
	| "stop"
	| "interrupt"
	| "message"
	| "dismiss"
	| "workflow.pause"
	| "workflow.resume"
	| "workflow.stop"
	| "workflow.skip"
	| "workflow.retry";

export type HerdrCommandTarget =
	| { readonly kind: "agent"; readonly id: string }
	| { readonly kind: "workflow"; readonly runId: string; readonly agentIndex?: number };

export interface HerdrCommandPayload {
	readonly v: typeof PROTOCOL_VERSION;
	readonly s: string;
	readonly action: HerdrCommandAction;
	readonly target: HerdrCommandTarget;
	readonly text?: string;
	readonly at?: number;
}

export interface ParsedHerdrCommand {
	readonly key: string;
	readonly reqId: string;
	readonly command: HerdrCommandPayload;
}

export interface HerdrAckPayload {
	readonly v: typeof PROTOCOL_VERSION;
	readonly s: string;
	readonly ok: boolean;
	readonly message?: string;
	readonly error?: string;
	readonly at: number;
}

export interface DesiredLabelsInput {
	readonly sessionId: string;
	readonly pid: number;
	readonly startedAt: number;
	readonly agents: readonly AgentRecord[];
	readonly workflows: readonly WorkflowRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function sanitizeKeySegment(value: string, maxLength = 64): string {
	return value.replace(/[^A-Za-z0-9_-]/g, "").slice(0, maxLength);
}

function clip(value: string | undefined, maxLength: number): string | undefined {
	if (!value) return undefined;
	const singleLine = value.replace(/\s+/g, " ").trim();
	if (!singleLine) return undefined;
	return singleLine.length > maxLength ? `${singleLine.slice(0, maxLength - 1)}…` : singleLine;
}

export function workflowNodeId(runId: string): string {
	return `wf-${sanitizeKeySegment(runId, 48)}`;
}

export function workflowAgentNodeId(runId: string, index: number): string {
	return `wfa-${sanitizeKeySegment(runId, 40)}-${Math.max(0, Math.trunc(index))}`;
}

function activeWorkflowStage(run: WorkflowRecord): string | undefined {
	const running = run.agents.find((agent) => agent.state === "running");
	if (running?.phase) return running.phase;
	const last = run.agents.at(-1);
	if (last?.phase) return last.phase;
	return run.meta.phases?.[0];
}

export function buildDesiredLabels(input: DesiredLabelsInput): Map<string, string> {
	const labels = new Map<string, string>();
	const meta: HerdrMetaPayload = {
		v: PROTOCOL_VERSION,
		s: input.sessionId,
		pid: input.pid,
		at: input.startedAt,
		caps: BRIDGE_CAPABILITIES,
	};
	labels.set(META_KEY, JSON.stringify(meta));

	const agentById = new Map<string, AgentRecord>();
	for (const agent of input.agents) agentById.set(agent.id, agent);

	for (const agent of input.agents) {
		if (agent.backend !== "in-process" || agent.kind === "workflow-agent" || isTerminal(agent.state)) continue;
		const keyId = sanitizeKeySegment(agent.id, 48);
		if (!keyId) continue;
		const node: HerdrAgentNodePayload = {
			v: PROTOCOL_VERSION,
			s: input.sessionId,
			kind: agent.kind,
			id: agent.id,
			name: clip(agent.name, MAX_NAME_LEN) ?? agent.id,
			role: clip(agent.definitionName, MAX_NAME_LEN) ?? "general-purpose",
			...(clip(agent.description, MAX_DESC_LEN) ? { desc: clip(agent.description, MAX_DESC_LEN) } : {}),
			state: agent.state as Exclude<AgentState, "completed" | "failed" | "stopped">,
			...(agent.parentId ? { parent: agent.parentId } : {}),
			at: agent.startedAt,
			...(agent.idleSince !== undefined ? { idleAt: agent.idleSince } : {}),
			...(clip(agent.activity, MAX_ACTIVITY_LEN) ? { act: clip(agent.activity, MAX_ACTIVITY_LEN) } : {}),
			tools: agent.toolCount,
			tokens: agent.tokenCount,
			...(agent.sessionFile ? { file: agent.sessionFile } : {}),
			...(agent.worktree?.branch ? { wt: clip(agent.worktree.branch, MAX_NAME_LEN) } : {}),
		};
		labels.set(`${NODE_PREFIX}${keyId}`, JSON.stringify(node));
	}

	for (const run of input.workflows) {
		if (isWorkflowFinished(run.state)) continue;
		const parentId = workflowNodeId(run.id);
		const done = run.agents.filter((agent) => agent.state === "completed" || agent.state === "replayed").length;
		const runningAgents = run.agents.filter((agent) => agent.state === "running");
		const tokens = run.agents.reduce((sum, agent) => sum + (agent.tokenCount || 0), 0);
		const stage = clip(activeWorkflowStage(run), MAX_NAME_LEN);
		const wfNode: HerdrWorkflowNodePayload = {
			v: PROTOCOL_VERSION,
			s: input.sessionId,
			kind: "workflow",
			id: parentId,
			runId: run.id,
			name: clip(run.meta.name, MAX_NAME_LEN) ?? run.taskId,
			state: run.state as Exclude<WorkflowState, "completed" | "failed" | "stopped">,
			...(stage ? { stage } : {}),
			done,
			total: run.agents.length,
			running: runningAgents.length,
			at: run.startedAt,
			tokens,
			...(run.directory ? { dir: run.directory } : {}),
		};
		labels.set(`${NODE_PREFIX}${parentId}`, JSON.stringify(wfNode));

		for (const wfAgent of runningAgents) {
			const live = wfAgent.agentId ? agentById.get(wfAgent.agentId) : undefined;
			const nodeId = workflowAgentNodeId(run.id, wfAgent.index);
			const role = clip(wfAgent.options.agentType ?? live?.definitionName, MAX_NAME_LEN);
			const agentStage = clip(wfAgent.phase, MAX_NAME_LEN);
			const act = clip(live?.activity, MAX_ACTIVITY_LEN);
			const wt = clip(wfAgent.worktree?.branch ?? live?.worktree?.branch, MAX_NAME_LEN);
			const file = wfAgent.transcriptFile ?? live?.sessionFile;
			const childNode: HerdrWorkflowAgentNodePayload = {
				v: PROTOCOL_VERSION,
				s: input.sessionId,
				kind: "workflow-agent",
				id: nodeId,
				runId: run.id,
				index: wfAgent.index,
				parent: parentId,
				name: clip(wfAgent.label, MAX_NAME_LEN) ?? `agent-${wfAgent.index}`,
				...(role ? { role } : {}),
				...(agentStage ? { stage: agentStage } : {}),
				state: "running",
				at: wfAgent.startedAt ?? live?.startedAt ?? run.startedAt,
				...(act ? { act } : {}),
				tools: Math.max(wfAgent.toolCount, live?.toolCount ?? 0),
				tokens: Math.max(wfAgent.tokenCount, live?.tokenCount ?? 0),
				...(file ? { file } : {}),
				...(wt ? { wt } : {}),
			};
			labels.set(`${NODE_PREFIX}${nodeId}`, JSON.stringify(childNode));
		}
	}

	return labels;
}

/**
 * Returns true when a label diff contains a lifecycle/structural change that should be
 * flushed promptly, rather than a metrics-only update (activity/tools/tokens/done) that
 * can be throttled.
 */
export function hasStructuralDiff(previous: ReadonlyMap<string, string>, next: ReadonlyMap<string, string>): boolean {
	if (previous.size !== next.size) return true;
	for (const [key, nextRaw] of next) {
		const prevRaw = previous.get(key);
		if (prevRaw === undefined) return true;
		if (prevRaw === nextRaw) continue;
		if (!key.startsWith(NODE_PREFIX)) return true;
		if (isStructuralNodeChange(prevRaw, nextRaw)) return true;
	}
	return false;
}

function isStructuralNodeChange(prevRaw: string, nextRaw: string): boolean {
	try {
		const prev = JSON.parse(prevRaw) as Record<string, unknown>;
		const next = JSON.parse(nextRaw) as Record<string, unknown>;
		for (const field of ["kind", "state", "stage", "parent", "name", "role", "desc", "file", "dir", "wt", "running", "total", "idleAt"]) {
			if (prev[field] !== next[field]) return true;
		}
		return false;
	} catch {
		return true;
	}
}

export function encodeAck(sessionId: string, result: { ok: boolean; message?: string; error?: string }, at = Date.now()): string {
	const payload: HerdrAckPayload = {
		v: PROTOCOL_VERSION,
		s: sessionId,
		ok: result.ok,
		...(clip(result.message, MAX_ACK_TEXT_LEN) ? { message: clip(result.message, MAX_ACK_TEXT_LEN) } : {}),
		...(clip(result.error, MAX_ACK_TEXT_LEN) ? { error: clip(result.error, MAX_ACK_TEXT_LEN) } : {}),
		at,
	};
	return JSON.stringify(payload);
}

const AGENT_ACTIONS = new Set<HerdrCommandAction>(["open", "stop", "interrupt", "message", "dismiss"]);
const WORKFLOW_ACTIONS = new Set<HerdrCommandAction>(["open", "workflow.pause", "workflow.resume", "workflow.stop", "workflow.skip", "workflow.retry"]);
const ALL_ACTIONS = new Set<HerdrCommandAction>([...AGENT_ACTIONS, ...WORKFLOW_ACTIONS]);

export interface ParsedCommandBatch {
	readonly commands: ParsedHerdrCommand[];
	readonly malformedKeys: string[];
}

export function parseCommandLabels(labels: Readonly<Record<string, string>>, sessionId: string): ParsedCommandBatch {
	const commands: ParsedHerdrCommand[] = [];
	const malformedKeys: string[] = [];
	for (const [key, raw] of Object.entries(labels)) {
		if (!key.startsWith(CMD_PREFIX) || !raw) continue;
		const reqId = key.slice(CMD_PREFIX.length);
		if (!/^[A-Za-z0-9_-]{1,64}$/.test(reqId)) {
			malformedKeys.push(key);
			continue;
		}
		let parsed: unknown;
		try { parsed = JSON.parse(raw); }
		catch { malformedKeys.push(key); continue; }
		if (!isRecord(parsed)) { malformedKeys.push(key); continue; }
		// Commands addressed to another session are ignored here; startup reconcile cleans dead ones.
		if (parsed.s !== sessionId) continue;
		if (parsed.v !== PROTOCOL_VERSION || typeof parsed.action !== "string" || !ALL_ACTIONS.has(parsed.action as HerdrCommandAction)) {
			malformedKeys.push(key);
			continue;
		}
		const action = parsed.action as HerdrCommandAction;
		const target = parseTarget(parsed.target, action);
		if (!target) {
			malformedKeys.push(key);
			continue;
		}
		let text: string | undefined;
		if (action === "message") {
			if (typeof parsed.text !== "string" || parsed.text.trim().length === 0 || parsed.text.length > MAX_MESSAGE_LEN) {
				malformedKeys.push(key);
				continue;
			}
			text = parsed.text;
		}
		const at = typeof parsed.at === "number" && Number.isFinite(parsed.at) ? parsed.at : undefined;
		commands.push({ key, reqId, command: { v: PROTOCOL_VERSION, s: sessionId, action, target, ...(text !== undefined ? { text } : {}), ...(at !== undefined ? { at } : {}) } });
	}
	commands.sort((left, right) => (left.command.at ?? 0) - (right.command.at ?? 0) || left.reqId.localeCompare(right.reqId));
	return { commands, malformedKeys };
}

function parseTarget(value: unknown, action: HerdrCommandAction): HerdrCommandTarget | undefined {
	if (!isRecord(value)) return undefined;
	if (value.kind === "agent") {
		if (!AGENT_ACTIONS.has(action) || typeof value.id !== "string" || !value.id.trim()) return undefined;
		return { kind: "agent", id: value.id };
	}
	if (value.kind === "workflow") {
		if (!WORKFLOW_ACTIONS.has(action) || typeof value.runId !== "string" || !value.runId.trim()) return undefined;
		const needsIndex = action === "workflow.skip" || action === "workflow.retry";
		if (value.agentIndex === undefined) {
			return needsIndex ? undefined : { kind: "workflow", runId: value.runId };
		}
		if (typeof value.agentIndex !== "number" || !Number.isSafeInteger(value.agentIndex) || value.agentIndex < 0) return undefined;
		return { kind: "workflow", runId: value.runId, agentIndex: value.agentIndex };
	}
	return undefined;
}

/**
 * Computes stale tachikoma.* keys present on the terminal at session startup: removes old
 * meta/node/ack/cmd entries from prior or crashed sessions while preserving desired keys
 * and fresh commands addressed to the current session.
 */
export function staleKeysOnReconcile(existingLabels: Readonly<Record<string, string>>, desiredKeys: ReadonlySet<string>, sessionId: string): string[] {
	const stale: string[] = [];
	for (const [key, raw] of Object.entries(existingLabels)) {
		if (!key.startsWith(TACHIKOMA_PREFIX)) continue;
		if (desiredKeys.has(key)) continue;
		if (key.startsWith(CMD_PREFIX)) {
			try {
				const parsed: unknown = JSON.parse(raw);
				if (isRecord(parsed) && parsed.s === sessionId) continue;
			} catch { /* Malformed command is stale and should be removed. */ }
		}
		stale.push(key);
	}
	return stale;
}
