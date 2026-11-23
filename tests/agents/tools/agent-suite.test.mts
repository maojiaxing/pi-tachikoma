/** The unified agent tools through the real Pi SDK, with agents running in process against a scripted local provider. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AssistantMessage, AssistantMessageEventStream, Context, ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "../../support/harness.mts";

const AGENT_MARKER = "You are a delegated agent";
type SessionMessage = import("@earendil-works/pi-coding-agent").AgentSession["messages"][number];

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.map((part) => (part as { text?: string }).text ?? "").join("") : "";
}

async function waitFor(condition: () => boolean, description: string, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

async function createSuiteFixture(testContext: TestContext, environment: Record<string, string> = {}) {
	const harness = createTestHarness();
	const previousEnvironment = { ...process.env };
	for (const name of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET", "HERDR_ENV"]) delete process.env[name];
	Object.assign(process.env, { PI_COCKPIT_AGENT_SUITE: "1", PI_CODING_AGENT_DIR: join(harness.directory, "agent"), PI_OFFLINE: "1", ...environment });
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const ai: typeof import("@earendil-works/pi-ai") = await import(harness.moduleUrl("@earendil-works/pi-ai"));
	const extensionPath = fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"));
	let nextCalls: Array<{ name: string; parameters: ToolCall["arguments"] }> = [];
	/** What each agent request saw: the user texts and tool results of its conversation. */
	const agentRequests: Array<{ userTexts: string[]; toolResultTexts: string[] }> = [];
	const parentSystemPrompts: string[] = [];
	let releaseWaiting: () => void = () => {};
	const waiting = new Promise<void>((resolve) => { releaseWaiting = resolve; });
	const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off", defaultProjectTrust: "never" });
	const services = await sdk.createAgentSessionServices({ cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, settingsManager, resourceLoaderOptions: {
		additionalExtensionPaths: [extensionPath],
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [(api) => {
			api.registerProvider("suite-fixture", {
				apiKey: "disposable-suite-fixture", api: "openai-completions", baseUrl: "https://example.invalid",
				models: [{ id: "fixture", name: "fixture", reasoning: false, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 }],
				streamSimple(model, context: Context, options): AssistantMessageEventStream {
					const stream = ai.createAssistantMessageEventStream();
					const reply = (content: AssistantMessage["content"], stopReason: "stop" | "toolUse"): void => {
						stream.push({ type: "done", reason: stopReason, message: { role: "assistant", api: model.api, provider: model.provider, model: model.id, content, stopReason, timestamp: Date.now(), usage } });
					};
					// Pi sends the system prompt as the first message, split into named sections.
					const systemPrompt = JSON.stringify(context.messages.find((message) => (message as { role: string }).role === "system") ?? "");
					if (!systemPrompt.includes(AGENT_MARKER)) {
						parentSystemPrompts.push(systemPrompt);
						const calls = nextCalls;
						nextCalls = [];
						if (calls.length) reply(calls.map((call, index) => ({ type: "toolCall", id: `call-${Date.now()}-${index}`, name: call.name, arguments: call.parameters })), "toolUse");
						else reply([{ type: "text", text: "PARENT_ACK" }], "stop");
						return stream;
					}
					const userTexts = context.messages.filter((message) => message.role === "user").map((message) => textOf(message.content));
					const toolResultTexts = context.messages.filter((message) => message.role === "toolResult").map((message) => textOf(message.content));
					agentRequests.push({ userTexts, toolResultTexts });
					const answer = (): void => reply([{ type: "text", text: `AGENT_REPLY ${agentRequests.length}: ${userTexts.at(-1)?.slice(-40)}` }], "stop");
					// An agent told to delegate tries the Agent tool once, then reports what happened.
					if (userTexts.at(-1)?.includes("DELEGATE") && !toolResultTexts.length) reply([{ type: "toolCall", id: "nested-agent", name: "Agent", arguments: { description: "nested", prompt: "nested" } }], "toolUse");
					else if (!userTexts.at(-1)?.includes("WAIT")) answer();
					else {
						let ended = false;
						options?.signal?.addEventListener("abort", () => {
							if (ended) return;
							ended = true;
							stream.push({ type: "error", reason: "aborted", error: { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], stopReason: "aborted", timestamp: Date.now(), usage } });
						});
						void waiting.then(() => { if (!ended) { ended = true; answer(); } });
					}
					return stream;
				},
			});
		}],
	} });
	assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
	const model = services.modelRuntime.getModel("suite-fixture", "fixture");
	assert.ok(model);
	const { session } = await sdk.createAgentSessionFromServices({ services, model, thinkingLevel: "off", sessionManager: sdk.SessionManager.create(harness.directory, join(harness.directory, "parents")) });
	const notifications: string[] = [];
	const uiContext = new Proxy({ notify(message: string) { notifications.push(message); } } as ExtensionUIContext, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
	const extensionErrors: string[] = [];
	await session.bindExtensions({ mode: "tui", uiContext, onError: (error) => { extensionErrors.push(error.error); } });
	testContext.after(async () => {
		releaseWaiting();
		await session.abort().catch(() => {});
		session.dispose();
		for (const name of Object.keys(process.env)) if (!(name in previousEnvironment)) delete process.env[name];
		Object.assign(process.env, previousEnvironment);
		harness.dispose();
	});
	const toolResults = (toolName: string): Array<Extract<SessionMessage, { role: "toolResult" }>> =>
		session.messages.filter((message): message is Extract<SessionMessage, { role: "toolResult" }> => message.role === "toolResult" && message.toolName === toolName);
	const resultMessages = (): Array<Extract<SessionMessage, { role: "custom" }>> =>
		session.messages.filter((message): message is Extract<SessionMessage, { role: "custom" }> => message.role === "custom" && message.customType === "pi-cockpit:agent-result");
	/** Has the parent model call the given tools in one turn. */
	const call = async (...calls: Array<{ name: string; parameters: ToolCall["arguments"] }>): Promise<void> => {
		nextCalls = calls;
		await session.prompt("go");
	};
	return { session, call, toolResults, resultMessages, agentRequests, parentSystemPrompts, extensionErrors, notifications, releaseWaiting, activeTools: () => session.getActiveToolNames() };
}

