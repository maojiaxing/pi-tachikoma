/** Composition root of the agent suite: picks backends, applies policy, and is the one interface tools and commands use. */
import { existsSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createHerdrExecutor, createHerdrHost } from "./backends/herdr/executor.ts";
import { createHerdrPresenter } from "./backends/herdr/presenter.ts";
import { createInProcessExecutor } from "./backends/in-process/executor.ts";
import { registerAgentResultRenderer } from "./backends/in-process/result-renderer.ts";
import { createInProcessPresenter } from "./backends/in-process/presenter.ts";
import { isHerdrAvailable, selectBackend } from "./backends/select-backend.ts";
import { registerAgentCommands } from "./commands/agent-commands.ts";
import type {
	AgentExecutor, AgentMessage, AgentOutcome, AgentPresenter, AgentRecord, AgentSpec, BackendKind, SuiteActions, SuiteSnapshot, ViewTarget,
} from "./contracts.ts";
import { DEFAULT_DEFINITION_NAME } from "./domain/builtin-definitions.ts";
import { resolveDefinitions, type AgentDefinition } from "./domain/definitions.ts";
import { MAIN_SENDER } from "./domain/mailbox.ts";
import { deliverOutcome, writeOutputFile } from "./domain/notifications.ts";
import { inheritableTools, resolveModel, resolveThinkingLevel, resolveToolSet } from "./domain/policy.ts";
import { AgentRegistry, isTerminal, releaseSuiteState, suiteStateFor } from "./domain/registry.ts";
import { buildSnapshot } from "./domain/view-model.ts";
import { registerForeignToolGate } from "./routing/foreign-tool-gate.ts";
import { readAgentSettings, type AgentSettings } from "./settings.ts";
import { registerAgentTool } from "./tools/agent.ts";
import { registerListAgentsTool } from "./tools/list-agents.ts";
import { registerSendMessageTool } from "./tools/send-message.ts";
import { registerTaskStopTool } from "./tools/task-stop.ts";
import { isChildSessionContext } from "../shared/child-session-context.ts";
import { CHILD_LAUNCH_ENV } from "../shared/legacy-names.ts";

/** System prompt section that tells the model how to delegate. */
const AGENT_PROMPT_SECTION = "pi_cockpit_agents";
const PRESENTER_UPDATE_DELAY_MS = 30;

export interface SpawnRequest {
	description: string;
	prompt: string;
	definitionName?: string;
	model?: string;
	effort?: string;
	/** Undefined follows the default: background, unless the session cannot receive a later result. */
	background?: boolean;
	name?: string;
}

export type SpawnResult =
	| { launched: true; record: AgentRecord }
	| { launched: false; record: AgentRecord; outcome: AgentOutcome };

export interface SuiteBackends {
	executors: Partial<Record<BackendKind, AgentExecutor>>;
	presenters: AgentPresenter[];
	herdrAvailable: boolean;
}

export class AgentSuite implements SuiteActions {
	private registry: AgentRegistry | undefined;
	private context: ExtensionContext | undefined;
	private updateTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly extensionApi: ExtensionAPI;
	settings: AgentSettings;
	readonly backends: SuiteBackends;

	constructor(extensionApi: ExtensionAPI, settings: AgentSettings, backends: SuiteBackends) {
		this.extensionApi = extensionApi;
		this.settings = settings;
		this.backends = backends;
	}

	/** Takes over the agents of this conversation, including ones started before a /reload. */
	bind(context: ExtensionContext): void {
		this.context = context;
		this.settings = readAgentSettings(process.env, this.extensionApi.getSettings());
		this.registry = new AgentRegistry(suiteStateFor(context.sessionManager.getSessionId()));
		this.registry.bind((agentId, outcome) => this.settle(agentId, outcome), () => this.scheduleUpdate());
		this.scheduleUpdate();
	}

