/** Pi package entry. Evaluating the module does not bind a terminal. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerPresentation } from "../src/presentation.ts";

export default function terminalUI(pi: ExtensionAPI): void { registerPresentation(pi); }
