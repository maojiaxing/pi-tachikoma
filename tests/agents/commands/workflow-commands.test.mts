/** Text the workflow commands print, worded as Claude Code words the same commands. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSuiteFixture, waitFor } from "../../support/suite-fixture.mts";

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
		const fixture = await createSuiteFixture(testContext, disabled === "setting" ? { settings: { tachikoma: { workflows: { enabled: false } } } } : { tools: ["read"] });
		assert.equal(await fixture.command("/effort ultracode on"), "Ultracode needs dynamic workflows enabled (tachikoma.workflows.enabled) and the Workflow tool available in this session.");
		assert.equal(await fixture.command("/effort"), "Current effort level: off");
	});
}


test("a user-saved workflow can use the former built-in name without a web tool", async (t) => {
	const fixture = await createSuiteFixture(t, { tools: ["Workflow"], prepare({ agentDirectory }) {
		const dir = join(agentDirectory, "workflows"); mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "deep-research.js"), 'export const meta={name:"deep-research",description:"My saved workflow"}; return "USER_SAVED:" + args;');
	} });
	assert.match(await fixture.command("/deep-research local-only"), /Started deep-research in the background/);
	await waitFor(() => fixture.session.messages.some(m => m.role === "custom" && m.customType === "pi-tachikoma:workflow-result" &&
		typeof m.content === "string" && m.content.endsWith("USER_SAVED:local-only")), "user workflow returned its own result");
	assert.equal(fixture.agentRequests.length, 0);
	assert.deepEqual(fixture.extensionErrors, []);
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
		assert.equal(await fixture.command("/workflows pause missing"), mode === "print" ? "" : "Unknown workflow: missing");
		assert.equal(fixture.agentRequests.length, 0);
	});
}

test("/workflow-authoring says so when workflows are disabled", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { environment: { PI_TACHIKOMA_DISABLE_WORKFLOWS: "1" } });
	assert.equal(await fixture.command("/workflow-authoring"), "Dynamic workflows are disabled (tachikoma.workflows.enabled).");
});
