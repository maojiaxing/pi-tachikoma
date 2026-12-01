export const TACHIKOMA_PREFIX: string;
export const META_KEY: string;
export const NODE_PREFIX: string;
export const CMD_PREFIX: string;
export const ACK_PREFIX: string;
export const PROTOCOL_VERSION: 1;
export const NODE_MAX_AGE_MS: number;

export interface ParsedTachikomaMeta {
	version: number;
	sessionId: string;
	pid: number;
	startedAt: number;
	caps: string[];
}

export interface ParsedTachikomaNode {
	key: string;
	id: string;
	sessionId: string;
	kind: string;
	name: string;
	role: string;
	desc: string;
	state: string;
	parent?: string;
	startedAt: number;
	idleAt?: number;
	activity: string;
	tools: number;
	tokens: number;
	file?: string;
	dir?: string;
	worktree?: string;
	runId?: string;
	index?: number;
	stage?: string;
	done?: number;
	total?: number;
	running?: number;
}

export interface ParsedTachikomaAck {
	reqId: string;
	ok: boolean;
	message?: string;
	error?: string;
	at: number;
}

export interface ParsedTachikomaTerminal {
	meta: ParsedTachikomaMeta | null;
	nodes: ParsedTachikomaNode[];
	acks: Map<string, ParsedTachikomaAck>;
}

export interface TachikomaTreeRow {
	node: ParsedTachikomaNode;
	lines: string[];
	depth: number;
}

export interface CommandEntry {
	reqId: string;
	key: string;
	value: string;
}

export function formatDuration(ms: number): string;
export function formatTokens(count: number): string;
export function parseTachikomaTerminal(labels: Record<string, string> | null | undefined, now?: number | null): ParsedTachikomaTerminal;
export function buildTachikomaTree(nodes: readonly ParsedTachikomaNode[]): TachikomaTreeRow[];
export function nodeLightStatus(node: Pick<ParsedTachikomaNode, "state">): "working" | "blocked" | "idle";
export function hasActiveNodes(nodes: readonly Pick<ParsedTachikomaNode, "state">[]): boolean;
export function createCommandEntry(
	sessionId: string,
	action: string,
	target: Record<string, unknown>,
	options?: { reqId?: string; text?: string; at?: number },
): CommandEntry;
export function targetForNode(node: ParsedTachikomaNode): Record<string, unknown>;
