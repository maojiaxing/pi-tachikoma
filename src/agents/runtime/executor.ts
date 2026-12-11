/** Runs agents as Pi sessions inside the parent process. */
import { currentChildProjectTrust } from "../core/policy/project-trust.ts";
import type { AgentSession, AgentSessionEvent, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentEvent, AgentExecutor, AgentHandle, AgentMessage, AgentOutcome, AgentRecord, AgentSpec } from "../contracts.ts";
import { resolveModel } from "../core/policy/policy.ts";
import { formatAgentMessage } from "../core/team/mailbox.ts";
import { closeChildSession, createChildSession, type ChildSession } from "./session-factory.ts";

const ACTIVITY_LIMIT = 60;
/** Arguments that say what a tool call is about, in the order they are looked for. */
const SUBJECT_ARGUMENTS = ["path", "file_path", "command", "pattern", "query", "url", "description"];

function describeToolCall(toolName: string, toolArguments: unknown): string {
	const record = toolArguments !== null && typeof toolArguments === "object" ? toolArguments as Record<string, unknown> : {};
	const subject = SUBJECT_ARGUMENTS.map((name) => record[name]).find((value): value is string => typeof value === "string" && value.length > 0);
	const text = subject ? `${toolName} ${subject.replace(/\s+/g, " ")}` : toolName;
	return text.length > ACTIVITY_LIMIT ? `${text.slice(0, ACTIVITY_LIMIT - 1)}…` : text;
}

/** Pi resolves a failed provider call instead of rejecting, so the last assistant message says how the run ended. */
function failureOf(session: AgentSession): string | undefined {
	const last = [...session.messages].reverse().find((message) => message.role === "assistant");
	if (!last || last.role !== "assistant") return "The agent produced no response.";
	if (last.stopReason === "error") return last.errorMessage?.trim() || "The model request failed without a message.";
	return undefined;
}

/** An outcome is delivered immediately; parent shutdown waits for the child's owned resources to close. */
const closing = new Set<Promise<void>>();

function closeSession(session: AgentSession): void {
	const closed = closeChildSession(session).finally(() => { closing.delete(closed); });
	closing.add(closed);
}

export class AgentSessionHandle implements AgentHandle {
	readonly id: string;
	readonly settled: Promise<AgentOutcome>;
	/** The live session, for this backend's transcript view. Undefined once the agent has settled. */
	session: AgentSession | undefined;
	private child: ChildSession | undefined;
	private readonly listeners = new Set<(event: AgentEvent) => void>();
	private readonly replayed = new Map<string, AgentEvent>();
	private resolveSettled!: (outcome: AgentOutcome) => void;
	private unsubscribe: (() => void) | undefined;
	private stopRequested = false;
	private interruptRequested = false;
	private settledAlready = false;
	private activeTurn = false;
	private activeTools = 0;
	private readonly queuedMessages: string[] = [];
	private readonly teammate: boolean;

	constructor(id: string, teammate = false) {
		this.id = id;
		this.teammate = teammate;
		this.settled = new Promise((resolve) => { this.resolveSettled = resolve; });
	}

	/** Opens the session and starts the first turn. A session that cannot be built rejects here, before any agent exists. */
	async begin(open: () => Promise<ChildSession>, prompt: string): Promise<void> {
		this.child = await open();
		const session = this.session = this.child.session;
		this.emitConfiguration();
		if (session.sessionFile) this.emit({ type: "session", sessionFile: session.sessionFile });
		this.unsubscribe = session.subscribe((event) => this.translate(event));
		void this.turn(prompt);
	}

	/** A listener that subscribes after the agent has started still learns its transcript and current state. */
	onEvent(listener: (event: AgentEvent) => void): () => void {
		this.listeners.add(listener);
		for (const event of this.replayed.values()) listener(event);
		return () => { this.listeners.delete(listener); };
	}

	async deliver(message: AgentMessage): Promise<void> {
		const session = this.session;
		if (!session || this.settledAlready) throw new Error("The agent has already finished.");
		const text = formatAgentMessage(message);
		if (this.activeTurn) {
			if (session.isStreaming) await session.steer(text);
			else this.queuedMessages.push(text);
		} else void this.turn(text);
	}

	async interrupt(): Promise<void> {
		if (!this.session?.isStreaming) return;
		this.interruptRequested = true;
		await this.session.abort();
	}

	async stop(): Promise<void> {
		if (this.settledAlready) return;
		this.stopRequested = true;
		if (this.session?.isStreaming) await this.session.abort();
		else this.settle({ status: "stopped", text: this.session?.getLastAssistantText() ?? "" });
		await this.settled;
	}

	private emit(event: AgentEvent): void {
		// Everything but a tool call describes the present, so the latest of each kind is enough for a late listener.
		if (event.type !== "tool") this.replayed.set(event.type, event);
		for (const listener of [...this.listeners]) listener(event);
	}

