/**
 * Per-chain storage layout, chainId validation, O_EXCL process locks, PID liveness checks,
 * and atomic meta.json transactions backed by shared writeFileAtomic + withFileLock.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeFileAtomic } from "../shared/atomic-file.ts";
import { withFileLock } from "../shared/file-lock.ts";
import type { LonewolfConfig, LonewolfState } from "./state.ts";
import { cloneChainGoal, parseChainGoal, type ChainGoal } from "./goal.ts";

export const CHAIN_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const ACTIVE_LOCK_FILENAME = "active.lock";
export const META_FILENAME = "meta.json";

export type ChainStatus = "active" | "pending" | "completed" | "stopped";

export interface ChainLockPayload {
	readonly pid: number;
	readonly chainId: string;
	readonly sessionId: string;
	readonly acquiredAt: string;
}

export interface ChainMeta {
	status: ChainStatus;
	goal?: ChainGoal;
	goalCorrupt?: boolean;
	consecutiveZeroTurnHandoffs?: number;
	isEmergencyOverflow?: boolean;
	activeSessionId?: string;
	handoffPath?: string;
	chainIndex: number;
	nextSessionFocus?: string;
	config: LonewolfConfig;
	updatedAt: string;
}

export type AcquireLockResult =
	| { readonly ok: true }
	| { readonly ok: false; readonly ownerPid: number };

export function getHandoffRoot(cwd: string, baseTmpDir?: string): string {
	let canonical: string;
	try {
		canonical = realpathSync(cwd);
	} catch {
		canonical = resolve(cwd);
	}
	const repoHash = createHash("sha1").update(canonical).digest("hex").slice(0, 10);
	return join(baseTmpDir ?? tmpdir(), "pi-lonewolf", repoHash);
}

export function getChainsDir(handoffRoot: string): string {
	return join(handoffRoot, "chains");
}

/**
 * Anchor withFileLock at chains/.meta-lock so .tachikoma-lock.sqlite lives once in chains/,
 * never inside individual chain directories (prevents EBUSY/EPERM when removing chains).
 */
export function getMetaLockAnchor(handoffRoot: string): string {
	return join(handoffRoot, "chains", ".meta-lock");
}

export function validateChainId(id: string): boolean {
	return CHAIN_ID_REGEX.test(id);
}

export function getChainDir(handoffRoot: string, chainId: string): string {
	if (!validateChainId(chainId)) {
		throw new Error(`Invalid chainId: ${chainId}`);
	}
	return join(handoffRoot, "chains", chainId);
}

export function normalizeChainName(name?: string): string {
	if (!name) return "task";
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32)
		.replace(/-+$/g, "");
	return slug.length > 0 ? slug : "task";
}

export function generateChainId(name?: string): string {
	const prefix = normalizeChainName(name);
	const suffix = randomBytes(2).toString("hex");
	return `${prefix}-${suffix}`;
}

/** Reserve a new directory: an unlocked chain may still belong to a resumable session. */
export function reserveChainId(handoffRoot: string, name?: string): string {
	mkdirSync(getChainsDir(handoffRoot), { recursive: true });
	for (let attempt = 0; attempt < 8; attempt++) {
		const chainId = generateChainId(name);
		try {
			mkdirSync(getChainDir(handoffRoot, chainId));
			return chainId;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
	throw new Error("Could not allocate a new Lonewolf chain ID");
}

export function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException | undefined)?.code;
		return code === "EPERM";
	}
}

export function readChainLock(handoffRoot: string, chainId: string): ChainLockPayload | undefined {
	if (!validateChainId(chainId)) return undefined;
	const lockPath = join(getChainDir(handoffRoot, chainId), ACTIVE_LOCK_FILENAME);
	if (!existsSync(lockPath)) return undefined;
	try {
		const raw = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<ChainLockPayload>;
		if (
			typeof raw.pid === "number" &&
			Number.isInteger(raw.pid) &&
			raw.pid > 0 &&
			typeof raw.chainId === "string" &&
			typeof raw.sessionId === "string" &&
			typeof raw.acquiredAt === "string"
		) {
			return {
				pid: raw.pid,
				chainId: raw.chainId,
				sessionId: raw.sessionId,
				acquiredAt: raw.acquiredAt,
			};
		}
	} catch {
		// Corrupt or partially written lock file.
	}
	return undefined;
}

export function hasLiveChainLock(handoffRoot: string, chainId: string): boolean {
	const lock = readChainLock(handoffRoot, chainId);
	return lock !== undefined && isPidAlive(lock.pid);
}

