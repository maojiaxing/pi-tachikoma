/**
 * The agents of one parent conversation: identity, state and lineage.
 * State is kept on globalThis because /reload replaces this module while agents keep running.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../../shared/atomic-file.ts";
import type { AgentEvent, AgentHandle, AgentOutcome, AgentRecord, AgentSpec, AgentState, BackendKind } from "../contracts.ts";

const SUITES_GLOBAL_KEY = "__piTachikomaAgentSuites";
const TERMINAL_STATES: readonly AgentState[] = ["completed", "failed", "stopped"];

export interface SuiteState {
	sessionId: string;
	records: Map<string, AgentRecord>;
	handles: Map<string, AgentHandle>;
	/** An unversioned cancel can only safely address a first run, even across /reload. */
	resumedHandles?: WeakSet<AgentHandle>;
	/** Bound by the suite currently loaded. Handles attached before a reload report through these. */
	onSettled?: (agentId: string, outcome: AgentOutcome) => void;
	onChange?: () => void;
	onIdle?: (record: AgentRecord, text: string) => void;
	pendingIdle?: Array<[AgentRecord, string]>;
	/** Outcomes that arrived while no suite was bound, such as during /reload. */
	unsettled: Array<[agentId: string, outcome: AgentOutcome]>;
}

const globalState = globalThis as typeof globalThis & { [SUITES_GLOBAL_KEY]?: Map<string, SuiteState> };
const suites = globalState[SUITES_GLOBAL_KEY] ??= new Map<string, SuiteState>();

export function suiteStateFor(sessionId: string): SuiteState {
	let state = suites.get(sessionId);
	if (!state) {
		state = { sessionId, records: new Map(), handles: new Map(), unsettled: [] };
		suites.set(sessionId, state);
	}
	return state;
}

/** Forgets a conversation that has no agent left to track. */
export function releaseSuiteState(sessionId: string): void {
	const state = suites.get(sessionId);
	if (state && !state.handles.size) suites.delete(sessionId);
}

export function isTerminal(state: AgentState): boolean {
	return TERMINAL_STATES.includes(state);
}

export function metadataFile(record: Pick<AgentRecord, "directory" | "id">): string {
	return join(record.directory, `agent-${record.id}.meta.json`);
}

export class AgentRegistry {
	readonly state: SuiteState;

	constructor(state: SuiteState) {
		this.state = state;
	}

	/** Makes this suite the receiver of outcomes and changes, and hands it what arrived in between. */
	bind(onSettled: (agentId: string, outcome: AgentOutcome) => void, onChange: () => void, onIdle?: (record: AgentRecord, text: string) => void): void {
		this.state.onSettled = onSettled;
		this.state.onChange = onChange;
		this.state.onIdle = onIdle;
		if (onIdle) for (const [record, text] of this.state.pendingIdle?.splice(0) ?? []) onIdle(record, text);
		for (const [agentId, outcome] of this.state.unsettled.splice(0)) onSettled(agentId, outcome);
	}

	unbind(): void {
		this.state.onSettled = undefined;
		this.state.onChange = undefined;
		this.state.onIdle = undefined;
	}

	newId(): string {
		for (;;) {
			const id = randomUUID().slice(0, 8);
			if (!this.state.records.has(id)) return id;
		}
	}

	/** A name addresses one agent at a time, so it cannot be given out while its holder is still running. */
	assertNameFree(name: string): void {
		const holder = this.list().find((record) => record.name === name && !isTerminal(record.state));
		if (holder) throw new Error(`An agent named "${name}" (${holder.id}) is still running. Message it with SendMessage, or choose another name.`);
	}

	create(spec: AgentSpec, backend: BackendKind, foreground: boolean): AgentRecord {
		const record: AgentRecord = {
			version: 1, id: spec.id, runId: randomUUID(), name: spec.name, kind: spec.kind, backend, definitionName: spec.definitionName, description: spec.description,
			model: spec.model, thinkingLevel: spec.thinkingLevel, tools: spec.tools, cwd: spec.cwd, depth: spec.depth, maxDepth: spec.maxDepth, parentId: spec.parentId,
			maxTurns: spec.maxTurns, omitContextFiles: spec.omitContextFiles, skills: spec.skills, worktree: spec.worktree, team: spec.team, outputSchema: spec.outputSchema, mcp: spec.mcp,
			forkSystemPrompt: spec.forkContext?.systemPrompt, instructions: spec.instructions, projectTrusted: spec.projectTrusted, color: spec.color, directory: spec.directory,
			outputFile: join(spec.directory, `agent-${spec.id}.output.md`), state: "starting", startedAt: Date.now(), foreground, toolCount: 0, tokenCount: 0,
		};
		this.state.records.set(record.id, record);
		this.persist(record);
		this.state.onChange?.();
		return record;
	}

