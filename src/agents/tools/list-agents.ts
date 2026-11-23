/** The ListAgents tool: the agents this conversation can message. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AgentSuite } from "../suite.ts";

const LIST_AGENTS_INPUT_SCHEMA = Type.Object({}, { additionalProperties: false });

export function registerListAgentsTool(extensionApi: ExtensionAPI, suite: AgentSuite): void {
	extensionApi.registerTool({
		name: "ListAgents", label: "List agents", parameters: LIST_AGENTS_INPUT_SCHEMA,
		description: "List this conversation's agents with the id and name to address each by. Use it to find a message target, not to wait for results.",
		async execute() {
			const agents = suite.records().map((record) => ({
				id: record.id, name: record.name, type: record.definitionName, state: record.state, description: record.description, backend: record.backend,
			}));
			const text = agents.length
				? agents.map((agent) => `${agent.name} (${agent.id}) · ${agent.type} · ${agent.state} · ${agent.description}`).join("\n")
				: "This conversation has no agents.";
			return { content: [{ type: "text", text }], details: { agents } };
		},
	});
}
