/** The two supported Pi layouts keep the same document and chat while switching renderers. */
import type { Component } from "@earendil-works/pi-tui";
import type { GroupContainer } from "../groups/tool-group.ts";
export interface ChatContainer extends GroupContainer, Component {
	addChild(child: Component): void;
	removeChild(child: Component): void;
	clear(): void;
}
function container(value: unknown): value is ChatContainer {
	return !!value && typeof value === "object" && Array.isArray(Reflect.get(value, "children"))
		&& ["addChild", "removeChild", "clear", "render", "invalidate"].every(key => typeof Reflect.get(value, key) === "function");
}
export function conversationMount(screen: unknown): { chat: ChatContainer; editorSlot: ChatContainer } | undefined {
	if (!screen || typeof screen !== "object") return;
	// Pi 1.6.1/1.7.0 mount [document, pending, status, above, editor, below, footer] on the
	// renderer even in fullscreen, where getMountedRoots() instead exposes the viewport layout.
	// Never traverse arbitrary widgets or patch the first Container seen in another session.
	const roots: unknown = Reflect.get(screen, "children");
	if (!Array.isArray(roots) || roots.length < 7 || !roots.slice(0, 7).every(container)) return;
	const doc = roots[0] as ChatContainer;
	if (doc.children.length !== 3 || !doc.children.every(container)) return;
	return { chat: doc.children[2] as ChatContainer, editorSlot: roots[4] as ChatContainer };
}
export function chatFromScreen(screen: unknown): ChatContainer | undefined { return conversationMount(screen)?.chat; }
