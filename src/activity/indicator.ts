/** Session-owned working and completion row; never modifies the editor or footer. */
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component, type TUI } from "@earendil-works/pi-tui";
import { isChildSessionContext } from "../shared/child-session-context.ts";
import { SPINNER_INTERVAL_MS } from "./verbs.ts";

export interface ActivityScheduler {
	/** Returns cancellation, including for callbacks already queued by the host. */
	schedule(delayMs: number, callback: () => void): () => void;
}
type ActivityWidget = Component & { dispose(): void };
export interface ActivityIndicatorUI extends Pick<ExtensionUIContext, "setWorkingVisible"> {
	setWidget(key: string, content: ((tui: TUI) => ActivityWidget) | undefined, options?: { placement?: "aboveEditor" | "belowEditor" }): void;
}
export interface ActivityIndicatorContext {
	readonly hasUI: boolean;
	readonly mode: string;
	readonly ui: ActivityIndicatorUI;
}
export interface ActivityIndicator {
	bind(ctx: ActivityIndicatorContext): boolean;
	working(message: string, frames: readonly string[]): boolean;
	completion(message: string): boolean;
	clear(): boolean;
	dispose(): void;
}
export interface ActivityIndicatorOptions {
	readonly scheduler?: ActivityScheduler;
	readonly onDetached?: () => void;
	readonly onTui?: (tui: TUI) => void;
}
const WIDGET_KEY = "tachikoma-activity";

export function canUseActivityUI(ctx: ActivityIndicatorContext | undefined): boolean {
	try { return !isChildSessionContext() && ctx?.hasUI === true && ctx.mode === "tui"; }
	catch { return false; }
}
export function createActivityScheduler(): ActivityScheduler {
	return { schedule(delayMs, callback) { const timer = setTimeout(callback, delayMs); timer.unref(); return () => clearTimeout(timer); } };
}

export function createActivityIndicator(options: ActivityIndicatorOptions = {}): ActivityIndicator {
	const scheduler = options.scheduler ?? createActivityScheduler();
	let context: ActivityIndicatorContext | undefined;
	let tui: TUI | undefined;
	let widget: ActivityWidget | undefined;
	let nativeHidden = false;
	let disposed = false;
	let message = "";
	let frames: readonly string[] = [];
	let frame = 0;
	let cancelFrame: (() => void) | undefined;
	let frameGeneration = 0;

	const tuiStopped = () => tui && Reflect.get(tui, "stopped") === true;
	function stopAnimation(): void {
		frameGeneration++;
		cancelFrame?.();
		cancelFrame = undefined;
	}
	function removeWidget(ui: ActivityIndicatorUI | undefined): void {
		stopAnimation();
		if (!widget) return;
		widget = undefined;
		ui?.setWidget(WIDGET_KEY, undefined);
	}
	function detach(notify: boolean, restoreUI = true): void {
		if (disposed) return;
		disposed = true;
		const ui = restoreUI && canUseActivityUI(context) && !tuiStopped() ? context?.ui : undefined;
		try { removeWidget(ui); } catch { /* The retiring context may already be stale. */ }
		if (nativeHidden) {
			try { ui?.setWorkingVisible(true); } catch { /* Best effort restoration. */ }
		}
		context = undefined;
		tui = undefined;
		if (notify) options.onDetached?.();
	}
	function useUI(action: (ui: ActivityIndicatorUI) => void): boolean {
		if (disposed) return false;
		try {
			if (canUseActivityUI(context) && !tuiStopped()) {
				action(context!.ui);
				return true;
			}
		} catch { /* Do not retry failing UI calls during detach. */ }
		detach(true, false);
		return false;
	}
	function scheduleFrame(): void {
		if (!widget || cancelFrame || frames.length <= 1) return;
		const generation = ++frameGeneration;
		cancelFrame = scheduler.schedule(SPINNER_INTERVAL_MS, () => {
			if (generation !== frameGeneration) return;
			cancelFrame = undefined;
			useUI(() => {
				frame = (frame + 1) % frames.length;
				tui?.requestRender();
				scheduleFrame();
			});
		});
	}
	function show(text: string, nextFrames: readonly string[]): boolean {
		return useUI((ui) => {
			if (!nativeHidden) {
				// Hide only Pi's working indicator. Retry and compaction stay native.
				ui.setWorkingVisible(false);
				nativeHidden = true;
			}
			const changed = text !== message || nextFrames.length !== frames.length || nextFrames.some((glyph, i) => glyph !== frames[i]);
			message = text;
			frames = nextFrames;
			if (frames.length <= 1) stopAnimation();
			frame = frames.length ? frame % frames.length : 0;
			if (!widget) {
				ui.setWidget(WIDGET_KEY, (host) => {
					tui = host;
					options.onTui?.(host);
					const row: ActivityWidget = {
						render(width) {
							if (widget !== row || width <= 0) return [];
							const glyph = frames[frame];
							const lines = message.split("\n");
							return lines.map((entry, index) => {
								const line = index === 0 && glyph ? `${glyph} ${entry}` : entry;
								return truncateToWidth(width > 1 ? ` ${line}` : line, width);
							});
						},
						invalidate() {},
						dispose() {
							if (widget !== row) return;
							widget = undefined;
							stopAnimation();
						},
					};
					widget = row;
					return row;
				}, { placement: "aboveEditor" });
			} else if (changed) tui?.requestRender();
			scheduleFrame();
		});
	}
	return {
		bind(ctx) {
			if (disposed || !canUseActivityUI(ctx)) return false;
			context = ctx;
			return true;
		},
		working: show,
		completion(message) { return show(message, []); },
		clear() {
			// Restoring the native working row mid-request can displace a retry/compaction indicator.
			return useUI((ui) => removeWidget(ui));
		},
		dispose() { detach(false); },
	};
}
