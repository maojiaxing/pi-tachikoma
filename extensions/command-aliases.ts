/** Pi entry: the /clear and /exit aliases. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isChildSessionContext } from "../src/shared/child-session-context.ts";
import { registerCommandAliases } from "../src/commands/aliases.ts";

export default function commandAliasesExtension(extensionApi: ExtensionAPI): void {
	// An agent's own session has no terminal of its own to decorate.
	if (isChildSessionContext()) return;
	registerCommandAliases(extensionApi);
}
