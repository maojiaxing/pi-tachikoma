/** Pi 1.6.1/1.7.0 pass an InteractiveTuiReference to editors, not the renderer instance. */
import type { Component, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { bindFullscreenPointer, type FullscreenPointerBinding, type FullscreenPointerOptions } from "./fullscreen-pointer.ts";
import { selectionWithoutChrome, type SelectedRow } from "../interaction/selection.ts";
import { aroundInstanceMethod, replaceInstanceMember } from "./instance-method.ts";

export function currentRenderer(reference: TUI): TUI | undefined {
	// A direct renderer owns its children. Pi's reference forwards even Object#valueOf with
	// the current renderer as `this`. Unlike defineProperty on the proxy, this also works
	// after regular ↔ fullscreen switches without changing a prototype or probing by writes.
	if (Object.hasOwn(reference, "children")) return reference;
	if (Object.getPrototypeOf(reference)?.valueOf !== Object.prototype.valueOf) return;
	const candidate = reference.valueOf();
	if (!candidate || !Object.hasOwn(candidate, "children") || Object.getPrototypeOf(candidate) !== Object.getPrototypeOf(reference)
		|| Reflect.get(candidate, "children") !== reference.children || Reflect.get(candidate, "terminal") !== reference.terminal) return;
	return candidate as TUI;
}
const SELECTION_OWNER = Symbol.for("pi.tachikoma.selection-owner.v1");
function bindSelection(screen: TUI): (() => void) | undefined {
	if (typeof Reflect.get(screen, "getActiveSelectionText") !== "function" || typeof Reflect.get(screen, "getSelectionColumns") !== "function") return;
	const prior: unknown = Reflect.get(screen, SELECTION_OWNER);
	if (typeof prior === "function") prior();
	const undo = aroundInstanceMethod<[], string | undefined>(screen, "getActiveSelectionText", next => {
		const rows: SelectedRow[] = [];
		let valid = true;
		const release = aroundInstanceMethod<[unknown, ...unknown[]], unknown>(screen, "getSelectionColumns", (columns, line, ...args) => {
			const range = columns(line, ...args);
			if (typeof line === "string" && range && typeof range === "object") {
				const start: unknown = Reflect.get(range, "start"), end: unknown = Reflect.get(range, "end");
				if (typeof start === "number" && typeof end === "number" && Number.isFinite(start) && Number.isFinite(end)) {
					rows.push({ line, start, end }); return range;
				}
			}
			valid = false;
			return range;
		});
		if (!release) return next();
		let text: string | undefined;
		try { text = next(); } finally { release(); }
		return valid && typeof text === "string" ? selectionWithoutChrome(text, rows) : text;
	});
	if (!undo) return;
	let owner: (() => boolean) | undefined;
	const dispose = () => { undo(); owner?.(); };
	owner = replaceInstanceMember(screen, SELECTION_OWNER, dispose);
	if (!owner) { undo(); return; }
	return dispose;
}

export function followFullscreenRenderer(options: FullscreenPointerOptions = {}) {
	let current: TUI | undefined, selection: (() => void) | undefined, pointer: FullscreenPointerBinding | undefined, retired = false;
	function release(): void {
		const previous = pointer, restore = selection; current = undefined; pointer = undefined; selection = undefined;
		try { previous?.dispose(); } finally { restore?.(); }
	}
	return {
		sync(reference?: TUI) {
			if (retired) return;
			const next = reference && currentRenderer(reference);
			if (next === current) return;
			release(); current = next;
			if (current) { selection = bindSelection(current); pointer = bindFullscreenPointer(current, options); }
		},
		beforeExpand(row: Component, event: TuiMouseEvent) { pointer?.beforeExpand(row, event); },
		dispose() { retired = true; release(); },
	};
}
