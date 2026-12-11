/** `mcpServers` in agent definitions, through a real Pi session, the real MCP client and a real stdio server. */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { createSuiteFixture, textOf, waitFor, type FixtureAgentRequest, type FixtureAgentResponse } from "../../support/suite-fixture.mts";

const SERVER_SCRIPT = fileURLToPath(new URL("../../support/mcp-echo-server.mts", import.meta.url));

/** An echo server's config and the log it writes: when its process started and ended, and every call it got. */
function echoServer(testContext: TestContext, extra: Record<string, unknown> = {}) {
	const directory = mkdtempSync(join(tmpdir(), "pi-cockpit-mcp-"));
	testContext.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
	const logFile = join(directory, "echo.log");
	return {
		config: { command: process.execPath, args: ["--experimental-strip-types", SERVER_SCRIPT], env: { MCP_ECHO_LOG: logFile }, ...extra },
		log: (): string[] => existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter(Boolean) : [],
	};
}

/** An agent that makes the given calls one after the other and then reports every result it got. */
function inSequence(...steps: FixtureAgentResponse[]): (request: FixtureAgentRequest) => FixtureAgentResponse {
	return (request) => steps[request.toolResultTexts.length] ?? `DONE ${request.toolResultTexts.join(" | ")}`;
}

function agentCall(definitionName: string): Parameters<Awaited<ReturnType<typeof createSuiteFixture>>["call"]>[number] {
	return { name: "Agent", parameters: { description: "use the server", prompt: "use the server", subagent_type: definitionName, run_in_background: false } };
}

test("an agent gets the tools of a server its definition defines, the conversation that starts it does not, and the server ends with the agent", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, { flags: { agents: JSON.stringify({ "echo-user": { description: "Uses the echo server", prompt: "", mcpServers: [{ echo: echo.config }] } }) } });
	fixture.setAgentResponder(inSequence([{ name: "mcp__echo__echo", parameters: { text: "hi" } }]));
	await fixture.call(agentCall("echo-user"));
	assert.deepEqual(fixture.extensionErrors, []);
	const [result] = fixture.toolResults("Agent");
	assert.equal(result.isError, false, textOf(result.content));
	assert.match(textOf(result.content), /DONE ECHO:hi/);
	assert.ok(fixture.agentRequests[0].tools.includes("mcp__echo__echo"), fixture.agentRequests[0].tools.join(", "));
	assert.ok(!fixture.agentRequests[0].tools.includes("codemode"), "tools declared to the model need nothing to reach them");
	assert.match(fixture.agentRequests[0].systemPrompt, /Of the MCP tools of this session you may call only: mcp__echo__\*/);
	assert.deepEqual(fixture.session.getAllTools().filter((tool) => tool.name.startsWith("mcp__")), [], "the server exists in the agent's session only");
	await waitFor(() => echo.log().some((line) => line.startsWith("stopped")), "the server's process to end with the agent");
	assert.deepEqual(echo.log().map((line) => line.split(" ")[0]), ["started", "call", "stopped"]);
});

test("a stopped agent's server ends with it", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, { flags: { agents: JSON.stringify({ "echo-user": { description: "Uses the echo server", prompt: "", mcpServers: [{ echo: echo.config }] } }) } });
	// After its call the agent holds its answer, as the fixture's provider does for a WAIT task.
	fixture.setAgentResponder((request) => request.toolResultTexts.length ? undefined : [{ name: "mcp__echo__echo", parameters: { text: "hi" } }]);
	await fixture.call({ name: "Agent", parameters: { description: "use the server", prompt: "use the server, then WAIT", subagent_type: "echo-user", name: "held", run_in_background: true } });
	await waitFor(() => echo.log().some((line) => line.startsWith("call")), "the agent's call to reach the server");
	await fixture.call({ name: "TaskStop", parameters: { task_id: "held" } });
	assert.equal(fixture.toolResults("TaskStop")[0].isError, false, textOf(fixture.toolResults("TaskStop")[0].content));
	await waitFor(() => echo.log().some((line) => line.startsWith("stopped")), "the server's process to end with the stopped agent");
	assert.deepEqual(echo.log().map((line) => line.split(" ")[0]), ["started", "call", "stopped"]);
});

