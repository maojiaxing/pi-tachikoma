/** The prompt marker belongs to the mounted editor, not to Editor.prototype. */
import { CustomEditor, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { EditorComponent } from "@earendil-works/pi-tui";
import { markUserPromptLine, PROMPT_MARKER_EDITOR_MARKER } from "../messages/components.ts";
import { replaceInstanceMember } from "./instance-method.ts";

type EditorUI = Pick<ExtensionContext["ui"], "getEditorComponent" | "setEditorComponent">;
type Factory = NonNullable<ReturnType<EditorUI["getEditorComponent"]>>;
type MountedEditor = EditorComponent & { getPaddingX?(): number; addToHistory?(text: string): void };
export interface PromptEditorBinding { refresh(color: string): void; dispose(): void; }
const FACTORY = Symbol.for("pi.tachikoma.prompt-editor-factory.v1");
const HISTORY = Symbol.for("pi.tachikoma.prompt-editor-history.v1");
const shared = globalThis as typeof globalThis & { [HISTORY]?: WeakMap<object, string[]> };
const inactive: PromptEditorBinding = { refresh() {}, dispose() {} };

type Mounted = (tui: Parameters<Factory>[0]) => void;

function promptHistory(tui: object): string[] {
	const histories = shared[HISTORY] ??= new WeakMap();
	let history = histories.get(tui);
	if (!history) { history = []; histories.set(tui, history); }
	return history;
}

function remember(history: string[], text: string): void {
	const trimmed = text.trim();
	if (!trimmed) return;
	const existing = history.indexOf(trimmed);
	if (existing !== -1) history.splice(existing, 1);
	history.push(trimmed);
	if (history.length > 100) history.shift();
}

function decorate(editor: MountedEditor, colors: { current: string }, history: string[]): () => void {
	if (Reflect.get(editor, PROMPT_MARKER_EDITOR_MARKER) || typeof editor.render !== "function") return () => {};
	let active = true;
	const addToHistory = editor.addToHistory;
	let restoreHistory: (() => boolean) | undefined;
	if (typeof addToHistory === "function") {
		for (const text of history) addToHistory.call(editor, text);
		// Pi rebuilds the editor on session replacement; replay captured prompts so Up/Down keep working.
		restoreHistory = replaceInstanceMember(editor, "addToHistory", function (this: MountedEditor, text: string) {
			addToHistory.call(this, text);
			if (active) remember(history, text);
		});
	}
	const render = editor.render;
	const restoreRender = replaceInstanceMember(editor, "render", function (this: MountedEditor, width: number) {
		const lines = render.call(this, width);
		if (!active || lines.length < 2) return lines;
		const result = [...lines]; // Custom editors can reuse or freeze their output.
		result[1] = markUserPromptLine(result[1], false, colors.current);
		return result;
	});
	if (!restoreRender) { restoreHistory?.(); return () => {}; }
	const set = editor.setPaddingX;
	let requested: number | undefined;
	let restorePad: (() => boolean) | undefined;
	if (set && editor.getPaddingX) {
		requested = editor.getPaddingX();
		// Pi applies its padding setting *after* invoking the factory. Enforce the minimum at the
		// setter, not in render: the real setter requests a repaint when its value changes.
		restorePad = replaceInstanceMember(editor, "setPaddingX", function (this: MountedEditor, value: number) {
			if (active) requested = value;
			set.call(this, active ? Math.max(3, value) : value);
		});
		if (restorePad && requested < 3) editor.setPaddingX?.(requested);
	}
	return () => {
		if (!active) return;
		active = false;
		restoreRender();
		restoreHistory?.();
		// Don't change padding if another extension took over the setter or the value.
		if (restorePad?.() && requested !== undefined && requested < 3 && editor.getPaddingX?.() === 3) set?.call(editor, requested);
	};
}

interface FactoryOwner { acquire(color: string, mounted?: Mounted): PromptEditorBinding; }
function install(ui: EditorUI, previous: Factory | undefined, color: string, mounted?: Mounted): PromptEditorBinding {
	let target: EditorUI | undefined = ui;
	let releaseEditor: (() => void) | undefined;
	let screen: Parameters<Factory>[0] | undefined;
	const colors = { current: color };
	const owners = new Set<{ color: string; mounted?: Mounted }>();
	const factory: Factory = (tui, theme, keybindings) => {
		const editor = previous ? previous(tui, theme, keybindings) : new CustomEditor(tui, theme, keybindings, { embedWorkingStatus: true });
		if (target) {
			releaseEditor?.();
			releaseEditor = decorate(editor, colors, promptHistory(tui));
			screen = tui;
			for (const lease of owners) lease.mounted?.(tui);
		}
		return editor; // Preserve identity, private fields, input, autocomplete, history, and HUD/spinner border hooks.
	};
	function repaint(next: string): void {
		if (colors.current === next) return;
		colors.current = next;
		screen?.requestRender?.();
	}
	const owner: FactoryOwner = { acquire(initial, mounted) {
		const lease = { color: initial, mounted };
		owners.add(lease);
		if (screen) mounted?.(screen);
		repaint(initial);
		return {
			refresh(next) { if (owners.has(lease)) { lease.color = next; if ([...owners].at(-1) === lease) repaint(next); } },
			dispose() {
				if (!owners.delete(lease)) return;
				const remaining = [...owners].at(-1);
				if (remaining) { repaint(remaining.color); return; }
				const current = target;
				target = undefined;
				screen = undefined;
				try { releaseEditor?.(); } finally {
					releaseEditor = undefined;
					Reflect.deleteProperty(factory, FACTORY);
					if (current?.getEditorComponent() === factory) current.setEditorComponent(previous);
				}
			},
		};
	} };
	Object.defineProperty(factory, FACTORY, { configurable: true, value: owner });
	const binding = owner.acquire(color, mounted);
	try { ui.setEditorComponent(factory); } catch (error) { binding.dispose(); throw error; }
	return binding;
}

export function bindPromptEditor(ui: EditorUI, color: string, mounted?: Mounted): PromptEditorBinding {
	if (typeof ui.getEditorComponent !== "function" || typeof ui.setEditorComponent !== "function") return inactive;
	const previous = ui.getEditorComponent();
	const existing: FactoryOwner | undefined = previous && Reflect.get(previous, FACTORY);
	return existing ? existing.acquire(color, mounted) : install(ui, previous, color, mounted);
}
