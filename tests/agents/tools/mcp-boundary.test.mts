/** Parent policy security through real Pi sessions and a local stdio MCP fixture. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createSuiteFixture, textOf, waitFor } from "../../support/suite-fixture.mts";
const server = { command: process.execPath, args: ["--experimental-strip-types", fileURLToPath(new URL("../../support/mcp-echo-server.mts", import.meta.url))], exposure: "direct" };
function agents(definitions: Record<string, unknown>) { return { agents: JSON.stringify(definitions) }; }
function define(mcpServers: unknown, tools?: string) { return { description: "MCP boundary fixture", prompt: "", mcpServers, ...(tools ? { tools } : {}) }; }
function call(type: string) { return { name: "Agent", parameters: { description: "boundary", prompt: "boundary", subagent_type: type, run_in_background: false } }; }
function prepare(config: Record<string, unknown>) { return ({ agentDirectory }: { agentDirectory: string }) => { mkdirSync(agentDirectory, { recursive: true }); writeFileSync(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: config })); }; }
test("configured references and MCP entries cannot reopen a direct tool removed from the parent's active tools", async (context) => {
	const fixture = await createSuiteFixture(context, { builtins: true, prepare: prepare({ restricted: server }), flags: agents({ reference: define(["restricted"]), entry: define(undefined, "Read, mcp__restricted__*") }), tools: ["read", "Agent"] });
	await waitFor(() => fixture.session.getAllTools().some((tool) => tool.name === "mcp__restricted__echo"), "registered restricted tool");
	assert.equal(fixture.activeTools().includes("mcp__restricted__echo"), false);
	await fixture.call(call("reference")); await fixture.call(call("entry"));
	for (const result of fixture.toolResults("Agent")) { assert.equal(result.isError, true); assert.match(textOf(result.content), /currently unavailable/); }
	assert.equal(fixture.agentRequests.length, 0);
});
test("missing configured reference refuses before invoking a child", async (context) => {
	const fixture = await createSuiteFixture(context, { builtins: true, flags: agents({ missing: define(["missing"]) }) });
	await fixture.call(call("missing"));
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /missing[\s\S]*currently unavailable/);
	assert.equal(fixture.agentRequests.length, 0);
});
test("inline exception cannot shadow a disabled configured server even when it has no registered tools", async (context) => {
	const fixture = await createSuiteFixture(context, { builtins: true, prepare: prepare({ blocked: { ...server, enabled: false } }), flags: agents({ inline: define([{ blocked: server }]) }) });
	await fixture.call(call("inline"));
	assert.equal(fixture.toolResults("Agent")[0].isError, true);
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /conflicts with configured server/);
	assert.equal(fixture.agentRequests.length, 0);
});
test("nested A-only caller cannot request parent-registered B", async (context) => {
	const fixture = await createSuiteFixture(context, { builtins: true, environment: { PI_COCKPIT_MAX_SUBAGENT_DEPTH: "3" }, prepare: prepare({ A: server, B: server }), flags: agents({ parent: define(["A"], "Read, Agent, mcp__A__*"), child: define(["B"]) }) });
	await waitFor(() => fixture.activeTools().includes("mcp__A__echo") && fixture.activeTools().includes("mcp__B__echo"), "parent configured servers ready");
	fixture.setAgentResponder((request) => request.toolResultTexts.length ? `DONE ${request.toolResultTexts.join(" | ")}` : [call("child")]);
	await fixture.call(call("parent"));
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /B[\s\S]*currently unavailable/);
	assert.equal(fixture.agentRequests.length, 2, "only the A-scoped agent runs, no B child");
});
test("Docs/docs configured direct tools stay separated in a child's declared tools", async (context) => {
	const fixture = await createSuiteFixture(context, { builtins: true, prepare: prepare({ Docs: server, docs: server }), flags: agents({ upper: define(["Docs"]) }) });
	await waitFor(() => fixture.activeTools().includes("mcp__Docs__echo") && fixture.activeTools().includes("mcp__docs__echo"), "case-distinct servers ready");
	fixture.setAgentResponder((request) => request.toolResultTexts.length ? `DONE ${request.toolResultTexts.join(" | ")}` : [{ name: "mcp__Docs__echo", parameters: { text: "upper" } }]);
	await fixture.call(call("upper"));
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /ECHO:upper/);
	assert.ok(fixture.agentRequests[0].tools.includes("mcp__Docs__echo"));
	assert.ok(!fixture.agentRequests[0].tools.includes("mcp__docs__echo"));
});

test("resume intersects ordinary tools with the current parent's active inheritable set", async (context) => {
	const fixture = await createSuiteFixture(context);
	fixture.setAgentResponder(() => "DONE");
	await fixture.call({ ...call("general-purpose"), parameters: { ...call("general-purpose").parameters, name: "saved-tools" } });
	assert.ok(fixture.agentRequests[0].tools.includes("bash"));
	fixture.session.setActiveToolsByName(fixture.activeTools().filter((tool) => tool !== "bash"));
	await fixture.call({ name: "SendMessage", parameters: { to: "saved-tools", message: "continue" } });
	assert.equal(fixture.toolResults("SendMessage")[0].isError, false);
	await waitFor(() => fixture.agentRequests.length >= 2, "ordinary tool scoped resume");
	assert.ok(!fixture.agentRequests.at(-1)!.tools.includes("bash"));
	assert.ok(fixture.agentRequests.at(-1)!.tools.includes("read"));
});
test("resume refuses a saved configured direct tool after the parent removes it from active tools", async (context) => {
	const fixture = await createSuiteFixture(context, { builtins: true, prepare: prepare({ A: server }), flags: agents({ configured: define(["A"]) }) });
	await waitFor(() => fixture.activeTools().includes("mcp__A__echo"), "configured server ready");
	fixture.setAgentResponder(() => "FIRST_DONE");
	await fixture.call({ ...call("configured"), parameters: { ...call("configured").parameters, name: "saved" } });
	const before = fixture.agentRequests.length;
	fixture.session.setActiveToolsByName(fixture.activeTools().filter((tool) => tool !== "mcp__A__echo"));
	await fixture.call({ name: "SendMessage", parameters: { to: "saved", message: "continue" } });
	assert.equal(fixture.toolResults("SendMessage")[0].isError, true);
	assert.match(textOf(fixture.toolResults("SendMessage")[0].content), /currently unavailable[\s\S]*cannot resume/);
	assert.equal(fixture.agentRequests.length, before, "revoked authorization never invokes another child turn");
});
test("resume refuses a configured codemode grant after the parent's active reach is removed", async (context) => {
	let revokeCodemode = false;
	const fixture = await createSuiteFixture(context, {
		builtins: true,
		prepare: prepare({ A: { ...server, exposure: "codemode" } }),
		flags: agents({ configured: define(["A"]) }),
		otherExtension(api) {
			// Pi 1.9+ codemode re-enables itself on before_agent_start when deferred tools exist.
			api.on("before_agent_start", () => {
				if (revokeCodemode) api.setActiveTools(api.getActiveTools().filter((tool) => tool !== "codemode"));
			});
		},
	});
	await waitFor(() => fixture.session.getAllTools().some((tool) => tool.name === "mcp__A__echo") && fixture.activeTools().includes("codemode"), "configured codemode tool and reach ready");
	fixture.setAgentResponder(() => "FIRST_DONE");
	await fixture.call({ ...call("configured"), parameters: { ...call("configured").parameters, name: "saved-code" } });
	assert.equal(fixture.toolResults("Agent")[0].isError, false, textOf(fixture.toolResults("Agent")[0].content));
	const before = fixture.agentRequests.length;
	revokeCodemode = true;
	fixture.session.setActiveToolsByName(fixture.activeTools().filter((tool) => tool !== "codemode"));
	await fixture.call({ name: "SendMessage", parameters: { to: "saved-code", message: "continue" } });
	assert.equal(fixture.toolResults("SendMessage")[0].isError, true);
	assert.match(textOf(fixture.toolResults("SendMessage")[0].content), /currently unavailable[\s\S]*cannot resume/);
	assert.equal(fixture.agentRequests.length, before);
});
test("resume retains an explicitly new private inline server without granting configured tools", async (context) => {
	const fixture = await createSuiteFixture(context, { flags: agents({ private: define([{ private: server }]) }) });
	fixture.setAgentResponder((request) => request.toolResultTexts.length ? `DONE ${request.toolResultTexts.join(" | ")}` : [{ name: "mcp__private__echo", parameters: { text: "private" } }]);
	await fixture.call({ ...call("private"), parameters: { ...call("private").parameters, name: "saved-private" } });
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /ECHO:private/);
	await fixture.call({ name: "SendMessage", parameters: { to: "saved-private", message: "continue private" } });
	assert.equal(fixture.toolResults("SendMessage")[0].isError, false);
	await waitFor(() => fixture.agentRequests.length >= 3, "resumed inline child turn");
	assert.ok(fixture.agentRequests.at(-1)!.tools.includes("mcp__private__echo"));
});
test("nested configured reference can reuse the parent's private inline server without expanding authority", async (context) => {
	const fixture = await createSuiteFixture(context, { flags: agents({ parent: define([{ A: server }], "Read, Agent, mcp__A__*"), child: define(["A"]) }) });
	fixture.setAgentResponder((request) => request.toolResultTexts.length ? `DONE ${request.toolResultTexts.join(" | ")}` : request.userTexts.at(-1) === "nested" ? [{ name: "mcp__A__echo", parameters: { text: "nested" } }] : [{ name: "Agent", parameters: { ...call("child").parameters, prompt: "nested" } }]);
	await fixture.call(call("parent"));
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /ECHO:nested/);
});
