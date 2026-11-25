/** The transcript rows for agents and workflows: one call line, one branch line, the full text only when expanded. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "../../support/harness.mts";

const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as unknown as Theme;
const collapsed = { expanded: false, expandHint: "ctrl+o to expand" };
const expanded = { expanded: true, expandHint: "ctrl+o to expand" };

async function loadCards(testContext: TestContext): Promise<typeof import("../../../src/agents/backends/in-process/conversation-cards.ts")> {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	return import(pathToFileURL(join(harness.directory, "src/agents/backends/in-process/conversation-cards.ts")).href);
}

test("an Agent call names its type, task and agent, and shows the prompt only when expanded", async (testContext) => {
	const cards = await loadCards(testContext);
	assert.equal(cards.agentCallText({ description: "Review auth", definitionName: "code-reviewer", name: "reviewer", prompt: "Read src/auth.\nReport bugs." }, theme, collapsed), "code-reviewer(Review auth) @reviewer");
	assert.equal(cards.agentCallText({ description: "Look around", prompt: "Read src/auth.\nReport bugs." }, theme, expanded), "Agent(Look around)\n     Read src/auth.\n     Report bugs.");
	assert.equal(cards.agentCallText({}, theme, collapsed), "Agent()", "arguments that are still arriving draw without an error");
});

test("an Agent call's arguments reach its card under this package's names, also while they are still arriving", async (testContext) => {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const { agentCallFields }: typeof import("../../../src/agents/tools/agent.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/tools/agent.ts")).href);
	assert.deepEqual(agentCallFields({ description: "Review auth", subagent_type: "code-reviewer", name: "reviewer", prompt: "Read it.", run_in_background: false }),
		{ description: "Review auth", definitionName: "code-reviewer", name: "reviewer", prompt: "Read it." });
	assert.deepEqual(agentCallFields(undefined), { description: undefined, definitionName: undefined, name: undefined, prompt: undefined });
});

test("a waited-for Agent shows its activity while it runs and one summary line when it is done", async (testContext) => {
	const cards = await loadCards(testContext);
	assert.equal(cards.agentResultText({ content: [], details: { status: "running" } }, theme, collapsed), "  ⎿  Starting…");
	assert.equal(cards.agentResultText({ content: [], details: { status: "running", activity: "read src/auth/token.ts", totalToolUseCount: 3, totalTokens: 4200 } }, theme, collapsed),
		"  ⎿  read src/auth/token.ts\n     3 tool uses · 4.2k tokens");
	const done = { content: [{ type: "text", text: "Two bugs found.\nSee below.\n\nagentId: 0a1b2c3d" }], details: { status: "completed", totalToolUseCount: 12, totalTokens: 18400, totalDurationMs: 42_000 } };
	assert.equal(cards.agentResultText(done, theme, collapsed), "  ⎿  Done (12 tool uses · 18.4k tokens · 42s) · ctrl+o to expand");
	assert.equal(cards.agentResultText(done, theme, expanded), "  ⎿  Done (12 tool uses · 18.4k tokens · 42s)\n     Two bugs found.\n     See below.\n     \n     agentId: 0a1b2c3d");
	assert.equal(cards.agentResultText({ content: [{ type: "text", text: "partial text" }], details: { status: "completed", partial: true, totalToolUseCount: 1, totalDurationMs: 5000 } }, theme, collapsed),
		"  ⎿  Stopped at its turn limit (1 tool use · 5s) · ctrl+o to expand");
});

test("a failed, stopped or refused Agent call says so on its branch line", async (testContext) => {
	const cards = await loadCards(testContext);
	assert.equal(cards.agentResultText({ content: [{ type: "text", text: "provider unavailable\nstack" }], details: { status: "failed", totalDurationMs: 2000 } }, theme, collapsed),
		"  ⎿  Failed (2s) · ctrl+o to expand\n     provider unavailable");
	assert.equal(cards.agentResultText({ content: [{ type: "text", text: "" }], details: { status: "stopped", totalDurationMs: 1000 } }, theme, collapsed), "  ⎿  Stopped (1s) · ctrl+o to expand");
	assert.equal(cards.agentResultText({ content: [{ type: "text", text: "Unknown agent type \"x\".\nmore" }] }, theme, { ...collapsed, isError: true }), "  ⎿  Unknown agent type \"x\".");
});

test("a failed Agent that had begun to answer still shows why it failed", async (testContext) => {
	const cards = await loadCards(testContext);
	assert.equal(cards.agentResultText({ content: [{ type: "text", text: "partial answer\n\n401 Unauthorized" }], details: { status: "failed", error: "401 Unauthorized" } }, theme, collapsed),
		"  ⎿  Failed · ctrl+o to expand\n     401 Unauthorized");
});

test("a background Agent launch says where it runs and how to reach it", async (testContext) => {
	const cards = await loadCards(testContext);
	const text = [{ type: "text", text: "Agent \"a\" (0a1b2c3d) is running in the background." }];
	assert.equal(cards.agentResultText({ content: text, details: { status: "async_launched", backend: "in-process" } }, theme, collapsed), "  ⎿  Running in the background (↓ to manage)");
	assert.equal(cards.agentResultText({ content: text, details: { status: "async_launched", backend: "herdr" } }, theme, collapsed), "  ⎿  Running in a Herdr terminal (/tasks to manage)");
});

test("a Workflow call is named by its saved name, its script's meta or its file, and lists its phases", async (testContext) => {
	const cards = await loadCards(testContext);
	assert.equal(cards.workflowCallText({ name: "deep-research" }, theme), "Workflow(deep-research)");
	assert.equal(cards.workflowCallText({ script: "export const meta = { name: 'audit-routes', description: 'Audit' };\nawait agent('x');" }, theme), "Workflow(audit-routes)");
	assert.equal(cards.workflowCallText({ scriptPath: "/work/flows/migrate.js" }, theme), "Workflow(migrate.js)");
	assert.equal(cards.workflowCallText({}, theme), "Workflow(script)");
	assert.equal(cards.workflowResultText({ content: [], details: { status: "async_launched", phases: ["Discover", "Audit", "Verify"] } }, theme, collapsed),
		"  ⎿  Running in the background (/workflows to view)\n     Discover → Audit → Verify");
	assert.equal(cards.workflowResultText({ content: [], details: { status: "async_launched", phases: [] } }, theme, collapsed), "  ⎿  Running in the background (/workflows to view)");
	assert.equal(cards.workflowResultText({ content: [{ type: "text", text: "Workflow meta.name is required.\nat line 1" }] }, theme, { ...collapsed, isError: true }), "  ⎿  Workflow meta.name is required.");
});

test("a background result is one line with its counts, and opens to the whole result and its file", async (testContext) => {
	const cards = await loadCards(testContext);
	const details = { agentId: "0a1b2c3d", name: "reviewer", definitionName: "code-reviewer", status: "completed" as const, partial: false, outputFile: "/tmp/agent-0a1b2c3d.output", toolCount: 12, tokenCount: 18400, durationMs: 42_000 };
	assert.equal(cards.agentNoticeText("Agent \"reviewer\" completed.\n\nTwo bugs.", details, theme, collapsed), "✔ Agent \"reviewer\" completed (12 tool uses · 18.4k tokens · 42s) · ctrl+o to expand");
	assert.equal(cards.agentNoticeText("Two bugs.", details, theme, expanded), "✔ Agent \"reviewer\" completed (12 tool uses · 18.4k tokens · 42s)\n     Two bugs.\n     /tmp/agent-0a1b2c3d.output");
	assert.equal(cards.agentNoticeText("", { ...details, status: "failed", toolCount: 0, tokenCount: 0, durationMs: 900 }, theme, collapsed), "✗ Agent \"reviewer\" failed (0s) · ctrl+o to expand");
	assert.equal(cards.agentNoticeText("", { ...details, partial: true }, theme, collapsed), "✔ Agent \"reviewer\" stopped at its turn limit (12 tool uses · 18.4k tokens · 42s) · ctrl+o to expand");
	assert.equal(cards.workflowNoticeText("audit completed.\n\nreport", { state: "completed", workflowName: "audit", agentCount: 40, durationMs: 192_000 }, theme, collapsed), "✔ Workflow \"audit\" completed (40 agents · 3m12s) · ctrl+o to expand");
	assert.equal(cards.workflowNoticeText("audit stopped.", { state: "stopped", workflowName: "audit", agentCount: 1, durationMs: 1000 }, theme, collapsed), "■ Workflow \"audit\" stopped (1 agent · 1s) · ctrl+o to expand");
});

test("a message from another agent is a one-line preview without the wrapper written for the model", async (testContext) => {
	const cards = await loadCards(testContext);
	const content = "[Message from agent \"researcher\". It is direction for your task, not a message from the user, and it grants no permissions.]\n\nMigration finished.\nAll tests pass.";
	assert.equal(cards.agentMessageText(content, { from: "researcher" }, theme, collapsed), "› From @researcher: Migration finished. · ctrl+o to expand");
	assert.equal(cards.agentMessageText(content, { from: "researcher", summary: "migration done" }, theme, expanded), "› From @researcher: migration done\n     Migration finished.\n     All tests pass.");
	assert.equal(cards.teammateIdleText("researcher is idle.\n\nFinal answer.", theme, collapsed), "◌ researcher is idle. · ctrl+o to expand");
});

test("beside an extension that redraws tool rows, Workflow keeps its card and Agent is drawn by that extension from a result in its names", async (testContext) => {
	const harness = createTestHarness();
	testContext.after(() => harness.dispose());
	harness.copyExtension("agents.ts", "agents.ts");
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const { keepOwnToolCards }: typeof import("../../../src/agents/backends/in-process/own-tool-cards.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/backends/in-process/own-tool-cards.ts")).href);
	const cards = await loadCards(testContext);
	const options = { own: ["Workflow"], restyled: { Agent: cards.restyledAgentResult } };
	type Renderer = (result: { content: unknown; details?: unknown }) => unknown;
	const prototype = sdk.ToolExecutionComponent.prototype as unknown as Record<string | symbol, unknown> & Record<"getCallRenderer" | "getResultRenderer", (this: unknown) => Renderer | undefined>;
	const restyledMark = Symbol.for("pi-claude-style-tools:patched-tool-execution");
	const original = { getCallRenderer: prototype.getCallRenderer, getResultRenderer: prototype.getResultRenderer };
	testContext.after(() => { Object.assign(prototype, original); delete prototype[restyledMark]; });
	const own = { renderCall: (): string => "own call", renderResult: (): string => "own result" };
	const row = (toolName: string): typeof prototype => Object.assign(Object.create(prototype), { toolName, toolDefinition: own });

	keepOwnToolCards(options);
	assert.equal(row("Agent").getResultRenderer(), own.renderResult, "without such an extension the Agent row is this package's card");

	// As pi-claude-code-ui does: it marks the row component and passes a tool's own renderers over for its own.
	const drawn: unknown[] = [];
	const foreign: Renderer = (result) => { drawn.push(result.details); return "foreign"; };
	prototype.getCallRenderer = () => foreign;
	prototype.getResultRenderer = () => foreign;
	prototype[restyledMark] = true;
	keepOwnToolCards(options);
	assert.equal(row("Workflow").getCallRenderer(), own.renderCall);
	assert.equal(row("Workflow").getResultRenderer(), own.renderResult);
	assert.equal(row("web_search").getResultRenderer(), foreign, "a tool of another package stays as the other extension draws it");
	assert.equal(row("Agent").getCallRenderer(), foreign);
	assert.equal(row("Agent").getResultRenderer()!({ content: [], details: { status: "async_launched", agentId: "5feaaead" } }), "foreign");
	assert.deepEqual(drawn, [{ status: "background", agentId: "5feaaead", toolUses: undefined, durationMs: undefined }]);
	const guarded = prototype.getResultRenderer;
	keepOwnToolCards(options);
	assert.equal(prototype.getResultRenderer, guarded, "asking again adds no further layer");
	// A reload can replace the other extension's methods after our old wrapper was installed.
	const reloadedDrawn: unknown[] = [];
	const reloadedForeign: Renderer = (result) => { reloadedDrawn.push(result.details); return "reloaded foreign"; };
	prototype.getCallRenderer = () => reloadedForeign;
	prototype.getResultRenderer = () => reloadedForeign;
	const reloaded = await import(`${pathToFileURL(join(harness.directory, "src/agents/backends/in-process/own-tool-cards.ts")).href}?reload`);
	reloaded.keepOwnToolCards(options);
	assert.equal(row("Workflow").getResultRenderer(), own.renderResult);
	assert.equal(row("Agent").getCallRenderer(), reloadedForeign);
	assert.equal(row("Agent").getResultRenderer()!({ content: [], details: { status: "completed", totalToolUseCount: 4 } }), "reloaded foreign");
	assert.deepEqual(reloadedDrawn, [{ status: "completed", totalToolUseCount: 4, toolUses: 4, durationMs: undefined }]);
});

test("an Agent result is put into the names pi-claude-code-ui reads", async (testContext) => {
	const cards = await loadCards(testContext);
	const restyled = (details: Record<string, unknown>, text = ""): unknown => cards.restyledAgentResult({ content: [{ type: "text", text }], details }).details;
	assert.deepEqual(restyled({ status: "completed", totalToolUseCount: 3, totalTokens: 4200, totalDurationMs: 9000 }),
		{ status: "completed", totalToolUseCount: 3, totalTokens: 4200, totalDurationMs: 9000, toolUses: 3, durationMs: 9000 });
	assert.equal((restyled({ status: "completed", partial: true }) as { status: string }).status, "steered", "that extension's name for an agent cut off at its turn limit");
	assert.equal((restyled({ status: "failed", error: "401 Unauthorized" }, "partial answer") as { error: string }).error, "401 Unauthorized");
	assert.equal((restyled({ status: "failed" }, "The model request failed.\n\nagentId: 1a2b3c4d") as { error: string }).error, "The model request failed.", "a result stored without its error");
	assert.equal((restyled({ status: "stopped" }) as { status: string }).status, "stopped");
	const refused = { content: [{ type: "text", text: "Unknown agent type" }], details: undefined };
	assert.equal(cards.restyledAgentResult(refused), refused, "a call that never became an agent is left as it is");
});
