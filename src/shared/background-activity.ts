/**
 * Cross-extension coordination of active in-process background work (subagents, forks,
 * non-idle teammates, and running workflows) so the root session's Herdr state reporter
 * keeps reporting "working" until both the main turn and all active background work settle.
 */

export const BACKGROUND_ACTIVITY_EVENT = "pi-tachikoma:background-activity";

export interface BackgroundActivityEvent {
	readonly sessionId: string;
	readonly activeCount: number;
}

interface SessionCounts {
	agents: number;
	workflows: number;
}

const COUNTS_GLOBAL_KEY = Symbol.for("pi-tachikoma:background-activity");
const globals = globalThis as typeof globalThis & { [COUNTS_GLOBAL_KEY]?: Map<string, SessionCounts> };
const sessions = globals[COUNTS_GLOBAL_KEY] ??= new Map<string, SessionCounts>();

export interface BackgroundActivityEmitter {
	emit(channel: string, data: unknown): void;
}

function normalized(count: number): number {
	return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
}

function update(sessionId: string, patch: Partial<SessionCounts>, events?: BackgroundActivityEmitter): void {
	if (!sessionId) return;
	const previous = sessions.get(sessionId);
	const prevTotal = previous ? previous.agents + previous.workflows : 0;
	const next: SessionCounts = {
		agents: patch.agents !== undefined ? normalized(patch.agents) : previous?.agents ?? 0,
		workflows: patch.workflows !== undefined ? normalized(patch.workflows) : previous?.workflows ?? 0,
	};
	const nextTotal = next.agents + next.workflows;
	if (nextTotal === 0) sessions.delete(sessionId);
	else sessions.set(sessionId, next);
	if (nextTotal !== prevTotal) {
		const payload: BackgroundActivityEvent = { sessionId, activeCount: nextTotal };
		events?.emit(BACKGROUND_ACTIVITY_EVENT, payload);
	}
}

export function setBackgroundAgentCount(sessionId: string, count: number, events?: BackgroundActivityEmitter): void {
	update(sessionId, { agents: count }, events);
}

export function setBackgroundWorkflowCount(sessionId: string, count: number, events?: BackgroundActivityEmitter): void {
	update(sessionId, { workflows: count }, events);
}

export function activeBackgroundWorkCount(sessionId: string): number {
	const counts = sessions.get(sessionId);
	return counts ? counts.agents + counts.workflows : 0;
}

export function clearBackgroundActivity(sessionId: string, events?: BackgroundActivityEmitter): void {
	update(sessionId, { agents: 0, workflows: 0 }, events);
}
