/** Policy and settings are plain functions; they are tested without a Pi session. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { canSpawn, resolveThinkingLevel, resolveToolSet } from "../../../../src/agents/core/policy/policy.ts";
import { DEFAULT_MAX_CONCURRENT_AGENTS, DEFAULT_MAX_DEPTH, readAgentSettings } from "../../../../src/agents/settings.ts";

const inheritable = ["read", "bash", "edit", "write", "grep", "web_search"];

test("an agent type without tool fields inherits every tool the parent can pass down", () => {
	assert.deepEqual(resolveToolSet(inheritable, { name: "Generalist" }), inheritable);
});

test("tools selects case-insensitively, so a Claude Code definition works unchanged", () => {
	assert.deepEqual(resolveToolSet(inheritable, { name: "reviewer", tools: ["Read", "Grep", "Bash", "NotARealTool"] }), ["read", "bash", "grep"]);
});

test("disallowedTools removes from the inherited set and wins over tools", () => {
	assert.deepEqual(resolveToolSet(inheritable, { name: "Explorer", disallowedTools: ["Write", "Edit"] }), ["read", "bash", "grep", "web_search"]);
	assert.deepEqual(resolveToolSet(inheritable, { name: "narrow", tools: ["read", "write"], disallowedTools: ["write"] }), ["read"]);
});

test("a tools list that matches nothing refuses the launch and names the entries", () => {
	assert.throws(() => resolveToolSet(inheritable, { name: "broken", tools: ["Glob", "LSP"] }), /Agent type "broken" would be spawned with zero tools: none of Glob, LSP/);
});

test("effort falls back to the caller's level and rejects unknown levels", () => {
	assert.equal(resolveThinkingLevel(undefined, "high"), "high");
	assert.equal(resolveThinkingLevel("xhigh", "off"), "xhigh");
	assert.throws(() => resolveThinkingLevel("ultra", "off"), /Invalid effort level: ultra/);
});

test("an agent at the depth limit may not spawn", () => {
	assert.equal(canSpawn(2, 3), true);
	assert.equal(canSpawn(3, 3), false);
});

test("settings come from the environment, then Pi's tachikoma.agents block, then defaults", () => {
	assert.deepEqual(readAgentSettings({}), { teams: false, tasks: false, maxDepth: DEFAULT_MAX_DEPTH, maxConcurrentAgents: DEFAULT_MAX_CONCURRENT_AGENTS, defaultModel: "inherit", modelAliases: {} });
	const stored = { tachikoma: { agents: { teams: true, tasks: true, maxDepth: 2, maxConcurrentAgents: 5, defaultModel: " fast ", modelAliases: { fast: "local/small", broken: "no-slash" } } } };
	assert.deepEqual(readAgentSettings({}, stored), { teams: true, tasks: true, maxDepth: 2, maxConcurrentAgents: 5, defaultModel: "fast", modelAliases: { fast: "local/small" } });
	const environment = { PI_TACHIKOMA_SUBAGENT_MODEL: "local/other", PI_TACHIKOMA_AGENT_TEAMS: "0", PI_TACHIKOMA_MAX_SUBAGENT_DEPTH: "1", PI_TACHIKOMA_MAX_CONCURRENT_SUBAGENTS: "not-a-number" };
	assert.deepEqual(readAgentSettings(environment, stored), { teams: false, tasks: true, maxDepth: 1, maxConcurrentAgents: 5, defaultModel: "local/other", modelAliases: { fast: "local/small" } });
});
