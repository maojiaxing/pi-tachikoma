/** Unit tests for ChainGoal schema, validation, redaction, shared merging, completion checks, and handoff indexing. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	applyGoalUpdates,
	createChainGoal,
	downgradeGoalForOverflow,
	evaluateGoalCompletion,
	fitsGoalByteLimit,
	GOAL_LIMITS,
	MAX_GOAL_BYTES,
	MAX_GOAL_CRITERIA,
	MAX_LAST_NUDGE_ANCHOR_ID_CHARS,
	normalizeNudgeAnchorId,
	parseChainGoal,
	renderGoalMarkdown,
	renderGoalSection,
	summarizeGoalForHud,
	summarizeGoalOneLine,
	validateFocusCriteria,
} from "../../src/lonewolf/goal.ts";
import {
	buildPlanningHandoffContext,
	indexHandoffSections,
	resolveTrustedHandoffPath,
} from "../../src/lonewolf/handoff.ts";
import { getChainDir } from "../../src/lonewolf/lock.ts";

function makeDraft() {
	return {
		objective: "Fix Chinese filename garbling in CSV export and add regression tests",
		acceptanceCriteria: [
			"Exported archive preserves UTF-8 Chinese filename",
			"Regression test covers Chinese filename export and passes",
		],
		constraints: ["Do not commit or push"],
		blockedCondition: "Stop if export fixture format cannot be determined from repo files",
	};
}

test("createChainGoal redacts secrets, enforces limits, and assigns stable G1..Gn IDs", () => {
	const fakeKey = ["sk", "proj", "1234567890abcdef12345678"].join("-");
	const passField = ["pass", "word"].join("");
	const goal = createChainGoal({
		...makeDraft(),
		objective: `Fix export using token ${fakeKey}\nmultiline`,
		constraints: ["Do not push", "do not push", `${passField}=super_val_pw`],
	});
	assert.ok(goal);
	assert.equal(goal.schemaVersion, 1);
	assert.equal(goal.loopStatus, "active");
	assert.equal(goal.stagnantCount, 0);
	assert.equal(goal.nudgesWithoutGoalDelta, 0);
	assert.deepEqual(goal.criteria.map((c) => c.id), ["G1", "G2"]);
	assert.ok(goal.criteria.every((c) => c.status === "pending"));
	assert.equal(goal.objective.includes(fakeKey.slice(0, 12)), false);
	assert.match(goal.objective, /\[REDACTED_KEY\]/);
	assert.doesNotMatch(goal.objective, /\n/);
	assert.equal(goal.constraints.length, 2);
	assert.ok(goal.constraints[1].includes(`${passField}=[REDACTED]`));

	assert.equal(createChainGoal({ objective: "  ", acceptanceCriteria: ["a"], constraints: [], blockedCondition: "b" }), undefined);
	assert.equal(createChainGoal({ objective: "ok", acceptanceCriteria: [], constraints: [], blockedCondition: "b" }), undefined);
});

test("parseChainGoal distinguishes absent legacy goal from corrupted goal payloads", () => {
	assert.deepEqual(parseChainGoal(undefined), { ok: false, present: false });
	assert.deepEqual(parseChainGoal(null), { ok: false, present: false });

	const wrongVersion = parseChainGoal({ schemaVersion: 99, objective: "x" });
	assert.equal(wrongVersion.ok, false);
	if (!wrongVersion.ok) assert.equal(wrongVersion.present, true);

	const missingEvidence = parseChainGoal({
		schemaVersion: 1,
		objective: "x",
		criteria: [{ id: "G1", text: "Do X", status: "verified" }],
		constraints: [],
		blockedCondition: "Ask",
		loopStatus: "active",
		stagnantCount: 0,
		nudgesWithoutGoalDelta: 0,
	});
	assert.equal(missingEvidence.ok, false);
	if (!missingEvidence.ok) assert.equal(missingEvidence.present, true);

	const valid = createChainGoal(makeDraft())!;
	const parsed = parseChainGoal(valid);
	assert.equal(parsed.ok, true);
	if (parsed.ok) assert.deepEqual(parsed.goal, valid);
});

test("applyGoalUpdates enforces strict validation, rejects placeholder evidence, and tracks idempotency", () => {
	const initial = createChainGoal(makeDraft())!;
	initial.stagnantCount = 1;
	initial.nudgesWithoutGoalDelta = 3;

	// Reject unknown ID
	const unknown = applyGoalUpdates(initial, { updates: [{ id: "G9", status: "in_progress" }] }, { strict: true });
	assert.equal(unknown.ok, false);

	// Reject duplicate ID in one call
	const dup = applyGoalUpdates(initial, {
		updates: [
			{ id: "G1", status: "in_progress" },
			{ id: "G1", status: "pending" },
		],
	}, { strict: true });
	assert.equal(dup.ok, false);

	// Reject placeholder evidence summary
	const weak = applyGoalUpdates(initial, {
		updates: [{ id: "G1", status: "verified", evidence: { kind: "command", ref: "npm test", summary: "done" } }],
	}, { strict: true });
	assert.equal(weak.ok, false);

	// Reject blocked/dropped without reason
	assert.equal(applyGoalUpdates(initial, { updates: [{ id: "G1", status: "blocked" }] }, { strict: true }).ok, false);
	assert.equal(applyGoalUpdates(initial, { updates: [{ id: "G1", status: "dropped" }] }, { strict: true }).ok, false);

	// Valid verification resets stagnant counters and records concrete evidence
	const verifiedG1 = applyGoalUpdates(initial, {
		updates: [{
			id: "G1",
			status: "verified",
			evidence: { kind: "file", ref: "tmp/out.zip", summary: "Extracted filename is 月报.csv matching UTF-8 input" },
		}],
		progressNote: "G1 verified; moving to G2",
	}, { strict: true });
	assert.equal(verifiedG1.ok, true);
	assert.equal(verifiedG1.changed, true);
	assert.equal(verifiedG1.goal.stagnantCount, 0);
	assert.equal(verifiedG1.goal.nudgesWithoutGoalDelta, 0);
	assert.equal(verifiedG1.goal.criteria[1].status, "pending");

	// Re-applying identical update is idempotent (changed: false) and must not reset counters
	verifiedG1.goal.stagnantCount = 1;
	const repeated = applyGoalUpdates(verifiedG1.goal, {
		updates: [{
			id: "G1",
			status: "verified",
			evidence: { kind: "file", ref: "tmp/out.zip", summary: "Extracted filename is 月报.csv matching UTF-8 input" },
		}],
		progressNote: "G1 verified; moving to G2",
	}, { strict: true });
	assert.equal(repeated.ok, true);
	assert.equal(repeated.changed, false);
	assert.equal(repeated.goal.stagnantCount, 1);

	// Non-strict mode (for write_handoff) applies valid deltas and returns warnings for invalid items
	const lenient = applyGoalUpdates(verifiedG1.goal, {
		updates: [
			{ id: "G99", status: "in_progress" },
			{ id: "G2", status: "in_progress" },
		],
	}, { strict: false });
	assert.equal(lenient.ok, true);
	assert.equal(lenient.warnings.length, 1);
	assert.equal(lenient.goal.criteria[1].status, "in_progress");
});

test("evaluateGoalCompletion handles dropped criteria, addCriteria, blockers, and empty active sets", () => {
	const goal = createChainGoal(makeDraft())!;
	assert.equal(evaluateGoalCompletion(goal).complete, false);

	// Dropping all criteria cannot complete the task
	const allDropped = applyGoalUpdates(goal, {
		updates: [
			{ id: "G1", status: "dropped", reason: "User cancelled" },
			{ id: "G2", status: "dropped", reason: "User cancelled" },
		],
	});
	assert.equal(evaluateGoalCompletion(allDropped.goal).complete, false);

	// Verifying G1 and dropping G2 (per user narrowing) passes completion
	const narrowed = applyGoalUpdates(goal, {
		updates: [
			{ id: "G1", status: "verified", evidence: { kind: "command", ref: "node verify.mjs", summary: "Output filename matched 月报.csv" } },
			{ id: "G2", status: "dropped", reason: "User asked to skip tests" },
		],
	});
	assert.equal(evaluateGoalCompletion(narrowed.goal).complete, true);

	// Adding G3 allocates G3 (never reuses dropped G2) and reopens completion
	const expanded = applyGoalUpdates(narrowed.goal, { addCriteria: ["Update CLI help text"] });
	assert.equal(expanded.ok, true);
	assert.deepEqual(expanded.goal.criteria.map((c) => c.id), ["G1", "G2", "G3"]);
	assert.equal(evaluateGoalCompletion(expanded.goal).complete, false);
	assert.deepEqual(validateFocusCriteria(expanded.goal, ["G3"]), ["G3"]);
	assert.equal(validateFocusCriteria(expanded.goal, ["G1"]), undefined);
	assert.equal(validateFocusCriteria(expanded.goal, ["G2"]), undefined);

	// Enforces MAX_GOAL_CRITERIA cap
	const many = applyGoalUpdates(expanded.goal, {
		addCriteria: Array.from({ length: MAX_GOAL_CRITERIA }, (_, i) => `Extra criterion ${i + 1}`),
	});
	assert.equal(many.ok, false);
});

test("downgradeGoalForOverflow preserves verified evidence and downgrades in_progress items", () => {
	const base = createChainGoal(makeDraft())!;
	const updated = applyGoalUpdates(base, {
		updates: [
			{ id: "G1", status: "verified", evidence: { kind: "file", ref: "src/export.ts:42", summary: "UTF-8 header emitted correctly" } },
			{ id: "G2", status: "in_progress" },
		],
	}).goal;
	const overflowed = downgradeGoalForOverflow(updated);
	assert.equal(overflowed.criteria[0].status, "verified");
	assert.equal(overflowed.criteria[0].evidence?.ref, "src/export.ts:42");
	assert.equal(overflowed.criteria[1].status, "blocked");
	assert.match(overflowed.criteria[1].reason ?? "", /overflow/i);

	assert.match(renderGoalMarkdown(overflowed), /## Chain Goal & Progress/);
	assert.match(renderGoalSection(overflowed, "/tmp/h1.md"), /Latest Handoff File/);
	assert.equal(summarizeGoalForHud(overflowed).verified, 1);
	assert.equal(summarizeGoalForHud(overflowed).total, 2);
	assert.match(summarizeGoalOneLine(overflowed), /1\/2 verified/);
	assert.ok(GOAL_LIMITS.objective === 300);
});

test("resolveTrustedHandoffPath rejects symlinks and paths outside the chain directory", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-lonewolf-trust-"));
	const outside = mkdtempSync(join(tmpdir(), "pi-lonewolf-outside-"));
	t.after(() => {
		rmSync(root, { recursive: true, force: true });
		rmSync(outside, { recursive: true, force: true });
	});
	const chainId = "trust-1234";
	const chainDir = getChainDir(root, chainId);
	mkdirSync(chainDir, { recursive: true });
	const validFile = join(chainDir, "handoff-001.md");
	const outsideFile = join(outside, "secret.md");
	const symlinkFile = join(chainDir, "handoff-link.md");
	writeFileSync(validFile, "# ok\n");
	writeFileSync(outsideFile, "# outside\n");
	symlinkSync(outsideFile, symlinkFile);

	assert.ok(resolveTrustedHandoffPath(root, chainId, validFile));
	assert.equal(resolveTrustedHandoffPath(root, chainId, outsideFile), undefined);
	assert.equal(resolveTrustedHandoffPath(root, chainId, symlinkFile), undefined);
	assert.equal(resolveTrustedHandoffPath(root, "../bad", validFile), undefined);
});

test("indexHandoffSections and buildPlanningHandoffContext preserve P0 sections and fold P2/P1 into pointers", () => {
	const markdown = [
		"# Lonewolf Handoff Document (Chain #1)",
		"- **Chain ID:** `demo-1111`",
		"",
		"## Chain Goal & Progress",
		"- **Constraints:** Do not commit or push",
		"",
		"## 1. Verified Current State",
		...Array.from({ length: 30 }, (_, i) => `- [Verified] Fact line ${i + 1}: ${"v".repeat(120)}`),
		"",
		"## 2. Unverified Assumptions & Blockers",
		"- [To Verify] Confirm encoding header on Windows",
		"",
		"## 3. Rejected Alternatives (Do Not Retry)",
		"- Do not retry iconv workaround",
		"",
		"## 5. Next Actions",
		"1. Run regression tests in tests/export.test.ts",
		"",
		"## 7. Git State Snapshot",
		"```text",
		...Array.from({ length: 35 }, (_, i) => `M src/file-${i + 1}.ts ${"g".repeat(120)}`),
		"```",
	].join("\n");

	const sections = indexHandoffSections(markdown);
	assert.equal(sections.length, 6);
	assert.equal(sections[0].heading, "## Chain Goal & Progress");
	assert.equal(sections[0].startLine, 4);

	// Tight budget folds Git State Snapshot (P2) and large Verified Current State (P1),
	// while keeping P0 (Constraints, Blockers, Rejected Alternatives, Next Actions) intact.
	const ctx = buildPlanningHandoffContext(markdown, "/tmp/chain/handoff-001.md", 600);
	assert.match(ctx.content, /<handoff_data trusted="false"/);
	assert.match(ctx.content, /Section Line Index:/);
	assert.match(ctx.content, /Do not commit or push/);
	assert.match(ctx.content, /Confirm encoding header on Windows/);
	assert.match(ctx.content, /Do not retry iconv workaround/);
	assert.match(ctx.content, /Run regression tests in tests\/export\.test\.ts/);
	assert.match(ctx.content, /Omitted for planning budget/);
	assert.ok(ctx.omittedPointers.some((p) => p.includes("Git State Snapshot")));
	assert.ok(ctx.omittedPointers.every((p) => /^handoff-001\.md:L\d+-L\d+/.test(p)));
});

test("runtime control fields on a near-8KiB goal never cause parseChainGoal corruption", () => {
	// Construct a valid Chinese goal whose initial serialized size is ~8150-8185 bytes (just under 8 KiB).
	const criteria = Array.from({ length: 10 }, (_, i) => `目标${i + 1}：${"测".repeat(110)}`);
	const constraints = Array.from({ length: 12 }, (_, i) => `约束${i + 1}：${"限".repeat(90)}`);
	const base = createChainGoal({
		objective: `完成任务：${"目".repeat(80)}`,
		acceptanceCriteria: criteria,
		constraints,
		blockedCondition: `阻塞条件：${"阻".repeat(80)}`,
	});
	assert.ok(base, "near-8KiB draft should create a valid goal");
	const baseBytes = Buffer.byteLength(JSON.stringify(base), "utf8");
	assert.ok(baseBytes > 7500 && baseBytes <= MAX_GOAL_BYTES + 200, `unexpected base size ${baseBytes}`);

	// Add progressNote so total serialized JSON is right near 8180 bytes.
	const padChars = Math.max(10, Math.floor((MAX_GOAL_BYTES - 16 - baseBytes) / 3));
	const enriched = applyGoalUpdates(base, {
		updates: [{
			id: "G1",
			status: "in_progress",
		}],
		progressNote: "进".repeat(Math.min(130, padChars)),
	});
	assert.equal(enriched.ok, true);
	const withRuntime = {
		...enriched.goal,
		segmentFocus: ["G1", "G2", "G3", "G4", "G5"],
		lastNudgeAnchorId: normalizeNudgeAnchorId("entry-anchor-1234567890-abcdef"),
		pauseReason: "gateway_blocked" as const,
		stagnantCount: 2,
		nudgesWithoutGoalDelta: 5,
	};
	assert.ok(Buffer.byteLength(JSON.stringify(withRuntime), "utf8") > MAX_GOAL_BYTES, "test should cross 8 KiB once runtime fields are attached");
	assert.equal(fitsGoalByteLimit(withRuntime), true);
	const parsed = parseChainGoal(withRuntime);
	assert.equal(parsed.ok, true, "adding runtime control fields must stay parseable");

	// Overflow downgrade on a near-limit goal must also remain parseable.
	const overflowed = downgradeGoalForOverflow(withRuntime);
	assert.equal(parseChainGoal(overflowed).ok, true, "overflow-downgraded goal must remain parseable");

	// Overlong anchor IDs are deterministically hashed within bounds, and raw oversized anchor IDs fail parseChainGoal.
	const longId = "x".repeat(MAX_LAST_NUDGE_ANCHOR_ID_CHARS + 50);
	const bounded = normalizeNudgeAnchorId(longId)!;
	assert.ok(bounded.length <= MAX_LAST_NUDGE_ANCHOR_ID_CHARS);
	assert.equal(normalizeNudgeAnchorId(longId), bounded);
	const badAnchor = parseChainGoal({ ...withRuntime, lastNudgeAnchorId: longId });
	assert.equal(badAnchor.ok, false);
});

test("applyGoalUpdates ignores empty or placeholder blocker objects on continue/complete while still validating blocked", () => {
	const base = createChainGoal(makeDraft())!;
	// Simulate an existing blocker that should be cleared on continue/complete
	const blocked = applyGoalUpdates(base, {
		blocker: { reason: "Waiting on spec", tried: ["Read docs"], neededInput: "Confirm format" },
		loopAction: "blocked",
	}, { strict: true });
	assert.equal(blocked.ok, true);
	assert.ok(blocked.goal.blocker);

	// Empty blocker on continue clears existing blocker instead of throwing
	const contEmpty = applyGoalUpdates(blocked.goal, {
		addCriteria: [],
		blocker: { reason: "", tried: [], neededInput: "" },
		loopAction: "continue",
	}, { strict: true });
	assert.equal(contEmpty.ok, true);
	assert.equal(contEmpty.goal.blocker, undefined);

	// Placeholder blocker on complete clears existing blocker and passes validation
	const completePlaceholder = applyGoalUpdates(blocked.goal, {
		addCriteria: [],
		blocker: { reason: "none", tried: [], neededInput: "N/A" },
		loopAction: "complete",
	}, { strict: true });
	assert.equal(completePlaceholder.ok, true);
	assert.equal(completePlaceholder.goal.blocker, undefined);

	// Even a non-empty dummy blocker passed alongside loopAction="complete" (from strict schemas) is ignored and clears blocker
	const completeWithDummyBlocker = applyGoalUpdates(blocked.goal, {
		addCriteria: [],
		blocker: { reason: "No blocker; all tasks finished", tried: ["Ran tests"], neededInput: "None" },
		loopAction: "complete",
	}, { strict: true });
	assert.equal(completeWithDummyBlocker.ok, true);
	assert.equal(completeWithDummyBlocker.goal.blocker, undefined);

	// Empty or placeholder blocker on loopAction="blocked" is still rejected
	const blockedEmpty = applyGoalUpdates(base, {
		blocker: { reason: "", tried: [], neededInput: "" },
		loopAction: "blocked",
	}, { strict: true });
	assert.equal(blockedEmpty.ok, false);

	// Partially filled blocker on loopAction="blocked" is still rejected
	const partialBlocker = applyGoalUpdates(base, {
		blocker: { reason: "Missing API key", tried: [], neededInput: "" },
		loopAction: "blocked",
	}, { strict: true });
	assert.equal(partialBlocker.ok, false);
});

test("progressNote-only update persists metadata without resetting stagnation circuit-breaker counters", () => {
	const goal = createChainGoal(makeDraft())!;
	goal.stagnantCount = 1;
	goal.nudgesWithoutGoalDelta = 4;

	const noteOnly = applyGoalUpdates(goal, { progressNote: "Trying attempt #5" }, { strict: true });
	assert.equal(noteOnly.ok, true);
	assert.equal(noteOnly.changed, true);
	assert.equal(noteOnly.substantiveChanged, false);
	assert.equal(noteOnly.goal.progressNote, "Trying attempt #5");
	assert.equal(noteOnly.goal.stagnantCount, 1);
	assert.equal(noteOnly.goal.nudgesWithoutGoalDelta, 4);

	const realProgress = applyGoalUpdates(noteOnly.goal, {
		updates: [{ id: "G1", status: "in_progress" }],
		progressNote: "Started G1",
	}, { strict: true });
	assert.equal(realProgress.ok, true);
	assert.equal(realProgress.changed, true);
	assert.equal(realProgress.substantiveChanged, true);
	assert.equal(realProgress.goal.stagnantCount, 0);
	assert.equal(realProgress.goal.nudgesWithoutGoalDelta, 0);
});