	/** A reload keeps agents running for the next load. Anything else ends the ones that live in this process. */
	async unbind(reason: string): Promise<void> {
		const registry = this.registry;
		if (this.updateTimer) clearTimeout(this.updateTimer);
		this.updateTimer = undefined;
		for (const presenter of this.backends.presenters) presenter.dispose();
		if (!registry) return;
		if (reason !== "reload") {
			for (const record of registry.list()) {
				if (record.backend !== "in-process" || isTerminal(record.state)) continue;
				record.delivered = true;
				await registry.handle(record.id)?.stop().catch(() => undefined);
			}
		}
		registry.unbind();
		if (reason !== "reload") releaseSuiteState(registry.state.sessionId);
		this.registry = undefined;
		this.context = undefined;
	}

	definitions(context: ExtensionContext): AgentDefinition[] {
		return resolveDefinitions(context).filter((definition) => !definition.hidden);
	}

	records(): AgentRecord[] {
		return this.requireRegistry().list();
	}

	snapshot(): SuiteSnapshot {
		return buildSnapshot(this.registry?.list() ?? []);
	}

	backendFor(kind: AgentSpec["kind"]): BackendKind {
		return selectBackend(this.settings.backend, this.backends.herdrAvailable, kind);
	}

	async spawn(request: SpawnRequest, context: ExtensionContext, signal?: AbortSignal): Promise<SpawnResult> {
		const registry = this.requireRegistry();
		const definition = this.resolveDefinition(request.definitionName, context);
		if (registry.runningCount() >= this.settings.maxConcurrentAgents) {
			throw new Error(`Concurrent subagent limit reached (${this.settings.maxConcurrentAgents}). Do not retry now; continue once a running agent has finished.`);
		}
		if (request.name) registry.assertNameFree(request.name);
		const cwd = resolve(context.cwd, definition.cwd ?? ".");
		if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`Agent working directory does not exist: ${cwd}`);
		const backend = this.backendFor("subagent");
		const executor = this.requireExecutor(backend);
		const spec: AgentSpec = {
			id: registry.newId(), name: request.name ?? definition.name, kind: "subagent", definitionName: definition.name,
			description: request.description, prompt: request.prompt, instructions: definition.body || undefined,
			model: resolveModel(context, request.model ?? definition.model, this.settings.modelAliases),
			thinkingLevel: resolveThinkingLevel(request.effort ?? definition.thinking, this.extensionApi.getThinkingLevel()),
			tools: resolveToolSet(inheritableTools(this.extensionApi), definition),
			cwd, depth: 1, maxTurns: definition.maxTurns, color: definition.color,
			projectTrusted: context.isProjectTrusted() && realpathSync(context.cwd) === realpathSync(cwd),
			directory: join(context.sessionManager.getSessionDir(), "subagents", context.sessionManager.getSessionId()),
		};
		// Without a UI the session ends with its turn, so nothing could receive a later result.
		const foreground = definition.background === true ? false : request.background === false || !context.hasUI;
		const record = registry.create(spec, backend, foreground);
		let handle;
		try { handle = await executor.start(spec, context); }
		catch (error) {
			registry.remove(record.id);
			throw error;
		}
		registry.attach(record, handle);
		if (!foreground) return { launched: true, record };
		const stopOnAbort = (): void => { void handle.stop(); };
		signal?.addEventListener("abort", stopOnAbort, { once: true });
		try { return { launched: false, record, outcome: await handle.settled }; }
		finally { signal?.removeEventListener("abort", stopOnAbort); }
	}

	/** A running agent is steered. A finished one starts a new background run with its earlier conversation. */
	async sendMessage(target: string, text: string, summary: string | undefined, context: ExtensionContext, from = MAIN_SENDER): Promise<{ record: AgentRecord; resumed: boolean }> {
		const registry = this.requireRegistry();
		const record = registry.find(target);
		const message: AgentMessage = { from, text, summary };
		const live = registry.handle(record.id);
		if (live && !isTerminal(record.state)) {
			try {
				await live.deliver(message);
				return { record, resumed: false };
			} catch (error) {
				// The agent may have finished between the lookup and the delivery; then it is resumed below.
				if (registry.handle(record.id) === live) throw error;
			}
		}
		if (record.stoppedByUser && from !== "user") throw new Error(`Agent "${record.name}" (${record.id}) was cancelled by the user. A message does not resume it.`);
		const previous = { state: record.state, endedAt: record.endedAt, foreground: record.foreground, delivered: record.delivered, error: record.error };
		registry.update(record, { state: "starting", endedAt: undefined, foreground: false, delivered: false, error: undefined, stoppedByUser: undefined });
		try { registry.attach(record, await this.requireExecutor(record.backend).resume(record, message, context)); }
		catch (error) {
			registry.update(record, previous);
			throw error;
		}
		return { record, resumed: true };
	}

	/** `confirmed` is false when the stop was recorded for an agent whose process has not been confirmed to exist. */
	async stopAgent(target: string, byUser: boolean): Promise<{ record: AgentRecord; stopped: boolean; confirmed: boolean }> {
		const registry = this.requireRegistry();
		const record = registry.find(target);
		const handle = registry.handle(record.id);
		if (!handle || isTerminal(record.state)) return { record, stopped: false, confirmed: true };
		const previous = { delivered: record.delivered, stoppedByUser: record.stoppedByUser };
		// The caller is told directly; no result message follows a stop.
		record.delivered = true;
		if (byUser) record.stoppedByUser = true;
		try { await handle.stop(); }
		catch (error) {
			Object.assign(record, previous);
			throw error;
		}
		return { record, stopped: true, confirmed: isTerminal(record.state) };
	}

	async stop(agentId: string): Promise<void> {
		await this.stopAgent(agentId, true);
	}

	async interrupt(agentId: string): Promise<void> {
		await this.registry?.handle(agentId)?.interrupt();
	}

	async message(agentId: string, text: string): Promise<void> {
		if (!this.context) throw new Error("No active session.");
		await this.sendMessage(agentId, text, undefined, this.context, "user");
	}

	dismiss(agentId: string): void {
		this.registry?.remove(agentId);
	}

	/** The presenter of the backend that runs an agent shows it; lists belong to the terminal UI. */
	async open(target: ViewTarget): Promise<boolean> {
		const context = this.context;
		if (!context) return false;
		const snapshot = this.snapshot();
		const owner: BackendKind = "agent" in target ? snapshot.agents.find((agent) => agent.id === target.agent)?.backend ?? "in-process" : "in-process";
		for (const presenter of this.backends.presenters) {
			if (presenter.backend === owner && await presenter.open(target, snapshot, this, context)) return true;
		}
		return false;
	}

	promptSection(context: ExtensionContext): string {
		const types = this.definitions(context).map((definition) => `- ${definition.name}: ${definition.description || "(no description)"}`);
		return [
			"Delegate self-contained work to agents with the Agent tool. Each agent has its own context and returns one result.",
			"Agent types (subagent_type):",
			...types,
			"Agents run in the background by default: the tool returns at once and the result arrives later as a message. Do not poll, wait in a loop or guess a result. Set run_in_background to false only when you need the result before you can continue.",
			"SendMessage steers a running agent or continues a finished one by its id or name. TaskStop stops one. ListAgents shows them.",
		].join("\n");
	}

	private resolveDefinition(name: string | undefined, context: ExtensionContext): AgentDefinition {
		const definitions = resolveDefinitions(context);
		const wanted = name ?? DEFAULT_DEFINITION_NAME;
		const definition = definitions.find((candidate) => candidate.name === wanted) ?? definitions.find((candidate) => candidate.name.toLowerCase() === wanted.toLowerCase());
		if (!definition) throw new Error(`Unknown agent type "${wanted}". Available types: ${definitions.filter((candidate) => !candidate.hidden).map((candidate) => candidate.name).join(", ")}.`);
		if (definition.hidden) throw new Error(`Agent type "${definition.name}" disables model invocation.`);
		return definition;
	}

	private settle(agentId: string, outcome: AgentOutcome): void {
		const registry = this.registry;
		const record = registry?.get(agentId);
		if (!registry || !record) return;
		registry.update(record, { state: outcome.status, endedAt: Date.now(), error: outcome.error, activity: undefined });
		writeOutputFile(record, outcome);
		const context = this.context;
		if (outcome.unreadMessages?.length && outcome.status === "completed" && !record.delivered && context) {
			// The agent ended before reading what it was sent, so its work is not finished: it continues with those messages.
			const text = outcome.unreadMessages.map((message) => message.text).join("\n\n");
			this.sendMessage(record.id, text, undefined, context, outcome.unreadMessages[0].from).catch(() => this.report(record, outcome));
			return;
		}
		this.report(record, outcome);
	}

	/** Tells the parent conversation, unless its own tool call is waiting for the result or it was told already. */
	private report(record: AgentRecord, outcome: AgentOutcome): void {
		const registry = this.registry;
		if (!registry || record.foreground || record.delivered) return;
		// A session that was disposed without a shutdown event can no longer take messages; the result stays in its output file.
		try { deliverOutcome(this.extensionApi, record, outcome); }
		catch { return; }
		record.delivered = true;
		registry.persist(record);
	}

	private scheduleUpdate(): void {
		if (this.updateTimer) return;
		this.updateTimer = setTimeout(() => {
			this.updateTimer = undefined;
			const context = this.context;
			if (!context) return;
			const snapshot = this.snapshot();
			// Pi invalidates a context when its session is replaced or disposed; a view of a gone session is not an error.
			try { for (const presenter of this.backends.presenters) presenter.update(snapshot, context); }
			catch { this.context = undefined; }
		}, PRESENTER_UPDATE_DELAY_MS);
		this.updateTimer.unref();
	}

	private requireRegistry(): AgentRegistry {
		if (!this.registry) throw new Error("The agent suite is not bound to a session yet.");
		return this.registry;
	}

	private requireExecutor(backend: BackendKind): AgentExecutor {
		const executor = this.backends.executors[backend];
		if (!executor) throw new Error(`The ${backend} agent backend is not available in this session.`);
		return executor;
	}
}

