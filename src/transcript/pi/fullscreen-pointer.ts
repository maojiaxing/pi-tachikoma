/** Bind pointer behavior to one mounted fullscreen renderer, without touching Pi prototypes. */
import type { Component, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { aroundInstanceMethod, replaceInstanceMember } from "./instance-method.ts";
import {
	applyClickSlop,
	isHoverMove,
	isPrimaryButtonEvent,
	primaryScrollView,
	pressInsideScrollView,
	releaseHeldView,
	revealScrollTop,
	resetClickSlop,
	scrollViewRowTop,
	type ClickSlopState,
	type PendingReveal,
	type RawMouseEvent,
	viewAtEnd,
} from "../interaction/pointer.ts";

export interface FullscreenPointerOptions {
	beforeMove?(): void;
	afterMove?(): void;
	hoverExit?(): void;
}

export interface FullscreenPointerBinding {
	beforeExpand(row: Component, event: TuiMouseEvent): void;
	dispose(): void;
}

interface PointerOwner {
	acquire(options?: FullscreenPointerOptions): FullscreenPointerBinding;
}

const OWNER = Symbol.for("pi.tachikoma.fullscreen-pointer.v1");
const HOLD_TIMEOUT_MS = 8_000;
const REVEAL_TIMEOUT_MS = 1_000;

function isFullscreenScreen(screen: TUI): boolean {
	return Reflect.get(screen, "mode") === "fullscreen"
		&& typeof Reflect.get(screen, "handleMouseEvent") === "function"
		&& typeof Reflect.get(screen, "getPrimaryScrollView") === "function";
}

function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function clearTimer(timer: ReturnType<typeof setTimeout> | undefined): undefined {
	if (timer) clearTimeout(timer);
	return undefined;
}

class PointerRuntime {
	private active = true;
	private readonly slop: ClickSlopState = {};
	private readonly listeners = new Map<object, FullscreenPointerOptions>();
	private readonly viewRestores = new Map<object, () => void>();
	private mouseRestore: (() => void) | undefined;
	private inputRestore: (() => void) | undefined;
	private stopRestore: (() => void) | undefined;
	private indicatorRestore: (() => void) | undefined;
	private ownerRestore: (() => boolean) | undefined;
	private held: { view: object; top: number; timer?: ReturnType<typeof setTimeout> } | undefined;
	private pending: PendingReveal | undefined;
	private pendingTimer: ReturnType<typeof setTimeout> | undefined;
	private pendingRenderRestore: (() => void) | undefined;
	private clickOpenedRow = false;

	private readonly screen: TUI;

	constructor(screen: TUI) { this.screen = screen; }

	setRestores(restores: { mouse: () => void; input?: () => void; stop?: () => void; indicator?: () => void }): void {
		this.mouseRestore = restores.mouse;
		this.inputRestore = restores.input;
		this.stopRestore = restores.stop;
		this.indicatorRestore = restores.indicator;
	}

	setOwnerRestore(restore: () => boolean): void {
		this.ownerRestore = restore;
	}

	acquire(options: FullscreenPointerOptions = {}): FullscreenPointerBinding {
		const lease = {};
		this.listeners.set(lease, options);
		let released = false;
		return {
			beforeExpand: (row, event) => {
				if (!released) this.beforeExpand(row, event);
			},
			dispose: () => {
				if (released) return;
				released = true;
				if (this.listeners.size === 1) this.emit("hoverExit");
				this.listeners.delete(lease);
				if (this.listeners.size === 0) this.dispose(false);
			},
		};
	}

	private emit(name: "beforeMove" | "afterMove" | "hoverExit"): void {
		for (const listener of [...this.listeners.values()]) listener[name]?.();
	}

	private requestRender(): void {
		const request = Reflect.get(this.screen, "requestRender");
		if (typeof request === "function") Reflect.apply(request, this.screen, []);
	}

	private releaseHeld(follow: boolean): void {
		const held = this.held;
		this.held = undefined;
		if (!held) return;
		held.timer = clearTimer(held.timer);
		if (this.clickOpenedRow) return;
		releaseHeldView(held.view, held.top, follow, () => this.requestRender());
	}

	private armHeldTimer(): void {
		const held = this.held;
		if (!held) return;
		held.timer = clearTimer(held.timer);
		held.timer = setTimeout(() => {
			if (!this.active || this.held !== held) return;
			this.held = undefined;
			held.timer = undefined;
			if (!this.clickOpenedRow) releaseHeldView(held.view, held.top, true, () => this.requestRender());
		}, HOLD_TIMEOUT_MS);
		held.timer.unref?.();
	}

	private holdViewForPress(x: number, y: number): void {
		this.releaseHeld(false);
		this.clickOpenedRow = false;
		const view = primaryScrollView(this.screen);
		if (!view || Reflect.get(view, "isFollowingEnd") !== true) return;
		const scrollTo = Reflect.get(view, "scrollTo");
		if (typeof scrollTo !== "function" || !pressInsideScrollView(this.screen, view, x, y)) return;
		const top = asNumber(Reflect.get(view, "scrollTop"));
		if (top === undefined) return;
		try {
			Reflect.apply(scrollTo, view, [top, { disableFollow: true }]);
			this.held = { view, top };
			this.armHeldTimer();
		} catch {
			// A renderer can be torn down between the hit test and the press.
		}
	}

	private ensureRevealView(view: object): void {
		if (this.viewRestores.has(view)) return;
		const restore = aroundInstanceMethod<unknown[], unknown>(view, "updateLayout", (next, ...args) => {
			const result = next(...args);
			this.consumeReveal(view);
			return result;
		});
		if (restore) this.viewRestores.set(view, restore);
	}

	private consumeReveal(view: object): void {
		const reveal = this.pending;
		if (!reveal || reveal.view !== view) return;
		const measuredHeight = reveal.measuredHeight;
		this.clearPending();
		if (Date.now() > reveal.until || measuredHeight === undefined) return;
		const viewportHeight = asNumber(Reflect.get(view, "viewportHeight"));
		const scrollTop = asNumber(Reflect.get(view, "scrollTop"));
		if (viewportHeight === undefined || scrollTop === undefined) return;
		try {
			if (reveal.rowTop !== undefined) {
				const target = revealScrollTop(reveal.rowTop, measuredHeight, scrollTop, viewportHeight);
				if (target !== scrollTop) {
					const scrollTo = Reflect.get(view, "scrollTo");
					if (typeof scrollTo === "function") Reflect.apply(scrollTo, view, [target]);
				}
			}
			const currentTop = asNumber(Reflect.get(view, "scrollTop"));
			const contentHeight = asNumber(Reflect.get(view, "contentHeight")) ?? 0;
			const maxTop = Math.max(0, contentHeight - viewportHeight);
			const scrollToEnd = Reflect.get(view, "scrollToEnd");
			if (currentTop !== undefined && currentTop >= maxTop && Reflect.get(view, "isFollowingEnd") !== true
				&& typeof scrollToEnd === "function") Reflect.apply(scrollToEnd, view, []);
		} catch {
			// Expansion and layout can race with a renderer switch.
		}
	}

	private beforeExpand(row: Component, event: TuiMouseEvent): void {
		this.clickOpenedRow = true;
		this.clearPending();
		const view = primaryScrollView(this.screen);
		if (!view) return;
		const scrollTo = Reflect.get(view, "scrollTo");
		if (typeof scrollTo !== "function") return;
		try {
			if (Reflect.get(view, "isFollowingEnd") === true) {
				const top = asNumber(Reflect.get(view, "scrollTop"));
				if (top !== undefined) Reflect.apply(scrollTo, view, [top, { disableFollow: true }]);
			}
			const pending: PendingReveal = {
				view,
				rowTop: scrollViewRowTop(this.screen, view, event),
				row,
				until: Date.now() + REVEAL_TIMEOUT_MS,
			};
			this.pending = pending;
			this.pendingRenderRestore = aroundInstanceMethod<[number], readonly string[]>(row, "render", (next, width) => {
				const lines = next(width);
				if (this.active && this.pending === pending && Date.now() <= pending.until) pending.measuredHeight = lines.length;
				return lines;
			});
			this.pendingTimer = setTimeout(() => {
				if (this.pending === pending) this.clearPending(true);
			}, REVEAL_TIMEOUT_MS);
			this.pendingTimer.unref?.();
			this.ensureRevealView(view);
		} catch {
			this.clearPending();
			// Regular mode or a detached view has no reveal work to do.
		}
	}

	dispatch(input: RawMouseEvent, next: (raw: RawMouseEvent) => unknown): unknown {
		const hoverMove = isHoverMove(input);
		try {
			if (hoverMove) this.emit("beforeMove");
			const raw = applyClickSlop(input, this.slop);
			if (!raw) return undefined;
			const primary = isPrimaryButtonEvent(raw);
			const leftPress = primary && (raw.button & 32) === 0 && !raw.release;
			const leftRelease = primary && raw.release === true;
			if (leftPress) this.holdViewForPress(raw.x, raw.y);
			else if (primary && (raw.button & 32) !== 0) this.armHeldTimer();
			if (leftRelease) this.clickOpenedRow = false;
			return next(raw);
		} finally {
			if (input.release && isPrimaryButtonEvent(input)) this.releaseHeld(true);
			if (hoverMove) this.emit("afterMove");
		}
	}

	focusOut(): void {
		resetClickSlop(this.slop);
		this.clickOpenedRow = false;
		this.clearPending(true);
		this.releaseHeld(true);
		this.emit("hoverExit");
	}

	private hideIndicator(args: unknown[]): unknown {
		const layout = args[1];
		const layoutView = layout && typeof layout === "object" ? Reflect.get(layout, "primaryScrollView") : undefined;
		const view = layoutView && typeof layoutView === "object" ? layoutView : primaryScrollView(this.screen);
		if (this.held && view === this.held.view && viewAtEnd(view)) return args[0];
		return undefined;
	}

	install(): boolean {
		const mouse = aroundInstanceMethod<[RawMouseEvent], unknown>(this.screen, "handleMouseEvent", (next, input) =>
			this.dispatch(input, next));
		if (!mouse) return false;
		const input = aroundInstanceMethod<[unknown], unknown>(this.screen, "handleViewportInput", (next, data) => {
			if (data === "\x1b[O") this.focusOut();
			return next(data);
		});
		const stop = aroundInstanceMethod<unknown[], unknown>(this.screen, "stop", (next, ...args) => {
			this.focusOut();
			return next(...args);
		});
		const indicator = aroundInstanceMethod<unknown[], unknown>(this.screen, "compositeScrollToEndIndicator", (next, ...args) => {
			const hidden = this.hideIndicator(args);
			return hidden === undefined ? next(...args) : hidden;
		});
		this.setRestores({ mouse, input: input ?? undefined, stop: stop ?? undefined, indicator: indicator ?? undefined });
		return true;
	}

	private restoreFollow(view: object | undefined): void {
		if (!view || Reflect.get(view, "isFollowingEnd") === true || !viewAtEnd(view)) return;
		const scrollToEnd = Reflect.get(view, "scrollToEnd");
		if (typeof scrollToEnd === "function") Reflect.apply(scrollToEnd, view, []);
	}

	private clearPending(restoreFollow = false): void {
		const view = this.pending?.view;
		this.pending = undefined;
		this.pendingTimer = clearTimer(this.pendingTimer);
		this.pendingRenderRestore?.();
		this.pendingRenderRestore = undefined;
		if (view) {
			this.viewRestores.get(view)?.();
			this.viewRestores.delete(view);
		}
		if (restoreFollow) this.restoreFollow(view);
	}

	dispose(notifyHover = true): void {
		if (!this.active) return;
		this.active = false;
		if (notifyHover) this.emit("hoverExit");
		resetClickSlop(this.slop);
		this.clickOpenedRow = false;
		this.clearPending(true);
		this.releaseHeld(false);
		this.mouseRestore?.();
		this.inputRestore?.();
		this.stopRestore?.();
		this.indicatorRestore?.();
		for (const restore of this.viewRestores.values()) restore();
		this.viewRestores.clear();
		this.ownerRestore?.();
	}
}

export function bindFullscreenPointer(screen: TUI, options: FullscreenPointerOptions = {}): FullscreenPointerBinding | undefined {
	if (!isFullscreenScreen(screen)) return undefined;
	const existing = Object.getOwnPropertyDescriptor(screen, OWNER)?.value as PointerOwner | undefined;
	if (existing && typeof existing.acquire === "function") return existing.acquire(options);
	const runtime = new PointerRuntime(screen);
	if (!runtime.install()) return undefined;
	const owner: PointerOwner = { acquire: (nextOptions = {}) => runtime.acquire(nextOptions) };
	const restoreOwner = replaceInstanceMember(screen, OWNER, owner);
	if (!restoreOwner) {
		runtime.dispose();
		return undefined;
	}
	runtime.setOwnerRestore(restoreOwner);
	return runtime.acquire(options);
}