export function acquireChainLock(
	handoffRoot: string,
	chainId: string,
	sessionId: string,
	pid = process.pid,
): AcquireLockResult {
	const chainDir = getChainDir(handoffRoot, chainId);
	mkdirSync(chainDir, { recursive: true });
	const lockPath = join(chainDir, ACTIVE_LOCK_FILENAME);
	const payload: ChainLockPayload = {
		pid,
		chainId,
		sessionId,
		acquiredAt: new Date().toISOString(),
	};
	const serialized = JSON.stringify(payload, null, 2) + "\n";

	for (let attempt = 0; attempt < 4; attempt++) {
		try {
			writeFileSync(lockPath, serialized, { flag: "wx", encoding: "utf8", mode: 0o600 });
			return { ok: true };
		} catch (error) {
			if ((error as NodeJS.ErrnoException | undefined)?.code !== "EEXIST") throw error;
			const existing = readChainLock(handoffRoot, chainId);
			if (existing && existing.pid === pid) {
				writeFileAtomic(lockPath, serialized);
				return { ok: true };
			}
			if (existing && isPidAlive(existing.pid)) {
				return { ok: false, ownerPid: existing.pid };
			}
			// Dead PID or corrupt lock: unlink and retry O_EXCL race so only one claimant wins.
			try {
				unlinkSync(lockPath);
			} catch (unlinkError) {
				if ((unlinkError as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
					return { ok: false, ownerPid: existing?.pid ?? 0 };
				}
			}
		}
	}

	const owner = readChainLock(handoffRoot, chainId);
	return { ok: false, ownerPid: owner?.pid ?? 0 };
}

/** A restore may re-enter its own lock, but only a new handoff may transfer it to another session. */
export function claimRestoredChain(
	root: string,
	sessionId: string,
	state: LonewolfState,
): AcquireLockResult | { ok: false; stale: true } {
	const { chainId, chainIndex, phase, lastHandoffPath } = state;
	if (!chainId || !validateChainId(chainId) || !existsSync(getChainDir(root, chainId))) {
		return { ok: false, stale: true };
	}
	const lock = readChainLock(root, chainId);
	if (lock?.pid === process.pid && lock.sessionId !== sessionId) return { ok: false, stale: true };
	const result = acquireChainLock(root, chainId, sessionId);
	if (!result.ok) return result;

	// Validate after taking the lock: a concurrent handoff may have advanced the chain.
	const meta = readChainMeta(root, chainId);
	const ready = phase === "handoff_ready";
	// Legacy active metadata names the handoff that started the *next* segment.
	const legacyHandoff = meta?.status === "active" && !meta.activeSessionId && meta.handoffPath;
	if (
		!meta || meta.status === "completed" || meta.status === "stopped" || meta.chainIndex > chainIndex ||
		(meta.activeSessionId && meta.activeSessionId !== sessionId) ||
		(legacyHandoff && (lastHandoffPath !== legacyHandoff || chainIndex !== meta.chainIndex + 1)) ||
		ready !== (meta.status === "pending") ||
		(ready && (chainIndex !== meta.chainIndex || !lastHandoffPath || meta.handoffPath !== lastHandoffPath || !existsSync(lastHandoffPath)))
	) {
		releaseChainLock(root, chainId);
		return { ok: false, stale: true };
	}
	// Older handoffs left active metadata at the previous segment until the next handoff.
	if (meta.status === "active" && sessionId && (!meta.activeSessionId || meta.chainIndex < chainIndex)) {
		try {
			writeChainMeta(root, chainId, { ...meta, activeSessionId: sessionId, chainIndex, updatedAt: new Date().toISOString() });
		} catch (error) {
			releaseChainLock(root, chainId);
			throw error;
		}
	}
	return result;
}

export function releaseChainLock(
	handoffRoot: string,
	chainId: string,
	pid = process.pid,
): boolean {
	if (!validateChainId(chainId)) return false;
	const lockPath = join(getChainDir(handoffRoot, chainId), ACTIVE_LOCK_FILENAME);
	if (!existsSync(lockPath)) return false;
	const existing = readChainLock(handoffRoot, chainId);
	if (existing && existing.pid !== pid && isPidAlive(existing.pid)) {
		return false;
	}
	try {
		unlinkSync(lockPath);
		return true;
	} catch {
		return false;
	}
}

export function listAllChainDirs(handoffRoot: string): string[] {
	const chainsDir = getChainsDir(handoffRoot);
	if (!existsSync(chainsDir)) return [];
	try {
		return readdirSync(chainsDir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && validateChainId(entry.name))
			.map((entry) => entry.name)
			.sort();
	} catch {
		return [];
	}
}

export function listOtherActiveLocks(
	handoffRoot: string,
	excludeChainId?: string,
	currentPid = process.pid,
): Array<{ chainId: string; pid: number }> {
	const results: Array<{ chainId: string; pid: number }> = [];
	for (const chainId of listAllChainDirs(handoffRoot)) {
		if (chainId === excludeChainId) continue;
		const lock = readChainLock(handoffRoot, chainId);
		if (lock && lock.pid !== currentPid && isPidAlive(lock.pid)) {
			results.push({ chainId, pid: lock.pid });
		}
	}
	return results;
}

export function readChainMeta(handoffRoot: string, chainId: string): ChainMeta | undefined {
	if (!validateChainId(chainId)) return undefined;
	const metaPath = join(getChainDir(handoffRoot, chainId), META_FILENAME);
	if (!existsSync(metaPath)) return undefined;
	try {
		const raw = JSON.parse(readFileSync(metaPath, "utf8")) as Partial<ChainMeta>;
		if (
			(raw.status === "active" || raw.status === "pending" || raw.status === "completed" || raw.status === "stopped") &&
			typeof raw.chainIndex === "number" &&
			typeof raw.updatedAt === "string" &&
			raw.config &&
			typeof raw.config === "object"
		) {
			const parsedGoal = parseChainGoal(raw.goal);
			const meta: ChainMeta = {
				status: raw.status,
				...(parsedGoal.ok ? { goal: cloneChainGoal(parsedGoal.goal) } : {}),
				...(raw.goalCorrupt === true || (!parsedGoal.ok && parsedGoal.present) ? { goalCorrupt: true } : {}),
				...(typeof raw.consecutiveZeroTurnHandoffs === "number" &&
				Number.isInteger(raw.consecutiveZeroTurnHandoffs) &&
				raw.consecutiveZeroTurnHandoffs > 0
					? { consecutiveZeroTurnHandoffs: raw.consecutiveZeroTurnHandoffs }
					: {}),
				...(raw.isEmergencyOverflow === true ? { isEmergencyOverflow: true } : {}),
				...(typeof raw.activeSessionId === "string" ? { activeSessionId: raw.activeSessionId } : {}),
				...(typeof raw.handoffPath === "string" ? { handoffPath: raw.handoffPath } : {}),
				chainIndex: raw.chainIndex,
				...(typeof raw.nextSessionFocus === "string" ? { nextSessionFocus: raw.nextSessionFocus } : {}),
				config: raw.config,
				updatedAt: raw.updatedAt,
			};
			return meta;
		}
	} catch {
		// Corrupt or unreadable meta file.
	}
	return undefined;
}

export function writeChainMeta(handoffRoot: string, chainId: string, meta: ChainMeta): void {
	const chainDir = getChainDir(handoffRoot, chainId);
	const metaPath = join(chainDir, META_FILENAME);
	withFileLock(getMetaLockAnchor(handoffRoot), () => {
		writeFileAtomic(metaPath, JSON.stringify(meta, null, 2) + "\n");
	});
}

export function updateChainMeta(
	handoffRoot: string,
	chainId: string,
	updater: (current: ChainMeta | undefined) => ChainMeta | undefined,
): ChainMeta | undefined {
	const chainDir = getChainDir(handoffRoot, chainId);
	const metaPath = join(chainDir, META_FILENAME);
	return withFileLock(getMetaLockAnchor(handoffRoot), () => {
		const current = readChainMeta(handoffRoot, chainId);
		const next = updater(current);
		if (next) {
			writeFileAtomic(metaPath, JSON.stringify(next, null, 2) + "\n");
		}
		return next;
	});
}

export function listPendingChains(handoffRoot: string): Array<{ chainId: string; meta: ChainMeta }> {
	const pending: Array<{ chainId: string; meta: ChainMeta }> = [];
	for (const chainId of listAllChainDirs(handoffRoot)) {
		if (hasLiveChainLock(handoffRoot, chainId)) continue;
		const meta = readChainMeta(handoffRoot, chainId);
		if (!meta || meta.status !== "pending") continue;
		if (!meta.handoffPath || !existsSync(meta.handoffPath)) continue;
		pending.push({ chainId, meta });
	}
	pending.sort((a, b) => Date.parse(b.meta.updatedAt) - Date.parse(a.meta.updatedAt));
	return pending;
}