test("the suite replaces the core_* tools with Agent, SendMessage, TaskStop and ListAgents", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	const active = fixture.activeTools();
	for (const name of ["Agent", "SendMessage", "TaskStop", "ListAgents"]) assert.ok(active.includes(name), `${name} is active`);
	assert.deepEqual(active.filter((name) => name.startsWith("core_")), []);
	await fixture.call();
	assert.match(fixture.parentSystemPrompts[0], /subagent_type[\s\S]*general-purpose[\s\S]*Explore[\s\S]*Plan/);
});

test("a foreground Agent call returns the agent's result, and the agent gets no delegation tools", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "greet", prompt: "DELEGATE then say hello", run_in_background: false } });
	assert.deepEqual(fixture.extensionErrors, []);
	const [result] = fixture.toolResults("Agent");
	assert.equal(result.isError, false, textOf(result.content));
	assert.match(textOf(result.content), /AGENT_REPLY 2: DELEGATE then say hello/);
	assert.equal((result.details as { status: string }).status, "completed");
	assert.equal(fixture.resultMessages().length, 0, "a waited-for agent sends no separate result message");
	assert.equal(fixture.agentRequests.length, 2);
	assert.match(fixture.agentRequests[1].toolResultTexts[0], /Agent/, "the nested Agent call was answered, not executed");
	assert.equal(fixture.toolResults("Agent").length, 1, "no second agent was started from inside the agent");
});

test("a background Agent call returns at once and its result wakes the parent exactly once", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "survey", prompt: "survey the code", name: "surveyor" } });
	const [launched] = fixture.toolResults("Agent");
	assert.equal((launched.details as { status: string }).status, "async_launched");
	assert.match(textOf(launched.content), /running in the background/);
	await waitFor(() => fixture.resultMessages().length === 1, "the result message");
	await fixture.session.waitForIdle();
	assert.match(textOf(fixture.resultMessages()[0].content), /Agent "surveyor" \([0-9a-f]{8}, general-purpose\) completed\.[\s\S]*AGENT_REPLY 1: survey the code/);
	assert.equal(fixture.session.getLastAssistantText(), "PARENT_ACK", "the result started a parent turn");
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(fixture.resultMessages().length, 1);
});

