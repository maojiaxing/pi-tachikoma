/** Pi entry: the /clear and /exit aliases. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerCommandAliases } from "../src/commands/aliases.ts";

export default function commandAliasesExtension(extensionApi: ExtensionAPI): void {
	registerCommandAliases(extensionApi);
}
