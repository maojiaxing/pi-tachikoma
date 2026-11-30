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

test("native renderer resolver supplies Agent fallback for Pi's truthy definition without renderers", async (testContext) => {
	const cards = await loadCards(testContext);
	const agentDefinition = { name: "Agent" } as import("@earendil-works/pi-coding-agent").ToolRenderers;
	const resolvers: import("@earendil-works/pi-coding-agent").ToolRendererResolver[] = [];
	const messages = new Map<string, import("@earendil-works/pi-coding-agent").MessageRenderer>();
	const extensionApi = {
		registerEntryRenderer() {}, on() {}, registerMessageRenderer(name: string, renderer: import("@earendil-works/pi-coding-agent").MessageRenderer) { messages.set(name, renderer); },
		registerToolRenderer(resolver: import("@earendil-works/pi-coding-agent").ToolRendererResolver) { resolvers.push(resolver); },
	} as unknown as import("@earendil-works/pi-coding-agent").ExtensionAPI;
	cards.registerConversationCards(extensionApi);
	assert.equal(resolvers.length, 1);
	let nextCalls = 0;
	const native = resolvers[0]("Agent", () => { nextCalls++; return agentDefinition; });
	assert.equal(nextCalls, 1);
	assert.equal(typeof native?.renderCall, "function", "the registered Agent definition is truthy but has no renderer");
	assert.equal(typeof native?.renderResult, "function", "Pi's definition must not suppress the package fallback");
	const call = native!.renderCall!({ description: "Review auth", subagent_type: "Explore" } as never, theme,
		{ expanded: false } as never);
	assert.match(call.render(100).join("\n"), /Explore\(Review auth\)/);
	const result = native!.renderResult!({ content: [{ type: "text", text: "background result" }], details: { status: "async_launched", backend: "in-process" } } as never,
		{ expanded: false, isPartial: false } as never, theme, { expanded: false, isError: false, keyHint: () => "expand" } as never);
	assert.match(result.render(100).join("\n"), /Running in the background/);
});

test("native resolver preserves downstream Agent renderers and adapts only the displayed result", async (testContext) => {
	const cards = await loadCards(testContext);
	const resolvers: import("@earendil-works/pi-coding-agent").ToolRendererResolver[] = [];
	const rawApi = { registerEntryRenderer() {}, on() {}, registerMessageRenderer() {}, registerToolRenderer(resolver: import("@earendil-works/pi-coding-agent").ToolRendererResolver) { resolvers.push(resolver); } };
	const extensionApi = rawApi as unknown as import("@earendil-works/pi-coding-agent").ExtensionAPI;
	cards.registerConversationCards(extensionApi);
	const rendered: unknown[] = [];
	const foreign: import("@earendil-works/pi-coding-agent").ToolRenderers = {
		renderCall: () => ({ render: () => ["foreign Agent"] } as never),
		renderResult: (result) => { rendered.push(result); return { render: () => ["foreign result"] } as never; },
	};
	const native = resolvers[0]("Agent", () => foreign)!;
	assert.equal(native.renderCall, foreign.renderCall, "the downstream call renderer remains the owner");
	const details = { status: "async_launched", backend: "herdr", name: "scout" };
	const original = { content: [{ type: "text", text: "running" }], details };
	const component = native.renderResult!(original as never, { expanded: false, isPartial: false } as never, theme, {} as never);
	assert.deepEqual(component.render(80), ["foreign result"]);
	assert.equal(rendered.length, 1);
	assert.deepEqual((rendered[0] as { content: unknown }).content, original.content);
	assert.deepEqual((rendered[0] as { details: unknown }).details, { status: "background", backend: "herdr", name: "scout", toolUses: undefined, durationMs: undefined });
	assert.deepEqual(original.details, details, "the persisted result details are never rewritten");
	const historical = { content: [{ type: "text", text: "finished" }], details: { status: "completed", totalToolUseCount: 4, totalTokens: 900, totalDurationMs: 1200 } };
	native.renderResult!(historical as never, { expanded: true, isPartial: false } as never, theme, {} as never);
	assert.deepEqual((rendered[1] as { details: unknown }).details,
		{ status: "completed", totalToolUseCount: 4, totalTokens: 900, totalDurationMs: 1200, toolUses: 4, durationMs: 1200 });
	assert.deepEqual(historical.details, { status: "completed", totalToolUseCount: 4, totalTokens: 900, totalDurationMs: 1200 });
});

