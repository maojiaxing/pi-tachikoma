/** `--agents`, `--agent` and a definition's `initialPrompt`, through a real Pi session started with those flags. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createSuiteFixture, textOf, waitFor, type SuiteFixtureOptions } from "../../support/suite-fixture.mts";

type Fixture = Awaited<ReturnType<typeof createSuiteFixture>>;

function defineAgent(directory: string, name: string, frontmatter: string[], body = "Fixture agent type."): void {
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, `${name}.md`), ["---", `name: ${name}`, ...frontmatter, "---", body].join("\n"));
}

/** What Pi's own command line holds, which tells the extension whether the user gave a prompt. */
function useCommandLine(testContext: TestContext, ...commandLine: string[]): void {
	const previous = process.argv;
	process.argv = [...previous.slice(0, 2), ...commandLine];
	testContext.after(() => { process.argv = previous; });
}

function userTexts(fixture: Fixture): string[] {
	return fixture.session.messages.filter((message) => message.role === "user").map((message) => textOf(message.content));
}

/** A session whose flags cannot be honoured: it reports why, drops every tool and runs no prompt. */
async function assertRunsNothing(testContext: TestContext, options: SuiteFixtureOptions, reason: RegExp): Promise<void> {
	testContext.after(() => { process.exitCode = undefined; });
	const fixture = await createSuiteFixture(testContext, options);
	// With a UI the reason is a notice; without one it is the extension error Pi prints to stderr.
	const headless = options.mode === "print";
	const reports = headless ? fixture.extensionErrors : fixture.notifications;
	assert.equal(fixture.extensionErrors.length, headless ? 1 : 0, fixture.extensionErrors.join("\n"));
	assert.equal(reports.length, 1, reports.join("\n"));
	assert.match(reports[0], reason);
	assert.match(reports[0], /this session runs nothing/);
	assert.deepEqual(fixture.activeTools(), []);
	assert.equal(process.exitCode, 1, "a print-mode run reports the failure in its exit code");
	process.exitCode = undefined;
	await fixture.session.prompt("go");
	await fixture.session.waitForIdle();
	assert.deepEqual(fixture.session.messages, [], "the prompt reached no model");
	if (!headless) assert.match(fixture.notifications[1] ?? "", reason, "the user is told why again at each prompt");
}

test("--agents adds an agent type for this session that replaces a project file of the same name", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, {
		projectTrusted: true,
		flags: { agents: JSON.stringify({
			reviewer: { description: "The session's reviewer", prompt: "SESSION_REVIEWER_BODY", tools: ["Read"] },
			"session-only": { description: "Only in this session", prompt: "" },
		}) },
		prepare: ({ cwd }) => defineAgent(join(cwd, ".pi", "agents"), "reviewer", ["description: The project's reviewer"], "PROJECT_REVIEWER_BODY"),
	});
	assert.deepEqual(fixture.extensionErrors, []);
	const listing = await fixture.command("/agents");
	assert.match(listing, /^  reviewer  ·  this session \(--agents\)\n    The session's reviewer$/m);
	assert.match(listing, /^  session-only  ·  this session \(--agents\)$/m);
	assert.doesNotMatch(listing, /The project's reviewer/);

	await fixture.call({ name: "Agent", parameters: { description: "review", prompt: "review it", subagent_type: "reviewer", run_in_background: false } });
	const [result] = fixture.toolResults("Agent");
	assert.equal(result.isError, false, textOf(result.content));
	assert.match(fixture.agentRequests[0].systemPrompt, /SESSION_REVIEWER_BODY/);
	assert.doesNotMatch(fixture.agentRequests[0].systemPrompt, /PROJECT_REVIEWER_BODY/);
	assert.deepEqual(fixture.agentRequests[0].tools, ["read"]);
	assert.match(fixture.parentSystemPrompts.at(-1)!, /session-only/, "the model is told about the session's agent types");
});

test("--agent runs the main conversation with the definition's tools and its body as the system prompt", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, {
		flags: { agent: "auditor" },
		prepare: ({ agentDirectory }) => defineAgent(join(agentDirectory, "agents"), "auditor",
			["description: Audits without changing anything", "tools: Read, Bash, Grep, Agent", "disallowedTools: Bash"], "AUDITOR_BODY"),
	});
	assert.deepEqual(fixture.extensionErrors, []);
	assert.deepEqual(fixture.activeTools().sort(), ["Agent", "read"], "tools selects among the active tools and disallowedTools wins");
	await fixture.call();
	const systemPrompt = fixture.parentSystemPrompts.at(-1)!;
	assert.match(systemPrompt, /AUDITOR_BODY/);
	assert.doesNotMatch(systemPrompt, /You are a coding assistant running inside pi/, "the body replaces Pi's preamble, as --system-prompt does");

	// An agent the main conversation starts inherits the narrowed tools, never more.
	await fixture.call({ name: "Agent", parameters: { description: "look", prompt: "look around", run_in_background: false } });
	assert.deepEqual(fixture.agentRequests[0].tools.filter((name) => name !== "Agent"), ["read"]);
});

