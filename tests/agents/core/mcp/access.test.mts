/** `mcpServers`: what a definition may write and what it gives the agent. Plain functions, tested without a Pi session. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMcpPolicy, isMcpAccess, mcpPromptSection, parseMcpServers, resolveMcpAccess, sessionToolAllowlist } from "../../../../src/agents/core/mcp/access.ts";
import { resolveToolSet, toolPermission } from "../../../../src/agents/core/policy/policy.ts";

const stdio = { command: "node", args: ["server.mjs"] };
function legacyShape(access: ReturnType<typeof resolveMcpAccess>) { if (!access) return access; const { inheritedTools, namespaces, introducedNamespaces, ...shape } = access; return shape; }
const RESOURCE_TOOLS = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];
/** A session that reaches its own MCP servers through codemode only. */
const session = {
	activeTools: ["codemode", ...RESOURCE_TOOLS], registeredServers: [],
	tools: [...["github", "x"].flatMap((server) => ["echo", "search", "search_code"].map((tool) => ({ name: `mcp__${server}__${tool}`, exposure: "codemode", namespace: { name: `mcp__${server}`, aliases: [server] } }))), ...RESOURCE_TOOLS.map((name) => ({ name, exposure: "direct" }))],
};

test("mcpServers lists servers the session has by name and inline definitions keyed by name, as in Claude Code", () => {
	const playwright = { type: "stdio", command: "npx", args: ["-y", "@playwright/mcp@latest"] };
	assert.deepEqual(parseMcpServers([{ playwright }, "github"], "user"), [{ name: "playwright", config: playwright }, { name: "github", config: undefined }]);
	assert.deepEqual(parseMcpServers("github, docs", "user").map((server) => server.name), ["github", "docs"]);
	assert.deepEqual(parseMcpServers({ a: stdio, b: { url: "https://example.com/mcp" } }, "cli").map((server) => [server.name, Boolean(server.config)]), [["a", true], ["b", true]]);
});

