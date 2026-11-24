/** The TaskStop tool. Claude Code names the parameter task_id; here it addresses an agent. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AgentSuite } from "../suite.ts";

const TASK_STOP_INPUT_SCHEMA = Type.Object({
	task_id: Type.String({ minLength: 1, description: "The id or name of the agent to stop." }),
}, { additionalProperties: false });

export function registerTaskStopTool(extensionApi: ExtensionAPI, suite: AgentSuite): void {
	extensionApi.registerTool({
		name: "TaskStop", label: "Stop task", parameters: TASK_STOP_INPUT_SCHEMA, executionMode: "sequential",
		description: "Stop a running background agent by id or name. Its conversation is kept, so a later SendMessage can continue it.",
		async execute(_toolCallId, parameters) {
			const { record, stopped, confirmed } = await suite.stopAgent(parameters.task_id, false);
			const message = !stopped ? `Agent "${record.name}" (${record.id}) had already ${record.state}; nothing was stopped.`
				: confirmed ? `Agent "${record.name}" (${record.id}) was stopped.`
				: `Stop requested for agent "${record.name}" (${record.id}). Its process has not been confirmed to exist yet; it is ended as soon as it appears.`;
			return { content: [{ type: "text", text: message }], details: { message, task_id: record.id, task_type: "agent", stopped, confirmed } };
		},
	});
}
