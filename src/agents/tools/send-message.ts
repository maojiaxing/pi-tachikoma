/** The SendMessage tool: steer a running agent, or continue a finished one. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { TaskBoard } from "../core/team/task-board.ts";
import { sendTeamMessage } from "../core/team/team.ts";
import type { TeamContext } from "../contracts.ts";
import { registerBoardTools } from "./task-board.ts";
import type { AgentSuite } from "../suite.ts";

const SEND_MESSAGE_INPUT_SCHEMA = Type.Object({
	to: Type.String({ minLength: 1, description: "The agent's id or name." }),
	message: Type.Union([Type.String({ minLength: 1 }), Type.Object({ type: Type.Literal("shutdown_request"), reason: Type.Optional(Type.String()) }),
		Type.Object({ type: Type.Literal("shutdown_response"), requestId: Type.String(), approve: Type.Boolean(), reason: Type.Optional(Type.String()) })]),
	summary: Type.Optional(Type.String({ description: "A 5-10 word preview of the message." })),
}, { additionalProperties: false });

export function registerTeammateTools(api: ExtensionAPI, team: TeamContext, name: string): void {
	registerBoardTools(api, () => new TaskBoard(team.tasks));
	api.registerTool({ name: "SendMessage", label: "Send team message", description: "Message a teammate or team-lead by name. Reply to a shutdown_request with a shutdown_response.",
		parameters: SEND_MESSAGE_INPUT_SCHEMA, executionMode: "sequential",
		async execute(_id, { to, message, summary }) {
			const member = sendTeamMessage(team, name, to, message, summary);
			return { content: [{ type: "text", text: `Delivered to ${member.name}.` }], details: { agentId: member.agentId } };
		} });
}

export function registerSendMessageTool(extensionApi: ExtensionAPI, suite: AgentSuite): void {
	extensionApi.registerTool({
		// One at a time: a second message to an agent that the first one is resuming must find it running.
		name: "SendMessage", label: "Send message", parameters: SEND_MESSAGE_INPUT_SCHEMA, executionMode: "sequential", exposure: "model-only",
		description: "Send a message to an agent by id or name. A running agent reads it after its current step and adjusts course. A finished agent resumes in the background with its earlier conversation, and its new result arrives later as a message. An agent the user cancelled is not resumed.",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) {
			const { record, resumed } = await suite.sendMessage(parameters.to, parameters.message, parameters.summary, context);
			return {
				content: [{ type: "text", text: resumed
					? `Agent "${record.name}" (${record.id}) resumed in the background with your message. Its result arrives as a message.`
					: `Message delivered to agent "${record.name}" (${record.id}).` }],
				details: { agentId: record.id, name: record.name, resumed },
			};
		},
	});
}
