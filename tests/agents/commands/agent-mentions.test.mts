/** `@name` agent mentions: prompt transformation through a real Pi session, and completion over Pi's provider. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findAgentMentions, transformAgentMentions, wrapAgentMentionProvider } from "../../../src/agents/commands/agent-mentions.ts";
import type { AgentDefinition } from "../../../src/agents/core/policy/definitions.ts";
import { createSuiteFixture, textOf, waitFor } from "../../support/suite-fixture.mts";

function defineAgent(directory: string, name: string, frontmatter: string[], body = "Fixture agent type."): void {
	mkdirSync(directory, { recursive: true });
	writeFileSync(join(directory, `${name}.md`), ["---", `name: ${name}`, ...frontmatter, "---", body].join("\n"));
}

function userTexts(fixture: Awaited<ReturnType<typeof createSuiteFixture>>): string[] {
	return fixture.session.messages.filter((message) => message.role === "user").map((message) => textOf(message.content));
}

test("@name asks the model to invoke that agent type and passes the task along", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	const before = fixture.parentSystemPrompts.length;
	await fixture.session.prompt("@Explorer survey the auth flow");
	await fixture.session.waitForIdle();
	assert.equal(fixture.parentSystemPrompts.length, before + 1);
	assert.deepEqual(userTexts(fixture), [
		"@Explorer survey the auth flow\n\nThe user has expressed a desire to invoke the agent \"Explorer\". Please invoke the agent appropriately, passing in the required context to it.",
	]);
});

test("@name leaves ordinary file mentions and ordinary text alone", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.session.prompt("read @README.md and @agent-mail.txt please");
	await fixture.session.waitForIdle();
	assert.deepEqual(userTexts(fixture), ["read @README.md and @agent-mail.txt please"], "paths and unknown names never become agent requests");
	await fixture.session.prompt("email me at user@example.com about Explorer");
	await fixture.session.waitForIdle();
	assert.equal(userTexts(fixture)[1], "email me at user@example.com about Explorer");
});

test("@name resolves user, project and --agents types and ignores hidden ones", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { projectTrusted: true });
	defineAgent(join(process.env.PI_CODING_AGENT_DIR!, "agents"), "reviewer", ["description: Reviews a change"]);
	defineAgent(join(process.env.PI_CODING_AGENT_DIR!, "agents"), "internal", ["description: Hidden", "disable-model-invocation: true"]);
	defineAgent(join(fixture.harness.directory, ".pi", "agents"), "project-only", ["description: Project type"]);
	defineAgent(join(fixture.harness.directory, ".agents", "bots"), "bots-only", ["description: Bots directory type"]);
	await fixture.session.prompt("@reviewer and @project-only and @bots-only check this; @internal too");
	await fixture.session.waitForIdle();
	const text = userTexts(fixture)[0];
	assert.match(text, /desire to invoke the agent "reviewer"/);
	assert.match(text, /desire to invoke the agent "project-only"/);
	assert.match(text, /desire to invoke the agent "bots-only"/);
	assert.doesNotMatch(text, /desire to invoke the agent "internal"/);
});

test("@agent-name is accepted as Claude Code spells it, and repeated mentions ask once", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.session.prompt("@agent-Explorer and @Explorer look around");
	await fixture.session.waitForIdle();
	const text = userTexts(fixture)[0];
	assert.equal(text.match(/desire to invoke the agent "Explorer"/g)?.length, 1);
});

test("@ mentions stay untouched for slash commands, non-interactive input, and without the Agent tool", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.session.prompt("@Explorer hi", { source: "rpc" });
	await fixture.session.waitForIdle();
	assert.deepEqual(userTexts(fixture), ["@Explorer hi"], "rpc prompts do not get mention instructions injected");
	const narrowed = await createSuiteFixture(testContext, { tools: ["read"] });
	await narrowed.session.prompt("@Explorer hi");
	await narrowed.session.waitForIdle();
	assert.deepEqual(userTexts(narrowed), ["@Explorer hi"]);
});

test("autocomplete adds agent types on top of @ file completion and falls back to files otherwise", async () => {
	const definitions: AgentDefinition[] = [
		{ name: "Explorer", description: "Reads code", body: "", hidden: false, source: "builtin" },
		{ name: "Generalist", description: "General work", body: "", hidden: false, source: "builtin" },
		{ name: "internal", description: "Hidden", body: "", hidden: true, source: "user" },
	];
	const calls: Array<{ prefix: string }> = [];
	const base = {
		async getSuggestions(_lines: string[], _line: number, _col: number, _options: { signal: AbortSignal; force?: boolean }) {
			calls.push({ prefix: "base" });
			return { prefix: "@Ex", items: [{ value: "@Example.md", label: "Example.md" }] };
		},
		applyCompletion: (lines: string[], line: number) => ({ lines, cursorLine: line, cursorCol: 0 }),
	};
	const provider = wrapAgentMentionProvider(base, () => definitions);
	const result = await provider.getSuggestions(["@Ex"], 0, 3, { signal: new AbortController().signal });
	assert.equal(result?.prefix, "@Ex");
	assert.deepEqual(result?.items.map((item) => item.value), ["@Explorer", "@Example.md"]);
	assert.match(result!.items[0].description ?? "", /Reads code/);
	const claude = await provider.getSuggestions(["@agent-Ex"], 0, 9, { signal: new AbortController().signal });
	assert.deepEqual(claude?.items.map((item) => item.value), ["@agent-Explorer"]);
	const other = await provider.getSuggestions(["@zzz"], 0, 4, { signal: new AbortController().signal });
	assert.deepEqual(other?.items.map((item) => item.value), ["@Example.md"], "files still complete when no agent matches");
});

test("mention parsing ignores paths and non-boundary @ signs", () => {
	const definitions: AgentDefinition[] = [{ name: "Explorer", description: "", body: "", hidden: false, source: "builtin" }];
	assert.deepEqual(findAgentMentions("@Explorer check", definitions).map((mention) => mention.definitionName), ["Explorer"]);
	assert.deepEqual(findAgentMentions("mail a@Explorer.com", definitions), []);
	assert.deepEqual(findAgentMentions("@Explorer/sub", definitions), []);
	assert.equal(transformAgentMentions("nothing here", definitions), undefined);
});
