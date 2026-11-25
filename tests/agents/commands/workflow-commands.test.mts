/** Text the workflow commands print, worded as Claude Code words the same commands. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSuiteFixture } from "../../support/suite-fixture.mts";

test("/effort reports the level it set, the current level, and rejects an unknown one", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	assert.equal(await fixture.command("/effort"), "Current effort level: off");
	assert.equal(await fixture.command("/effort high"), "Set effort level to high");
	assert.equal(await fixture.command("/effort ultra"), "Invalid argument: ultra. Valid options are: off, minimal, low, medium, high, xhigh, max, ultracode [on|off]");
});

test("/effort ultracode switches workflow orchestration for this session and leaves the level alone", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	assert.equal(await fixture.command("/effort ultracode on"), "Ultracode on (this session only): dynamic workflows on every task. Effort stays off.");
	assert.equal(await fixture.command("/effort"), "Current effort level: off · Ultracode on");
	assert.equal(await fixture.command("/effort ultracode off"), "Ultracode off. Effort stays off.");
	for (const argumentsText of ["ultracode bogus", "ultracode on extra", "high extra"]) {
		assert.match(await fixture.command(`/effort ${argumentsText}`), /^Invalid argument:/);
		assert.equal(await fixture.command("/effort"), "Current effort level: off", "invalid arguments never change orchestration or effort");
	}
});

for (const disabled of ["setting", "tool"] as const) {
	test(`/effort ultracode refuses to enable orchestration when the ${disabled} is unavailable`, async (testContext) => {
		const fixture = await createSuiteFixture(testContext, disabled === "setting" ? { settings: { cockpit: { workflows: { enabled: false } } } } : { tools: ["read"] });
		assert.equal(await fixture.command("/effort ultracode on"), "Ultracode needs dynamic workflows enabled (cockpit.workflows.enabled) and the Workflow tool available in this session.");
		assert.equal(await fixture.command("/effort"), "Current effort level: off");
	});
}


test("/deep-research without a question, or without a web tool, explains itself and starts nothing", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	assert.equal(await fixture.command("/deep-research  "), "Usage: /deep-research <question>");
	assert.equal(await fixture.command("/deep-research is the sky blue"), "/deep-research needs a web search tool, which is not enabled in this session.");
	assert.equal(fixture.agentRequests.length, 0);
});

test("/workflows prints that nothing has run when the host cannot show the view", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { mode: "rpc" });
	assert.equal(await fixture.command("/workflows"), "No workflow runs.");
});

for (const mode of ["rpc", "print"] as const) {
	test(`workflow status and validation remain text-only in ${mode} mode`, async (testContext) => {
		const fixture = await createSuiteFixture(testContext, { mode });
		assert.equal(await fixture.command("/effort"), mode === "print" ? "" : "Current effort level: off");
		assert.equal(await fixture.command("/workflows"), mode === "print" ? "" : "No workflow runs.");
		assert.equal(await fixture.command("/deep-research"), mode === "print" ? "" : "Usage: /deep-research <question>");
		assert.equal(fixture.agentRequests.length, 0);
	});
}

test("/workflow-authoring says so when workflows are disabled", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { environment: { PI_COCKPIT_DISABLE_WORKFLOWS: "1" } });
	assert.equal(await fixture.command("/workflow-authoring"), "Dynamic workflows are disabled (cockpit.workflows.enabled).");
});
