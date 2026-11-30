/** Tool-card ownership belongs to the package assembly, never to the generic renderer. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTerminalUI } from "./terminal-ui/register.ts";

const SPECIALIZED_CARDS = new Set(["Agent", "Workflow", "EnterWorktree", "ExitWorktree"]);
export function ownsConversationCard(name: string): boolean { return SPECIALIZED_CARDS.has(name); }

export function registerPresentation(pi: ExtensionAPI): void {
	registerTerminalUI(pi, ownsConversationCard);
}