test("a server with Pi's default exposure is reached through codemode, which the agent gets with it", async (testContext) => {
	const echo = echoServer(testContext);
	const fixture = await createSuiteFixture(testContext, { flags: { agents: JSON.stringify({ "echo-user": { description: "Uses the echo server", prompt: "", mcpServers: [{ echo: echo.config }] } }) } });
	fixture.setAgentResponder(inSequence([{ name: "codemode", parameters: { code: "const result = await tools.mcp__echo__echo({ text: \"scripted\" }); return result.content[0].text;" } }]));
	await fixture.call(agentCall("echo-user"));
	assert.deepEqual(fixture.extensionErrors, []);
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /DONE[\s\S]*ECHO:scripted/);
	assert.ok(fixture.agentRequests[0].tools.includes("codemode"));
	assert.ok(!fixture.agentRequests[0].tools.includes("mcp__echo__echo"));
	assert.ok(!fixture.activeTools().includes("codemode"), "the conversation that starts the agent does not gain codemode");
	assert.deepEqual(echo.log().filter((line) => line.startsWith("call")), ["call echo {\"text\":\"scripted\"}"]);
});

test("tool_search can load a deferred MCP tool without making another server callable", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "deferred" });
	const other = echoServer(testContext, { exposure: "deferred" });
	const fixture = await createSuiteFixture(testContext, {
		flags: { agents: JSON.stringify({ searcher: { description: "Searches tools", prompt: "", mcpServers: [{ echo: echo.config }] } }) },
		prepare: ({ agentDirectory }) => {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: { other: other.config } }));
		},
	});
	fixture.setAgentResponder(inSequence(
		[{ name: "tool_search", parameters: { query: "echo", limit: 10 } }],
		[{ name: "mcp__echo__echo", parameters: { text: "discovered" } }],
		[{ name: "mcp__other__echo", parameters: { text: "blocked" } }],
	));
	await fixture.call(agentCall("searcher"));
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /ECHO:discovered/);
	assert.ok(fixture.agentRequests[0].tools.includes("tool_search"));
	assert.ok(fixture.agentRequests.slice(1).some((request) => request.tools.includes("mcp__echo__echo")));
	assert.ok(fixture.agentRequests.every((request) => !request.tools.includes("mcp__other__echo")));
	assert.deepEqual(other.log().filter((line) => line.startsWith("call")), []);
});

test("mcpServers names a server the session has, and the session's other servers stay blocked for the agent", async (testContext) => {
	const other = echoServer(testContext, { exposure: "direct" });
	const third = echoServer(testContext);
	const fixture = await createSuiteFixture(testContext, {
		builtins: true,
		flags: { agents: JSON.stringify({ "other-user": { description: "Uses one configured server", prompt: "", mcpServers: ["other"] } }) },
		prepare: ({ agentDirectory }) => {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: { other: other.config, third: third.config } }));
		},
	});
	await waitFor(() => fixture.activeTools().includes("mcp__other__echo"), "the parent to inherit its configured tool");
	const refusedCall = "try { await tools.mcp__third__echo({ text: \"x\" }); return \"CALLED\"; } catch (error) { return \"REFUSED: \" + error.message; }";
	fixture.setAgentResponder(inSequence([{ name: "mcp__other__echo", parameters: { text: "named" } }], [{ name: "codemode", parameters: { code: refusedCall } }]));
	await fixture.call(agentCall("other-user"));
	assert.deepEqual(fixture.extensionErrors, []);
	const report = textOf(fixture.toolResults("Agent")[0].content);
	assert.match(report, /ECHO:named/);
	assert.match(report, /REFUSED: [\s\S]*mcp__third__echo is outside this agent's tools/);
	assert.ok(fixture.agentRequests[0].tools.includes("mcp__other__echo"));
	assert.deepEqual(third.log().filter((line) => line.startsWith("call")), []);

	// An agent type that names no server keeps to the tools of the conversation that starts it.
	fixture.setAgentResponder(inSequence());
	await fixture.call({ name: "Agent", parameters: { description: "plain", prompt: "plain", run_in_background: false } });
	assert.deepEqual(fixture.agentRequests.at(-1)!.tools.filter((name) => name.startsWith("mcp__")), ["mcp__other__echo"]);
});

