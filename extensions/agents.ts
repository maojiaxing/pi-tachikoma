/** Pi entry: agent delegation. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerAgentRouting } from "../src/agents/routing/legacy-routing.ts";

export default function agentRoutingExtension(extensionApi: ExtensionAPI): void {
	registerAgentRouting(extensionApi);
}
