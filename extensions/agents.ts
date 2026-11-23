/** Pi entry: agent delegation. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerAgents } from "../src/agents/suite.ts";

export default function agentRoutingExtension(extensionApi: ExtensionAPI): void {
	registerAgents(extensionApi);
}
