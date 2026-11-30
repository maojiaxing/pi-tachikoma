/** Pi entry: session-owned activity spinner, independently loadable from terminal-ui. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerActivitySpinner } from "../src/activity/register.ts";
export default function spinnerExtension(pi: ExtensionAPI): void {
	registerActivitySpinner(pi);
}