test("--agent keeps the session's tools and prompt when the definition names neither, and matches the name ignoring case", async (testContext) => {
	const plain = await createSuiteFixture(testContext);
	const fixture = await createSuiteFixture(testContext, { flags: { agent: "PLAIN", agents: JSON.stringify({ plain: { description: "No restrictions", prompt: "" } }) } });
	assert.deepEqual(fixture.extensionErrors, []);
	assert.deepEqual(fixture.activeTools(), plain.activeTools());
	await fixture.call();
	assert.match(fixture.parentSystemPrompts.at(-1)!, /You are a coding assistant running inside pi/);
});

test("--agent applies the definition's model and effort to the main conversation", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, {
		flags: { agent: "specialist", agents: JSON.stringify({ specialist: { description: "Runs elsewhere", prompt: "", model: "suite-alternate/thinker", effort: "high" } }) },
		otherExtension(extensionApi) {
			extensionApi.registerProvider("suite-alternate", {
				apiKey: "disposable-alternate-fixture", api: "openai-completions", baseUrl: "https://example.invalid",
				models: [{ id: "thinker", name: "thinker", reasoning: true, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 }],
			});
		},
	});
	assert.deepEqual(fixture.extensionErrors, []);
	assert.equal(`${fixture.session.model?.provider}/${fixture.session.model?.id}`, "suite-alternate/thinker");
	assert.equal(fixture.session.thinkingLevel, "high");
});

test("--agent puts the skills its definition names into the main conversation's system prompt", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { flags: { agent: "batcher", agents: JSON.stringify({ batcher: { description: "Knows the batch skill", prompt: "", skills: "batch" } }) } });
	await fixture.call();
	assert.deepEqual(fixture.extensionErrors, []);
	assert.match(fixture.parentSystemPrompts.at(-1)!, /Skill batch \(base directory: [^)]+\)[\s\S]*Split the work into 5 to 30 units/);
});

test("--agent may name a definition that disables model invocation, which the Agent tool still refuses", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, {
		flags: { agent: "operator" },
		prepare: ({ agentDirectory }) => defineAgent(join(agentDirectory, "agents"), "operator", ["description: For the user only", "disable-model-invocation: true"], "OPERATOR_BODY"),
	});
	assert.deepEqual(fixture.extensionErrors, []);
	await fixture.call({ name: "Agent", parameters: { description: "try", prompt: "try it", subagent_type: "operator", run_in_background: false } });
	assert.match(fixture.parentSystemPrompts.at(-1)!, /OPERATOR_BODY/);
	const [result] = fixture.toolResults("Agent");
	assert.equal(result.isError, true);
	assert.match(textOf(result.content), /disables model invocation/);
});

test("initialPrompt is prepended to the first prompt when Pi does not take typed input", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, {
		mode: "print",
		flags: { agent: "greeter", agents: JSON.stringify({ greeter: { description: "Greets", prompt: "", initialPrompt: "INITIAL_PROMPT" } }) },
	});
	await fixture.session.prompt("first");
	await fixture.session.prompt("second");
	assert.deepEqual(fixture.extensionErrors, []);
	assert.deepEqual(userTexts(fixture), ["INITIAL_PROMPT\n\nfirst", "second"]);
});

test("initialPrompt is submitted as the first turn of an interactive session started without a prompt", async (testContext) => {
	useCommandLine(testContext, "--agent", "greeter");
	const fixture = await createSuiteFixture(testContext, {
		flags: { agent: "greeter", agents: JSON.stringify({ greeter: { description: "Greets", prompt: "", initialPrompt: "INITIAL_PROMPT" } }) },
	});
	await waitFor(() => userTexts(fixture).length === 1, "the initial prompt to be submitted");
	await fixture.session.waitForIdle();
	await fixture.session.prompt("typed later");
	assert.deepEqual(fixture.extensionErrors, []);
	assert.deepEqual(userTexts(fixture), ["INITIAL_PROMPT", "typed later"]);
	assert.equal(fixture.session.messages.filter((message) => message.role === "assistant").length, 2, "the initial prompt got its own answer");
});

