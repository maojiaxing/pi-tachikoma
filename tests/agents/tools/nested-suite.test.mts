/** Nested calls share the main suite's depth, tool policy, lineage and concurrency budget. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSuiteFixture, textOf } from "../../support/suite-fixture.mts";

test("ordinary agents may nest through Agent but stop receiving it at the configured depth", async (t) => {
	const fixture = await createSuiteFixture(t, { environment: { PI_COCKPIT_MAX_SUBAGENT_DEPTH: "3" } });
	fixture.setAgentResponder(({ userTexts, toolResultTexts, tools }) => {
		const latest = userTexts.at(-1) ?? "";
		const level = Number(latest.match(/NEST-(\d+)/)?.[1] ?? 0);
		if (level && !toolResultTexts.length && tools.includes("Agent")) return [{ name: "Agent", parameters: { description: `Nested ${level}`, prompt: `NEST-${level + 1}`, run_in_background: true } }];
		return tools.includes("Agent") ? `RESULT-${level}` : `DEPTH_LIMIT-${level}`;
	});
	await fixture.call({ name: "Agent", parameters: { description: "Root nested task", prompt: "NEST-1", run_in_background: false } });
	assert.equal(fixture.toolResults("Agent")[0].isError, false);
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /RESULT-1/);
	assert.equal(fixture.resultMessages().length, 0, "nested calls return directly even when the child asks for background");
	assert.equal(fixture.agentRequests.filter((r) => r.userTexts.at(-1) === "NEST-3").length, 1);
	const deepest = fixture.agentRequests.find((r) => r.userTexts.at(-1) === "NEST-3")!;
	assert.ok(!deepest.tools.includes("Agent"));
	assert.ok(fixture.agentRequests.some((r) => r.toolResultTexts.some((s) => s.includes("DEPTH_LIMIT-3"))));
	await fixture.call({ name: "ListAgents", parameters: {} });
	assert.equal((textOf(fixture.toolResults("ListAgents")[0].content).match(/completed/g) ?? []).length, 3);
	assert.deepEqual(fixture.extensionErrors, []);
});

test("nested launches use the main conversation's shared concurrency budget", async (t) => {
	const fixture = await createSuiteFixture(t, { environment: { PI_COCKPIT_MAX_SUBAGENT_DEPTH: "3", PI_COCKPIT_MAX_CONCURRENT_SUBAGENTS: "1" } });
	fixture.setAgentResponder(({ toolResultTexts }) => toolResultTexts.length ? "NEST_REFUSED" : [{ name: "Agent", parameters: { description: "Nested", prompt: "work" } }]);
	await fixture.call({ name: "Agent", parameters: { description: "Root", prompt: "start nested", run_in_background: false } });
	assert.ok(fixture.agentRequests.some((r) => r.toolResultTexts.some((text) => text.includes("Concurrent subagent limit reached"))));
	assert.equal(fixture.agentRequests.length, 2);
	assert.match(textOf(fixture.toolResults("Agent")[0].content), /NEST_REFUSED/);
});
