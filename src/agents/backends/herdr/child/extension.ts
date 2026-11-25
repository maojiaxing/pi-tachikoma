/** Completion is a settled Pi run plus a nonce-bound artifact, never terminal status alone. */
import { applyAgentPrompt } from "../../../domain/prompt-policy.ts";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { isRecord, readLaunch, readOutcome, redactDiagnostic, writeArtifact, type HerdrOutcome, type HerdrChildPhase } from "../protocol.ts";
import { AGENT_NOTICE } from "../../../domain/agent-notice.ts";
import { createMcpPolicy, isMcpTool, mcpPromptSection, registerInlineServers } from "../../../domain/mcp-access.ts";
import { assertInlineMcpNamesAvailable } from "../../../domain/mcp-inline-conflicts.ts";
import { registerAgentSuite } from "../../../suite.ts";
import { readAgentSettings } from "../../../settings.ts";
import { registerTeammateTools } from "../../../tools/send-message.ts";
import { AGENT_MESSAGE_TYPE, appendInbox, formatAgentMessage, takeInbox } from "../../../domain/mailbox.ts";
import { CHILD_HEADERS_GLOBAL_KEY, CHILD_LAUNCH_ENV, CHILD_RUNTIME_AUTH_ENV } from "../../../../shared/legacy-names.ts";

const INBOX_POLL_INTERVAL_MS = 500;

/** System prompt section that tells the child what it is. */
const AGENT_PROMPT_SECTION = "pi_cockpit_agent";
const MCP_PROMPT_SECTION = "pi_cockpit_mcp";

interface ChildHeaders { id: string; headers?: Record<string, string | null>; }
const globalState = globalThis as typeof globalThis & { [CHILD_HEADERS_GLOBAL_KEY]?: ChildHeaders };

