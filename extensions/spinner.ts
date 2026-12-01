/** Pi entry: session-owned activity spinner, independently loadable from transcript. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerActivitySpinner } from "../src/activity/register.ts";
export default function spinnerExtension(pi: ExtensionAPI): void {
	registerActivitySpinner(pi);
}
