/**
 * Messages that wake the parent conversation: agent results, teammate notices and workflow results.
 *
 * Pi looks at its message queue for the last time shortly before a run ends. A message queued after that look
 * stays in the queue until the user's next prompt. So from a run's last turn until the run has settled or
 * continued, a message waits here, and is sent when Pi can act on it.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export class ParentWake {
	private runEnding = false;
	private waiting: Array<() => void> = [];

	constructor(extensionApi: Pick<ExtensionAPI, "on">) {
		extensionApi.on("turn_start", () => { this.release(); });
		// A turn without tool calls is the last one, unless a queued message continues the run.
		extensionApi.on("turn_end", (event) => { if (!event.toolResults.length) this.runEnding = true; });
		extensionApi.on("agent_end", () => { this.runEnding = true; });
		extensionApi.on("agent_settled", () => { this.release(); });
	}

	/** Calls `send` now, or once the ending run has settled or continued. */
	send(send: () => void): void {
		if (this.runEnding) this.waiting.push(send);
		else send();
	}

	/** Forgets what is waiting: its conversation is gone. */
	reset(): void {
		this.runEnding = false;
		this.waiting = [];
	}

	private release(): void {
		this.runEnding = false;
		for (const send of this.waiting.splice(0)) {
			try { send(); }
			catch { /* Pi takes no message for a conversation it has replaced; nobody is left to wake. */ }
		}
	}
}
