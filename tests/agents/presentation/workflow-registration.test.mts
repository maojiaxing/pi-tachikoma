/** Regression: a working dialog in isolation is not enough if the agents entry fails to load. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSuiteFixture } from "../../support/suite-fixture.mts";

test("loading agents through the SDK exposes Workflow and its commands without extension errors", async (t) => {
	const fixture = await createSuiteFixture(t);
	assert.deepEqual(fixture.session.resourceLoader.getExtensions().errors, []);
	assert.ok(fixture.activeTools().includes("Workflow"));
	assert.match(await fixture.command("/effort"), /Current effort level:/);
	assert.deepEqual(fixture.extensionErrors, []);
});