test("initialPrompt joins the command-line prompt of an interactive session instead of running before it", async (testContext) => {
	useCommandLine(testContext, "--agent", "greeter", "from the command line");
	const fixture = await createSuiteFixture(testContext, {
		flags: { agent: "greeter" },
		prepare: ({ agentDirectory }) => defineAgent(join(agentDirectory, "agents"), "greeter", ["description: Greets", "initialPrompt: INITIAL_PROMPT"]),
	});
	// Longer than the timer that would have submitted it.
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.deepEqual(userTexts(fixture), []);
	// A command is left as typed; the initial prompt waits for the first plain prompt.
	assert.match(await fixture.command("/agents"), /greeter/);
	await fixture.session.prompt("from the command line");
	assert.deepEqual(fixture.extensionErrors, []);
	assert.deepEqual(userTexts(fixture), ["INITIAL_PROMPT\n\nfrom the command line"]);
});

test("initialPrompt is not submitted again after a reload, nor to a conversation that already has turns", async (testContext) => {
	useCommandLine(testContext, "--agent", "greeter");
	const flags = { agent: "greeter", agents: JSON.stringify({ greeter: { description: "Greets", prompt: "", tools: "read", initialPrompt: "INITIAL_PROMPT" } }) };
	const fixture = await createSuiteFixture(testContext, { flags });
	await waitFor(() => userTexts(fixture).length === 1, "the initial prompt to be submitted");
	await fixture.session.waitForIdle();
	await fixture.session.reload();
	await new Promise((resolve) => setTimeout(resolve, 50));
	await fixture.session.prompt("after the reload");
	assert.deepEqual(fixture.extensionErrors, []);
	assert.deepEqual(userTexts(fixture), ["INITIAL_PROMPT", "after the reload"]);
	assert.deepEqual(fixture.activeTools(), ["read"], "the reloaded session is still the agent");

	const continued = await createSuiteFixture(testContext, { flags, history: ["an earlier turn"] });
	await new Promise((resolve) => setTimeout(resolve, 50));
	await continued.session.prompt("next");
	assert.deepEqual(continued.extensionErrors, []);
	assert.deepEqual(userTexts(continued), ["an earlier turn", "next"]);
});

test("an unknown --agent name stops the session instead of running it with every tool", async (testContext) => {
	await assertRunsNothing(testContext, { mode: "print", flags: { agent: "reviewr" } }, /Unknown agent type "reviewr" for --agent\. Available types: general-purpose, Explore, Plan\./);
});

test("--agent does not find a definition that only an untrusted project provides", async (testContext) => {
	const prepare = ({ cwd }: { cwd: string }): void => defineAgent(join(cwd, ".pi", "agents"), "project-agent", ["description: From the project", "tools: read"]);
	const trusted = await createSuiteFixture(testContext, { projectTrusted: true, flags: { agent: "project-agent" }, prepare });
	assert.deepEqual(trusted.extensionErrors, []);
	assert.deepEqual(trusted.activeTools(), ["read"]);
	await assertRunsNothing(testContext, { projectTrusted: false, flags: { agent: "project-agent" }, prepare }, /Unknown agent type "project-agent"/);
});

test("malformed --agents stops the session and says what is wrong", async (testContext) => {
	const cases: Array<[string, RegExp]> = [
		["", /--agents needs a JSON object of agent definitions/],
		["{not json", /Invalid --agents: not valid JSON/],
		["[]", /Invalid --agents: expected a JSON object keyed by agent name/],
		[JSON.stringify({ "bad name": {} }), /Invalid --agents: "bad name" is not an agent name/],
		[JSON.stringify({ reviewer: "read only" }), /Invalid --agents: "reviewer" must be an object/],
		[JSON.stringify({ reviewer: { prompt: 5 } }), /Invalid --agents: "reviewer"\.prompt must be a string/],
		[JSON.stringify({ reviewer: { tools: { read: true } } }), /Invalid --agents: "reviewer"\.tools must be a comma-separated string or a list of names/],
	];
	for (const [agents, reason] of cases) await assertRunsNothing(testContext, { flags: { agents } }, reason);
	await assertRunsNothing(testContext, { mode: "print", flags: { agents: "{not json" } }, /Invalid --agents: not valid JSON/);
});

test("--agent stops the session when the definition leaves it no tool or names a model it may not use", async (testContext) => {
	await assertRunsNothing(testContext, { flags: { agent: "toolless", agents: JSON.stringify({ toolless: { tools: "Glob, LSP" } }) } }, /Agent type "toolless" would be spawned with zero tools: none of Glob, LSP/);
	await assertRunsNothing(testContext, { flags: { agent: "elsewhere", agents: JSON.stringify({ elsewhere: { model: "nowhere/none" } }) } }, /Unknown model "nowhere\/none"/);
	await assertRunsNothing(testContext, { flags: { agent: " " } }, /--agent needs the name of an agent type/);
});
