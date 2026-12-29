/** Unit tests for chainId normalization/validation, O_EXCL active.lock, stale lock takeover, and meta locking. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	acquireChainLock,
	ACTIVE_LOCK_FILENAME,
	claimRestoredChain,
	generateChainId,
	getChainDir,
	getChainsDir,
	getHandoffRoot,
	listOtherActiveLocks,
	listPendingChains,
	normalizeChainName,
	readChainLock,
	readChainMeta,
	releaseChainLock,
	updateChainMeta,
	validateChainId,
	writeChainMeta,
} from "../../src/lonewolf/lock.ts";
import { createIdleState, DEFAULT_CONFIG } from "../../src/lonewolf/state.ts";

function makeTempRoot(t: { after: (fn: () => void) => void }): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-lonewolf-lock-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
	return dir;
}

test("normalizeChainName and validateChainId sanitize names and reject path traversal", () => {
	assert.equal(normalizeChainName("Fix Auth / OAuth2!!"), "fix-auth-oauth2");
	assert.equal(normalizeChainName("   ---   "), "task");
	assert.equal(normalizeChainName("a".repeat(50)).length, 32);

	const generated = generateChainId("Refactor SQL");
	assert.match(generated, /^refactor-sql-[0-9a-f]{4}$/);
	assert.equal(validateChainId(generated), true);

	assert.equal(validateChainId("../etc/passwd"), false);
	assert.equal(validateChainId("a/b"), false);
	assert.equal(validateChainId("a\\b"), false);
	assert.equal(validateChainId("UpperCase-1"), false);
	assert.equal(validateChainId("-leading-dash"), false);
	assert.equal(validateChainId(""), false);
	assert.equal(validateChainId("a".repeat(65)), false);
});

test("O_EXCL lock prevents duplicate claim by live PID, allows re-entry by same PID, and reclaims stale locks", (t) => {
	const root = makeTempRoot(t);
	const chainId = "fix-auth-a1b2";

	// Acquire for current live PID
	const first = acquireChainLock(root, chainId, "sess-1", process.pid);
	assert.deepEqual(first, { ok: true });
	assert.equal(readChainLock(root, chainId)?.sessionId, "sess-1");

	// Re-entrant acquire by same PID succeeds and updates sessionId
	const reenter = acquireChainLock(root, chainId, "sess-2", process.pid);
	assert.deepEqual(reenter, { ok: true });
	assert.equal(readChainLock(root, chainId)?.sessionId, "sess-2");

	// Different PID attempting to claim while process.pid is alive must be rejected
	const rival = acquireChainLock(root, chainId, "sess-rival", process.pid + 12345);
	assert.deepEqual(rival, { ok: false, ownerPid: process.pid });

	// Rival PID cannot release our live lock
	assert.equal(releaseChainLock(root, chainId, process.pid + 12345), false);
	assert.ok(readChainLock(root, chainId));

	// Simulate stale lock from a dead PID (99999999 is not a running process)
	const lockPath = join(getChainDir(root, chainId), ACTIVE_LOCK_FILENAME);
	writeFileSync(
		lockPath,
		JSON.stringify({ pid: 99999999, chainId, sessionId: "dead-sess", acquiredAt: new Date().toISOString() }),
	);
	const reclaimed = acquireChainLock(root, chainId, "sess-new", process.pid);
	assert.deepEqual(reclaimed, { ok: true });
	assert.equal(readChainLock(root, chainId)?.pid, process.pid);

	// Corrupt lock file is also safely reclaimed
	writeFileSync(lockPath, "{not-json");
	assert.deepEqual(acquireChainLock(root, chainId, "sess-corrupt", process.pid), { ok: true });

	// Owner releases lock cleanly
	assert.equal(releaseChainLock(root, chainId, process.pid), true);
	assert.equal(readChainLock(root, chainId), undefined);
});

test("a legacy handoff belongs only to the branch that started the following segment", (t) => {
	const root = makeTempRoot(t);
	const chainId = "legacy-handoff";
	const handoffPath = join(getChainDir(root, chainId), "handoff-001.md");
	writeChainMeta(root, chainId, { status: "active", handoffPath, chainIndex: 1, config: DEFAULT_CONFIG, updatedAt: new Date().toISOString() });
	writeFileSync(handoffPath, "handoff");
	const state = { ...createIdleState(), enabled: true, phase: "running" as const, chainId, chainIndex: 1 };
	for (const branch of [state, { ...state, chainIndex: 2, lastHandoffPath: "other" }, { ...state, chainIndex: 3, lastHandoffPath: handoffPath }]) {
		assert.deepEqual(claimRestoredChain(root, "historical", branch), { ok: false, stale: true });
		assert.equal(readChainMeta(root, chainId)?.activeSessionId, undefined);
		assert.equal(readChainLock(root, chainId), undefined);
	}
	assert.ok(claimRestoredChain(root, "current", { ...state, chainIndex: 2, lastHandoffPath: handoffPath }).ok);
	assert.equal(readChainMeta(root, chainId)?.activeSessionId, "current");
	assert.equal(readChainMeta(root, chainId)?.chainIndex, 2);
});

test("only a current active session can upgrade legacy chain metadata", (t) => {
	const root = makeTempRoot(t);
	const chainId = "legacy-1111";
	const state = { ...createIdleState(), enabled: true, phase: "running" as const, chainId, chainIndex: 2 };
	writeChainMeta(root, chainId, { status: "active", chainIndex: 1, config: DEFAULT_CONFIG, updatedAt: new Date().toISOString() });
	assert.ok(claimRestoredChain(root, "current", state).ok);
	assert.equal(readChainMeta(root, chainId)?.chainIndex, 2);
	assert.equal(readChainMeta(root, chainId)?.activeSessionId, "current");
	releaseChainLock(root, chainId);
	assert.equal(claimRestoredChain(root, "current", { ...state, chainIndex: 1 }).ok, false);
	updateChainMeta(root, chainId, meta => meta && { ...meta, status: "completed" });
	assert.equal(claimRestoredChain(root, "current", state).ok, false);
	assert.equal(readChainLock(root, chainId), undefined);
});

test("meta.json transactions place .tachikoma-lock.sqlite in chains/ root, not inside individual chain dirs", (t) => {
	const root = makeTempRoot(t);
	const chainId = "refactor-sql-c3d4";

	writeChainMeta(root, chainId, {
		status: "active",
		chainIndex: 1,
		config: DEFAULT_CONFIG,
		updatedAt: new Date().toISOString(),
	});

	assert.equal(existsSync(join(getChainsDir(root), ".tachikoma-lock.sqlite")), true);
	assert.equal(existsSync(join(getChainDir(root, chainId), ".tachikoma-lock.sqlite")), false);
	assert.equal(readChainMeta(root, chainId)?.status, "active");

	updateChainMeta(root, chainId, (curr) => (curr ? { ...curr, status: "pending", chainIndex: 2 } : undefined));
	assert.equal(readChainMeta(root, chainId)?.status, "pending");
	assert.equal(readChainMeta(root, chainId)?.chainIndex, 2);
});

test("listOtherActiveLocks and listPendingChains isolate chains and filter locked entries", (t) => {
	const root = makeTempRoot(t);
	const chainA = "chain-a-1111";
	const chainB = "chain-b-2222";
	const chainC = "chain-c-3333";

	// chainA: pending and unlocked with valid handoff file
	const handoffA = join(getChainDir(root, chainA), "handoff-001.md");
	mkdirSync(getChainDir(root, chainA), { recursive: true });
	writeFileSync(handoffA, "# Handoff A\n");
	writeChainMeta(root, chainA, {
		status: "pending",
		handoffPath: handoffA,
		chainIndex: 1,
		nextSessionFocus: "Finish A",
		config: DEFAULT_CONFIG,
		updatedAt: "2026-01-01T00:00:00.000Z",
	});

	// chainB: pending but locked by current live PID
	const handoffB = join(getChainDir(root, chainB), "handoff-001.md");
	mkdirSync(getChainDir(root, chainB), { recursive: true });
	writeFileSync(handoffB, "# Handoff B\n");
	writeChainMeta(root, chainB, {
		status: "pending",
		handoffPath: handoffB,
		chainIndex: 2,
		config: DEFAULT_CONFIG,
		updatedAt: "2026-01-02T00:00:00.000Z",
	});
	acquireChainLock(root, chainB, "sess-b", process.pid);

	// chainC: completed
	writeChainMeta(root, chainC, {
		status: "completed",
		chainIndex: 1,
		config: DEFAULT_CONFIG,
		updatedAt: "2026-01-03T00:00:00.000Z",
	});

	const pending = listPendingChains(root);
	assert.deepEqual(pending.map((p) => p.chainId), [chainA]);

	// From another PID's perspective, chainB appears as an active rival lock
	const others = listOtherActiveLocks(root, chainA, process.pid + 1);
	assert.deepEqual(others, [{ chainId: chainB, pid: process.pid }]);
});

test("getHandoffRoot is stable per canonical workspace path", (t) => {
	const workspace = makeTempRoot(t);
	const baseTmp = makeTempRoot(t);
	const r1 = getHandoffRoot(workspace, baseTmp);
	const r2 = getHandoffRoot(join(workspace, "."), baseTmp);
	assert.equal(r1, r2);
	assert.match(r1, /pi-lonewolf[\\/][0-9a-f]{10}$/);
});
