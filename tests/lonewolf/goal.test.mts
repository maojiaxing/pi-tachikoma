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
	downgradeGoalForOverflowWithInfo,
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
	renderGoalStatusDetails,
	summarizeGoalForHud,
	summarizeGoalOneLine,
	validateFocusCriteria,
} from "../../src/lonewolf/goal.ts";
import { buildGoalContinuePrompt } from "../../src/lonewolf/messages.ts";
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

	// Dropping all criteria cannot complete the task, and summary/continue prompt must not urge completion
	const allDropped = applyGoalUpdates(goal, {
		updates: [
			{ id: "G1", status: "dropped", reason: "User cancelled" },
			{ id: "G2", status: "dropped", reason: "User cancelled" },
		],
	});
	assert.equal(evaluateGoalCompletion(allDropped.goal).complete, false);
	assert.match(summarizeGoalOneLine(allDropped.goal), /all criteria dropped/i);
	assert.doesNotMatch(summarizeGoalOneLine(allDropped.goal), /all active criteria verified/i);
	const droppedPrompt = buildGoalContinuePrompt(allDropped.goal);
	assert.match(droppedPrompt, /dropped/i);
	assert.match(droppedPrompt, /Do not call/i);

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

test("blocked criteria show current reasons alongside earlier evidence in every goal view", () => {
	const prior = applyGoalUpdates(createChainGoal(makeDraft())!, {
		updates: [
			{ id: "G1", status: "verified", evidence: { kind: "file", ref: "export.ts:7", summary: "Export emitted UTF-8" } },
			{ id: "G2", status: "in_progress", evidence: { kind: "command", ref: "test csv", summary: "First two cases passed" } },
		],
	}).goal;
	const blocked = applyGoalUpdates(prior, { updates: [{ id: "G1", status: "blocked", reason: "Fixture changed" }] }).goal;
	const overflowed = downgradeGoalForOverflow(blocked);
	for (const render of [renderGoalSection, renderGoalMarkdown, renderGoalStatusDetails]) {
		const text = render(overflowed);
		assert.match(text, /Fixture changed/);
		assert.match(text, /Export emitted UTF-8/);
		assert.match(text, /Context overflow before verification/);
		assert.match(text, /First two cases passed/);
	}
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

test("downgradeGoalForOverflow keeps exact-8KiB goals without progressNote parseable across 1 or 5 in_progress criteria", () => {
	// Helper to build a valid goal with no progressNote whose content JSON is right at targetContentBytes.
	const buildNearLimitGoal = (inProgressCount: number, targetContentBytes: number) => {
		const criteria = Array.from({ length: 10 }, (_, i) => `目标${i + 1}：${"测".repeat(110)}`);
		const constraints = Array.from({ length: 12 }, (_, i) => `约束${i + 1}：${"限".repeat(90)}`);
		const draft = {
			objective: `完成任务：${"目".repeat(60)}`,
			acceptanceCriteria: criteria,
			constraints,
			blockedCondition: `阻塞条件：${"阻".repeat(60)}`,
		};
		let goal = createChainGoal(draft)!;
		assert.ok(goal);
		const updates = goal.criteria.map((c, idx) =>
			idx < inProgressCount
				? { id: c.id, status: "in_progress" as const }
				: idx === inProgressCount
					? {
							id: c.id,
							status: "verified" as const,
							evidence: { kind: "file" as const, ref: "src/export.ts:42", summary: "Verified output matches spec" },
						}
					: { id: c.id, status: "pending" as const },
		);
		goal = applyGoalUpdates(goal, { updates }).goal;
		const contentBytes = (g: typeof goal) =>
			Buffer.byteLength(
				JSON.stringify({
					schemaVersion: g.schemaVersion,
					objective: g.objective,
					criteria: g.criteria,
					constraints: g.constraints,
					blockedCondition: g.blockedCondition,
				}),
				"utf8",
			);
		// Fine-tune objective/blockedCondition length with ASCII padding (within GOAL_LIMITS) to hit targetContentBytes.
		let diff = targetContentBytes - contentBytes(goal);
		assert.ok(diff >= 0, `base content already exceeded target by ${-diff} bytes`);
		const objRoom = GOAL_LIMITS.objective - goal.objective.length;
		const objPad = Math.min(diff, objRoom);
		goal.objective = `${goal.objective}${"a".repeat(objPad)}`;
		diff -= objPad;
		if (diff > 0) {
			const bcRoom = GOAL_LIMITS.blockedCondition - goal.blockedCondition.length;
			const bcPad = Math.min(diff, bcRoom);
			goal.blockedCondition = `${goal.blockedCondition}${"b".repeat(bcPad)}`;
			diff -= bcPad;
		}
		for (const c of goal.criteria) {
			if (diff <= 0) break;
			const room = GOAL_LIMITS.criterionText - c.text.length;
			if (room > 0) {
				const pad = Math.min(diff, room);
				(c as { text: string }).text = `${c.text}${"c".repeat(pad)}`;
				diff -= pad;
			}
		}
		assert.equal(diff, 0, `could not pad remaining ${diff} bytes`);
		assert.equal(contentBytes(goal), targetContentBytes);
		assert.equal(parseChainGoal(goal).ok, true);
		return goal;
	};

	// Case 1: content exactly 8192 bytes, no progressNote, 1 in_progress criterion
	const exactLimit = buildNearLimitGoal(1, MAX_GOAL_BYTES);
	const res1 = downgradeGoalForOverflowWithInfo(exactLimit);
	assert.equal(res1.usedPendingFallback, true);
	assert.deepEqual(res1.downgradedIds, ["G1"]);
	assert.equal(fitsGoalByteLimit(res1.goal), true);
	assert.equal(parseChainGoal(res1.goal).ok, true);
	assert.equal(res1.goal.criteria[0].status, "pending");
	assert.equal(res1.goal.criteria[1].status, "verified");
	assert.equal(res1.goal.criteria[1].evidence?.ref, "src/export.ts:42");

	// Case 2: content 8125 bytes (total ~8192 bytes), no progressNote, 5 in_progress criteria
	const fiveInProgress = buildNearLimitGoal(5, 8125);
	const res2 = downgradeGoalForOverflowWithInfo(fiveInProgress);
	assert.equal(res2.usedPendingFallback, true);
	assert.equal(res2.downgradedIds.length, 5);
	assert.equal(fitsGoalByteLimit(res2.goal), true);
	assert.equal(parseChainGoal(res2.goal).ok, true);
	assert.equal(res2.goal.criteria[5].status, "verified");
	assert.equal(res2.goal.criteria[5].evidence?.ref, "src/export.ts:42");
});

test("applyGoalUpdates preserves existing unresolved blockers on continue/complete and requires loopAction='blocked' to record one", () => {
	const base = createChainGoal(makeDraft())!;
	const verifiedBase = applyGoalUpdates(base, {
		updates: [
			{ id: "G1", status: "verified", evidence: { kind: "command", ref: "node verify.mjs", summary: "Filename verified" } },
			{ id: "G2", status: "verified", evidence: { kind: "command", ref: "npm test", summary: "Regression test passed" } },
		],
	}).goal;

	// When no existing blocker exists, empty/placeholder/dummy blocker objects on continue/complete are ignored cleanly
	const contEmpty = applyGoalUpdates(verifiedBase, {
		addCriteria: [],
		blocker: { reason: "", tried: [], neededInput: "" },
		loopAction: "continue",
	}, { strict: true });
	assert.equal(contEmpty.ok, true);
	assert.equal(contEmpty.goal.blocker, undefined);

	const completePlaceholder = applyGoalUpdates(verifiedBase, {
		addCriteria: [],
		blocker: { reason: "none", tried: [], neededInput: "N/A" },
		loopAction: "complete",
	}, { strict: true });
	assert.equal(completePlaceholder.ok, true);
	assert.equal(completePlaceholder.goal.blocker, undefined);
	assert.equal(evaluateGoalCompletion(completePlaceholder.goal).complete, true);

	const completeWithDummyBlocker = applyGoalUpdates(verifiedBase, {
		addCriteria: [],
		blocker: { reason: "No blocker; all tasks finished", tried: ["Ran tests"], neededInput: "None" },
		loopAction: "complete",
	}, { strict: true });
	assert.equal(completeWithDummyBlocker.ok, true);
	assert.equal(completeWithDummyBlocker.goal.blocker, undefined);
	assert.equal(evaluateGoalCompletion(completeWithDummyBlocker.goal).complete, true);

	// Empty/placeholder blocker with omitted loopAction is also ignored cleanly
	const omittedEmpty = applyGoalUpdates(verifiedBase, {
		progressNote: "Ready",
		blocker: { reason: "", tried: [], neededInput: "" },
	}, { strict: true });
	assert.equal(omittedEmpty.ok, true);
	assert.equal(omittedEmpty.goal.blocker, undefined);

	// Recording a real blocker while omitting loopAction is rejected in strict mode
	const omittedReal = applyGoalUpdates(verifiedBase, {
		blocker: { reason: "Waiting on spec", tried: ["Read docs"], neededInput: "Confirm format" },
	}, { strict: true });
	assert.equal(omittedReal.ok, false);
	assert.ok(omittedReal.errors.some((e) => /loopAction='blocked'/i.test(e)));
	assert.equal(omittedReal.goal.blocker, undefined);

	// Existing unresolved blocker MUST NOT be cleared by loopAction="continue" or "complete"
	const blocked = applyGoalUpdates(verifiedBase, {
		blocker: { reason: "Waiting on spec", tried: ["Read docs"], neededInput: "Confirm format" },
		loopAction: "blocked",
	}, { strict: true });
	assert.equal(blocked.ok, true);
	assert.ok(blocked.goal.blocker);

	const contWithExisting = applyGoalUpdates(blocked.goal, {
		loopAction: "continue",
	}, { strict: true });
	assert.equal(contWithExisting.ok, true);
	assert.deepEqual(contWithExisting.goal.blocker, blocked.goal.blocker);
	assert.equal(evaluateGoalCompletion(contWithExisting.goal).complete, false);

	const completeWithExisting = applyGoalUpdates(blocked.goal, {
		blocker: { reason: "", tried: [], neededInput: "" },
		loopAction: "complete",
	}, { strict: true });
	assert.equal(completeWithExisting.ok, true);
	assert.deepEqual(completeWithExisting.goal.blocker, blocked.goal.blocker);
	assert.equal(evaluateGoalCompletion(completeWithExisting.goal).complete, false);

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
