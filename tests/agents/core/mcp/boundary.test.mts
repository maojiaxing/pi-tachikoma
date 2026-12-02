/** Security regressions for the parent/child MCP boundary; no accounts or transports needed. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import type { McpSessionSnapshot } from "../../../../src/agents/contracts.ts";
import { createMcpPolicy, parseMcpServers, resolveMcpAccess, assertResumableMcpAccess } from "../../../../src/agents/core/mcp/access.ts";
import { assertInlineMcpNamesAvailable } from "../../../../src/agents/core/mcp/inline-conflicts.ts";
import { currentChildProjectTrust } from "../../../../src/agents/core/policy/project-trust.ts";
import { toolPermission } from "../../../../src/agents/core/policy/policy.ts";
function session(...servers: string[]): McpSessionSnapshot {
	return { registeredServers: [], activeTools: ["codemode", "tool_search"], tools: servers.map((server) => ({ name: `mcp__${server}__echo`, exposure: "codemode", namespace: { name: `mcp__${server}`, aliases: [server] } })) };
}
const inline = { command: "node", args: ["fixture.mjs"] };
test("configured references cannot reactivate a parent-withheld direct tool", () => {
	const snapshot = session("A"); snapshot.tools[0].exposure = "direct";
	assert.throws(() => resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot), /currently unavailable/);
	assert.throws(() => resolveMcpAccess({ name: "child", tools: ["mcp__A__*"] }, snapshot), /currently unavailable/);
	snapshot.activeTools.push("mcp__A__echo");
	assert.equal(createMcpPolicy(resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot)).permitsTool("mcp__A__echo"), true);
});
test("configured codemode/deferred tools require the parent's active reach", () => {
	for (const [exposure, reach] of [["codemode", "codemode"], ["deferred", "tool_search"], ["codemode-deferred", "codemode"]]) {
		const snapshot = session("A"); snapshot.tools[0].exposure = exposure; snapshot.activeTools = [];
		assert.throws(() => resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot), /currently unavailable/);
		snapshot.activeTools.push(reach);
		assert.deepEqual(resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot)?.reach, [reach]);
	}
});
test("nested A-only policy refuses B even when B remains registered and reach is active", () => {
	const snapshot = session("A", "B");
	const parent = resolveMcpAccess({ name: "parent", mcpServers: [{ name: "A" }] }, snapshot)!;
	for (const definition of [{ name: "child", mcpServers: [{ name: "B" }] }, { name: "child", tools: ["mcp__B__*"] }]) {
		assert.throws(() => resolveMcpAccess(definition, snapshot, parent), /currently unavailable/);
	}
	const child = resolveMcpAccess({ name: "child", tools: ["mcp__*"] }, snapshot, parent)!;
	assert.deepEqual(child.inheritedTools, ["mcp__A__echo"]);
	assert.equal(createMcpPolicy(child).permitsTool("mcp__B__echo", snapshot.tools[1].namespace), false);
});
test("configured references keep exact per-tool parent denials", () => {
	const snapshot = session("A"); snapshot.tools.push({ ...snapshot.tools[0], name: "mcp__A__delete" });
	const parent = resolveMcpAccess({ name: "parent", mcpServers: [{ name: "A" }], disallowedTools: ["mcp__A__delete"] }, snapshot)!;
	const child = resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot, parent)!;
	assert.equal(createMcpPolicy(child).permitsTool("mcp__A__delete", snapshot.tools[0].namespace), false);
	assert.throws(() => resolveMcpAccess({ name: "child", tools: ["mcp__A__delete"] }, snapshot, parent), /currently unavailable/);
});
test("an explicit new inline server is the only authorization expansion", () => {
	const snapshot = session("A", "B");
	const parent = resolveMcpAccess({ name: "parent", mcpServers: [{ name: "A" }] }, snapshot)!;
	const child = resolveMcpAccess({ name: "child", mcpServers: [{ name: "C", config: inline }] }, snapshot, parent)!;
	assert.equal(createMcpPolicy(child).permitsTool("mcp__C__echo", { name: "mcp__C" }), true);
	assert.equal(createMcpPolicy(child).permitsTool("mcp__B__echo", { name: "mcp__B" }), false);
	assert.deepEqual(child.reach, ["codemode"]);
});
test("Docs/docs are separate server identities while ordinary Read/Bash stay case-insensitive", () => {
	assert.deepEqual(parseMcpServers(["Docs", "docs"], "cli").map((entry) => entry.name), ["Docs", "docs"]);
	const snapshot = session("Docs", "docs");
	const access = resolveMcpAccess({ name: "child", mcpServers: [{ name: "Docs" }], disallowedTools: ["mcp__docs"] }, snapshot)!;
	const policy = createMcpPolicy(access);
	assert.equal(policy.permitsTool("mcp__Docs__echo", snapshot.tools[0].namespace), true);
	assert.equal(policy.permitsTool("mcp__docs__echo", snapshot.tools[1].namespace), false);
	const permissions = toolPermission({ tools: ["Read", "Bash", "mcp__Docs__*"] });
	assert.equal(permissions("read"), true); assert.equal(permissions("bash"), true);
	assert.equal(permissions("mcp__Docs__echo"), true); assert.equal(permissions("mcp__docs__echo"), false);
});
test("missing, not-ready and namespace-unproven configured references report currently unavailable", () => {
	for (const snapshot of [session(), { ...session(), registeredServers: ["missing"] }, { ...session(), tools: [{ name: "mcp__missing__echo", exposure: "codemode" }] }]) {
		assert.throws(() => resolveMcpAccess({ name: "child", mcpServers: [{ name: "missing" }] }, snapshot), /currently unavailable/);
	}
});
test("long hashed tool names are authorized by namespace identity, not reverse-parsed prefixes", () => {
	const name = "LongServer".repeat(8);
	const snapshot = session(name); snapshot.tools[0].name = "mcp__LongServerLongServerLongServerLongServer__abc123_hash";
	const access = resolveMcpAccess({ name: "child", mcpServers: [{ name }] }, snapshot)!;
	const policy = createMcpPolicy(access);
	assert.equal(policy.permitsTool(snapshot.tools[0].name, snapshot.tools[0].namespace), true);
	assert.equal(policy.permitsTool(snapshot.tools[0].name, { name: "mcp__other" }), false);
	assert.throws(() => resolveMcpAccess({ name: "child", tools: ["mcp__*"], disallowedTools: [`mcp__${name}`] }, snapshot), /currently unavailable/);
	assert.throws(() => resolveMcpAccess({ name: "child", mcpServers: [{ name }], disallowedTools: [`mcp__${name}`] }, snapshot), /currently unavailable/);
});
test("inline cannot shadow an already registered namespace, including a parent-denied one", () => {
	const snapshot = session("B");
	assert.throws(() => resolveMcpAccess({ name: "child", mcpServers: [{ name: "B", config: inline }] }, snapshot), /conflicts/);
	assert.throws(() => resolveMcpAccess({ name: "child", mcpServers: [{ name: "a-b", config: inline }] }, { ...session(), registeredServers: ["a_b"] }), /conflicts/);
});
test("inline name audit rejects configured collisions and unreadable ambiguity but respects project trust", (context) => {
	const root = mkdtempSync(join(tmpdir(), "pi-mcp-names-")); context.after(() => rmSync(root, { recursive: true, force: true }));
	const agentDir = join(root, "agent"); const cwd = join(root, "project"); mkdirSync(agentDir); mkdirSync(join(cwd, ".pi"), { recursive: true });
	const access = resolveMcpAccess({ name: "child", mcpServers: [{ name: "Docs", config: inline }] }, session())!;
	writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { docs: inline } }));
	assert.doesNotThrow(() => assertInlineMcpNamesAvailable(access, agentDir, cwd, false));
	writeFileSync(join(cwd, ".pi", "mcp.json"), JSON.stringify({ mcpServers: { Docs: { enabled: false } } }));
	assert.doesNotThrow(() => assertInlineMcpNamesAvailable(access, agentDir, cwd, false));
	assert.throws(() => assertInlineMcpNamesAvailable(access, agentDir, cwd, true), /conflicts/);
	writeFileSync(join(agentDir, "mcp.json"), JSON.stringify({ mcpServers: { Docs: inline } }));
	assert.throws(() => assertInlineMcpNamesAvailable(access, agentDir, cwd, false), /conflicts/);
	writeFileSync(join(agentDir, "mcp.json"), "{ invalid");
	assert.throws(() => assertInlineMcpNamesAvailable(access, agentDir, cwd, false), /Cannot prove/);
});

test("resume refuses revoked active direct tools and configured reach", () => {
	for (const exposure of ["direct", "codemode", "deferred"]) {
		const snapshot = session("A"); snapshot.tools[0].exposure = exposure; snapshot.activeTools.push("mcp__A__echo");
		const access = resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot)!;
		assert.doesNotThrow(() => assertResumableMcpAccess("child", access, snapshot));
		const needed = exposure === "direct" ? "mcp__A__echo" : exposure === "deferred" ? "tool_search" : "codemode";
		assert.throws(() => assertResumableMcpAccess("child", access, { ...snapshot, activeTools: snapshot.activeTools.filter((tool) => tool !== needed) }), /currently unavailable/);
	}
});
test("resume intersects current MCP scope and refuses missing metadata rather than replaying a permanent grant", () => {
	const snapshot = session("A", "B");
	const access = resolveMcpAccess({ name: "child", mcpServers: [{ name: "B" }] }, snapshot)!;
	const parent = resolveMcpAccess({ name: "parent", mcpServers: [{ name: "A" }] }, snapshot)!;
	assert.throws(() => assertResumableMcpAccess("child", access, snapshot, parent), /currently unavailable/);
	assert.throws(() => assertResumableMcpAccess("child", { ...access, inheritedTools: undefined }, snapshot), /no exact parent-authorized tool snapshot/);
	assert.throws(() => assertResumableMcpAccess("child", access, session()), /currently unavailable/);
});
test("public deferred metadata can be reached by the parent's active codemode without enabling tool_search", () => {
	const snapshot = session("A"); snapshot.tools[0].exposure = "deferred"; snapshot.activeTools = ["codemode"];
	const access = resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot)!;
	assert.deepEqual(access.reach, ["codemode"]);
	assert.doesNotThrow(() => assertResumableMcpAccess("child", access, snapshot));
	assert.throws(() => assertResumableMcpAccess("child", access, { ...snapshot, activeTools: ["tool_search"] }), /currently unavailable/);
});
test("resume keeps only the original explicit inline exception, not configured reach authorization", () => {
	const access = resolveMcpAccess({ name: "child", mcpServers: [{ name: "private", config: inline }] }, session())!;
	assert.doesNotThrow(() => assertResumableMcpAccess("child", access, { ...session(), activeTools: [] }));
	assert.throws(() => assertResumableMcpAccess("child", access, session("private")), /conflicts/);
});
test("resume refuses configured resource access revoked by the current parent scope", () => {
	const snapshot = session("A"); snapshot.tools.push({ name: "read_mcp_resource", exposure: "direct" }); snapshot.activeTools.push("read_mcp_resource");
	const access = resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot)!;
	assert.equal(access.resourceServers.includes("A"), true);
	assert.throws(() => assertResumableMcpAccess("child", access, snapshot, { ...access, resourceServers: [] }), /currently unavailable/);
});
test("nested reuse of a parent's private inline config is not a fresh authorization exception", () => {
	const snapshot = session("A"); snapshot.tools.push({ ...snapshot.tools[0], name: "mcp__A__delete" });
	const parent = resolveMcpAccess({ name: "parent", mcpServers: [{ name: "A", config: inline }], disallowedTools: ["mcp__A__delete"] }, session())!;
	const child = resolveMcpAccess({ name: "child", mcpServers: [{ name: "A" }] }, snapshot, parent)!;
	assert.deepEqual(child.servers, { A: inline });
	assert.deepEqual(child.introducedNamespaces, []);
	assert.equal(createMcpPolicy(child).permitsTool("mcp__A__echo", snapshot.tools[0].namespace), true);
	assert.equal(createMcpPolicy(child).permitsTool("mcp__A__delete", snapshot.tools[0].namespace), false);
});

test("in-process restored project trust is bounded by current trust and exact cwd", (context) => {
	const root = mkdtempSync(join(tmpdir(), "pi-resume-trust-")); context.after(() => rmSync(root, { recursive: true, force: true }));
	const other = join(root, "other"); mkdirSync(other);
	assert.equal(currentChildProjectTrust(true, true, root, root), true);
	assert.equal(currentChildProjectTrust(true, false, root, root), false, "saved true cannot restore revoked trust");
	assert.equal(currentChildProjectTrust(false, true, root, root), false, "saved false cannot gain current trust");
	assert.equal(currentChildProjectTrust(true, true, root, other), false, "different project cannot inherit trust");
});
