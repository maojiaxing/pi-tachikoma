/**
 * A background result must wake the parent whenever the agent finishes, including the moment the parent's own
 * run is ending. The handlers of other extensions shift that moment, so the same launch runs under several loads.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSuiteFixture, textOf } from "../../support/suite-fixture.mts";

for (const handlers of [0, 1, 2, 3, 4, 5, 6]) {
	test(`a background result reaches the parent without another prompt, with ${handlers} more turn_start handlers loaded`, async (testContext) => {
		const fixture = await createSuiteFixture(testContext, {
			otherExtension(extensionApi) { for (let index = 0; index < handlers; index++) extensionApi.on("turn_start", async () => {}); },
		});
		await fixture.call({ name: "Agent", parameters: { description: "survey", prompt: "survey the code", name: "surveyor" } });
		const deadline = Date.now() + 3000;
		while (!fixture.resultMessages().length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(fixture.resultMessages().length, 1, "the result was left in Pi's queue");
		await fixture.session.waitForIdle();
		assert.match(textOf(fixture.resultMessages()[0].content), /Agent "surveyor" .* completed\./);
		assert.equal(fixture.session.getLastAssistantText(), "PARENT_ACK", "the result started a parent turn");
		assert.deepEqual(fixture.extensionErrors, []);
	});
}
