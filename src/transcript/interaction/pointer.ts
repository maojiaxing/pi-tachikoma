/** Small, instance-owned mouse fixes used by fullscreen pointer bindings. */

export interface RawMouseEvent {
	button: number;
	x: number;
	y: number;
	release?: boolean;
	[key: string]: unknown;
}

export interface ClickSlopState {
	press?: { x: number; y: number; dragging: boolean };
}

const CLICK_SLOP_CELLS = 1;

/**
 * Keep a small trackpad drift from turning a click into a selection.  Motion outside the slop
 * remains untouched, so fullscreen's native drag-selection continues to own real drags.
 */
export function applyClickSlop<T extends RawMouseEvent>(raw: T, state: ClickSlopState): T | undefined {
	const button = raw.button;
	const wheel = (button & 64) !== 0;
	const motion = (button & 32) !== 0;
	const left = !wheel && (button & 3) === 0;
	if (!left) return raw;
	if (!motion && !raw.release) {
		state.press = { x: raw.x, y: raw.y, dragging: false };
		return raw;
	}
	const press = state.press;
	if (!press) return raw;
	if (raw.release) state.press = undefined;
	if (press.dragging) return raw;
	const near = Math.abs(raw.x - press.x) <= CLICK_SLOP_CELLS && Math.abs(raw.y - press.y) <= CLICK_SLOP_CELLS;
	if (!near) {
		press.dragging = true;
		return raw;
	}
	if (motion) return undefined;
	return raw.x === press.x && raw.y === press.y ? raw : { ...raw, x: press.x, y: press.y };
}

export function resetClickSlop(state: ClickSlopState): void {
	state.press = undefined;
}

export function isPrimaryButtonEvent(raw: RawMouseEvent): boolean {
	return (raw.button & 64) === 0 && (raw.button & 3) === 0;
}

export function isHoverMove(raw: RawMouseEvent): boolean {
	return (raw.button & 35) === 35;
}

export function revealScrollTop(rowTop: number, rowHeight: number, scrollTop: number, viewportHeight: number): number {
	if (rowHeight <= 0 || viewportHeight <= 0) return scrollTop;
	const overflow = rowTop + rowHeight - (scrollTop + viewportHeight);
	if (overflow <= 0) return scrollTop;
	return Math.max(scrollTop, Math.min(scrollTop + overflow, rowTop));
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function scrollViewBox(screen: object, view: object): { x: number; y: number; width: number; height: number } | undefined {
	const layout = Reflect.get(screen, "currentLayout");
	const root = layout && typeof layout === "object" ? Reflect.get(layout, "root") : undefined;
	const visit = (box: unknown): { x: number; y: number; width: number; height: number } | undefined => {
		if (!box || typeof box !== "object") return undefined;
		if (Reflect.get(box, "scrollView") === view) {
			const rect = Reflect.get(box, "rect");
			if (!rect || typeof rect !== "object") return undefined;
			const x = asNumber(Reflect.get(rect, "x"));
			const y = asNumber(Reflect.get(rect, "y"));
			const width = asNumber(Reflect.get(rect, "width"));
			const height = asNumber(Reflect.get(rect, "height"));
			return x === undefined || y === undefined || width === undefined || height === undefined
				? undefined : { x, y, width, height };
		}
		const children = Reflect.get(box, "children");
		if (!Array.isArray(children)) return undefined;
		for (const child of children) {
			const found = visit(child);
			if (found) return found;
		}
		return undefined;
	};
	return visit(root);
}

export function pressInsideScrollView(screen: object, view: object, x: number, y: number): boolean {
	const box = scrollViewBox(screen, view);
	if (!box) return true;
	return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
}

export interface PendingReveal {
	view: object;
	rowTop?: number;
	row: { render(width: number): readonly string[] };
	measuredHeight?: number;
	until: number;
}

export function primaryScrollView(screen: object): object | undefined {
	const getPrimary = Reflect.get(screen, "getPrimaryScrollView");
	if (typeof getPrimary !== "function") return undefined;
	try {
		const view = Reflect.apply(getPrimary, screen, []);
		return view && typeof view === "object" ? view : undefined;
	} catch {
		return undefined;
	}
}

export function scrollViewRowTop(screen: object, view: object, event: { y: number; screenY: number }): number | undefined {
	const rect = scrollViewBox(screen, view);
	const scrollTop = asNumber(Reflect.get(view, "scrollTop"));
	if (!rect || scrollTop === undefined || !Number.isFinite(event.y) || !Number.isFinite(event.screenY)) return undefined;
	return scrollTop + (event.screenY - event.y - rect.y);
}

export function releaseHeldView(view: object | undefined, heldTop: number | undefined, follow: boolean, requestRender?: () => void): void {
	if (!view || heldTop === undefined || !follow) return;
	try {
		if (Reflect.get(view, "isFollowingEnd") === true) return;
		const scrollToEnd = Reflect.get(view, "scrollToEnd");
		if (typeof scrollToEnd !== "function") return;
		const scrollTop = asNumber(Reflect.get(view, "scrollTop"));
		const contentHeight = asNumber(Reflect.get(view, "contentHeight")) ?? 0;
		const viewportHeight = asNumber(Reflect.get(view, "viewportHeight")) ?? 0;
		const maxTop = Math.max(0, contentHeight - viewportHeight);
		if (scrollTop === heldTop || scrollTop === maxTop) {
			Reflect.apply(scrollToEnd, view, []);
			requestRender?.();
		}
	} catch {
		// A view can disappear while a mouse release timer is firing.
	}
}

export function viewAtEnd(view: object): boolean {
	const scrollTop = asNumber(Reflect.get(view, "scrollTop"));
	const contentHeight = asNumber(Reflect.get(view, "contentHeight")) ?? 0;
	const viewportHeight = asNumber(Reflect.get(view, "viewportHeight")) ?? 0;
	return scrollTop !== undefined && scrollTop >= Math.max(0, contentHeight - viewportHeight);
}
