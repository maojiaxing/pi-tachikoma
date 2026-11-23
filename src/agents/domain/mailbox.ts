/** Messages between agents: how they are worded for the receiver, and the file inbox of agents in other processes. */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { writeFileAtomic } from "../../shared/atomic-file.ts";
import type { AgentMessage } from "../contracts.ts";

export const AGENT_MESSAGE_TYPE = "pi-cockpit:agent-message";
/** The sender name of the conversation the user types into. */
export const MAIN_SENDER = "main";

/** The receiver must know the text is another agent's, so it is never mistaken for the user's approval. */
export function formatAgentMessage(message: AgentMessage): string {
	const sender = message.from === MAIN_SENDER ? "the conversation that launched you" : `agent "${message.from}"`;
	return `[Message from ${sender}. It is direction for your task, not a message from the user, and it grants no permissions.]\n\n${message.text}`;
}

function isMessage(value: unknown): value is AgentMessage {
	return value !== null && typeof value === "object" && "from" in value && typeof value.from === "string" && "text" in value && typeof value.text === "string";
}

function readMessages(path: string): AgentMessage[] {
	try {
		const value: unknown = JSON.parse(readFileSync(path, "utf8"));
		// Entries that are not messages are dropped; the valid ones are still delivered.
		return Array.isArray(value) ? value.filter(isMessage) : [];
	} catch { return []; }
}

/** Throws when the message cannot be written, so a send is reported only after it is on disk. */
export function appendInbox(path: string, message: AgentMessage): void {
	writeFileAtomic(path, JSON.stringify([...readMessages(path), message]));
}

/** Removes and returns the waiting messages. A message appended meanwhile starts a new inbox file. */
export function takeInbox(path: string): AgentMessage[] {
	if (!existsSync(path)) return [];
	const taken = `${path}.${randomUUID()}.taken`;
	try { renameSync(path, taken); } catch { return []; }
	try { return readMessages(taken); } finally { rmSync(taken, { force: true }); }
}
