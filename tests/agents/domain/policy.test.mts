/** Policy, settings and backend selection are plain functions; they are tested without a Pi session. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { selectBackend, isHerdrAvailable } from "../../../src/agents/backends/select-backend.ts";
import { canSpawn, resolveThinkingLevel, resolveToolSet } from "../../../src/agents/domain/policy.ts";
import { DEFAULT_MAX_CONCURRENT_AGENTS, DEFAULT_MAX_DEPTH, readAgentSettings } from "../../../src/agents/settings.ts";

const inheritable = ["read", "bash", "edit", "write", "grep", "web_search"];

test("an agent type without tool fields inherits every tool the parent can pass down", () => {
	assert.deepEqual(resolveToolSet(inheritable, { name: "general-purpose" }), inheritable);
});

test("tools selects case-insensitively, so a Claude Code definition works unchanged", () => {
	assert.deepEqual(resolveToolSet(inheritable, { name: "reviewer", tools: ["Read", "Grep", "Bash", "NotARealTool"] }), ["read", "bash", "grep"]);
});

test("disallowedTools removes from the inherited set and wins over tools", () => {
	assert.deepEqual(resolveToolSet(inheritable, { name: "Explore", disallowedTools: ["Write", "Edit"] }), ["read", "bash", "grep", "web_search"]);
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

test("settings come from the environment, then Pi's cockpit.agents block, then defaults", () => {
	assert.deepEqual(readAgentSettings({}), { suiteEnabled: false, backend: "auto", maxDepth: DEFAULT_MAX_DEPTH, maxConcurrentAgents: DEFAULT_MAX_CONCURRENT_AGENTS, modelAliases: {} });
	const stored = { cockpit: { agents: { backend: "in-process", maxDepth: 2, maxConcurrentAgents: 5, modelAliases: { fast: "local/small", broken: "no-slash" } } } };
	assert.deepEqual(readAgentSettings({}, stored), { suiteEnabled: false, backend: "in-process", maxDepth: 2, maxConcurrentAgents: 5, modelAliases: { fast: "local/small" } });
	const environment = { PI_COCKPIT_AGENT_SUITE: "1", PI_COCKPIT_AGENT_BACKEND: "herdr", PI_COCKPIT_MAX_SUBAGENT_DEPTH: "1", PI_COCKPIT_MAX_CONCURRENT_SUBAGENTS: "not-a-number" };
	assert.deepEqual(readAgentSettings(environment, stored), { suiteEnabled: true, backend: "herdr", maxDepth: 1, maxConcurrentAgents: 5, modelAliases: { fast: "local/small" } });
});

test("subagents follow the environment, while forks and workflow agents always run in process", () => {
	assert.equal(selectBackend("auto", false, "subagent"), "in-process");
	assert.equal(selectBackend("auto", true, "subagent"), "herdr");
	assert.equal(selectBackend("auto", true, "teammate"), "herdr");
	assert.equal(selectBackend("auto", true, "fork"), "in-process");
	assert.equal(selectBackend("herdr", true, "workflow-agent"), "in-process");
	assert.equal(selectBackend("in-process", true, "subagent"), "in-process");
	assert.throws(() => selectBackend("herdr", false, "subagent"), /not a Windows Herdr Core terminal/);
});

test("the Herdr backend needs Windows and a complete Core terminal binding", () => {
	assert.equal(isHerdrAvailable({ HC_TERMINAL_ID: "t1", HC_TERMINAL_SOCKET: "pipe" }, "win32"), true);
	assert.equal(isHerdrAvailable({ HC_TERMINAL_ID: "t1", HC_SOCKET: "pipe" }, "win32"), true);
	assert.equal(isHerdrAvailable({ HC_TERMINAL_ID: "t1" }, "win32"), false);
	assert.equal(isHerdrAvailable({ HC_TERMINAL_ID: "t1", HC_TERMINAL_SOCKET: "socket" }, "linux"), false);
});