test("SendMessage continues a finished agent with its earlier conversation", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "survey", prompt: "survey the code", name: "surveyor" } });
	await waitFor(() => fixture.resultMessages().length === 1, "the first result");
	await fixture.session.waitForIdle();
	await fixture.call({ name: "SendMessage", parameters: { to: "surveyor", message: "now check the tests" } });
	const [sent] = fixture.toolResults("SendMessage");
	assert.equal(sent.isError, false, textOf(sent.content));
	assert.match(textOf(sent.content), /resumed in the background/);
	await waitFor(() => fixture.resultMessages().length === 2, "the second result");
	const resumed = fixture.agentRequests.at(-1);
	assert.ok(resumed);
	assert.equal(resumed.userTexts.length, 2, "the resumed run sees the first task and the new message");
	assert.match(resumed.userTexts[0], /survey the code/);
	assert.match(resumed.userTexts[1], /not a message from the user[\s\S]*now check the tests/);
});

test("TaskStop ends a running agent without a result message, and ListAgents reports it", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release", name: "waiter" } });
	await waitFor(() => fixture.agentRequests.length === 1, "the agent's first request");
	await fixture.call({ name: "ListAgents", parameters: {} });
	assert.match(textOf(fixture.toolResults("ListAgents")[0].content), /waiter \([0-9a-f]{8}\) · general-purpose · running · long task/);
	await fixture.call({ name: "TaskStop", parameters: { task_id: "waiter" } });
	const [stopped] = fixture.toolResults("TaskStop");
	assert.equal(stopped.isError, false, textOf(stopped.content));
	assert.match(textOf(stopped.content), /Agent "waiter" \([0-9a-f]{8}\) was stopped\./);
	await fixture.call({ name: "ListAgents", parameters: {} });
	assert.match(textOf(fixture.toolResults("ListAgents")[1].content), /waiter .* · stopped · /);
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(fixture.resultMessages().length, 0);
});

test("SendMessage steers a running agent instead of starting a second run", async (testContext) => {
	const fixture = await createSuiteFixture(testContext);
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release", name: "waiter" } });
	await waitFor(() => fixture.agentRequests.length === 1, "the agent's first request");
	await fixture.call({ name: "SendMessage", parameters: { to: "waiter", message: "also report the count" } });
	assert.match(textOf(fixture.toolResults("SendMessage")[0].content), /Message delivered to agent "waiter"/);
	fixture.releaseWaiting();
	await waitFor(() => fixture.resultMessages().length === 1, "the steered agent's result");
	assert.equal(fixture.agentRequests.length, 2, "the queued message became a second request of the same run");
	assert.match(fixture.agentRequests[1].userTexts.at(-1) ?? "", /also report the count/);
});

test("unknown agent types and a full concurrency limit are refused with usable errors", async (testContext) => {
	const fixture = await createSuiteFixture(testContext, { PI_COCKPIT_MAX_CONCURRENT_SUBAGENTS: "1" });
	await fixture.call({ name: "Agent", parameters: { description: "x", prompt: "y", subagent_type: "nonexistent" } });
	const [unknown] = fixture.toolResults("Agent");
	assert.equal(unknown.isError, true);
	assert.match(textOf(unknown.content), /Unknown agent type "nonexistent"\. Available types: general-purpose, Explore, Plan\./);
	await fixture.call({ name: "Agent", parameters: { description: "long task", prompt: "WAIT for release" } });
	await fixture.call({ name: "Agent", parameters: { description: "second", prompt: "second task" } });
	const refused = fixture.toolResults("Agent").at(-1);
	assert.ok(refused);
	assert.equal(refused.isError, true);
	assert.match(textOf(refused.content), /Concurrent subagent limit reached \(1\)\. Do not retry now/);
});