test("with a tools list the agent gets the MCP tools the list names, and a server the list leaves out is refused", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, { flags: { agents: JSON.stringify({
		forgetful: { description: "Lists no MCP tool", prompt: "", tools: "Read", mcpServers: [{ echo: echo.config }] },
		narrow: { description: "Lists the server", prompt: "", tools: "Read, mcp__echo__*", mcpServers: [{ echo: echo.config }] },
	}) } });
	await fixture.call(agentCall("forgetful"));
	const [refused] = fixture.toolResults("Agent");
	assert.equal(refused.isError, true);
	assert.match(textOf(refused.content), /names MCP server "echo" in mcpServers, but its tools list permits none of that server's tools\. Add "mcp__echo__\*" to tools\./);
	assert.deepEqual(echo.log(), [], "a refused agent starts no server");

	fixture.setAgentResponder(inSequence([{ name: "mcp__echo__echo", parameters: { text: "listed" } }]));
	await fixture.call(agentCall("narrow"));
	assert.match(textOf(fixture.toolResults("Agent")[1].content), /DONE ECHO:listed/);
	assert.deepEqual([...fixture.agentRequests[0].tools].sort(), ["mcp__echo__echo", "read"]);
});

test("a definition file takes Claude Code's mcpServers list, and one with a malformed list refuses to start instead of running without its server", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, {
		prepare: ({ agentDirectory }) => {
			mkdirSync(join(agentDirectory, "agents"), { recursive: true });
			writeFileSync(join(agentDirectory, "agents", "browser-tester.md"), [
				"---", "name: browser-tester", "description: Tests with its own server", "mcpServers:",
				"  # Inline definition: scoped to this agent only",
				"  - echo:", "      type: stdio", `      command: ${JSON.stringify(echo.config.command)}`, `      args: ${JSON.stringify(echo.config.args)}`,
				"      env:", `        MCP_ECHO_LOG: ${JSON.stringify(echo.config.env.MCP_ECHO_LOG)}`, "      exposure: direct",
				"---", "Use the echo tool.",
			].join("\n"));
			writeFileSync(join(agentDirectory, "agents", "broken.md"), ["---", "name: broken", "description: Has a server Pi cannot connect", "mcpServers:", "  - legacy:", "      type: sse", "      url: https://example.com/sse", "---", "Body."].join("\n"));
		},
	});
	fixture.setAgentResponder(inSequence([{ name: "mcp__echo__echo", parameters: { text: "from a file" } }]));
	await fixture.call(agentCall("browser-tester"));
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /DONE ECHO:from a file/);
	assert.match(await fixture.command("/agents"), /^  broken\s+·\s+user \(~\/\.pi\/agent\/agents\)$/m, "the definition stays listed");
	await fixture.call(agentCall("broken"));
	const refused = fixture.toolResults("Agent")[1];
	assert.equal(refused.isError, true);
	assert.match(textOf(refused.content), /Agent type "broken" has an invalid mcpServers field: MCP server "legacy" uses the sse transport/);
});

test("the agent may read the resources of its own servers, and a resource call must name one of them", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, { flags: { agents: JSON.stringify({ reader: { description: "Reads resources", prompt: "", mcpServers: [{ echo: echo.config }] } }) } });
	fixture.setAgentResponder(inSequence(
		[{ name: "read_mcp_resource", parameters: { server: "echo", uri: "echo://notes" } }],
		[{ name: "list_mcp_resources", parameters: {} }],
	));
	await fixture.call(agentCall("reader"));
	assert.deepEqual(fixture.extensionErrors, []);
	const report = textOf(fixture.toolResults("Agent")[0].content);
	assert.match(report, /ECHO_NOTES/);
	assert.match(report, /list_mcp_resources must name one of this agent's MCP servers in "server": echo\./);
});