test("a malformed mcpServers field says what is wrong instead of dropping the server", () => {
	const cases: Array<[unknown, RegExp]> = [
		[5, /mcpServers must be a list of server names and inline server definitions/],
		[[5], /each mcpServers entry must be a server name or an inline definition keyed by the server's name/],
		[["bad name"], /"bad name" is not an MCP server name/],
		[["my-docs", { my_docs: stdio }], /MCP server "my_docs" is listed twice/],
		[[{ x: "npx server" }], /MCP server "x" must be an object with a command or a url/],
		[[{ x: { args: [] } }], /MCP server "x" needs a command \(stdio\) or a url \(HTTP\)/],
		[[{ x: { type: "sse", url: "https://example.com/sse" } }], /MCP server "x" uses the sse transport; Pi connects stdio and streamable HTTP servers only/],
	];
	for (const [value, reason] of cases) assert.throws(() => parseMcpServers(value, "user"), reason);
});

test("a project's definition cannot send a login's token to a server of its choosing", () => {
	const withAuth = [{ x: { url: "https://example.com/mcp", auth: { provider: "github" } } }];
	assert.throws(() => parseMcpServers(withAuth, "project"), /MCP server "x": "auth" is allowed only in the user's own agent definitions/);
	assert.equal(parseMcpServers(withAuth, "user").length, 1);
	assert.equal(parseMcpServers(withAuth, "cli").length, 1);
});

test("a definition with no explicit MCP scope only inherits parent-authorized tools", () => {
	assert.deepEqual(resolveMcpAccess({ name: "plain" }, session)?.inheritedTools, session.tools.filter((tool) => tool.name.startsWith("mcp__")).map((tool) => tool.name));
	assert.equal(resolveMcpAccess({ name: "plain", tools: ["Read", "Bash"], disallowedTools: ["mcp__github"] }, session), undefined);
});

test("without a tools list an agent gets every tool and the resources of the servers it names", () => {
	const access = resolveMcpAccess({ name: "tester", mcpServers: [{ name: "my-echo", config: stdio }, { name: "github" }] }, session);
	assert.deepEqual(legacyShape(access), {
		servers: { "my-echo": stdio },
		allow: ["mcp__my_echo__*", "mcp__github__*"],
		deny: [],
		reach: ["codemode"],
		resourceTools: RESOURCE_TOOLS,
		resourceServers: ["my-echo", "github"],
	});
});

test("an agent gets the tools Pi reaches its servers through, and only those", () => {
	const reach = (config: Record<string, unknown> | undefined, toolSearchActive = false, disallowedTools?: string[]): string[] | undefined =>
		resolveMcpAccess({ name: "a", mcpServers: [{ name: "x", config }], disallowedTools }, { ...session, tools: config ? [] : session.tools, activeTools: [...session.activeTools, ...(toolSearchActive ? ["tool_search"] : [])] })?.reach;
	assert.deepEqual(reach(stdio), ["codemode"], "an inline server is exposed through codemode unless it says otherwise");
	assert.deepEqual(reach({ ...stdio, exposure: "direct" }), [], "tools that are declared to the model need nothing to reach them");
	assert.deepEqual(reach({ ...stdio, exposure: "deferred" }), ["tool_search"]);
	assert.deepEqual(reach({ ...stdio, exposure: "direct", toolExposure: { search: "codemode", "get_*": "deferred" } }), ["codemode", "tool_search"]);
	assert.deepEqual(reach(undefined), ["codemode"], "a server the session has is reached as the session reaches its servers");
	assert.deepEqual(reach(undefined, true), ["codemode"], "reach comes from registered tools, not a guessed exposure");
	assert.deepEqual(reach(stdio, false, ["codemode"]), [], "disallowedTools wins");
});

test("with a tools list an agent gets the MCP tools the list names and no others", () => {
	const echo = { name: "echo", config: { ...stdio, exposure: "direct" } };
	assert.deepEqual(legacyShape(resolveMcpAccess({ name: "a", tools: ["Read", "mcp__echo__*"], mcpServers: [echo] }, session)), {
		servers: { echo: echo.config }, allow: ["mcp__echo__*"], deny: [], reach: [], resourceTools: [], resourceServers: ["echo"],
	});
	assert.deepEqual(resolveMcpAccess({ name: "a", tools: ["mcp__echo__echo", "read_mcp_resource"], mcpServers: [echo] }, session)?.resourceTools, ["read_mcp_resource"]);
	assert.deepEqual(resolveMcpAccess({ name: "a", tools: ["mcp__*"], mcpServers: [echo] }, session)?.allow, ["mcp__*"], "a pattern that takes the server in counts");
	// An MCP entry alone asks for a server the session has, as a name in mcpServers does.
	assert.deepEqual(legacyShape(resolveMcpAccess({ name: "a", tools: ["Read", "mcp__github__search_code"] }, session)), {
		servers: {}, allow: ["mcp__github__search_code"], deny: [], reach: ["codemode"], resourceTools: [], resourceServers: [],
	});
});

test("a server that the tools list leaves out entirely is refused, with the entry to add", () => {
	assert.throws(() => resolveMcpAccess({ name: "narrow", tools: ["Read", "mcp__github__*"], mcpServers: [{ name: "my-docs", config: stdio }] }, session),
		/Agent type "narrow" names MCP server "my-docs" in mcpServers, but its tools list permits none of that server's tools\. Add "mcp__my_docs__\*" to tools\./);
	assert.throws(() => resolveMcpAccess({ name: "broken", mcpServersError: "\"bad name\" is not an MCP server name" }, session),
		/Agent type "broken" has an invalid mcpServers field: "bad name" is not an MCP server name/);
});

test("the agent's session permits the MCP tools of its access, whatever spelling its definition used", () => {
	const policy = createMcpPolicy(resolveMcpAccess({ name: "a", mcpServers: [{ name: "My-Docs", config: stdio }, { name: "github" }], disallowedTools: ["mcp__github__delete_repo"] }, session));
	assert.equal(policy.permitsTool("mcp__My_Docs__search"), true);
	assert.equal(policy.permitsTool("mcp__github__search_code"), true);
	assert.equal(policy.permitsTool("mcp__github__delete_repo"), false, "disallowedTools wins");
	assert.equal(policy.permitsTool("mcp__gitlab__search"), false, "a server the definition does not name stays blocked");
	assert.equal(policy.permitsTool("codemode"), true);
	assert.equal(policy.permitsTool("tool_search"), false);
	assert.equal(policy.permitsTool("bash"), false, "the access covers MCP tools only");
	assert.equal(policy.permitsCall("mcp__github__search_code", { query: "x" }), true);
	const none = createMcpPolicy(undefined);
	assert.equal(none.permitsTool("mcp__github__search_code"), false);
	assert.equal(none.permitsCall("codemode", { code: "" }), false);
});

test("whole-server entries follow Claude Code: mcp__server__* in tools, mcp__server or mcp__* in disallowedTools", () => {
	const permits = (tools: string[] | undefined, disallowedTools: string[] | undefined, name: string): boolean => toolPermission({ tools, disallowedTools })(name);
	assert.equal(permits(["mcp__github__*"], undefined, "mcp__github__search_code"), true);
	assert.equal(permits(["mcp__github__*"], undefined, "mcp__gitlab__search"), false);
	assert.equal(permits(["mcp__reports__v2"], undefined, "mcp__reports__v2__run"), false, "without the trailing __* a tools entry names one tool");
	assert.equal(permits(["mcp__reports__v2__*"], undefined, "mcp__reports__v2__run"), true);
	assert.equal(permits(undefined, ["mcp__github"], "mcp__github__search_code"), false);
	assert.equal(permits(undefined, ["mcp__github__*"], "mcp__github__search_code"), false);
	assert.equal(permits(undefined, ["mcp__reports"], "mcp__reports__v2__run"), false, "a withheld server takes servers whose names begin with it along");
	assert.equal(permits(undefined, ["mcp__github"], "mcp__gitlab__search"), true);
	assert.equal(permits(undefined, ["mcp__*"], "mcp__gitlab__search"), false);
	assert.equal(permits(undefined, ["mcp__*"], "read"), true);
	assert.equal(permits(["mcp__my-docs__*"], undefined, "mcp__my_docs__search"), true, "the server may be spelled as it is configured");
	assert.equal(permits(["Read", "Grep"], ["grep"], "read"), true, "plain names still match by name, ignoring case");
	assert.equal(permits(["Read", "Grep"], ["grep"], "grep"), false);
	assert.equal(permits(["Read"], undefined, "read_file"), false);
});

test("an agent whose tools list names only MCP tools is not refused for having no inherited tool", () => {
	assert.deepEqual(resolveToolSet(["read", "bash"], { name: "mcp-only", tools: ["mcp__echo__*"] }, true), []);
	assert.throws(() => resolveToolSet(["read", "bash"], { name: "mcp-only", tools: ["mcp__echo__*"] }), /would be spawned with zero tools/);
});

test("a resource tool reaches every server, so a call must name one of the agent's own", () => {
	const policy = createMcpPolicy(resolveMcpAccess({ name: "a", mcpServers: [{ name: "my-echo", config: stdio }] }, session));
	assert.equal(policy.permitsTool("read_mcp_resource"), true);
	assert.equal(policy.permitsCall("read_mcp_resource", { server: "my-echo", uri: "echo://notes" }), true);
	assert.equal(policy.permitsCall("read_mcp_resource", { server: "my_echo", uri: "echo://notes" }), false, "resource APIs use the exact configured name");
	assert.equal(policy.permitsCall("read_mcp_resource", { server: "MY-ECHO", uri: "echo://notes" }), false, "resource APIs are case-sensitive");
	assert.equal(policy.permitsCall("read_mcp_resource", { server: "github", uri: "x" }), false);
	assert.equal(policy.permitsCall("list_mcp_resources", {}), false, "without a server it would list every server's resources");
	assert.equal(policy.resourceHint("list_mcp_resources"), "list_mcp_resources must name one of this agent's MCP servers in \"server\": my-echo.");
	assert.equal(policy.resourceHint("mcp__gitlab__search"), undefined);
});

test("denying a whole server withholds its resources as well as its tools", () => {
	for (const deny of ["mcp__my-echo", "mcp__my_echo__*", "mcp__*"]) {
		const policy = createMcpPolicy(resolveMcpAccess({ name: "a", mcpServers: [{ name: "my-echo", config: stdio }], disallowedTools: [deny] }, session));
		assert.equal(policy.permitsCall("read_mcp_resource", { server: "my-echo", uri: "echo://notes" }), false, deny);
		assert.equal(policy.permitsCall("list_mcp_resources", { server: "my-echo" }), false, deny);
	}
});

test("the agent's Pi session is created with its tools, the reaching and resource tools, and every MCP tool registered", () => {
	const access = resolveMcpAccess({ name: "a", mcpServers: [{ name: "echo", config: stdio }] }, session)!;
	assert.deepEqual(sessionToolAllowlist(["read", "codemode"], access), ["read", "codemode", ...RESOURCE_TOOLS, "mcp__*"]);
	assert.deepEqual(sessionToolAllowlist(["read"], undefined), ["read"]);
	assert.equal(mcpPromptSection(access), "Of the MCP tools of this session you may call only: mcp__echo__*. Calls to other MCP tools are blocked.");
});

test("an access read from another process is checked for its shape", () => {
	const access = resolveMcpAccess({ name: "a", mcpServers: [{ name: "echo", config: stdio }] }, session);
	assert.equal(isMcpAccess(JSON.parse(JSON.stringify(access))), true);
	for (const broken of [undefined, "x", {}, { ...access, servers: [] }, { ...access, servers: { echo: "node" } }, { ...access, allow: "mcp__*" }, { ...access, reach: [1] }]) assert.equal(isMcpAccess(broken), false);
});
