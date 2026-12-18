/** Instance-owned Pi message presentation. Canonical messages and Markdown transformers remain host-owned. */
import { type Component, type MarkdownOptions, type MarkdownTheme, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { aroundInstanceMethod } from "./instance-method.ts";
import type { RowPointerHost } from "./row-pointer.ts";
import { isChildSessionContext } from "../../shared/child-session-context.ts";
import { cleanUserMessageLine, copySkipUserPad, DottedParagraph, formatSubagentNotification, isSubagentNotificationMessage, markUserPromptLine, type MessagePalette } from "../messages/components.ts";
import type { PreferencesSnapshot } from "../preferences.ts";
import { clampLineWidth, OSC133_ZONE_END, OSC133_ZONE_FINAL, OSC133_ZONE_START, padToWidth, stripAnsi } from "../render/text.ts";
import { HiddenThinkingSummary, ThinkingParagraph, type AssistantThinkingComponent, type ThinkingController, type ThinkingMessage } from "../thinking/state.ts";
import type { PaletteSnapshot } from "../theme/palette.ts";

export interface MessageRowOptions {
	preferences(): PreferencesSnapshot;
	palette(): PaletteSnapshot;
	thinking: ThinkingController;
	pointer?: RowPointerHost;
}
export interface MessageRowBinding { refresh(): void; dispose(): void; }
interface MessageRowOwner { acquire(options: MessageRowOptions): MessageRowBinding; }
const ROW_BINDING = Symbol.for("pi.tachikoma.messageRowBinding.v1");
type Method = (...args: unknown[]) => unknown;
type DisposableComponent = Component & { dispose?(): void; setHovered?(value: boolean): void };
interface HostRow extends Component {
	text?: string;
	message?: { customType?: string };
	lastMessage?: ThinkingMessage;
	markdownTheme?: MarkdownTheme;
	outputPad?: number;
	isStreaming?: boolean;
	hideThinkingBlock?: boolean;
	thinkingVisibilityOverrides?: Map<number, boolean>;
	contentContainer?: { children: Component[]; invalidate(): void };
	children?: Component[];
}
function object(value: unknown): value is Record<PropertyKey, unknown> { return value !== null && typeof value === "object"; }
function shadow(target: object, key: string, method: Method): (() => void) | undefined {
	const saved = Object.getOwnPropertyDescriptor(target, key);
	if (saved && (!("value" in saved) || (!saved.configurable && !saved.writable))) return undefined;
	try { Object.defineProperty(target, key, saved ? { ...saved, value: method } : { configurable: true, writable: true, value: method }); }
	catch { return undefined; }
	return () => {
		if (Reflect.get(target, key) !== method) return;
		if (saved) Object.defineProperty(target, key, saved); else Reflect.deleteProperty(target, key);
	};
}
function messagePalette(value: PaletteSnapshot): MessagePalette {
	return { branchAnsi: value.branchAnsi, dimAnsi: value.fgDim, borderAnsi: value.borderColor, codeLanguageAnsi: value.codeBlockLangFg, errorAnsi: value.statusError, successAnsi: value.statusSuccess };
}
/** Run the official transform once on the complete block, before splitting it into display paragraphs. */
function paragraph(source: string, options: MarkdownOptions | undefined, create: (text: string, options?: MarkdownOptions) => DisposableComponent): DisposableComponent {
	let current: DisposableComponent | undefined;
	let currentWidth: number | undefined, hovered = false;
	const markdownOptions = { ...options, transform: undefined };
	return {
		render(width) {
			if (!current || currentWidth !== width) {
				current?.dispose?.();
				const transformed = options?.transform?.(source, Math.max(0, width - 3)) ?? source;
				current = create(transformed, markdownOptions);
				if (hovered) current.setHovered?.(true);
				currentWidth = width;
			}
			return current.render(width);
		},
		setHovered(value) { hovered = value; current?.setHovered?.(value); },
		invalidate() { current?.dispose?.(); current = undefined; currentWidth = undefined; },
		dispose() { current?.dispose?.(); current = undefined; },
	};
}
function thinkingMarkdownOptions(row: HostRow, inner: Record<PropertyKey, unknown>): MarkdownOptions {
	if (object(inner.options)) return inner.options as MarkdownOptions;
	// Collapsed native rows have a Text leaf rather than a Markdown leaf. Preserve the same
	// official transformer list/context when live mode expands that run for the first time.
	return { transform(source, availableWidth) {
		let text = source;
		const transformers = Reflect.get(row, "markdownTransformers");
		if (Array.isArray(transformers)) for (const transform of transformers) {
			if (typeof transform !== "function") continue;
			try {
				const next: unknown = transform(text, { messageType: "assistant-thinking", isStreaming: row.isStreaming === true, availableWidth, messageId: Reflect.get(row, "messageId"), timestamp: Reflect.get(row, "timestamp") });
				if (typeof next === "string") text = next;
			} catch { /* Pi skips an individual failing transformer and continues the chain. */ }
		}
		return text;
	} };
}
/** Unrecognized/tool rows are left native. The caller selects root TUI; child construction is also guarded here. */
export function bindMessageRow(component: Component, options: MessageRowOptions): MessageRowBinding | undefined {
	if (isChildSessionContext()) return undefined;
	const existing = Object.getOwnPropertyDescriptor(component, ROW_BINDING)?.value as MessageRowOwner | undefined;
	if (existing && typeof existing.acquire === "function") return existing.acquire(options);
	const row = component as HostRow;
	const assistant = !!row.contentContainer && Array.isArray(row.contentContainer.children)
		&& (row.lastMessage === undefined || row.lastMessage.role === "assistant")
		&& typeof Reflect.get(row, "updateContent") === "function" && typeof Reflect.get(row, "setHideThinkingBlock") === "function";
	const user = !assistant && typeof row.text === "string" && !!row.markdownTheme && typeof Reflect.get(row, "rebuild") === "function";
	const custom = !assistant && !user && typeof row.message?.customType === "string" && typeof Reflect.get(row, "rebuild") === "function";
	if (!assistant && !user && !custom) return undefined;
	let active = true;
	let syncing = false;
	let rowEvent: TuiMouseEvent | undefined;
	const releases: Array<() => void> = [];
	const replacements: Array<{ restore(): void; dispose(): void }> = [];
	function restoreContent(): void {
		for (const entry of replacements.splice(0).reverse()) { entry.restore(); entry.dispose(); }
		row.contentContainer?.invalidate();
	}
	function replaceSlot(parent: { children: Component[] }, index: number, replacement: DisposableComponent): void {
		const original = parent.children[index];
		parent.children[index] = replacement;
		replacements.push({ restore() { const current = parent.children.indexOf(replacement); if (current >= 0) parent.children[current] = original; }, dispose() { replacement.dispose?.(); } });
	}
	function visibility(runIndex: number, message: ThinkingMessage): "hidden" | "summary" | "expanded" {
		const controller = options.thinking;
		const current = row as AssistantThinkingComponent;
		if (controller.hidesSupersededThinking(current, message)) return "hidden";
		const explicit = row.thinkingVisibilityOverrides?.get(runIndex);
		if (explicit !== undefined) return explicit ? "summary" : "expanded";
		if (!row.hideThinkingBlock) return "expanded";
		return controller.mode !== "full" && controller.isLiveThinkingMessage(current, message) ? "expanded" : "summary";
	}
	function adaptAssistant(): void {
		if (!active || syncing || isChildSessionContext() || !row.contentContainer || !row.markdownTheme) return;
		syncing = true;
		try {
			restoreContent();
			const palette = messagePalette(options.palette());
			const message = row.lastMessage;
			const runs: string[] = [];
			if (message && Array.isArray(message.content)) {
				let current: string[] = [];
				for (const block of message.content) {
					if (block.type === "thinking") { if (block.thinking?.trim()) current.push(block.thinking.trim()); }
					else if (current.length) { runs.push(current.join("\n\n")); current = []; }
				}
				if (current.length) runs.push(current.join("\n\n"));
			}
			let runIndex = 0;
			for (let index = 0; index < row.contentContainer.children.length; index++) {
				const child = row.contentContainer.children[index];
				if (!object(child)) continue;
				if (object(child.child) && typeof child.onMouse === "function" && message && runs[runIndex] !== undefined) {
					const inner = child.child;
					const currentRun = runIndex++;
					const display = visibility(currentRun, message);
					const theme = () => ({ ...options.thinking.theme, dimAnsi: options.palette().fgDim, revision: options.palette().revision });
					const replacement = display === "expanded"
						? paragraph(runs[currentRun], thinkingMarkdownOptions(row, inner), (text, markdownOptions) => new ThinkingParagraph(text, row.markdownTheme, undefined, markdownOptions, { theme }))
						: new HiddenThinkingSummary(options.thinking.hiddenThinkingSummaryForMessage(message, row as AssistantThinkingComponent), theme);
					// A superseded run contributes no line; keep its MouseRegion identity and native handler.
					const displayed = display === "hidden" ? { render: () => [], invalidate() {}, dispose() {} } : replacement;
					child.child = displayed;
					let hovered = false;
					const pointer = options.pointer;
					const clear = () => { if (hovered) { hovered = false; replacement.setHovered?.(false); pointer?.requestRender(); } };
					replacements.push({ restore() { pointer?.releaseHover(child); if (child.child === displayed) child.child = inner; }, dispose() { replacement.dispose?.(); } });
					const onMouse = child.onMouse as Method;
					const releaseMouse = shadow(child, "onMouse", function (event: unknown) {
						if (active && object(event) && event.type === "move" && display !== "hidden" && pointer) {
							pointer.claimHover(child, clear);
							if (!hovered) { hovered = true; replacement.setHovered?.(true); return { handled: true, render: true }; }
						}
						if (active && object(event) && event.type === "click" && event.button === "left") {
							if ((event.clickCount ?? 1) !== 1) return undefined;
							if (display === "summary" && rowEvent) pointer?.beforeExpand?.(row, rowEvent);
							row.thinkingVisibilityOverrides?.set(currentRun, display === "expanded");
							const update = Reflect.get(row, "updateContent") as (message: ThinkingMessage) => void;
							if (row.lastMessage) update.call(row, row.lastMessage);
							return { handled: true };
						}
						return onMouse.call(child, event);
					});
					if (releaseMouse) replacements.push({ restore: releaseMouse, dispose() {} });
					continue;
				}
				if (typeof child.text !== "string" || typeof Reflect.get(child, "setText") !== "function" || typeof Reflect.get(child, "render") !== "function") continue;
				if (!object(child.theme) || !object(child.options)) continue; // Error Text rows stay native.
				replaceSlot(row.contentContainer, index, paragraph(child.text, child.options as MarkdownOptions, (text, markdownOptions) => new DottedParagraph(text, row.markdownTheme!, markdownOptions, palette)));
			}
			row.contentContainer.invalidate();
		} finally { syncing = false; }
	}
	const originalRender = row.render;
	const render = function (this: HostRow, width: unknown): readonly string[] {
		const columns = typeof width === "number" && Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
		if (!active || isChildSessionContext()) return originalRender.call(this, columns);
		if (columns === 0) return [];
		if (user) {
			const extra = Math.max(0, 3 - (row.outputPad ?? 1));
			const lines = originalRender.call(this, Math.max(1, columns - extra));
			let marked = false;
			const result = lines.map((line) => {
				let text = cleanUserMessageLine(line).replace(/^((?:\x1b\[[0-9;]*m)*)/, (_match, escapes: string) => escapes + " ".repeat(extra));
				if (!marked && stripAnsi(text).trim()) { marked = true; text = markUserPromptLine(text, true, options.palette().fgSafeMuted); }
				else text = copySkipUserPad(text);
				return padToWidth(clampLineWidth(text, columns), columns);
			});
			if (result.length) { result[0] = OSC133_ZONE_START + result[0]; result[result.length - 1] += OSC133_ZONE_END + OSC133_ZONE_FINAL; }
			return result;
		}
		const lines = originalRender.call(this, columns);
		return custom && isSubagentNotificationMessage(row.message)
			? formatSubagentNotification(lines, columns, { palette: messagePalette(options.palette()), toolBackground: options.preferences().toolBackground }) : lines;
	};
	const restoreRender = shadow(row, "render", render);
	if (!restoreRender) return undefined;
	releases.push(restoreRender);
	if (assistant) {
		const releaseMouse = aroundInstanceMethod<[TuiMouseEvent], unknown>(row, "handleMouse", (next, event) => {
			const previous = rowEvent; rowEvent = event;
			try { return next(event); } finally { rowEvent = previous; }
		});
		if (releaseMouse) releases.push(releaseMouse);
		for (const name of ["updateContent", "setOutputPad", "setHideThinkingBlock", "setHiddenThinkingLabel"]) {
			const original = Reflect.get(row, name) as Method | undefined;
			if (typeof original !== "function") continue;
			const release = shadow(row, name, function (this: HostRow, ...args: unknown[]) {
				restoreContent();
				const value = original.apply(this, args);
				adaptAssistant();
				return value;
			});
			if (release) releases.push(release);
		}
		adaptAssistant();
	}
	const binding: MessageRowBinding = {
		refresh() { if (active) { if (assistant) adaptAssistant(); else row.invalidate(); } },
		dispose() {
			if (!active) return;
			active = false;
			restoreContent();
			for (const release of releases.reverse()) release();
		},
	};
	const savedOwner = Object.getOwnPropertyDescriptor(row, ROW_BINDING);
	const leases = new Set<{ options: MessageRowOptions }>();
	const owner: MessageRowOwner = { acquire(next) {
		const lease = { options: next };
		const changed = options !== next;
		options = next;
		leases.add(lease);
		if (changed) binding.refresh();
		return {
			refresh() { if (leases.has(lease) && [...leases].at(-1) === lease) binding.refresh(); },
			dispose() {
				if (!leases.delete(lease)) return;
				const remaining = [...leases].at(-1);
				if (remaining) { options = remaining.options; binding.refresh(); return; }
				binding.dispose();
				if (Reflect.get(row, ROW_BINDING) === owner) {
					if (savedOwner) Object.defineProperty(row, ROW_BINDING, savedOwner); else Reflect.deleteProperty(row, ROW_BINDING);
				}
			},
		};
	} };
	try { Object.defineProperty(row, ROW_BINDING, { configurable: true, value: owner }); }
	catch { binding.dispose(); return undefined; }
	return owner.acquire(options);
}
