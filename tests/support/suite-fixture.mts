/** A parent Pi session for tests of the agent suite: real SDK, scripted local provider, no account calls. */
import assert from "node:assert/strict";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AssistantMessage, AssistantMessageEventStream, Context, ToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "./harness.mts";

/**
 * How the scripted provider behaves:
 * - The parent model calls the tools queued with `call()`, then answers PARENT_ACK.
 * - An agent answers `AGENT_REPLY <request number>: <end of its last user text>`.
 * - An agent whose task contains WAIT holds its answer until `releaseWaiting()`.
 * - An agent whose task contains DELEGATE first tries to call the Agent tool itself.
 */
const AGENT_MARKER = "You are a delegated agent";
type SessionMessage = import("@earendil-works/pi-coding-agent").AgentSession["messages"][number];

export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	return Array.isArray(content) ? content.map((part) => (part as { text?: string }).text ?? "").join("") : "";
}

export async function waitFor(condition: () => boolean, description: string, timeoutMs = 15_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

export interface FixtureAgentRequest {
	userTexts: string[];
	toolResultTexts: string[];
	systemPrompt: string;
	tools: string[];
}
export type FixtureAgentResponse = string | Array<{ name: string; parameters: ToolCall["arguments"] }>;

export interface SuiteFixtureOptions {
	environment?: Record<string, string>;
	settings?: Record<string, unknown>;
	/** The UI host the session is bound to. A terminal UI is the default; "rpc" takes plain text only. */
	mode?: "tui" | "rpc" | "print";
	/** Extension flags, as Pi's command line would pass them. */
	flags?: Record<string, string | boolean>;
	/** Runs before the session exists, to write what it reads while starting. */
	prepare?(directories: { agentDirectory: string; cwd: string }): string[] | void;
	/** User turns the conversation already holds when Pi starts, as when it is continued. */
	history?: string[];
	/** Discover every entry in the isolated copy's pi.extensions, instead of agents.ts alone. */
	loadPackage?: boolean;
	/** Another extension loaded beside this package, as the user's own extensions are. */
	otherExtension?(extensionApi: ExtensionAPI): void;
	/** Loads the codemode, tool_search and MCP extensions, which the Pi CLI adds by itself and an SDK session does not. */
	builtins?: boolean;
	/** Tools the session starts with, as with `--tools`. */
	tools?: string[];
	/** What Pi reports for the project's trust. Left out, Pi's own default applies. */
	projectTrusted?: boolean;
}

/** A parent session with the agents extension loaded, a scripted local provider, and agents that run in process. */
export async function createSuiteFixture(testContext: TestContext, options: SuiteFixtureOptions = {}) {
	const harness = createTestHarness();
	const previousEnvironment = { ...process.env };
	for (const name of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET", "HERDR_ENV", "PI_TACHIKOMA_SUBAGENT_MODEL"]) delete process.env[name];
	Object.assign(process.env, { PI_CODING_AGENT_DIR: join(harness.directory, "agent"), PI_OFFLINE: "1", ...options.environment });
	const preparedExtensions = options.prepare?.({ agentDirectory: process.env.PI_CODING_AGENT_DIR!, cwd: harness.directory }) ?? [];
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const ai: typeof import("@earendil-works/pi-ai") = await import(harness.moduleUrl("@earendil-works/pi-ai"));
	const extensionPath = options.loadPackage ? harness.directory : fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"));
	let nextCalls: Array<{ name: string; parameters: ToolCall["arguments"] }> = [];
	/** What each agent request saw: the user texts and tool results of its conversation. */
	const agentRequests: FixtureAgentRequest[] = [];
	const parentSystemPrompts: string[] = [];
	let agentResponder: ((request: FixtureAgentRequest) => FixtureAgentResponse | undefined) | undefined;
	let releaseWaiting: () => void = () => {};
	const waiting = new Promise<void>((resolve) => { releaseWaiting = resolve; });
	const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off", defaultProjectTrust: "never", ...options.settings },
		options.projectTrusted === undefined ? undefined : { projectTrusted: options.projectTrusted });
	const services = await sdk.createAgentSessionServices({ cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR, settingsManager,
		...(options.flags ? { extensionFlagValues: new Map(Object.entries(options.flags)) } : {}), resourceLoaderOptions: {
		additionalExtensionPaths: [extensionPath, ...preparedExtensions],
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [...(options.builtins ? [sdk.createCodemodeExtension(), sdk.createToolSearchExtension(), sdk.createMcpExtension()] : []), (api) => {
			options.otherExtension?.(api);
			api.registerProvider("suite-fixture", {
				apiKey: "disposable-suite-fixture", api: "openai-completions", baseUrl: "https://example.invalid",
				models: ["fixture", "small"].map((id) => ({ id, name: id, reasoning: false, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 })),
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
					const declarations = new Map<string, unknown>();
					for (const message of context.messages) if (message.role === "system") {
						for (const removed of message.toolsRemoved ?? []) declarations.delete(removed.name);
						for (const tool of message.toolsAdded ?? []) declarations.set(tool.name, tool);
					}
					const agentRequest = { userTexts, toolResultTexts, systemPrompt, tools: [...declarations.keys()] };
					agentRequests.push(agentRequest);
					const answer = (): void => reply([{ type: "text", text: `AGENT_REPLY ${agentRequests.length}: ${userTexts.at(-1)?.slice(-40)}` }], "stop");
					const scripted = agentResponder?.(agentRequest);
					if (typeof scripted === "string") reply([{ type: "text", text: scripted }], "stop");
					else if (scripted?.length) reply(scripted.map((call, index) => ({ type: "toolCall", id: `agent-${agentRequests.length}-${index}`, name: call.name, arguments: call.parameters })), "toolUse");
					// An agent told to delegate tries the Agent tool once, then reports what happened.
					else if (userTexts.at(-1)?.includes("DELEGATE") && !toolResultTexts.length) reply([{ type: "toolCall", id: "nested-agent", name: "Agent", arguments: { description: "nested", prompt: "nested" } }], "toolUse");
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
	const sessionManager = sdk.SessionManager.create(harness.directory, join(harness.directory, "parents"));
	for (const text of options.history ?? []) sessionManager.appendMessage({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
	const { session } = await sdk.createAgentSessionFromServices({ services, model, thinkingLevel: "off", ...(options.tools ? { tools: options.tools } : {}), sessionManager });
	const runtime = new sdk.AgentSessionRuntime(session, services, async () => { throw new Error("This fixture does not replace sessions."); });
	const notifications: string[] = [];
	/** Widget content by key, as the UI host last received it. */
	const widgets = new Map<string, unknown>();
	const footers: Array<Parameters<ExtensionUIContext["setFooter"]>[0]> = [];
	const uiContext = new Proxy({
		onTerminalInput: () => () => {},
		getEditorText: () => "",
		notify(message: string) { notifications.push(message); },
		setFooter(factory: Parameters<ExtensionUIContext["setFooter"]>[0]) { footers.push(factory); },
		setWidget(key: string, content: unknown) { if (content === undefined) widgets.delete(key); else widgets.set(key, content); },
	} as unknown as ExtensionUIContext, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
	const extensionErrors: string[] = [];
	// Pi's print mode binds no UI; an extension then sees hasUI false.
	await session.bindExtensions({ mode: options.mode ?? "tui", ...(options.mode === "print" ? {} : { uiContext }), onError: (error) => { extensionErrors.push(error.error); } });
	testContext.after(async () => {
		releaseWaiting();
		await session.abort().catch(() => {});
		await runtime.dispose();
		for (const name of Object.keys(process.env)) if (!(name in previousEnvironment)) delete process.env[name];
		Object.assign(process.env, previousEnvironment);
		harness.dispose();
	});
	const toolResults = (toolName: string): Array<Extract<SessionMessage, { role: "toolResult" }>> =>
		session.messages.filter((message): message is Extract<SessionMessage, { role: "toolResult" }> => message.role === "toolResult" && message.toolName === toolName);
	const resultMessages = (): Array<Extract<SessionMessage, { role: "custom" }>> =>
		session.messages.filter((message): message is Extract<SessionMessage, { role: "custom" }> => message.role === "custom" && message.customType === "pi-tachikoma:agent-result");
	/** Has the parent model call the given tools in one turn. */
	const call = async (...calls: Array<{ name: string; parameters: ToolCall["arguments"] }>): Promise<void> => {
		await session.waitForIdle();
		nextCalls = calls;
		await session.prompt("go");
	};
	return {
		harness, session, runtime, call, toolResults, resultMessages, agentRequests, parentSystemPrompts, extensionErrors, notifications, widgets, footers, releaseWaiting,
		setAgentResponder(responder: (request: FixtureAgentRequest) => FixtureAgentResponse | undefined) { agentResponder = responder; },
		activeTools: () => session.getActiveToolNames(),
		/** Runs a slash command and returns what it told the user. */
		async command(text: string): Promise<string> {
			const before = notifications.length;
			await session.prompt(text);
			return notifications.slice(before).join("\n");
		},
	};
}
