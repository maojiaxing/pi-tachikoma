/** Runs the main conversation as an agent definition: `--agents`, `--agent` and the definition's `initialPrompt`. */
import { getAgentDir, parseArgs, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { assertInlineMcpNamesAvailable } from "./core/mcp/inline-conflicts.ts";
import type { AgentDefinition } from "./core/policy/definitions.ts";
import { registerInlineServers, resolveMcpAccess, snapshotMcpSession } from "./core/mcp/access.ts";
import { resolveToolSet } from "./core/policy/policy.ts";
import { applyAgentPrompt } from "./core/policy/prompt-policy.ts";
import {
	applySessionModel, createSessionAgentPolicy, restrictSessionTools, selectSessionAgent, sessionDefinitionsFlag,
	SESSION_AGENT_FLAG, SESSION_DEFINITIONS_FLAG, type SessionAgentPolicy,
} from "./core/session-agent.ts";
import type { AgentSuite } from "./suite.ts";

/**
 * `commandLine` is Pi's own arguments. It tells whether the user already gave a prompt, which no extension
 * event reports before that prompt runs.
 */
export function registerSessionAgent(extensionApi: ExtensionAPI, suite: AgentSuite, commandLine: string[]): void {
	extensionApi.registerFlag(SESSION_DEFINITIONS_FLAG, { description: "Agent definitions for this session: a JSON object keyed by agent name", type: "string" });
	extensionApi.registerFlag(SESSION_AGENT_FLAG, { description: "Run the main conversation as this agent type", type: "string" });
	let agent: AgentDefinition | undefined;
	let policy: SessionAgentPolicy | undefined;
	/** Set when the flags cannot be honoured. The session then runs nothing, rather than run with wider tools than asked for. */
	let failure: string | undefined;
	let initialPrompt: string | undefined;
	let submitInitialPrompt: (() => void) | undefined;

	extensionApi.on("session_start", async (event, context) => {
		agent = undefined;
		policy = undefined;
		failure = undefined;
		suite.useSessionMcpAccess(undefined, false);
		try {
			suite.useSessionDefinitions(sessionDefinitionsFlag(extensionApi.getFlag(SESSION_DEFINITIONS_FLAG)));
			agent = selectSessionAgent(extensionApi.getFlag(SESSION_AGENT_FLAG), suite.definitions(context, true));
			if (!agent) return;
			suite.useSessionMcpAccess(undefined);
			const access = resolveMcpAccess(agent, snapshotMcpSession(extensionApi));
			resolveToolSet(extensionApi.getActiveTools(), agent, Boolean(access));
			// Servers the definition defines inline connect now, beside the session's own. Registering again after a reload replaces them.
			assertInlineMcpNamesAvailable(access, getAgentDir(), context.cwd, context.isProjectTrusted());
			suite.useSessionMcpAccess(access);
			const refused = registerInlineServers(extensionApi, access);
			if (refused) throw new Error(`Agent type "${agent.name}": ${refused}.`);
			policy = createSessionAgentPolicy(agent, access, () => extensionApi.getAllTools());
			restrictSessionTools(extensionApi, policy);
			if (event.reason !== "startup") return;
			await applySessionModel(extensionApi, context, agent, suite.settings.modelAliases);
			// A continued or resumed conversation already had its first turn.
			if (!agent.initialPrompt || context.sessionManager.getBranch().some((entry) => entry.type === "message")) return;
			initialPrompt = agent.initialPrompt;
			const parsed = parseArgs(commandLine);
			if (context.mode !== "tui" || parsed.messages.length || parsed.fileArgs.length) return;
			submitInitialPrompt = () => {
				const text = initialPrompt;
				initialPrompt = undefined;
				if (!text) return;
				// The session may have been replaced before the timer ran; its API then refuses the call.
				try { extensionApi.sendUserMessage(text, { expandPromptTemplates: true, ...(context.isIdle() ? {} : { deliverAs: "followUp" as const }) }); }
				catch { /* The conversation the prompt was meant for is gone. */ }
			};
		} catch (error) {
			failure = `${error instanceof Error ? error.message : String(error)} Restart Pi with corrected --agents/--agent flags; this session runs nothing.`;
			extensionApi.setActiveTools([]);
			process.exitCode = 1;
			// Without a UI, Pi prints an extension's error to stderr; with one, a notice says the same without a stack trace.
			if (!context.hasUI) throw new Error(failure);
			context.ui.notify(failure, "error");
		}
	});

	// Pi emits this after every session_start handler, just before it loads extension skills. The timer
	// lets Pi finish binding the session, so the prompt can name those skills and the run is shown.
	extensionApi.on("resources_discover", () => {
		const submit = submitInitialPrompt;
		submitInitialPrompt = undefined;
		if (submit) setTimeout(submit, 0);
		return undefined;
	});

	extensionApi.on("input", (event, context) => {
		if (failure) {
			context.ui.notify(failure, "error");
			return { action: "handled" };
		}
		// A slash command is left intact; the initial prompt waits for the first plain prompt.
		if (!initialPrompt || event.source === "extension" || event.text.startsWith("/")) return { action: "continue" };
		const text = `${initialPrompt}\n\n${event.text}`;
		initialPrompt = undefined;
		return { action: "transform", text, images: event.images };
	});

	extensionApi.on("before_agent_start", (event) => {
		if (failure) {
			extensionApi.setActiveTools([]);
			event.systemPromptOptions.selectedTools = [];
			return;
		}
		if (!agent || !policy) return;
		const allowed = new Set(restrictSessionTools(extensionApi, policy));
		event.systemPromptOptions.selectedTools = event.systemPromptOptions.selectedTools.filter(name => allowed.has(name));
		// As with --system-prompt, the body replaces Pi's own preamble; context files and skills still follow it.
		if (agent.body.trim()) event.systemPromptOptions.customPrompt = agent.body;
		applyAgentPrompt(event.systemPromptOptions, { skills: agent.skills });
	});
	extensionApi.on("turn_start", () => { if (policy && !failure) restrictSessionTools(extensionApi, policy); });
	extensionApi.on("tool_call", (event) => {
		const refusal = failure ?? policy?.refusal(event.toolName, event.input);
		return refusal ? { block: true, reason: refusal } : undefined;
	});
}
