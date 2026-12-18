/** Collapse only a read row's native image leaves; Pi retains image IDs, conversion caches and cleanup. */
import type { Component } from "@earendil-works/pi-tui";
import { isChildSessionContext } from "../../shared/child-session-context.ts";
import { aroundInstanceMethod, replaceInstanceMember } from "./instance-method.ts";

interface ReadImageRow extends Component {
	toolName: "read";
	toolCallId: string;
	expanded: boolean;
	showImages: boolean;
	imageComponents: Component[];
	imageSpacers: Component[];
}
interface ReadImagesOwner { acquire(): () => void; }
const OWNER = Symbol.for("pi.tachikoma.read-images.v1");
const EMPTY_LINES: readonly string[] = Object.freeze([]);

function readRow(row: Component): row is ReadImageRow {
	return Reflect.get(row, "toolName") === "read" && typeof Reflect.get(row, "toolCallId") === "string"
		&& typeof Reflect.get(row, "expanded") === "boolean" && typeof Reflect.get(row, "showImages") === "boolean"
		&& Array.isArray(Reflect.get(row, "imageComponents")) && Array.isArray(Reflect.get(row, "imageSpacers"))
		&& typeof Reflect.get(row, "updateDisplay") === "function" && typeof Reflect.get(row, "updateResult") === "function"
		&& typeof Reflect.get(row, "setExpanded") === "function" && typeof Reflect.get(row, "setShowImages") === "function"
		&& typeof Reflect.get(row, "setImageWidthCells") === "function" && !!Reflect.get(row, "selfRenderContainer");
}

/** The chat owner selects root TUI rows. An independent child never acquires the parent's image policy. */
export function bindReadImages(component: Component): (() => void) | undefined {
	if (isChildSessionContext() || !readRow(component)) return undefined;
	const row = component;
	const existing = Object.getOwnPropertyDescriptor(row, OWNER)?.value as ReadImagesOwner | undefined;
	if (existing && typeof existing.acquire === "function") return existing.acquire();
	let active = true;
	const leaves = new Map<Component, () => void>();
	function sync(): void {
		if (!active) return;
		const current = new Set([...row.imageComponents, ...row.imageSpacers]);
		for (const [leaf, release] of leaves) {
			if (!current.has(leaf)) { release(); leaves.delete(leaf); }
		}
		for (const leaf of current) {
			if (leaves.has(leaf)) continue;
			const release = aroundInstanceMethod<[number], readonly string[]>(leaf, "render", (next, width) =>
				!active || (row.expanded && row.showImages) ? next(width) : EMPTY_LINES);
			if (release) leaves.set(leaf, release);
		}
	}
	// All native result/history, showImages, argument, resize and invalidation paths rebuild here.
	// Call the original first so SDK-created/reused Image instances remain the source of truth.
	const restoreDisplay = aroundInstanceMethod<unknown[], unknown>(row, "updateDisplay", (next, ...args) => {
		const result = next(...args);
		sync();
		return result;
	});
	if (!restoreDisplay) return undefined;
	const releaseDisplay = restoreDisplay;
	let restoreOwner: (() => boolean) | undefined;
	function dispose(): void {
		if (!active) return;
		active = false;
		releaseDisplay();
		for (const release of leaves.values()) release();
		leaves.clear();
		restoreOwner?.();
	}
	const leases = new Set<object>();
	const owner: ReadImagesOwner = { acquire() {
		const lease = {};
		leases.add(lease);
		return () => { if (leases.delete(lease) && leases.size === 0) dispose(); };
	} };
	restoreOwner = replaceInstanceMember(row, OWNER, owner);
	if (!restoreOwner) { dispose(); return undefined; }
	try { sync(); }
	catch (error) { dispose(); throw error; }
	return owner.acquire();
}
