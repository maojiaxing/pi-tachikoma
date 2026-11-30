/** Root host editor composition: use Pi's real CustomEditor through the isolated package harness. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { CustomEditor as PiCustomEditor, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "../support/harness.mts";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
type HostBinding = { track(event: unknown, ctx: ExtensionContext): void; refresh(): void; dispose(): void };

async function fixture(t: TestContext) {
	const harness = createTestHarness();
	t.after(() => harness.dispose());
	const moduleUrl = (path: string): string => pathToFileURL(join(harness.directory, "src", "terminal-ui", path)).href;
	const [{ CustomEditor }, { bindTerminalHost }, { resolvePreferences }, { createPaletteStore }, { stripAnsi }, { PROMPT_MARKER_EDITOR_MARKER }, childContext] = await Promise.all([
		import(harness.moduleUrl("@earendil-works/pi-coding-agent")),
		import(moduleUrl("pi/bind.ts")),
		import(moduleUrl("preferences.ts")),
		import(moduleUrl("theme/palette.ts")),
		import(moduleUrl("render/text.ts")),
		import(moduleUrl("messages/components.ts")),
		import(pathToFileURL(join(harness.directory, "src", "shared", "child-session-context.ts")).href),
	]);
	const theme = {
		name: "host-editor-fixture", appearance: "dark", fg: (_key: string, text: string) => text,
		bg: (_key: string, text: string) => text, style: (text: string) => text,
		getFgAnsi: () => "\x1b[37m", getBgAnsi: () => "\x1b[49m",
	};
	const preferences = resolvePreferences({ terminalTheme: false, bashIntent: "off" });
	const paletteStore = createPaletteStore(preferences);
	t.after(() => paletteStore.dispose());
	const options = { preferences: () => preferences, palette: () => paletteStore.snapshot(theme), owns: (_name: string) => false };
	const tui = { requestRender() {}, terminal: { rows: 24, columns: 80 }, stopped: false };
	const editorTheme = { borderColor: (text: string) => text, selectList: { selectedPrefix: (text: string) => text, selectedText: (text: string) => text, description: (text: string) => text, scrollInfo: (text: string) => text, noMatch: (text: string) => text } };
	const keybindings = { matches: () => false };
	const inputs: string[] = [];
	const factoryArguments: unknown[][] = [];
	// The isolated import supplies the runtime class; retain Pi's real constructor/component type.
	const CustomEditorBase: typeof PiCustomEditor = CustomEditor;
	class ExistingEditor extends CustomEditorBase {
		customBehavior(): string { return "existing-editor"; }
		handleInput(data: string): void { inputs.push(data); super.handleInput(data); }
	}
	const originalRender = ExistingEditor.prototype.render;
	const originals = new WeakMap<object, { render: PiCustomEditor["render"]; renderDescriptor: PropertyDescriptor | undefined; markerDescriptor: PropertyDescriptor | undefined; marker: unknown }>();
	const previous: EditorFactory = (hostTui, hostTheme, hostKeys) => {
		factoryArguments.push([hostTui, hostTheme, hostKeys]);
		const editor = new ExistingEditor(hostTui, hostTheme, hostKeys, { embedWorkingStatus: true });
		editor.setText("typed before render");
		originals.set(editor, { render: editor.render, renderDescriptor: Object.getOwnPropertyDescriptor(editor, "render"), markerDescriptor: Object.getOwnPropertyDescriptor(editor, PROMPT_MARKER_EDITOR_MARKER), marker: Reflect.get(editor, PROMPT_MARKER_EDITOR_MARKER) });
		return editor;
	};
	let current: EditorFactory | undefined = previous;
	const installed: Array<EditorFactory | undefined> = [];
	let editorReads = 0;
	const listeners = new Set<(data: string) => unknown>();
	const ui = {
		theme,
		getEditorComponent() { editorReads++; return current; },
		setEditorComponent(factory: EditorFactory | undefined) { current = factory; installed.push(factory); },
		onTerminalInput(listener: (data: string) => unknown) { listeners.add(listener); return () => { listeners.delete(listener); }; },
	};
	const ctx = {
		hasUI: true, mode: "tui", ui, cwd: harness.directory,
		sessionManager: { getSessionId: () => "host-editor-root", getSessionFile: () => undefined },
		isIdle: () => true, getContextUsage: () => undefined,
	} as unknown as ExtensionContext;
	const bindings: HostBinding[] = [];
	t.after(() => { for (const binding of bindings.reverse()) binding.dispose(); });
	return {
		ctx, options, previous, installed, inputs, factoryArguments, listeners, tui, editorTheme, keybindings,
		current: () => current,
		editorReads: () => editorReads,
		replace(factory: EditorFactory | undefined) { ui.setEditorComponent(factory); },
		bind(context: ExtensionContext = ctx): HostBinding { const binding = bindTerminalHost(context, options); bindings.push(binding); return binding; },
		makeEditor(factory: EditorFactory) { return factory(tui as never, editorTheme, keybindings as never); },
		plain(lines: readonly string[]): string { return lines.map((line) => stripAnsi(line)).join("\n"); },
		prototypeUnchanged: () => ExistingEditor.prototype.render === originalRender,
		original: (editor: object) => originals.get(editor),
		markerKey: PROMPT_MARKER_EDITOR_MARKER as symbol,
		runInChildSessionContext: childContext.runInChildSessionContext as <Result>(run: () => Promise<Result>) => Promise<Result>,
	};
}

test("root-TUI binding composes the existing editor factory and restores it exactly on dispose", async (t) => {
	const f = await fixture(t);
	const binding = f.bind();
	const composed = f.current();
	assert.ok(composed, "the root host installs an editor factory");
	assert.notEqual(composed, f.previous, "the activity editor wraps the selected factory");
	const editor = f.makeEditor(composed);
	const original = f.original(editor);
	assert.ok(original, "the mounted editor is the exact object created by the previous factory");
	assert.notEqual(editor.render, original.render, "prompt decoration shadows the mounted instance's render");
	assert.equal(f.factoryArguments.length, 1, "construct through the previously selected editor");
	assert.deepEqual(f.factoryArguments[0], [f.tui, f.editorTheme, f.keybindings]);
	assert.equal((editor as unknown as { customBehavior(): string }).customBehavior(), "existing-editor");
	assert.match(f.plain(editor.render(80)), /❯.*typed before render/, "the real mounted editor visibly renders the prompt marker");
	assert.equal(editor.getText(), "typed before render", "decoration must not alter submitted text");
	editor.handleInput("!");
	assert.deepEqual(f.inputs, ["!"], "the selected editor's input behavior remains active");
	assert.match(editor.getText(), /!/);
	assert.equal(f.prototypeUnchanged(), true, "composition must not mutate the selected class prototype");
	binding.refresh();
	assert.equal(f.current(), composed, "refresh must not stack another editor factory");
	binding.dispose();
	assert.equal(f.current(), f.previous, "restore the exact previous factory, not the default editor");
	assert.equal(editor.render, original.render, "restore the same mounted editor's original render method");
	assert.deepEqual(Object.getOwnPropertyDescriptor(editor, "render"), original.renderDescriptor, "remove the owned render shadow without leaving an own property");
	assert.equal(Reflect.get(editor, f.markerKey), original.marker, "restore the mounted editor's original marker value");
	assert.deepEqual(Object.getOwnPropertyDescriptor(editor, f.markerKey), original.markerDescriptor, "leave no marker property on the released instance");
	assert.doesNotMatch(f.plain(editor.render(80)), /❯/, "the released mounted instance no longer decorates its prompt");
	assert.match(editor.getText(), /!/, "release preserves text edited through the mounted instance");
	const writes = f.installed.length;
	binding.dispose();
	assert.equal(f.installed.length, writes, "disposal is idempotent");
	const restored = f.makeEditor(f.current()!);
	assert.equal((restored as unknown as { customBehavior(): string }).customBehavior(), "existing-editor");
	assert.equal(f.factoryArguments.length, 2, "the restored factory remains usable");
});

test("disposing the binding leaves a later editor replacement selected and functional", async (t) => {
	const f = await fixture(t);
	const binding = f.bind();
	let laterCalls = 0;
	const later: EditorFactory = (...args) => { laterCalls++; return f.previous(...args); };
	f.replace(later);
	const writes = f.installed.length;
	binding.dispose();
	assert.equal(f.current(), later, "a later extension owns the editor now");
	assert.equal(f.installed.length, writes, "cleanup must not call setEditorComponent over the later owner");
	const editor = f.makeEditor(f.current()!);
	assert.equal(laterCalls, 1);
	assert.match(f.plain(editor.render(80)), /typed before render/);
	binding.refresh(); binding.track({ type: "turn_start" }, f.ctx);
	assert.equal(f.current(), later, "retired refresh/event callbacks cannot reinstall the disposed editor");
});

test("the default editor selection is restored as undefined rather than retained as a wrapper", async (t) => {
	const f = await fixture(t);
	f.replace(undefined);
	const binding = f.bind();
	assert.ok(f.current(), "a root using the default editor can install prompt decoration");
	binding.dispose();
	assert.equal(f.current(), undefined);
});

test("RPC, print and in-process child bindings never replace the root editor factory", async (t) => {
	const f = await fixture(t);
	for (const [mode, hasUI] of [["rpc", true], ["print", false]] as const) {
		const inactive = f.bind({ ...f.ctx, mode, hasUI } as ExtensionContext);
		inactive.refresh(); inactive.dispose();
		assert.equal(f.current(), f.previous);
	}
	await f.runInChildSessionContext(async () => {
		const child = f.bind(); child.refresh(); child.dispose();
		assert.equal(f.current(), f.previous);
	});
	assert.equal(f.installed.length, 0, "inactive contexts must not install or clear editor factories");
	assert.equal(f.editorReads(), 0, "inactive contexts must not inspect parent UI ownership");
});
