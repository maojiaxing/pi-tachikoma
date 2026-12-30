/**
 * Cross-extension structured HUD state bridge between lonewolf and context-meter.
 * Uses globalThis + Symbol.for so both extensions see the same state across reloads,
 * without direct coupling between src/lonewolf and src/hud.
 */

export const LONEWOLF_HUD_EVENT = "pi-tachikoma:lonewolf-hud";

export type EnhancementPhase = "awaiting_task" | "enhancing" | "submitting" | "executing" | "cancelled" | "submission_unconfirmed";
export type GoalLoopStatus = "active" | "paused" | "blocked" | "completed";

export interface LonewolfGoalHud {
	readonly verified: number;
	readonly total: number;
	readonly focus?: string;
	readonly status: GoalLoopStatus;
}

export interface LonewolfHudSnapshot {
	readonly enhancement?: EnhancementPhase;
	readonly goal?: LonewolfGoalHud;
	readonly phase: "running" | "handoff_required" | "handoff_ready";
	readonly chainId: string;
	readonly chainIndex: number;
	readonly turnCount: number;
	readonly maxTurns: number;
	readonly minHandoffTokens: number;
	readonly maxTokens: number;
	readonly waitingForMinTokens: boolean;
}

export interface LonewolfHudEvent {
	readonly sessionId: string;
	readonly snapshot: LonewolfHudSnapshot | undefined;
}

export interface LonewolfHudEmitter {
	emit(channel: string, data: unknown): void;
}

const HUD_GLOBAL_KEY = Symbol.for("pi-tachikoma:lonewolf-hud");
const globals = globalThis as typeof globalThis & {
	[HUD_GLOBAL_KEY]?: Map<string, LonewolfHudSnapshot>;
};
const snapshots = globals[HUD_GLOBAL_KEY] ??= new Map<string, LonewolfHudSnapshot>();

export function setLonewolfHudState(
	sessionId: string,
	snapshot: LonewolfHudSnapshot,
	events?: LonewolfHudEmitter,
): void {
	if (!sessionId) return;
	snapshots.set(sessionId, snapshot);
	const payload: LonewolfHudEvent = { sessionId, snapshot };
	events?.emit(LONEWOLF_HUD_EVENT, payload);
}

export function clearLonewolfHudState(sessionId: string, events?: LonewolfHudEmitter): void {
	if (!sessionId) return;
	const existed = snapshots.delete(sessionId);
	if (existed) {
		const payload: LonewolfHudEvent = { sessionId, snapshot: undefined };
		events?.emit(LONEWOLF_HUD_EVENT, payload);
	}
}

export function getLonewolfHudState(sessionId: string): LonewolfHudSnapshot | undefined {
	if (!sessionId) return undefined;
	return snapshots.get(sessionId);
}