export default async function herdrChildExtension(extensionApi: ExtensionAPI): Promise<void> {
	const metadataPath = process.env[CHILD_LAUNCH_ENV];
	if (!metadataPath) throw new Error("Core child controls require an owned launch artifact");
	const launch = readLaunch(metadataPath);
	if (launch.team) registerTeammateTools(extensionApi, launch.team, launch.teamMemberName ?? launch.name);
	else if (launch.tools.includes("Agent") && launch.agentId) {
		const settings = readAgentSettings(process.env);
		registerAgentSuite(extensionApi, { ...settings, backend: "in-process", teams: false, tasks: false, maxDepth: launch.maxDepth ?? settings.maxDepth },
			{ id: launch.agentId, name: launch.name, kind: launch.kind ?? "subagent", depth: launch.depth ?? 1, tools: launch.tools, mcp: launch.mcp }).useSessionDefinitions(launch.sessionDefinitions);
	}
	const runtimeAuthText = process.env[CHILD_RUNTIME_AUTH_ENV];
	delete process.env[CHILD_RUNTIME_AUTH_ENV];
	if (runtimeAuthText) {
		const runtimeAuth: unknown = JSON.parse(runtimeAuthText);
		if (!isRecord(runtimeAuth) || typeof runtimeAuth.provider !== "string" || typeof runtimeAuth.apiKey !== "string"
			|| !launch.model.startsWith(`${runtimeAuth.provider}/`)
			|| (runtimeAuth.headers !== undefined && (!isRecord(runtimeAuth.headers) || !Object.values(runtimeAuth.headers).every((header) => header === null || typeof header === "string")))) throw new Error("Invalid Core runtime credential binding");
		// Pi's in-memory --api-key input installs the native runtime override before session_start.
		// Resolved headers are literal HTTP values, not config templates; retain them only for reload.
		globalState[CHILD_HEADERS_GLOBAL_KEY] = { id: launch.id, headers: runtimeAuth.headers as Record<string, string | null> | undefined };
	}
	const headers = globalState[CHILD_HEADERS_GLOBAL_KEY]?.id === launch.id ? globalState[CHILD_HEADERS_GLOBAL_KEY].headers : undefined;
	if (headers) extensionApi.on("before_provider_headers", (event, context) => {
		if (context.model && `${context.model.provider}/${context.model.id}` === launch.model) Object.assign(event.headers, headers);
	});
	extensionApi.on("session_shutdown", (event) => { if (event.reason !== "reload") delete globalState[CHILD_HEADERS_GLOBAL_KEY]; });
	let published = Boolean(readOutcome(launch.resultFile, launch.id));
	let pendingOutcome: HerdrOutcome | undefined;
	let turnCount = 0;
	let toolCount = 0;
	let tokenCount = 0;
	let turnLimitReached = false;
	let currentActivity = "";
	const activity = (phase: HerdrChildPhase, reply?: string): void => {
		writeArtifact(launch.activityFile, { version: 1, id: launch.id, phase, updatedAt: Date.now(), toolCount, tokenCount, activity: currentActivity, reply });
	};
	const publish = (status: HerdrOutcome["status"], summary: string, context: ExtensionContext, partial?: boolean): void => {
		if (published) return;
		writeArtifact(launch.resultFile, { version: 1, id: launch.id, status, summary, partial });
		published = true;
		activity("finalizing");
		context.shutdown();
	};
	extensionApi.on("session_start", () => { activity("starting"); });
	const mcp = createMcpPolicy(launch.mcp);
	// A server of the agent's definition that Pi refuses ends the agent before its first turn.
	let mcpFailure: string | undefined;
	try {
		assertInlineMcpNamesAvailable(launch.mcp, getAgentDir(), launch.cwd, launch.projectTrusted);
		mcpFailure = registerInlineServers(extensionApi, launch.mcp);
	} catch (error) { mcpFailure = error instanceof Error ? error.message : String(error); }
	const namespace = (name: string) => extensionApi.getAllTools().find((tool) => tool.name === name)?.namespace;
	if (mcpFailure) {
		extensionApi.on("session_start", (_event, context) => { publish("failed", redactDiagnostic(mcpFailure), context); });
		extensionApi.on("input", () => ({ action: "handled" as const }));
	}
	if (launch.inboxFile) {
		const inboxFile = launch.inboxFile;
		let receiving = false;
		// The child is the only reader; a failed injection returns messages to the same inbox.
		const inboxTimer = setInterval(async () => {
			if (receiving || published) return;
			receiving = true;
			try {
				for (const message of takeInbox(inboxFile)) {
					try { extensionApi.sendMessage({ customType: AGENT_MESSAGE_TYPE, content: formatAgentMessage(message), display: true, details: { from: message.from, summary: message.summary } }, { triggerTurn: true, deliverAs: "steer" }); }
					catch { appendInbox(inboxFile, message); }
				}
			} catch { /* Leave the inbox untouched when its lock is temporarily unavailable. */ }
			finally { receiving = false; }
		}, INBOX_POLL_INTERVAL_MS);
		inboxTimer.unref();
		extensionApi.on("session_shutdown", () => { clearInterval(inboxTimer); });
	}
	const restrictTools = (): string[] => {
		const selected = extensionApi.getActiveTools().filter((name) => launch.mcp && isMcpTool(name) ? mcp.permitsTool(name, namespace(name)) : launch.tools.includes(name) || mcp.permitsTool(name, namespace(name)));
		extensionApi.setActiveTools(selected);
		return selected;
	};
	extensionApi.on("session_start", () => { restrictTools(); });
	extensionApi.on("before_agent_start", (event) => {
		event.systemPromptOptions.selectedTools = restrictTools();
		applyAgentPrompt(event.systemPromptOptions, launch);
		if (launch.mcp) event.systemPromptOptions.sections[MCP_PROMPT_SECTION] = mcpPromptSection(launch.mcp);
		event.systemPromptOptions.sections[AGENT_PROMPT_SECTION] = launch.kind === "teammate" ? `${AGENT_NOTICE} After you answer, you stay available for team messages.` : launch.autoExit ? AGENT_NOTICE
			: `${AGENT_NOTICE} This session stays open after you answer; call core_subagent_done with your report to end it.`;
	});
	extensionApi.on("turn_start", () => { restrictTools(); });
	extensionApi.on("tool_result", () => { restrictTools(); });
	extensionApi.on("tool_call", (event) => {
		const permitted = launch.mcp && isMcpTool(event.toolName) ? mcp.permitsCall(event.toolName, event.input, namespace(event.toolName))
			: launch.tools.includes(event.toolName) || mcp.permitsCall(event.toolName, event.input, namespace(event.toolName));
		if (!permitted) {
			return { block: true, reason: mcp.resourceHint(event.toolName) ?? "This tool is outside the delegated Core child's stored tool policy." };
		}
		toolCount++;
		currentActivity = event.toolName;
		activity("active");
	});
	extensionApi.on("turn_end", (event, context) => {
		turnCount++;
		if (event.message.role === "assistant") tokenCount += event.message.usage.totalTokens;
		activity("active");
		if (launch.maxTurns !== undefined && turnCount >= launch.maxTurns && event.toolResults.length && !pendingOutcome) {
			turnLimitReached = true;
			context.abort();
		}
	});
	extensionApi.on("agent_start", () => { pendingOutcome = undefined; activity("active"); });
	extensionApi.on("agent_settled", (event, context) => {
		if (published) return;
		if (event.aborted && !turnLimitReached) { pendingOutcome = undefined; activity("interrupted"); return; }
		const latest = [...context.sessionManager.getBranch()].reverse().find((entry) =>
			entry.type === "message" && entry.message.role === "assistant");
		if (latest?.type !== "message" || latest.message.role !== "assistant") { activity("waiting"); return; }
		const message = latest.message;
		if (turnLimitReached && message.stopReason !== "error") {
			publish("completed", message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n"), context, true);
		} else if (message.stopReason === "error" || message.stopReason === "length") {
			publish("failed", redactDiagnostic(message.errorMessage || `Child ended with ${message.stopReason}`), context);
		} else if (pendingOutcome) {
			publish(pendingOutcome.status, pendingOutcome.summary, context);
		} else if (launch.autoExit && message.stopReason === "stop") {
			publish("completed", message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n"), context);
		} else {
			activity("waiting", launch.kind === "teammate" ? message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n") : undefined);
		}
	});
	extensionApi.registerTool({
		name: "core_subagent_done", label: "Complete Core task",
		description: "Return the task summary to the parent and close this child. Only available in delegated Core sessions.",
		parameters: Type.Object({ summary: Type.String() }, { additionalProperties: false }),
		executionMode: "sequential",
		async execute(_toolCallId, parameters) {
			pendingOutcome = { version: 1, id: launch.id, status: "completed", summary: parameters.summary };
			return { content: [{ type: "text", text: "Completion recorded; this child will close." }], details: {}, terminate: true };
		},
	});
}