	/** Binds a running agent to its record. Listeners reach the current suite through the shared state, not through this instance. */
	attach(record: AgentRecord, handle: AgentHandle, parentSignal?: AbortSignal): void {
		const state = this.state;
		state.handles.set(record.id, handle);
		handle.onEvent((event) => {
			if (state.handles.get(record.id) !== handle || event.type === "progress") return;
			applyEvent(record, event);
			if (event.type === "idle") {
				if (state.onIdle) state.onIdle(record, event.text);
				else (state.pendingIdle ??= []).push([record, event.text]);
			}
			this.persist(record);
			state.onChange?.();
		});
		const settle = (outcome: AgentOutcome): void => {
			if (state.handles.get(record.id) !== handle) return;
			state.handles.delete(record.id);
			if (outcome.status === "stopped" && parentSignal?.aborted && !record.delivered) record.cancelledByParent = true;
			if (state.onSettled) state.onSettled(record.id, outcome);
			else state.unsettled.push([record.id, outcome]);
		};
		handle.settled.then(settle, (error: unknown) => settle({ status: "failed", text: "", error: error instanceof Error ? error.message : String(error) }));
	}

	get(agentId: string): AgentRecord | undefined {
		return this.state.records.get(agentId);
	}

	handle(agentId: string): AgentHandle | undefined {
		return this.state.handles.get(agentId);
	}

	list(): AgentRecord[] {
		return [...this.state.records.values()];
	}

	runningCount(): number {
		return this.list().filter((record) => !isTerminal(record.state)).length;
	}

	/** An id always wins. A name reaches its running holder, or else the most recent agent that carried it. */
	find(target: string): AgentRecord {
		const byId = this.state.records.get(target);
		if (byId) return byId;
		const named = this.list().filter((record) => record.name === target).sort((left, right) => right.startedAt - left.startedAt);
		const running = named.filter((record) => !isTerminal(record.state));
		if (running.length > 1) throw new Error(`Several running agents are named "${target}": ${running.map((record) => record.id).join(", ")}. Address one by id.`);
		const found = running[0] ?? named[0];
		if (!found) {
			const known = this.list().filter((record) => !isTerminal(record.state)).map((record) => `${record.name} (${record.id}): ${record.description}`);
			throw new Error(`No agent with id or name "${target}".${known.length ? ` Running agents: ${known.join("; ")}` : " No agent is running."}`);
		}
		return found;
	}

	update(record: AgentRecord, patch: Partial<AgentRecord>): void {
		Object.assign(record, patch);
		this.persist(record);
		this.state.onChange?.();
	}

	remove(agentId: string): void {
		if (this.state.handles.has(agentId)) return;
		const record = this.state.records.get(agentId);
		if (record) rmSync(metadataFile(record), { force: true });
		this.state.records.delete(agentId);
		this.state.onChange?.();
	}

	persist(record: AgentRecord): void {
		try { writeFileAtomic(metadataFile(record), JSON.stringify(record)); }
		catch { /* Metadata is a convenience for later inspection; the run itself does not depend on it. */ }
	}
}

function applyEvent(record: AgentRecord, event: AgentEvent): void {
	if (event.type === "state") {
		if (!isTerminal(record.state)) record.state = event.state;
		if (event.state !== "idle") record.idleSince = undefined;
	} else if (event.type === "idle") {
		record.state = "idle";
		record.idleSince = Date.now();
		record.activity = undefined;
	} else if (event.type === "activity") {
		record.activity = event.activity || undefined;
	} else if (event.type === "tool") {
		record.toolCount++;
	} else if (event.type === "usage") {
		record.tokenCount = event.tokenCount;
		if (event.toolCount !== undefined) record.toolCount = event.toolCount;
	} else if (event.type === "session") {
		record.sessionFile = event.sessionFile;
	} else if (event.type === "configuration") {
		if (event.model !== undefined) record.model = event.model;
		if (event.thinkingLevel !== undefined) record.thinkingLevel = event.thinkingLevel;
	}
}