test("a server Pi refuses ends the agent before it starts, with Pi's reason", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { flags: { agents: JSON.stringify({ unsafe: { description: "Has a config Pi rejects", prompt: "", mcpServers: [{ odd: { command: "node", exposure: "everywhere" } }] } }) } });
	await fixture.call(agentCall("unsafe"));
	const [refused] = fixture.toolResults("Agent");
	assert.equal(refused.isError, true);
	assert.match(textOf(refused.content), /Invalid MCP server registered[\s\S]*odd/);
	assert.equal(fixture.agentRequests.length, 0);
});

test("--agent connects the definition's servers for the main conversation and keeps their tools inside its tools list", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, {
		builtins: true,
		flags: { agent: "tester", agents: JSON.stringify({ tester: { description: "Runs with its own server", prompt: "", tools: "Read, mcp__echo__*", mcpServers: [{ echo: echo.config }] } }) },
	});
	assert.deepEqual(fixture.extensionErrors, []);
	await waitFor(() => fixture.activeTools().includes("mcp__echo__echo"), "the server's tool to be declared");
	await fixture.call({ name: "mcp__echo__echo", parameters: { text: "main" } });
	assert.match(textOf(fixture.toolResults("mcp__echo__echo")[0].content), /ECHO:main/);
	assert.deepEqual(fixture.activeTools().sort(), ["mcp__echo__echo", "read"]);
});

test("--agent stops the session when the definition's tools list leaves its own server out", async (testContext) => {
	testContext.after(() => { process.exitCode = undefined; });
	const echo = echoServer(testContext);
	const fixture = await createSuiteFixture(testContext, {
		builtins: true,
		flags: { agent: "forgetful", agents: JSON.stringify({ forgetful: { description: "Lists no MCP tool", prompt: "", tools: "Read", mcpServers: [{ echo: echo.config }] } }) },
	});
	process.exitCode = undefined;
	assert.match(fixture.notifications[0] ?? "", /Add "mcp__echo__\*" to tools\.[\s\S]*this session runs nothing/);
	assert.deepEqual(fixture.activeTools(), []);
	assert.deepEqual(echo.log(), []);
});

test("a failed MCP initialization closes the transport and never invokes its tools", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	Object.assign(echo.config.env, { MCP_ECHO_FAIL_INITIALIZE: "1" });
	const fixture = await createSuiteFixture(testContext, { flags: { agents: JSON.stringify({ reader: { description: "Has a failing server", prompt: "", mcpServers: [{ echo: echo.config }] } }) } });
	fixture.setAgentResponder(inSequence([{ name: "mcp__echo__echo", parameters: { text: "unavailable" } }]));
	await fixture.call(agentCall("reader"));
	await waitFor(() => {
		const events = echo.log().map((line) => line.split(" ")[0]);
		const started = events.filter((event) => event === "started").length;
		return started > 0 && events.filter((event) => event === "stopped").length === started;
	}, "failed initialization transport to close");
	const events = echo.log().map((line) => line.split(" "));
	const started = events.filter(([event]) => event === "started").map(([, pid]) => pid);
	const stopped = events.filter(([event]) => event === "stopped").map(([, pid]) => pid);
	assert.ok(started.length >= 1);
	assert.deepEqual(stopped.sort(), started.sort());
	assert.ok(fixture.agentRequests.every((request) => !request.tools.includes("mcp__echo__echo")));
});

