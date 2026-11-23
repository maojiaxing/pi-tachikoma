/** Pi entry: the one-line footer. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isChildSessionContext } from "../src/shared/child-session-context.ts";
import { registerFooter } from "../src/hud/footer.ts";

export default function minimalFooterExtension(extensionApi: ExtensionAPI): void {
	// An agent's own session has no terminal of its own to decorate.
	if (isChildSessionContext()) return;
	registerFooter(extensionApi);
}
