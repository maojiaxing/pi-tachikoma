/** Pi entry: context usage on the editor's top border. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isChildSessionContext } from "../src/shared/child-session-context.ts";
import { registerContextMeter } from "../src/hud/context-meter.ts";

export default function contextMeterExtension(extensionApi: ExtensionAPI): void {
	// An agent's own session has no terminal of its own to decorate.
	if (isChildSessionContext()) return;
	registerContextMeter(extensionApi);
}
