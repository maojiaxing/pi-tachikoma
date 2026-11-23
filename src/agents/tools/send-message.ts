/** The SendMessage tool: steer a running agent, or continue a finished one. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AgentSuite } from "../suite.ts";

const SEND_MESSAGE_INPUT_SCHEMA = Type.Object({
	to: Type.String({ minLength: 1, description: "The agent's id or name." }),
	message: Type.String({ minLength: 1, description: "The message text." }),
	summary: Type.Optional(Type.String({ description: "A 5-10 word preview of the message." })),
}, { additionalProperties: false });

export function registerSendMessageTool(extensionApi: ExtensionAPI, suite: AgentSuite): void {
	extensionApi.registerTool({
		// One at a time: a second message to an agent that the first one is resuming must find it running.
		name: "SendMessage", label: "Send message", parameters: SEND_MESSAGE_INPUT_SCHEMA, executionMode: "sequential",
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
