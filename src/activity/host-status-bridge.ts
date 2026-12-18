/**
 * Intercepts Pi's editor-embedded StatusIndicators (retry, compaction, branchSummary)
 * and external extensions' ui.setWorkingMessage() so all working states fuse into
 * the above-editor spinner while keeping the prompt top border clean for the HUD.
 */
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { parseHostStatusText, type HostActivityKind, type HostActivityStatus } from "./state.ts";

interface HostStatusIndicator {
	readonly kind?: string;
	readonly message?: unknown;
	setMessage?(message: string): void;
	stop?(): void;
	renderInBorder?(width: number): string;
}

export interface HostStatusBridgeCallbacks {
	onStart(status: HostActivityStatus): void;
	onUpdate(status: HostActivityStatus): void;
	onEnd(kind?: HostActivityKind): void;
}

export interface HostStatusBridgeHandle {
	attachTui(tui: TUI | undefined): void;
	dispose(): void;
}

interface BridgeEntry {
	tui?: object;
	callbacks: HostStatusBridgeCallbacks;
	editor?: object;
	activeKind?: HostActivityKind;
	disarmMessage?: () => void;
}

interface PrototypeHookState {
	readonly entries: Set<BridgeEntry>;
	readonly original: (this: unknown, indicator: unknown) => unknown;
}

const HOOK_KEY = Symbol.for("pi.tachikoma.hostStatusBridge.v1");
const INTERCEPTED_KINDS = new Set<string>(["retry", "compaction", "branchSummary"]);

function isInterceptedKind(kind: unknown): kind is HostActivityKind {
	return typeof kind === "string" && INTERCEPTED_KINDS.has(kind);
}

function extractIndicatorText(indicator: HostStatusIndicator): string {
	if (typeof indicator.message === "string" && indicator.message.trim()) return indicator.message;
	if (typeof indicator.renderInBorder === "function") {
		try {
			const rendered = indicator.renderInBorder(200);
			if (typeof rendered === "string" && rendered.trim()) return rendered;
		} catch { /* Ignore failing indicator renderers. */ }
	}
	return "";
}

function findEntry(entries: Set<BridgeEntry>, editor: object): BridgeEntry | undefined {
	const editorTui = Reflect.get(editor, "tui") as object | undefined;
	if (editorTui) {
		for (const entry of entries) if (entry.tui === editorTui) return entry;
	}
	for (const entry of entries) if (entry.editor === editor) return entry;
	let unbound: BridgeEntry | undefined;
	let unboundCount = 0;
	for (const entry of entries) {
		if (!entry.tui) { unbound = entry; unboundCount++; }
	}
	if (unbound && unboundCount === 1) {
		if (editorTui) unbound.tui = editorTui;
		return unbound;
	}
	return undefined;
}

function ensurePrototypeHook(): PrototypeHookState | undefined {
	const proto = CustomEditor?.prototype as unknown as Record<PropertyKey, unknown> | undefined;
	if (!proto || typeof proto.setWorkingStatusIndicator !== "function") return undefined;
	const existing = Object.prototype.hasOwnProperty.call(proto, HOOK_KEY) ? proto[HOOK_KEY] as PrototypeHookState : undefined;
	if (existing) return existing;
	const original = proto.setWorkingStatusIndicator as (this: unknown, indicator: unknown) => unknown;
	const hook: PrototypeHookState = { entries: new Set(), original };
	proto[HOOK_KEY] = hook;
	proto.setWorkingStatusIndicator = function patchedSetWorkingStatusIndicator(this: unknown, rawIndicator: unknown): unknown {
		if (!this || typeof this !== "object" || hook.entries.size === 0) {
			return hook.original.call(this, rawIndicator);
		}
		const editor = this;
		const indicator = rawIndicator && typeof rawIndicator === "object" ? rawIndicator as HostStatusIndicator : undefined;
		const entry = findEntry(hook.entries, editor);
		if (!entry) return hook.original.call(this, rawIndicator);

		if (indicator && isInterceptedKind(indicator.kind)) {
			const kind = indicator.kind;
			entry.disarmMessage?.();
			entry.disarmMessage = undefined;
			entry.editor = editor;
			entry.activeKind = kind;
			// Stop Pi's redundant 80ms Loader frame timer; RetryStatusIndicator's 1s countdown stays active.
			try { indicator.stop?.(); } catch { /* Best-effort stop. */ }
			const initial = parseHostStatusText(kind, extractIndicatorText(indicator));
			if (typeof indicator.setMessage === "function") {
				const origSetMessage = indicator.setMessage;
				let active = true;
				const wrappedSetMessage = function (this: HostStatusIndicator, message: string): void {
					origSetMessage.call(this, message);
					if (active) {
						try { entry.callbacks.onUpdate(parseHostStatusText(kind, message)); } catch { /* Isolate callback errors. */ }
					}
				};
				indicator.setMessage = wrappedSetMessage;
				entry.disarmMessage = () => {
					active = false;
					if (indicator.setMessage === wrappedSetMessage) indicator.setMessage = origSetMessage;
				};
			}
			// Keep the prompt top border clear; the above-editor spinner owns status display.
			const result = hook.original.call(this, undefined);
			try { entry.callbacks.onStart(initial); } catch { /* Isolate callback errors. */ }
			return result;
		}

		if (entry.editor === editor) {
			const previousKind = entry.activeKind;
			entry.disarmMessage?.();
			entry.disarmMessage = undefined;
			entry.editor = undefined;
			entry.activeKind = undefined;
			try { entry.callbacks.onEnd(previousKind); } catch { /* Isolate callback errors. */ }
		}
		return hook.original.call(this, rawIndicator);
	};
	return hook;
}

export function acquireHostStatusBridge(callbacks: HostStatusBridgeCallbacks): HostStatusBridgeHandle {
	const hook = ensurePrototypeHook();
	if (!hook) return { attachTui() {}, dispose() {} };
	const entry: BridgeEntry = { callbacks };
	hook.entries.add(entry);
	let disposed = false;
	return {
		attachTui(tui) {
			if (!disposed && tui) entry.tui = tui;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			entry.disarmMessage?.();
			entry.disarmMessage = undefined;
			entry.editor = undefined;
			entry.activeKind = undefined;
			entry.tui = undefined;
			hook.entries.delete(entry);
		},
	};
}

/** Wraps the session's shared ui.setWorkingMessage so other extensions' working text feeds the spinner. */
export function attachWorkingMessageBridge(
	ui: { setWorkingMessage?: (message?: string) => void } | undefined,
	onMessage: (message: string | undefined) => void,
): () => void {
	if (!ui || typeof ui.setWorkingMessage !== "function") return () => {};
	const original = ui.setWorkingMessage;
	let active = true;
	const wrapped = function (this: unknown, message?: string): void {
		original.call(this, message);
		if (!active) return;
		const clean = typeof message === "string" ? message.trim() : "";
		onMessage(clean && clean !== "Working" ? clean : undefined);
	};
	try {
		ui.setWorkingMessage = wrapped;
	} catch {
		return () => {};
	}
	return () => {
		if (!active) return;
		active = false;
		try {
			if (ui.setWorkingMessage === wrapped) ui.setWorkingMessage = original;
		} catch { /* Stale or frozen UI object. */ }
	};
}
