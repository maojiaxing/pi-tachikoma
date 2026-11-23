/** Pi entry: the one-line footer. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerFooter } from "../src/hud/footer.ts";

export default function minimalFooterExtension(extensionApi: ExtensionAPI): void {
	registerFooter(extensionApi);
}