/**
 * The agents entry. An agent's own session takes no part in delegation: an in-process one is marked
 * while it is built, and a Herdr child is known by its launch artifact.
 */
export function registerAgents(extensionApi: ExtensionAPI): void {
	if (isChildSessionContext() || process.env[CHILD_LAUNCH_ENV]) return;
	registerForeignToolGate(extensionApi);
	// Pi's settings cannot be read while extensions load; the suite reads them when a session starts.
	registerAgentSuite(extensionApi, readAgentSettings(process.env));
}

export function registerAgentSuite(extensionApi: ExtensionAPI, settings: AgentSettings): void {
	const herdrAvailable = isHerdrAvailable(process.env, process.platform);
	const suite: AgentSuite = new AgentSuite(extensionApi, settings, {
		herdrAvailable,
		executors: { "in-process": createInProcessExecutor(), ...(herdrAvailable ? { herdr: createHerdrExecutor(createHerdrHost(extensionApi)) } : {}) },
		presenters: [createInProcessPresenter((): SuiteActions => suite), ...(herdrAvailable ? [createHerdrPresenter()] : [])],
	});
	extensionApi.on("session_start", (_event, context) => { suite.bind(context); });
	extensionApi.on("session_shutdown", async (event) => { await suite.unbind(event.reason); });
	extensionApi.on("before_agent_start", (event, context) => {
		event.systemPromptOptions.sections[AGENT_PROMPT_SECTION] = suite.promptSection(context);
	});
	registerAgentResultRenderer(extensionApi);
	registerAgentTool(extensionApi, suite);
	registerSendMessageTool(extensionApi, suite);
	registerTaskStopTool(extensionApi, suite);
	registerListAgentsTool(extensionApi, suite);
	registerAgentCommands(extensionApi, suite);
}
