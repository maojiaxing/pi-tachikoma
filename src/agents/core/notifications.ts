/** How an agent's result reaches the conversation that started it. */
import { truncateHead, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { writeFileAtomic } from "../../shared/atomic-file.ts";
import type { AgentOutcome, AgentRecord } from "../contracts.ts";

export const AGENT_RESULT_MESSAGE_TYPE = "pi-tachikoma:agent-result";
const SUMMARY_LIMIT_BYTES = 16_000;
const SUMMARY_LIMIT_LINES = 1000;

export interface AgentResultDetails {
	agentId: string; name: string; definitionName: string; status: AgentOutcome["status"]; partial: boolean;
	outputFile: string; sessionFile?: string; toolCount: number; tokenCount: number; durationMs: number;
	/** Present for agents that ran as a process. */
	exitConfirmed?: boolean; exitCode?: number; worktree?: AgentRecord["worktree"];
}

/** The whole result goes to a file the model can read; the conversation gets a bounded summary. */
export function writeOutputFile(record: AgentRecord, outcome: AgentOutcome): void {
	try { writeFileAtomic(record.outputFile, [outcome.text, outcome.error].filter(Boolean).join("\n\n")); }
	catch { /* The summary still reaches the conversation. */ }
}

export function describeOutcome(record: AgentRecord, outcome: AgentOutcome): { content: string; details: AgentResultDetails } {
	const body = [outcome.text, outcome.error].filter(Boolean).join("\n\n");
	const truncation = truncateHead(body.length ? body : "(no output)", { maxBytes: SUMMARY_LIMIT_BYTES, maxLines: SUMMARY_LIMIT_LINES });
	const status = outcome.partial ? "stopped at its turn limit with a partial result" : outcome.status;
	const lines = [`Agent "${record.name}" (${record.id}, ${record.definitionName}) ${status}.`, "", truncation.content];
	if (record.worktree?.state === "retained") lines.push("", `Worktree retained: ${record.worktree.path}`, `Branch: ${record.worktree.branch}`);
	if (truncation.truncated) lines.push("", `[Result truncated; full output: ${record.outputFile}]`);
	if (outcome.status !== "stopped") lines.push("", `To continue its work, send it a message with SendMessage (to: "${record.id}").`);
	return {
		content: lines.join("\n"),
		details: {
			agentId: record.id, name: record.name, definitionName: record.definitionName, status: outcome.status, partial: outcome.partial === true,
			outputFile: record.outputFile, sessionFile: record.sessionFile, toolCount: record.toolCount, tokenCount: record.tokenCount,
			durationMs: (record.endedAt ?? Date.now()) - record.startedAt,
			exitConfirmed: outcome.exitConfirmed, exitCode: outcome.exitCode, worktree: record.worktree,
		},
	};
}

/** Wakes the parent with a background agent's result. The caller makes sure this happens once per run. */
export function deliverOutcome(extensionApi: ExtensionAPI, record: AgentRecord, outcome: AgentOutcome): void {
	const { content, details } = describeOutcome(record, outcome);
	extensionApi.sendMessage({ customType: AGENT_RESULT_MESSAGE_TYPE, content, display: true, details }, { triggerTurn: true, deliverAs: "steer" });
}