test("a child's MCP cleanup leaves shared extension state intact in its parent", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	let probeLog = "";
	const fixture = await createSuiteFixture(testContext, {
		flags: { agents: JSON.stringify({ reader: { description: "Uses echo", prompt: "", mcpServers: [{ echo: echo.config }] } }) },
		prepare: ({ agentDirectory, cwd }) => {
			mkdirSync(agentDirectory, { recursive: true });
			probeLog = join(cwd, "shared-state.log");
			const extension = join(cwd, "shared-state.ts");
			writeFileSync(extension, `
import { appendFileSync } from "node:fs";
let owner;
export default function(pi) {
  pi.on("session_start", (_event, ctx) => { owner ??= ctx.sessionManager.getSessionId(); });
  pi.on("session_shutdown", () => { owner = undefined; appendFileSync(${JSON.stringify(probeLog)}, "shutdown\\n"); });
  pi.on("tool_result", (event, ctx) => { if (event.toolName === "Agent") appendFileSync(${JSON.stringify(probeLog)}, owner === ctx.sessionManager.getSessionId() ? "parent intact\\n" : "parent cleared\\n"); });
}
`);
			writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({ extensions: [extension] }));
			return [extension];
		},
	});
	fixture.setAgentResponder(inSequence([{ name: "mcp__echo__echo", parameters: { text: "shared" } }]));
	await fixture.call(agentCall("reader"));
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /ECHO:shared/);
	await waitFor(() => echo.log().some((line) => line.startsWith("stopped")), "the child's MCP transport to close");
	assert.equal(readFileSync(probeLog, "utf8"), "parent intact\n");
});

test("an inherited resource tool cannot bypass the definition's server scope, including through codemode", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const other = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, {
		builtins: true,
		flags: { agents: JSON.stringify({ reader: { description: "Reads one server", prompt: "", tools: "Read, codemode, read_mcp_resource, list_mcp_resources, mcp__echo__*", mcpServers: ["echo"] } }) },
		prepare: ({ agentDirectory }) => {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: { echo: echo.config, other: other.config } }));
		},
	});
	await waitFor(() => fixture.activeTools().includes("read_mcp_resource"), "inherited MCP resources");
	fixture.setAgentResponder(inSequence(
		[{ name: "read_mcp_resource", parameters: { server: "echo", uri: "echo://notes" } }],
		[{ name: "read_mcp_resource", parameters: { server: "other", uri: "echo://notes" } }],
		[{ name: "codemode", parameters: { code: 'try { await tools.read_mcp_resource({server:"other", uri:"echo://notes"}); return "LEAKED"; } catch (e) { return e.message; }' } }],
		[{ name: "list_mcp_resources", parameters: {} }],
	));
	await fixture.call(agentCall("reader"));
	const report = textOf(fixture.toolResults("Agent")[0].content);
	assert.match(report, /ECHO_NOTES/);
	assert.match(report, /must name one of this agent's MCP servers/);
	assert.doesNotMatch(report, /LEAKED/);
	assert.deepEqual(other.log().filter((line) => line.startsWith("read")), []);
});

test("--agent refuses configured resource references until the parent namespace is registered", async (testContext) => {
	testContext.after(() => { process.exitCode = undefined; });
	const echo = echoServer(testContext, { exposure: "direct" });
	const other = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, {
		builtins: true,
		flags: { agent: "reader", agents: JSON.stringify({ reader: { description: "Reads one server", prompt: "", tools: "read_mcp_resource, mcp__echo__*", mcpServers: ["echo"] } }) },
		prepare: ({ agentDirectory }) => {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: { echo: echo.config, other: other.config } }));
		},
	});
	process.exitCode = undefined;
	assert.match(fixture.notifications[0] ?? "", /echo[\s\S]*currently unavailable[\s\S]*this session runs nothing/);
	assert.deepEqual(fixture.activeTools(), []);
	assert.deepEqual(other.log().filter((line) => line.startsWith("read")), []);
});
test("a denied whole server cannot be read through an inherited resource tool", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, {
		builtins: true,
		flags: { agents: JSON.stringify({ reader: { description: "No echo access", prompt: "", mcpServers: ["echo"], disallowedTools: ["mcp__echo"] } }) },
		prepare: ({ agentDirectory }) => {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: { echo: echo.config } }));
		},
	});
	await waitFor(() => fixture.activeTools().includes("read_mcp_resource"), "inherited resources");
	fixture.setAgentResponder(inSequence([{ name: "read_mcp_resource", parameters: { server: "echo", uri: "echo://notes" } }]));
	await fixture.call(agentCall("reader"));
	assert.deepEqual(echo.log().filter((line) => line.startsWith("read")), []);
});

