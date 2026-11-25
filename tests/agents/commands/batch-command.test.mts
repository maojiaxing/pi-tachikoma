/** `/batch` hands the bundled skill and the user's instruction to the model through Pi's own skill expansion. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSuiteFixture, textOf, waitFor } from "../../support/suite-fixture.mts";

type Fixture = Awaited<ReturnType<typeof createSuiteFixture>>;

function userTexts(fixture: Fixture): string[] {
	return fixture.session.messages.filter((message) => message.role === "user").map((message) => textOf(message.content));
}

test("/batch submits the batch skill followed by the instruction", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	assert.equal(await fixture.command("/batch migrate src/ from JavaScript to TypeScript"), "");
	await waitFor(() => userTexts(fixture).length === 1, "the skill to be submitted");
	await fixture.session.waitForIdle();
	assert.deepEqual(fixture.extensionErrors, []);
	const [text] = userTexts(fixture);
	assert.match(text, /^<skill name="batch" location="[^"]+SKILL\.md">/);
	assert.match(text, /isolation: "worktree"/);
	assert.match(text, /<\/skill>\n\nmigrate src\/ from JavaScript to TypeScript$/);
	assert.doesNotMatch(text, /disable-model-invocation/, "the frontmatter stays out of the prompt");
	assert.doesNotMatch(fixture.parentSystemPrompts.at(-1)!, /Split one large change into independent units/, "the skill costs no context until the user invokes it");
});

test("/batch without an instruction, or without the Agent tool, explains itself and submits nothing", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	assert.match(await fixture.command("/batch   "), /^Provide an instruction describing the batch change you want to make\.\n\nExamples:\n  \/batch migrate from react to vue\n/);
	const narrowed = await createSuiteFixture(testContext, { tools: ["read"] });
	assert.match(await narrowed.command("/batch rename the helpers"), /^\/batch needs the Agent tool, which is not enabled in this session\.$/);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.deepEqual(userTexts(fixture), []);
	assert.deepEqual(userTexts(narrowed), []);
});
