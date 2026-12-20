/** Ownership regressions which do not require a display or access to the user's settings. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { bindPromptEditor } from "../../src/transcript/pi/prompt-editor.ts";

type Factory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
function fixture() {
	class Editor {
		padding = 1;
		paddingWrites = 0;
		history: string[] = [];
		getText() { return "draft"; }
		setText(_text: string) {}
		handleInput(_data: string) {}
		invalidate() {}
		addToHistory(text: string) {
			const trimmed = text.trim();
			if (!trimmed) return;
			const existing = this.history.indexOf(trimmed);
			if (existing !== -1) this.history.splice(existing, 1);
			this.history.unshift(trimmed);
			if (this.history.length > 100) this.history.pop();
		}
		getPaddingX() { return this.padding; }
		setPaddingX(value: number) { this.paddingWrites++; this.padding = value; }
		render(_width: number): readonly string[] { return Object.freeze(["border", " ".repeat(this.padding) + this.getText()]); }
	}
	let editor = new Editor();
	const original: Factory = () => editor;
	const tui = { requestRender() { repaints++; } };
	let selected: Factory | undefined = original;
	let selections = 0;
	let repaints = 0;
	const ui = {
		getEditorComponent: () => selected,
		setEditorComponent(factory: Factory | undefined) { selected = factory; selections++; },
	};
	return {
		editor, original, ui, selections: () => selections, repaints: () => repaints,
		replaceEditor() { editor = new Editor(); },
		mount() {
			assert.ok(selected);
			return selected(tui as Parameters<Factory>[0], {} as Parameters<Factory>[1], {} as Parameters<Factory>[2]);
		},
	};
}
const BLUE = "\x1b[34m", GREEN = "\x1b[32m", RED = "\x1b[31m";
test("overlapping root bindings share one factory; disposing either first preserves the live marker", () => {
	for (const newerFirst of [true, false]) {
		const f = fixture();
		const a = bindPromptEditor(f.ui, BLUE);
		const editor = f.mount();
		const factory = f.ui.getEditorComponent();
		assert.equal(editor, f.editor);
		const b = bindPromptEditor(f.ui, GREEN);
		assert.equal(f.ui.getEditorComponent(), factory);
		assert.equal(f.selections(), 1);
		assert.ok(editor.render(30)[1].includes(`${GREEN}❯`));
		a.refresh(RED);
		assert.ok(editor.render(30)[1].includes(`${GREEN}❯`), "the older lease cannot repaint the newer palette");
		(newerFirst ? b : a).dispose();
		assert.equal(f.ui.getEditorComponent(), factory);
		assert.ok(editor.render(30)[1].includes(`${newerFirst ? RED : GREEN}❯`));
		(newerFirst ? a : b).dispose();
		assert.equal(f.ui.getEditorComponent(), f.original);
		assert.equal(f.selections(), 2);
		assert.equal(Object.hasOwn(editor, "render"), false);
		assert.equal(Object.hasOwn(editor, "setPaddingX"), false);
		assert.equal(editor.render(30)[1], " draft");
		const count = f.repaints();
		a.refresh(BLUE); b.refresh(BLUE);
		assert.equal(f.repaints(), count);
	}
});
test("prompt history survives editor rebuilds on the same terminal UI", () => {
	const f = fixture();
	const first = bindPromptEditor(f.ui, BLUE);
	const editor = f.mount();
	editor.addToHistory!("older");
	editor.addToHistory!("newer");
	first.dispose();
	f.replaceEditor();
	const second = bindPromptEditor(f.ui, GREEN);
	try {
		const rebuilt = f.mount();
		assert.notEqual(rebuilt, editor);
		assert.deepEqual((rebuilt as unknown as { history: string[] }).history, ["newer", "older"]);
		rebuilt.addToHistory!("latest");
		assert.deepEqual((rebuilt as unknown as { history: string[] }).history, ["latest", "newer", "older"]);
	} finally { second.dispose(); }
	assert.equal(Object.hasOwn(f.mount(), "addToHistory"), false);
});
test("Pi can reapply padding after construction; render is read-only and disposal restores its last request", () => {
	const f = fixture();
	const binding = bindPromptEditor(f.ui, GREEN);
	try {
		f.mount();
		f.editor.setPaddingX(0);
		const writes = f.editor.paddingWrites;
		assert.equal(f.editor.getPaddingX(), 3);
		for (const width of [80, 40, 80]) assert.ok(f.editor.render(width)[1].includes("❯"));
		assert.equal(f.editor.paddingWrites, writes);
	} finally { binding.dispose(); }
	assert.equal(f.editor.getPaddingX(), 0);
});
test("a later editor method wrapper remains installed and calls an undecorated original after shutdown", () => {
	const f = fixture();
	const binding = bindPromptEditor(f.ui, BLUE);
	f.mount();
	const decorated = f.editor.render;
	const later = (width: number) => [...decorated.call(f.editor, width), "other extension"];
	f.editor.render = later;
	const setter = (value: number) => { f.editor.padding = value; };
	f.editor.setPaddingX = setter;
	binding.dispose();
	assert.equal(f.editor.render, later);
	assert.equal(f.editor.setPaddingX, setter);
	assert.equal(f.editor.padding, 3, "leave the later owner's padding alone");
	assert.deepEqual(f.editor.render(80), ["border", "   draft", "other extension"]);
});
