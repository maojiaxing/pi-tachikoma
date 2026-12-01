/** Root-session boundary for the Pi host adapters. Keep presentation out of children and SDK-only sessions. */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isChildSessionContext } from "../../shared/child-session-context.ts";
import type { PreferencesSnapshot } from "../preferences.ts";
import type { TUI } from "@earendil-works/pi-tui";
import type { PaletteSnapshot } from "../theme/palette.ts";
import type { ThinkingEvent } from "../thinking/state.ts";
import { bindChat, type ChatBinding, type ChatOptions } from "./chat.ts";
import { conversationMount, type ChatContainer } from "./chat-root.ts";
import { followFullscreenRenderer } from "./fullscreen.ts";
import { bindPromptEditor, type PromptEditorBinding } from "./prompt-editor.ts";

export interface TerminalHostOptions {
	preferences(): PreferencesSnapshot;
	palette(): PaletteSnapshot;
	owns(name: string): boolean;
	blink?: ChatOptions["blink"];
	rendererRows?: ChatOptions["rendererRows"];
}
export interface TerminalHostBinding {
	track(event: unknown, ctx: ExtensionContext): void;
	refresh(): void;
	dispose(): void;
}
const inactive: TerminalHostBinding = { track() {}, refresh() {}, dispose() {} };
function isRootTui(ctx: ExtensionContext): boolean { return ctx.hasUI && ctx.mode === "tui" && !isChildSessionContext(); }

export function bindTerminalHost(ctx: ExtensionContext, options: TerminalHostOptions): TerminalHostBinding {
	if (!isRootTui(ctx)) return inactive;
	const owner = ctx.sessionManager?.getSessionId?.();
	let resources: TerminalHostOptions | undefined = options;
	let cwd = ctx.cwd;
	let screen: TUI | undefined, mounted: ChatContainer | undefined, editorSlot: ChatContainer | undefined, chat: ChatBinding | undefined;
	const fullscreen = followFullscreenRenderer({ beforeMove: () => chat?.beginMove(), afterMove: () => chat?.endMove(), hoverExit: () => chat?.clearHover() });
	let editor: PromptEditorBinding | undefined;
	function syncScreen(): void { if (resources) fullscreen.sync(screen && conversationMount(screen) ? screen : undefined); }
	function attach(tui: TUI): void {
		if (!resources) return;
		screen = tui;
		const next = conversationMount(tui);
		fullscreen.sync(next ? tui : undefined);
		if (next?.chat === mounted && next?.editorSlot === editorSlot) return;
		chat?.dispose(); chat = undefined; mounted = next?.chat; editorSlot = next?.editorSlot;
		if (mounted) chat = bindChat(mounted, { ...resources, cwd, editorSlot, requestRender: () => screen?.requestRender(), syncScreen, beforeExpand: fullscreen.beforeExpand });
	}
	try { editor = bindPromptEditor(ctx.ui, options.palette().fgSafeMuted, attach); }
	catch (error) { try { chat?.dispose(); } finally { fullscreen.dispose(); } throw error; }
	function refresh(): void {
		if (!resources) return;
		editor?.refresh(resources.palette().fgSafeMuted);
		if (screen) attach(screen);
		chat?.refresh();
	}
	return {
		track(event, source) {
			if (!resources || !isRootTui(source) || source.sessionManager?.getSessionId?.() !== owner) return;
			if (!event || typeof event !== "object" || !("type" in event) || typeof event.type !== "string") return;
			cwd = source.cwd;
			if (event.type === "session_start") editor?.refresh(resources.palette().fgSafeMuted);
			chat?.track(event as ThinkingEvent, cwd);
		},
		refresh,
		dispose() {
			const previous = editor, previousChat = chat;
			editor = undefined; resources = undefined; screen = undefined; mounted = undefined; editorSlot = undefined; chat = undefined;
			try { previousChat?.dispose(); } finally { try { fullscreen.dispose(); } finally { previous?.dispose(); } }
		},
	};
}
