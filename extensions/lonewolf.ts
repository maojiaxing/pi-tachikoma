/** Pi entry: single-session lonewolf mode with automated handoff. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isChildSessionContext } from "../src/shared/child-session-context.ts";
import { registerLonewolf } from "../src/lonewolf/register.ts";

export default function lonewolfExtension(extensionApi: ExtensionAPI): void {
	// In-process subagent sessions never run root lonewolf orchestration.
	if (isChildSessionContext()) return;
	registerLonewolf(extensionApi);
}
