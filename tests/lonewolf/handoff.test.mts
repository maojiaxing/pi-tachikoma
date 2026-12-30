/** Unit tests for secret redaction, Write-Before-Archive, 4-layer cleanup, truncation, and emergency overflow handoff. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import {
	buildEmergencyOverflowHandoff,
	cleanupAllUnlockedChains,
	cleanupCompletedArchives,
	cleanupExpiredChains,
	collectGitSnapshot,
	commitHandoff,
	redactSecrets,
	truncateGitSection,
} from "../../src/lonewolf/handoff.ts";
import { acquireChainLock, getChainDir, readChainLock, readChainMeta, writeChainMeta } from "../../src/lonewolf/lock.ts";
import { buildKickoffPrompt, renderContinuationPlanMarkdown, renderHandoffMarkdown } from "../../src/lonewolf/messages.ts";
import { createIdleState, DEFAULT_CONFIG } from "../../src/lonewolf/state.ts";

function makeTempDir(t: { after: (fn: () => void) => void }): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-lonewolf-handoff-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
	return dir;
}

test("redactSecrets masks keys, bearer tokens, and credential pairs without false positives", () => {
	const input = [
		"OpenAI: sk-proj-1234567890abcdef12345678",
		"GitHub: ghp_abcdefghijklmnopqrstuvwxyz123456",
		"Google: AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGqe",
		"AWS: AKIAIOSFODNN7EXAMPLE1234",
		"Header: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature",
		'Config: password="super_secret_password" api_key=my_secret_api_val_99',
		"Benign IDs: task-123, chain-abc-1234, token: 150000, max_tokens: 150000",
		"Benign flags: password: true, secret: null, api_key: 42",
	].join("\n");

	const redacted = redactSecrets(input);
	assert.doesNotMatch(redacted, /sk-proj-1234/);
	assert.doesNotMatch(redacted, /ghp_abcdef/);
	assert.doesNotMatch(redacted, /AIzaSyDaGm/);
	assert.doesNotMatch(redacted, /AKIAIOSFOD/);
	assert.doesNotMatch(redacted, /eyJhbGciOi/);
	assert.doesNotMatch(redacted, /super_secret_password/);
	assert.doesNotMatch(redacted, /my_secret_api_val_99/);

	assert.match(redacted, /\[REDACTED_KEY\]/);
	assert.match(redacted, /Bearer \[REDACTED_TOKEN\]/);
	assert.match(redacted, /password="\[REDACTED\]"/);
	assert.match(redacted, /api_key=\[REDACTED\]/);

	// Verify no false positives
	assert.match(redacted, /task-123/);
	assert.match(redacted, /token: 150000/);
	assert.match(redacted, /max_tokens: 150000/);
	assert.match(redacted, /password: true/);
	assert.match(redacted, /secret: null/);
	assert.match(redacted, /api_key: 42/);
});

test("truncateGitSection enforces 40 lines and 3KB caps", () => {
	const fiftyLines = Array.from({ length: 50 }, (_, i) => `M src/file-${i + 1}.ts`).join("\n");
	const byLines = truncateGitSection(fiftyLines);
	assert.match(byLines, /\.\.\. \(truncated 10 more lines\)$/);
	assert.equal(byLines.split("\n").length, 41);

	const wideLines = Array.from({ length: 20 }, (_, i) => `M ${"x".repeat(300)}-${i}.ts`).join("\n");
	const byBytes = truncateGitSection(wideLines, 40, 1024);
	assert.match(byBytes, /\.\.\. \(truncated \d+ more lines\)$/);
	assert.ok(Buffer.byteLength(byBytes, "utf8") < 1100);
});

test("buildKickoffPrompt produces a concise pointer-first kickoff with optional goal and overflow tag", () => {
	const short = buildKickoffPrompt({
		chainId: "demo-1111",
		nextChainIndex: 2,
		handoffPath: "/tmp/h1.md",
		nextSessionFocus: "Verify G2 tests",
		goalSummary: "1/2 verified (remaining: G2)",
	});
	assert.match(short, /^\[LONEWOLF CONTINUATION — Chain #2 \(demo-1111\)\]/);
	assert.match(short, /Handoff: `\/tmp\/h1\.md`/);
	assert.match(short, /Focus: Verify G2 tests/);
	assert.match(short, /Goal: 1\/2 verified/);
	assert.ok(Buffer.byteLength(short, "utf8") < 600);

	const overflow = buildKickoffPrompt({
		chainId: "demo-1111",
		nextChainIndex: 3,
		handoffPath: "/tmp/h2.md",
		nextSessionFocus: "Recover state",
		isEmergencyOverflow: true,
	});
	assert.match(overflow, /\[EMERGENCY OVERFLOW FALLBACK\]/);
	assert.ok(Buffer.byteLength(overflow, "utf8") < 600);
});

test("commitHandoff implements Write-Before-Archive, rolling keepLast retention, and completion unlock", (t) => {
	const root = makeTempDir(t);
	const chainId = "wba-chain-1234";
	const config = { ...DEFAULT_CONFIG, keepLast: 2 };
	acquireChainLock(root, chainId, "sess-1", process.pid);

	// Write 4 sequential handoffs: chain root always keeps only latest, archive keeps at most 2.
	for (let i = 1; i <= 4; i++) {
		const res = commitHandoff({
			handoffRoot: root,
			chainId,
			chainIndex: i,
			nextSessionFocus: `Focus ${i} with sk-proj-1234567890abcdef1234`,
			markdown: `# Handoff ${i}\nsecret=my_top_secret_val_${i}\n`,
			config,
			isTaskComplete: false,
		});
		assert.equal(existsSync(res.handoffPath), true);
		const content = readFileSync(res.handoffPath, "utf8");
		assert.doesNotMatch(content, /my_top_secret_val/);
		assert.match(content, /\[REDACTED\]/);
	}

	const chainDir = getChainDir(root, chainId);
	const rootHandoffs = readdirSync(chainDir).filter((f) => /^handoff-\d+\.md$/.test(f));
	assert.deepEqual(rootHandoffs, ["handoff-004.md"]);

	const archived = readdirSync(join(chainDir, "archive")).filter((f) => f.endsWith(".md"));
	assert.equal(archived.length, 2, "keepLast=2 should retain exactly 2 archived handoffs");

	const meta = readChainMeta(root, chainId);
	assert.equal(meta?.status, "pending");
	assert.doesNotMatch(meta?.nextSessionFocus ?? "", /sk-proj-1234/);
	assert.ok(readChainLock(root, chainId), "non-complete handoff keeps active.lock");

	// Final completion marks completed and releases active.lock
	commitHandoff({
		handoffRoot: root,
		chainId,
		chainIndex: 5,
		nextSessionFocus: "Done",
		markdown: "# Final\n",
		config,
		isTaskComplete: true,
	});
	assert.equal(readChainMeta(root, chainId)?.status, "completed");
	assert.equal(readChainLock(root, chainId), undefined);
});

test("4-layer cleanup respects pending and live-locked chain protections", (t) => {
	const root = makeTempDir(t);
	const now = Date.now();
	const oldIso = new Date(now - 10 * 86_400_000).toISOString();
	const oldDate = new Date(now - 10 * 86_400_000);

	// 1. Expired completed & stopped chains (unlocked) -> removed by TTL
	const expiredCompleted = "expired-done-1111";
	writeChainMeta(root, expiredCompleted, { status: "completed", chainIndex: 1, config: DEFAULT_CONFIG, updatedAt: oldIso });
	const expiredStopped = "expired-stop-1112";
	writeChainMeta(root, expiredStopped, { status: "stopped", chainIndex: 1, config: DEFAULT_CONFIG, updatedAt: oldIso });

	// 2. Expired pending chain (unlocked) -> MUST be preserved by TTL and default clean
	const oldPending = "old-pending-2222";
	const pendingFile = join(getChainDir(root, oldPending), "handoff-001.md");
	mkdirSync(join(getChainDir(root, oldPending), "archive"), { recursive: true });
	writeFileSync(pendingFile, "# pending\n");
	writeFileSync(join(getChainDir(root, oldPending), "archive", "handoff-000.md"), "# old arch\n");
	writeChainMeta(root, oldPending, {
		status: "pending",
		handoffPath: pendingFile,
		chainIndex: 1,
		config: DEFAULT_CONFIG,
		updatedAt: oldIso,
	});

	// 3. Active live-locked chain -> MUST be preserved by TTL, clean, and clean --all
	const lockedChain = "locked-live-3333";
	mkdirSync(join(getChainDir(root, lockedChain), "archive"), { recursive: true });
	const lockedArch = join(getChainDir(root, lockedChain), "archive", "handoff-001.md");
	writeFileSync(lockedArch, "# locked arch\n");
	utimesSync(lockedArch, oldDate, oldDate);
	writeChainMeta(root, lockedChain, { status: "active", chainIndex: 2, config: DEFAULT_CONFIG, updatedAt: oldIso });
	acquireChainLock(root, lockedChain, "sess-live", process.pid);

	// 4. Recent completed chain with archive -> TTL keeps dir, default clean removes archive
	const recentCompleted = "recent-done-4444";
	mkdirSync(join(getChainDir(root, recentCompleted), "archive"), { recursive: true });
	writeFileSync(join(getChainDir(root, recentCompleted), "archive", "handoff-001.md"), "# arch\n");
	writeChainMeta(root, recentCompleted, {
		status: "completed",
		chainIndex: 1,
		config: DEFAULT_CONFIG,
		updatedAt: new Date(now).toISOString(),
	});

	const ttl = cleanupExpiredChains(root, 7, now);
	assert.equal(ttl.removedChains, 2);
	assert.equal(existsSync(getChainDir(root, expiredCompleted)), false);
	assert.equal(existsSync(getChainDir(root, expiredStopped)), false);
	assert.equal(existsSync(getChainDir(root, oldPending)), true);
	assert.equal(existsSync(getChainDir(root, lockedChain)), true);
	assert.equal(existsSync(getChainDir(root, recentCompleted)), true);

	const defaultClean = cleanupCompletedArchives(root);
	assert.equal(defaultClean.removedArchives, 1);
	assert.equal(defaultClean.skippedLocked, 1);
	assert.equal(existsSync(join(getChainDir(root, oldPending), "archive", "handoff-000.md")), true);

	const allClean = cleanupAllUnlockedChains(root);
	assert.equal(allClean.removedChains, 2); // oldPending + recentCompleted
	assert.equal(allClean.skippedLocked, 1); // lockedChain preserved
	assert.equal(existsSync(getChainDir(root, lockedChain)), true);
	assert.equal(existsSync(join(root, "chains", ".tachikoma-lock.sqlite")), true);
});

test("buildEmergencyOverflowHandoff extracts bounded summaries, omits thinking, respects abort signal", async (t) => {
	const root = makeTempDir(t);
	const state = createIdleState(DEFAULT_CONFIG);
	state.enabled = true;
	state.phase = "running";
	state.chainId = "overflow-test-1234";
	state.enhancement = { phase: "executing", u1: "m1", a1: "draft", u2: "echo" };
	state.chainIndex = 2;

	const makeMsg = (id: string, message: unknown): SessionEntry => ({
		type: "message",
		id,
		parentId: null,
		timestamp: new Date().toISOString(),
		message: message as never,
	});

	const entries: SessionEntry[] = [
		makeMsg("m0", { role: "user", content: "Old message that should be dropped when >6 messages exist" }),
		makeMsg("m1", { role: "user", content: "Investigate auth bug with sk-proj-1234567890abcdef123456" }),
		makeMsg("draft", { role: "assistant", content: "generated authorization" }),
		makeMsg("echo", { role: "user", content: "generated authorization" }),
		makeMsg("m2", {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "SECRET_THINKING_MUST_NOT_APPEAR" },
				{ type: "text", text: "Checked src/auth.ts and found token refresh race." },
			],
		}),
		makeMsg("m3", { role: "toolResult", toolName: "read", isError: false, content: [{ type: "text", text: "HUGE_FILE_DUMP".repeat(100) }] }),
		makeMsg("m4", { role: "toolResult", toolName: "bash", isError: true, content: [{ type: "text", text: "Error: test failed at line 42" }] }),
		makeMsg("m5", { role: "user", content: "A".repeat(800) }),
		makeMsg("m6", { role: "assistant", content: [{ type: "text", text: "Fixing test now." }] }),
	];

	let capturedTimeout: number | undefined;
	let capturedSignal: AbortSignal | undefined;
	const fakePi = {
		async exec(_cmd: string, args: string[], opts?: { timeout?: number; signal?: AbortSignal }) {
			capturedTimeout = opts?.timeout;
			capturedSignal = opts?.signal;
			if (args.includes("--is-inside-work-tree")) return { stdout: "true\n", stderr: "", code: 0, killed: false, truncated: false };
			if (args.includes("--abbrev-ref")) return { stdout: "main\n", stderr: "", code: 0, killed: false, truncated: false };
			if (args.includes("--short") && args.includes("HEAD")) return { stdout: "abc1234\n", stderr: "", code: 0, killed: false, truncated: false };
			if (args.includes("status")) return { stdout: " M src/auth.ts\n", stderr: "", code: 0, killed: false, truncated: false };
			return { stdout: " src/auth.ts | 4 ++--\n", stderr: "", code: 0, killed: false, truncated: false };
		},
	};
	const controller = new AbortController();
	const fakeCtx = {
		cwd: root,
		sessionManager: { getSessionFile: () => undefined },
	} as never;

	const result = await buildEmergencyOverflowHandoff(fakePi, fakeCtx, state, root, entries, controller.signal);
	assert.equal(capturedTimeout, 2000);
	assert.equal(capturedSignal, controller.signal);

	const markdown = readFileSync(result.handoffPath, "utf8");
	assert.match(markdown, /\[EMERGENCY OVERFLOW FALLBACK\]/);
	assert.match(markdown, /Source Session:\*\* `\(in-memory\)`/);
	assert.doesNotMatch(markdown, /SECRET_THINKING_MUST_NOT_APPEAR|generated authorization/);
	assert.match(markdown, /Verify the original user request/);
	assert.doesNotMatch(markdown, /HUGE_FILE_DUMP/);
	assert.doesNotMatch(markdown, /sk-proj-1234/);
	assert.match(markdown, /\[REDACTED_KEY\]/);
	assert.match(markdown, /\[toolResult:bash ERROR\] Error: test failed at line 42/);
	assert.match(markdown, /## 7\. Git State Snapshot/);

	// Aborted signal skips git snapshot cleanly
	controller.abort();
	const abortedSnap = await collectGitSnapshot(fakePi, root, { signal: controller.signal });
	assert.equal(abortedSnap, undefined);
});

test("renderHandoffMarkdown and renderContinuationPlanMarkdown normalize milestone taskChecklist markers", () => {
	const handoff = renderHandoffMarkdown({
		chainId: "checklist-1234",
		chainIndex: 1,
		createdAt: "2026-12-29T00:00:00.000Z",
		triggerReason: "Manual handoff",
		sourceSession: "sess-1",
		nextSessionFocus: "Finish step 2",
		taskChecklist: [
			"- [X] Phase 1 complete",
			"[~] Phase 2 in progress",
			"Phase 3 pending without checkbox",
			"[!] Blocked on schema confirmation",
		],
		verifiedState: ["Phase 1 verified"],
		uncertaintiesAndBlockers: ["Confirm schema"],
		rejectedAlternatives: [],
		artifactRefs: ["src/a.ts"],
		nextActions: ["Check src/a.ts"],
	});
	assert.match(handoff, /## Task Checklist \(Overall Progress\)/);
	assert.match(handoff, /- \[x\] Phase 1 complete/);
	assert.match(handoff, /- \[~\] Phase 2 in progress/);
	assert.match(handoff, /- \[ \] Phase 3 pending without checkbox/);
	assert.match(handoff, /- \[!\] Blocked on schema confirmation/);
	assert.match(handoff, /## 1\. Verified Current State/);

	const plan = renderContinuationPlanMarkdown({
		taskChecklist: ["[x] Phase 1", "[~] Phase 2", "[ ] Phase 3"],
		verificationFirst: ["Check git diff"],
		scopeAndDoneCriteria: "Complete Phase 2",
		guardrails: ["Do not push"],
		executionSteps: ["Inspect files", "Run tests"],
		emergencyRecovery: true,
	});
	assert.match(plan, /CONSERVATIVE OVERFLOW RECOVERY/);
	assert.match(plan, /Checklist:/);
	assert.match(plan, /- \[x\] Phase 1/);
	assert.match(plan, /Steps:/);
});
