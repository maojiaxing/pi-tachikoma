/** Unit tests for asymmetric threshold evaluation, parameter convergence, settings/env merging, and /lonewolf on arg parsing. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOnArgs } from "../../src/lonewolf/register.ts";
import { parseBooleanEnv, readLonewolfSettings } from "../../src/lonewolf/settings.ts";
import {
	createIdleState,
	DEFAULT_CONFIG,
	evaluateThresholds,
	isBlockedSubagentTool,
	isNestedPiCommand,
	isWaitingForMinTokens,
	resolveMinHandoffTokens,
} from "../../src/lonewolf/state.ts";

test("hard token limit triggers immediate handoff once minHandoffTurns is met", () => {
	const state = createIdleState({ ...DEFAULT_CONFIG, maxTokens: 8000, maxTurns: 70, minHandoffTurns: 0, minHandoffTokens: 6400 });
	state.turnCount = 1;
	const outcome = evaluateThresholds(state, 8000);
	assert.deepEqual(outcome, { kind: "handoff", reason: "hard_token_limit" });
});

test("minHandoffTurns defaults to 15 and takes highest priority over all handoff thresholds", () => {
	assert.equal(DEFAULT_CONFIG.minHandoffTurns, 15);
	const state = createIdleState({
		...DEFAULT_CONFIG,
		maxTokens: 10_000,
		maxTurns: 3,
		minHandoffTokens: 5_000,
	});
	state.enabled = true;
	state.phase = "running";

	// Below 15 turns: blocks hard_token_limit and maxTurns (soft_token_warn only, never handoff)
	state.turnCount = 0;
	assert.deepEqual(evaluateThresholds(state, 20_000), { kind: "soft_token_warn", alreadyWarned: false });
	assert.equal(isWaitingForMinTokens(state, 1_000), false);

	state.turnCount = 14;
	state.softWarned = true;
	assert.deepEqual(evaluateThresholds(state, 20_000), { kind: "soft_token_warn", alreadyWarned: true });
	assert.deepEqual(evaluateThresholds(state, 6_000), { kind: "none" });
	assert.equal(isWaitingForMinTokens(state, 1_000), false);

	// At exact boundary 15: all normal thresholds take effect
	state.turnCount = 15;
	assert.deepEqual(evaluateThresholds(state, 10_000), { kind: "handoff", reason: "hard_token_limit" });
	assert.deepEqual(evaluateThresholds(state, 5_000), { kind: "handoff", reason: "turn_and_min_tokens" });
	assert.deepEqual(evaluateThresholds(state, 1_000), { kind: "soft_turn_warn", alreadyWarned: false });
	assert.equal(isWaitingForMinTokens(state, 1_000), true);

	// Even when minHandoffTurns > HARD_TURN_LIMIT (85), minHandoffTurns takes priority
	const highFloor = createIdleState({ ...DEFAULT_CONFIG, minHandoffTurns: 100 });
	highFloor.enabled = true;
	highFloor.phase = "running";
	highFloor.turnCount = 85;
	assert.deepEqual(evaluateThresholds(highFloor, null), { kind: "none" });
	assert.deepEqual(evaluateThresholds(highFloor, 200_000), { kind: "soft_token_warn", alreadyWarned: false });
	highFloor.turnCount = 100;
	assert.deepEqual(evaluateThresholds(highFloor, null), { kind: "handoff", reason: "hard_turn_limit" });

	// Explicit minHandoffTurns=0 opts out of minimum turn floor
	const noFloor = createIdleState({ ...DEFAULT_CONFIG, maxTokens: 8000, minHandoffTurns: 0 });
	noFloor.turnCount = 0;
	assert.deepEqual(evaluateThresholds(noFloor, 8000), { kind: "handoff", reason: "hard_token_limit" });
});

test("soft turn threshold below minHandoffTokens emits soft_turn_warn, then triggers handoff once minHandoffTokens is reached", () => {
	const state = createIdleState({
		...DEFAULT_CONFIG,
		maxTokens: 40_000,
		maxTurns: 3,
		minHandoffTurns: 0,
		minHandoffTokens: 20_000,
	});
	state.enabled = true;
	state.phase = "running";
	state.turnCount = 3;

	assert.deepEqual(evaluateThresholds(state, 10_000), { kind: "soft_turn_warn", alreadyWarned: false });
	assert.equal(isWaitingForMinTokens(state, 10_000), true);

	state.turnWarned = true;
	assert.deepEqual(evaluateThresholds(state, 15_000), { kind: "soft_turn_warn", alreadyWarned: true });

	// Once tokens reach 20k on turn 4, immediately triggers combined handoff without waiting for 36k/40k.
	state.turnCount = 4;
	assert.deepEqual(evaluateThresholds(state, 20_500), { kind: "handoff", reason: "turn_and_min_tokens" });
	assert.equal(isWaitingForMinTokens(state, 20_500), false);
});

test("unknown context warns at the soft threshold but cannot bypass the hard turn cap", () => {
	const state = createIdleState({ ...DEFAULT_CONFIG, maxTurns: 5, minHandoffTurns: 0 });
	state.enabled = true;
	state.phase = "running";
	state.turnCount = 2;
	assert.deepEqual(evaluateThresholds(state, null), { kind: "none" });
	assert.equal(isWaitingForMinTokens(state, null), false);

	state.turnCount = 5;
	assert.deepEqual(evaluateThresholds(state, null), { kind: "soft_turn_warn", alreadyWarned: false });
	assert.equal(isWaitingForMinTokens(state, null), true);
	state.turnCount = 85;
	assert.deepEqual(evaluateThresholds(state, null), { kind: "handoff", reason: "hard_turn_limit" });
	assert.equal(isWaitingForMinTokens(state, null), false);
});

test("default handoff requires 70 turns and 140k tokens, or 170k tokens alone", () => {
	const state = createIdleState(readLonewolfSettings({}));
	state.turnCount = 69;
	assert.equal(evaluateThresholds(state, 140_000).kind, "none");
	assert.deepEqual(evaluateThresholds(state, 170_000), { kind: "handoff", reason: "hard_token_limit" });
	state.turnCount = 70;
	assert.equal(evaluateThresholds(state, 139_999).kind, "soft_turn_warn");
	assert.deepEqual(evaluateThresholds(state, 140_000), { kind: "handoff", reason: "turn_and_min_tokens" });
});

test("soft token warning triggers at maxTokens * softWarnRatio before maxTurns", () => {
	const state = createIdleState(DEFAULT_CONFIG);
	state.turnCount = 10;
	assert.deepEqual(evaluateThresholds(state, 152_999), { kind: "none" });
	assert.deepEqual(evaluateThresholds(state, 153_000), { kind: "soft_token_warn", alreadyWarned: false });
	state.softWarned = true;
	assert.deepEqual(evaluateThresholds(state, 169_999), { kind: "soft_token_warn", alreadyWarned: true });
});

test("resolveMinHandoffTokens converges to 80% when maxTokens is lowered without explicit minHandoffTokens", () => {
	assert.equal(resolveMinHandoffTokens(170_000, undefined, 140_000), 140_000);
	assert.equal(resolveMinHandoffTokens(150_000, undefined, 120_000), 120_000);
	assert.equal(resolveMinHandoffTokens(100_000, undefined, 120_000), 80_000);
	assert.equal(resolveMinHandoffTokens(200_000, undefined, 120_000), 120_000);
	assert.equal(resolveMinHandoffTokens(40_000, 20_000, 120_000), 20_000);
	assert.equal(resolveMinHandoffTokens(50_000, 80_000, 120_000), 50_000);
});

test("readLonewolfSettings merges env > tachikoma.lonewolf > defaults and appends blockedSubagentTools", () => {
	const piSettings = {
		tachikoma: {
			lonewolf: {
				promptEnhancement: false,
				maxTokens: 120_000,
				softWarnRatio: 0.85,
				maxTurns: 50,
				minHandoffTurns: 12,
				minHandoffTokens: 90_000,
				maxHandoffRetries: 3,
				autoSwitch: false,
				keepLast: 9,
				retentionDays: 14,
				disallowSubagents: false,
				blockedSubagentTools: ["agent", "CustomDelegator", "  "],
			},
		},
	};
	const env = {
		PI_TACHIKOMA_LONEWOLF_MAX_TOKENS: "100000",
		PI_TACHIKOMA_LONEWOLF_MAX_TURNS: "40",
		PI_TACHIKOMA_LONEWOLF_MIN_HANDOFF_TURNS: "0",
		PI_TACHIKOMA_LONEWOLF_AUTO_SWITCH: "on",
		PI_TACHIKOMA_LONEWOLF_DISALLOW_SUBAGENTS: "TRUE",
	};
	const config = readLonewolfSettings(env, piSettings);
	assert.equal(config.promptEnhancement, false);
	assert.equal(readLonewolfSettings({}).promptEnhancement, true);
	assert.equal(readLonewolfSettings({}).minHandoffTurns, 15);
	assert.equal(config.maxTokens, 100_000);
	assert.equal(config.maxTurns, 40);
	assert.equal(config.minHandoffTurns, 0);
	assert.equal(config.minHandoffTokens, 90_000); // from settings, capped at maxTokens
	assert.equal(config.softWarnRatio, 0.85);
	assert.equal(config.maxHandoffRetries, 3);
	assert.equal(config.autoSwitch, true);
	assert.equal(config.keepLast, 9);
	assert.equal(config.retentionDays, 14);
	assert.equal(config.disallowSubagents, true);
	assert.ok(config.blockedSubagentTools.includes("Agent"), "default built-ins must remain");
	assert.ok(config.blockedSubagentTools.includes("CustomDelegator"), "custom tools appended");
	assert.equal(
		config.blockedSubagentTools.filter((t) => t.toLowerCase() === "agent").length,
		1,
		"case-insensitive deduplication",
	);

	// Invalid env values fall back to settings/defaults
	assert.equal(parseBooleanEnv("1"), true);
	assert.equal(parseBooleanEnv("OFF"), false);
	assert.equal(parseBooleanEnv("maybe"), undefined);
	const fallback = readLonewolfSettings(
		{
			PI_TACHIKOMA_LONEWOLF_AUTO_SWITCH: "invalid",
			PI_TACHIKOMA_LONEWOLF_MAX_TOKENS: "-5",
			PI_TACHIKOMA_LONEWOLF_MIN_HANDOFF_TURNS: "-1",
		},
		piSettings,
	);
	assert.equal(fallback.autoSwitch, false);
	assert.equal(fallback.maxTokens, 120_000);
	assert.equal(fallback.minHandoffTurns, 12);

	// Secret guard defaults and overrides
	const defaults = readLonewolfSettings({});
	assert.equal(defaults.redactToolResults, true);
	assert.equal(defaults.blockSensitiveFiles, true);
	assert.deepEqual(defaults.allowedSensitivePaths, []);

	const customGuard = readLonewolfSettings(
		{ PI_TACHIKOMA_LONEWOLF_REDACT_TOOL_RESULTS: "false" },
		{
			tachikoma: {
				lonewolf: {
					redactToolResults: true,
					blockSensitiveFiles: false,
					allowedSensitivePaths: [".env.test", ".ENV.TEST", "fixtures/*.key", "  "],
				},
			},
		},
	);
	assert.equal(customGuard.redactToolResults, false);
	assert.equal(customGuard.blockSensitiveFiles, false);
	assert.deepEqual(customGuard.allowedSensitivePaths, [".env.test", "fixtures/*.key"]);
});

test("parseOnArgs supports flags, backward-compatible positionals, and strict validation", () => {
	const flagged = parseOnArgs("fix-auth --max-tokens 90000 --max-turns=35 --min-handoff-turns 20 --min-handoff-tokens 70000 --auto-switch off");
	assert.equal(flagged.ok, true);
	if (flagged.ok) {
		assert.equal(flagged.value.name, "fix-auth");
		assert.equal(flagged.value.maxTokens, 90_000);
		assert.equal(flagged.value.maxTurns, 35);
		assert.equal(flagged.value.minHandoffTurns, 20);
		assert.equal(flagged.value.minHandoffTokens, 70_000);
		assert.equal(flagged.value.autoSwitch, false);
		assert.equal(flagged.value.hasConfigUpdate, true);
	}

	const zeroMinTurns = parseOnArgs("--min-handoff-turns=0");
	assert.equal(zeroMinTurns.ok, true);
	if (zeroMinTurns.ok) {
		assert.equal(zeroMinTurns.value.minHandoffTurns, 0);
		assert.equal(zeroMinTurns.value.hasConfigUpdate, true);
	}

	const numericFirst = parseOnArgs("80000 30 60000");
	assert.equal(numericFirst.ok, true);
	if (numericFirst.ok) {
		assert.equal(numericFirst.value.name, undefined);
		assert.equal(numericFirst.value.maxTokens, 80_000);
		assert.equal(numericFirst.value.maxTurns, 30);
		assert.equal(numericFirst.value.minHandoffTokens, 60_000);
	}

	const namedPositional = parseOnArgs("my-task 50000 20");
	assert.equal(namedPositional.ok, true);
	if (namedPositional.ok) {
		assert.equal(namedPositional.value.name, "my-task");
		assert.equal(namedPositional.value.maxTokens, 50_000);
		assert.equal(namedPositional.value.maxTurns, 20);
	}

	assert.equal(parseOnArgs("--unknown-flag 1").ok, false);
	assert.equal(parseOnArgs("--max-tokens 0").ok, false);
	assert.equal(parseOnArgs("--max-tokens abc").ok, false);
	assert.equal(parseOnArgs("--min-handoff-turns -1").ok, false);
	assert.equal(parseOnArgs("--min-handoff-turns abc").ok, false);
	assert.equal(parseOnArgs("--min-handoff-turns").ok, false);
	assert.equal(parseOnArgs("--auto-switch maybe").ok, false);
});

test("subagent tool and nested pi command matchers work across platforms and casings", () => {
	assert.equal(isBlockedSubagentTool("Agent", DEFAULT_CONFIG), true);
	assert.equal(isBlockedSubagentTool("workflow", DEFAULT_CONFIG), true);
	assert.equal(isBlockedSubagentTool("mcp__foo__sub_agent_run", DEFAULT_CONFIG), true);
	assert.equal(isBlockedSubagentTool("read", DEFAULT_CONFIG), false);

	assert.equal(isNestedPiCommand("pi -p 'do work'"), true);
	assert.equal(isNestedPiCommand("cd foo && pi.exe --print 'task'"), true);
	assert.equal(isNestedPiCommand("echo hi; pi.cmd run script.ts"), true);
	assert.equal(isNestedPiCommand("pi --headless foo"), true);
	assert.equal(isNestedPiCommand("git status && npm test"), false);
	assert.equal(isNestedPiCommand("echo pi -p is mentioned"), false);
});
