/** Pi's /settings visits only direct ToolExecutionComponent children; forward its two image settings to folded members. */
import { SettingsSelectorComponent, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { isToolGroupComponent } from "../groups/tool-group.ts";
import type { ChatContainer } from "./chat-root.ts";
import { aroundInstanceMethod } from "./instance-method.ts";

function forward(chat: ChatContainer, id: unknown, value: unknown): void {
	if (typeof value !== "string") return;
	const visibility = id === "show-images" && (value === "true" || value === "false");
	const width = id === "image-width-cells" ? Number(value) : NaN;
	if (!visibility && !(Number.isSafeInteger(width) && width > 0)) return;
	for (const row of chat.children) {
		if (!isToolGroupComponent(row)) continue; // Pi itself has already updated every direct native row.
		for (const member of row.getTools()) {
			if (!(member instanceof ToolExecutionComponent) && member.constructor?.name !== "ToolExecutionComponent") continue;
			const setter = Reflect.get(member, visibility ? "setShowImages" : "setImageWidthCells");
			if (typeof setter === "function") setter.call(member, visibility ? value === "true" : width);
		}
		row.invalidate();
	}
}

export function bindGroupedImageSettings(slot: ChatContainer, chat: ChatContainer): () => void {
	const menus = new Map<Component, () => void>();
	let active = true;
	function observe(child: Component): void {
		if (!active || menus.has(child) || (!(child instanceof SettingsSelectorComponent) && child.constructor?.name !== "SettingsSelectorComponent")) return;
		const getList = Reflect.get(child, "getSettingsList");
		if (typeof getList !== "function") return;
		const list: unknown = getList.call(child);
		if (!list || typeof list !== "object") return;
		const undo = aroundInstanceMethod<[unknown, unknown], void>(list, "onChange", (next, id, value) => {
			next(id, value); // Pi keeps responsibility for persistence, direct rows, key handling and dialogs.
			if (active && menus.has(child)) forward(chat, id, value);
		});
		if (undo) menus.set(child, undo);
	}
	function detach(child: Component): void { menus.get(child)?.(); menus.delete(child); }
	const hooks = [
		aroundInstanceMethod<[Component], void>(slot, "addChild", (next, child) => { next(child); observe(child); }),
		aroundInstanceMethod<[Component], void>(slot, "removeChild", (next, child) => { next(child); detach(child); }),
		aroundInstanceMethod<[], void>(slot, "clear", next => { next(); for (const child of menus.keys()) detach(child); }),
	];
	function dispose(): void {
		if (!active) return;
		active = false;
		for (const undo of hooks) undo?.();
		for (const child of menus.keys()) detach(child);
	}
	if (hooks.some(undo => !undo)) dispose();
	else for (const child of slot.children) observe(child); // Settings can already be open when the extension reloads.
	return dispose;
}