	private emitConfiguration(): void {
		if (!this.session) return;
		const model = this.session.model;
		const event: AgentEvent = { type: "configuration", ...(model ? { model: model.provider + "/" + model.id } : {}), thinkingLevel: this.session.thinkingLevel };
		const previous = this.replayed.get("configuration");
		if (previous?.type === "configuration" && previous.model === event.model && previous.thinkingLevel === event.thinkingLevel) return;
		this.emit(event);
	}
	private translate(event: AgentSessionEvent): void {
		if (event.type === "message_end" || event.type === "turn_end") this.emitConfiguration();
		if (event.type === "message_update" || event.type === "message_end") this.emit({ type: "progress", waitingOnTool: this.activeTools > 0 });
		if (event.type === "tool_execution_end") { this.activeTools = Math.max(0, this.activeTools - 1); this.emit({ type: "progress", waitingOnTool: this.activeTools > 0 }); }
		if (event.type === "tool_execution_start") {
			this.activeTools++;
			this.emit({ type: "progress", waitingOnTool: true });
			this.emit({ type: "tool", toolName: event.toolName });
			this.emit({ type: "activity", activity: describeToolCall(event.toolName, event.args) });
		} else if (event.type === "turn_end" && this.session) {
			this.emit({ type: "usage", tokenCount: this.session.getSessionStats().tokens.total });
		}
	}

	private async turn(text: string): Promise<void> {
		const session = this.session;
		if (!session || this.settledAlready) return;
		if (this.activeTurn) { this.queuedMessages.push(text); return; }
		this.activeTurn = true;
		this.interruptRequested = false;
		this.emit({ type: "state", state: "running" });
		let rejection: string | undefined;
		try {
			// Pi may still be finalizing the prior turn although its provider stream ended.
			await session.waitForIdle();
			await session.prompt(text, { expandPromptTemplates: false });
			await session.waitForIdle();
		} catch (error) { rejection = error instanceof Error ? error.message : String(error); }
		this.activeTurn = false;
		if (this.settledAlready) return;
		const output = session.getLastAssistantText() ?? "";
		if (this.stopRequested) return this.settle({ status: "stopped", text: output });
		const partial = this.child?.turnLimitReached() === true;
		if (this.interruptRequested && !partial) {
			// The session stays open: a message continues it, and stop ends it.
			this.emit({ type: "state", state: "interrupted" });
			return;
		}
		const failure = rejection ?? (partial ? undefined : failureOf(session));
		if (!failure && !partial && this.queuedMessages.length) {
			void this.turn(this.queuedMessages.splice(0).join("\n\n"));
			return;
		}
		if (this.teammate && !failure && !partial) {
			this.emit({ type: "idle", text: output });
			return;
		}
		this.settle(failure ? { status: "failed", text: output, error: failure } : { status: "completed", text: output, partial: partial || undefined });
	}

	private settle(outcome: AgentOutcome): void {
		if (this.settledAlready) return;
		this.settledAlready = true;
		this.queuedMessages.length = 0;
		this.unsubscribe?.();
		if (this.session) closeSession(this.session);
		this.session = undefined;
		this.resolveSettled({ ...outcome, structuredOutput: this.child?.structuredOutput() });
	}
}

export function createAgentExecutor(): AgentExecutor {
	const open = (source: AgentSpec | AgentRecord, context: ExtensionContext, childBinding?: AgentSpec["childBinding"]): Promise<ChildSession> => createChildSession({
		context, cwd: source.cwd, model: resolveModel(context, source.model, {}), thinkingLevel: source.thinkingLevel, tools: source.tools, instructions: source.instructions,
		childBinding: childBinding ?? ("childBinding" in source ? source.childBinding : undefined),
		outputSchema: "outputSchema" in source ? source.outputSchema : undefined,
		maxTurns: source.maxTurns, projectTrusted: currentChildProjectTrust(source.projectTrusted, context.isProjectTrusted(), context.cwd, source.cwd), directory: source.directory,
		omitContextFiles: source.omitContextFiles, skills: source.skills, mcp: source.mcp,
		team: "team" in source ? source.team : undefined, teamMemberName: source.name,
		forkContext: "forkContext" in source ? source.forkContext : undefined,
		forkSystemPrompt: "forkSystemPrompt" in source ? source.forkSystemPrompt : undefined,
		sessionFile: "sessionFile" in source ? source.sessionFile : undefined,
	});
	return {
		async closed() { await Promise.all(closing); },
		async start(spec, context) {
			const handle = new AgentSessionHandle(spec.id, spec.kind === "teammate");
			await handle.begin(() => open(spec, context), spec.prompt);
			return handle;
		},
		async resume(record, message, context, childBinding) {
			if (!record.sessionFile) throw new Error(`Agent ${record.id} has no saved conversation to resume.`);
			const handle = new AgentSessionHandle(record.id, record.kind === "teammate");
			await handle.begin(() => open(record, context, childBinding), formatAgentMessage(message));
			return handle;
		},
	};
}