test("Workflow and worktree cards are native semantic owners; background history notices remain registered", async (testContext) => {
	const cards = await loadCards(testContext);
	const resolvers: import("@earendil-works/pi-coding-agent").ToolRendererResolver[] = [];
	const messages = new Map<string, import("@earendil-works/pi-coding-agent").MessageRenderer>();
	const extensionApi = { registerEntryRenderer() {}, on() {}, registerMessageRenderer(name: string, renderer: import("@earendil-works/pi-coding-agent").MessageRenderer) { messages.set(name, renderer); },
		registerToolRenderer(resolver: import("@earendil-works/pi-coding-agent").ToolRendererResolver) { resolvers.push(resolver); } } as unknown as import("@earendil-works/pi-coding-agent").ExtensionAPI;
	cards.registerConversationCards(extensionApi);
	let calls = 0;
	const workflow = resolvers[0]("Workflow", () => { calls++; return undefined; });
	const enter = resolvers[0]("EnterWorktree", () => { calls++; return undefined; });
	const exit = resolvers[0]("ExitWorktree", () => { calls++; return undefined; });
	assert.equal(calls, 0, "private cards do not defer their semantics to a generic renderer");
	assert.equal(typeof workflow?.renderCall, "function");
	assert.equal(typeof enter?.renderResult, "function");
	assert.equal(typeof exit?.renderResult, "function");
	assert.ok(messages.has("pi-cockpit:agent-result"));
	assert.ok(messages.has("pi-cockpit:workflow-result"));
	const renderMessage = (type: string, content: string, details: unknown): string => messages.get(type)!({ content, details } as never,
		{ expanded: false, outputPad: 0, keyHint: () => "ctrl+o to expand" } as never, theme)!.render(120).join("\n");
	assert.match(renderMessage("pi-cockpit:agent-result", "Agent \"reviewer\" completed.\n\nHistorical answer", {
		agentId: "agent-id", name: "reviewer", definitionName: "Explore", status: "completed", partial: false, outputFile: "/tmp/result.txt", toolCount: 4, tokenCount: 1200, durationMs: 900,
	}), /Agent \"reviewer\" completed/);
	assert.match(renderMessage("pi-cockpit:workflow-result", "Workflow audit completed.\n\nReport", { state: "completed", workflowName: "audit", agentCount: 2, durationMs: 2000 }),
		/Workflow \"audit\" completed/);
});

test("the historical Agent field adapter still handles legacy results without mutating them", async (testContext) => {
	const cards = await loadCards(testContext);
	const restyled = (details: Record<string, unknown>, text = ""): unknown => cards.restyledAgentResult({ content: [{ type: "text", text }], details }).details;
	assert.deepEqual(restyled({ status: "completed", totalToolUseCount: 3, totalTokens: 4200, totalDurationMs: 9000 }),
		{ status: "completed", totalToolUseCount: 3, totalTokens: 4200, totalDurationMs: 9000, toolUses: 3, durationMs: 9000 });
	assert.equal((restyled({ status: "completed", partial: true }) as { status: string }).status, "steered");
	assert.equal((restyled({ status: "failed", error: "401 Unauthorized" }, "partial answer") as { error: string }).error, "401 Unauthorized");
	assert.equal((restyled({ status: "failed" }, "The model request failed.\n\nagentId: 1a2b3c4d") as { error: string }).error, "The model request failed.");
	assert.equal((restyled({ status: "stopped" }) as { status: string }).status, "stopped");
	const refused = { content: [{ type: "text", text: "Unknown agent type" }], details: undefined };
	assert.equal(cards.restyledAgentResult(refused), refused, "a call that never became an agent is left as it is");
});
