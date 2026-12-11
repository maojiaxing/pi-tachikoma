/** Row-level mouse policy for Pi's mounted native tool, without replacing child MouseRegions. */
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { GroupTool } from "../groups/tool-group.ts";
import { brightenAnsi, stripAnsi } from "../render/text.ts";
import { isSkillReadArgs } from "../tools/call-label.ts";
import { aroundInstanceMethod } from "./instance-method.ts";

export interface RowPointerHost {
	beforeExpand?(row: Component, event: TuiMouseEvent): void;
	claimHover(owner: object, clear: () => void): void;
	releaseHover(owner: object): void;
	requestRender(): void;
}
/** Native result regions already know which child claimed an action. Observe their expansion
 * at setExpanded, using the *row's* coordinates. Only unclaimed outline/padding needs a fallback. */
export function bindToolPointer(row: GroupTool, host: RowPointerHost): (() => void) | undefined {
	if (!row.setExpanded || typeof row.handleMouse !== "function" || !Reflect.get(row, "contentTextRegion")
		|| typeof Reflect.get(row, "createResultRegion") !== "function") return;
	let clicked: TuiMouseEvent | undefined, ignored = false, hovered = false;
	const clear = () => { if (hovered) { hovered = false; host.requestRender(); } };
	const expansion = aroundInstanceMethod<[boolean], void>(row, "setExpanded", (next, expanded) => {
		if (clicked) {
			if ((clicked.clickCount ?? 1) !== 1) { ignored = true; return; }
			if (expanded && !row.expanded) host.beforeExpand?.(row, clicked);
		}
		next(expanded);
	});
	if (!expansion) return;
	const render = aroundInstanceMethod<[number], readonly string[]>(row, "render", (next, width) => {
		const lines = next(width);
		if (!hovered || (row.toolName === "read" && isSkillReadArgs(row.args))) return lines;
		const i = lines.findIndex(line => { const text = stripAnsi(line).trim(); return !!text && !/^[╭╰─│\s]+$/.test(text); });
		if (i < 0) return lines;
		const title = lines[i].replace(/\x1b\[38;2;\d+;\d+;\d+m/g, brightenAnsi);
		if (title === lines[i]) return lines;
		const copy = lines.slice(); copy[i] = title; return copy;
	});
	const mouse = aroundInstanceMethod<[TuiMouseEvent], TuiMouseEventResult | undefined>(row, "handleMouse", (next, event) => {
		if (event.type === "move") {
			host.claimHover(row, clear);
			const changed = !hovered; hovered = true;
			const native = next(event);
			if (native) return native;
			return changed ? { handled: true, render: true } : undefined;
		}
		if (event.type !== "click" || event.button !== "left" || !row.result) return next(event);
		const previous = clicked, previouslyIgnored = ignored;
		clicked = event; ignored = false;
		try {
			const native = next(event);
			if (ignored || native || (event.clickCount ?? 1) !== 1) return ignored ? undefined : native;
			row.setExpanded?.(!row.expanded);
			return { handled: true, render: true };
		} finally { clicked = previous; ignored = previouslyIgnored; }
	});
	if (!mouse || !render) { mouse?.(); render?.(); expansion(); return; }
	return () => { host.releaseHover(row); hovered = false; mouse(); render(); expansion(); };
}