test("an inherited direct tool from another server cannot bypass an explicit MCP scope", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const other = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, {
		builtins: true,
		flags: { agents: JSON.stringify({ reader: { description: "Uses echo only", prompt: "", mcpServers: ["echo"] } }) },
		prepare: ({ agentDirectory }) => {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: { echo: echo.config, other: other.config } }));
		},
	});
	await waitFor(() => fixture.activeTools().includes("mcp__other__echo"), "both servers to be active in the parent");
	fixture.setAgentResponder(inSequence(
		[{ name: "mcp__echo__echo", parameters: { text: "allowed" } }],
		[{ name: "mcp__other__echo", parameters: { text: "blocked" } }],
	));
	await fixture.call(agentCall("reader"));
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /ECHO:allowed/);
	assert.deepEqual(other.log().filter((line) => line.startsWith("call")), []);
	assert.ok(fixture.agentRequests.every((request) => !request.tools.includes("mcp__other__echo")));
});

test("--agent refuses a connecting configured namespace rather than silently granting it", async (testContext) => {
	testContext.after(() => { process.exitCode = undefined; });
	const echo = echoServer(testContext, { exposure: "direct" });
	const other = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, {
		builtins: true,
		flags: { agent: "reader", agents: JSON.stringify({ reader: { description: "Uses echo only", prompt: "", mcpServers: ["echo"] } }) },
		prepare: ({ agentDirectory }) => {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "mcp.json"), JSON.stringify({ mcpServers: { echo: echo.config, other: other.config } }));
		},
	});
	process.exitCode = undefined;
	assert.match(fixture.notifications[0] ?? "", /echo[\s\S]*currently unavailable[\s\S]*this session runs nothing/);
	assert.deepEqual(fixture.activeTools(), []);
	assert.deepEqual(other.log().filter((line) => line.startsWith("call")), []);
});
test("a fork does not gain the default definition's inline servers", async (testContext) => {
	const echo = echoServer(testContext, { exposure: "direct" });
	const fixture = await createSuiteFixture(testContext, {
		flags: { agents: JSON.stringify({ "general-purpose": { description: "Has a private server", prompt: "", mcpServers: [{ echo: echo.config }] } }) },
	});
	fixture.setAgentResponder(inSequence());
	await fixture.command("/subtask fork the parent");
	await waitFor(() => fixture.agentRequests.length > 0, "fork's first request");
	assert.deepEqual(echo.log(), []);
	assert.ok(!fixture.agentRequests[0].tools.includes("mcp__echo__echo"));
});

test("a definition cannot silently run when the MCP connector is disabled", async (testContext) => {
	const echo = echoServer(testContext);
	const fixture = await createSuiteFixture(testContext, {
		flags: { agents: JSON.stringify({ reader: { description: "Needs echo", prompt: "", mcpServers: [{ echo: echo.config }] } }) },
		prepare: ({ agentDirectory }) => {
			mkdirSync(agentDirectory, { recursive: true });
			writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({ extensions: ["-builtin:mcp"] }));
		},
	});
	await fixture.call(agentCall("reader"));
	assert.equal(fixture.toolResults("Agent")[0].isError, true);
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /built-in MCP connector; it is disabled or replaced/);
	assert.equal(fixture.agentRequests.length, 0);
	assert.deepEqual(echo.log(), []);
});

test("--agents refuses a malformed mcpServers list before the session runs anything", async (testContext) => {
	testContext.after(() => { process.exitCode = undefined; });
	const fixture = await createSuiteFixture(testContext, { flags: { agents: JSON.stringify({ broken: { description: "x", prompt: "", mcpServers: [{ legacy: { type: "ws", url: "wss://example.com" } }] } }) } });
	process.exitCode = undefined;
	assert.match(fixture.notifications[0] ?? "", /Invalid --agents: "broken"\.mcpServers: MCP server "legacy" uses the ws transport/);
	assert.deepEqual(fixture.activeTools(), []);
});
