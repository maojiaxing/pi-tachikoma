/** Mount the same seven roots as Pi onto a display-free SDK fixture. No model, settings writes, or tool execution. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { ExtensionContext, ToolRendererResolver, ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { Component, TUI, TuiMouseEvent } from "@earendil-works/pi-tui";
import { createTestHarness } from "../support/harness.mts";

type Factory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
async function fixture(t: TestContext, fullscreen = false) {
	const h = createTestHarness(); t.after(() => h.dispose());
	const local = (p: string) => pathToFileURL(join(h.directory, "src", "terminal-ui", p)).href;
	const [sdk, tui, theme, adapter, roots, prefs, palettes, groups, text] = await Promise.all([
		import(h.moduleUrl("@earendil-works/pi-coding-agent")), import(h.moduleUrl("@earendil-works/pi-tui")),
		import(new URL("modes/interactive/theme/theme.js", h.moduleUrl("@earendil-works/pi-coding-agent")).href),
		import(local("pi/bind.ts")), import(local("pi/chat-root.ts")), import(local("preferences.ts")),
		import(local("theme/palette.ts")), import(local("groups/tool-group.ts")), import(local("render/text.ts")),
	]);
	theme.initTheme("dark", false);
	const { Container, Spacer } = tui as typeof import("@earendil-works/pi-tui");
	const { ToolExecutionComponent, UserMessageComponent, AssistantMessageComponent } = sdk as typeof import("@earendil-works/pi-coding-agent");
	const mountedRoots = Array.from({ length: 7 }, () => new Container());
	const [doc, pending] = mountedRoots;
	const chat = new Container(), header = new Container();
	for (const child of [header, new Container(), chat]) doc.addChild(child);
	let repaints = 0;
	const alt = fullscreen ? new tui.TuiAltScreen({ columns: 80, rows: 24, write() { assert.fail("display-free fixture cannot write to the terminal"); } }, false) : undefined;
	const screen = (alt ?? { children: mountedRoots, requestRender() { repaints++; } }) as TUI;
	if (alt) {
		for (const root of mountedRoots) alt.addChild(root);
		alt.requestRender = () => { repaints++; }; // Exercise dispatch/layout, not terminal I/O or the paint scheduler.
	}
	const frame = fullscreen ? (await import(new URL("layout.js", h.moduleUrl("@earendil-works/pi-tui")).href)).renderLayoutFrame : undefined;
	const previous: Factory = () => ({ getText: () => "", setText() {}, render: () => [""], handleInput() {}, invalidate() {} });
	let factory: Factory | undefined = previous;
	const ctx = { hasUI: true, mode: "tui", cwd: h.directory, sessionManager: { getSessionId: () => "fixture" }, isIdle: () => false,
		ui: { theme: theme.theme, notify() {}, getEditorComponent: () => factory, setEditorComponent(next: Factory | undefined) {
			factory = next; next?.(screen, {} as Parameters<Factory>[1], {} as Parameters<Factory>[2]);
		} } } as unknown as ExtensionContext;
	let settings = prefs.resolvePreferences({ groupToolCalls: true, thinkingMode: "live" });
	const store = palettes.createPaletteStore(settings); t.after(() => store.dispose());
	const bindings: ReturnType<typeof import("../../src/terminal-ui/pi/bind.ts").bindTerminalHost>[] = [];
	t.after(() => { for (const b of bindings.reverse()) b.dispose(); });
	const options = { preferences: () => settings, palette: () => store.snapshot(theme.theme, settings), owns: (name: string) => ["Agent", "Workflow", "EnterWorktree", "ExitWorktree"].includes(name) };
	const isGroup = groups.isToolGroupComponent as typeof import("../../src/terminal-ui/groups/tool-group.ts").isToolGroupComponent;
	return { chat, pending, header, editorSlot: mountedRoots[4], Spacer, ctx, screen, isGroup, repaints: () => repaints, Container,
		locate: roots.chatFromScreen as typeof import("../../src/terminal-ui/pi/chat-root.ts").chatFromScreen,
		fullscreenView() {
			assert.ok(alt && frame);
			const view = new tui.ScrollView(doc, { primary: true, follow: "end", scrollbar: "hidden" });
			alt.setLayoutRoot(view);
			return { view, layout() {
				const layout = frame(view, 80, 24, () => { repaints++; });
				Reflect.set(alt, "currentLayout", layout); Reflect.set(alt, "previousScreen", layout.lines);
				return layout.lines as string[];
			}, mouse(button: number, x: number, y: number, release = false) { Reflect.get(alt, "handleMouseEvent").call(alt, { button, x, y, release }); } };
		},
		bind() { const b = adapter.bindTerminalHost(ctx, options); bindings.push(b); return b as (typeof bindings)[number]; },
		async bindRows(beforeExpand: (row: Component, event: TuiMouseEvent) => void) {
			const { bindChat } = await import(local("pi/chat.ts")) as typeof import("../../src/terminal-ui/pi/chat.ts");
			const binding = bindChat(chat, { ...options, cwd: ctx.cwd, requestRender: () => screen.requestRender(), beforeExpand });
			t.after(() => binding.dispose());
			return binding;
		},
		grouping(enabled: boolean) { settings = { ...settings, groupToolCalls: enabled }; },
		imageSettingsMenu(changed: (id: string) => void) {
			// Same typed direct-child dispatch as the real InteractiveMode /settings callbacks.
			return new sdk.SettingsSelectorComponent({ availableDefaultModels: [], modelThinkingLevels: {}, warnings: {}, notices: {},
				availableThemes: [], httpIdleTimeoutMs: 60_000, showImages: true, imageWidthCells: 60 }, {
				onShowImagesChange(enabled: boolean) {
					changed("show-images"); for (const row of chat.children) if (row instanceof ToolExecutionComponent) row.setShowImages(enabled);
				},
				onImageWidthCellsChange(width: number) {
					changed("image-width-cells"); for (const row of chat.children) if (row instanceof ToolExecutionComponent) row.setImageWidthCells(width);
				},
			});
		},
		async kittyImageOutput() {
			const { isImageLine } = await import(new URL("terminal-image.js", h.moduleUrl("@earendil-works/pi-tui")).href);
			const capabilities = tui.getCapabilities();
			t.after(() => tui.setCapabilities(capabilities));
			tui.setCapabilities({ ...capabilities, images: "kitty" });
			return (row: Component): boolean => row.render(80).some((line) => isImageLine(line));
		},
		async bindSession() {
			const path = join(h.directory, "isolated-display-settings.json");
			writeFileSync(path, JSON.stringify({ bashIntent: "off", terminalTheme: false }));
			const { bindTerminalSession } = await import(local("session.ts"));
			const session = bindTerminalSession(ctx, prefs.createPreferences({ userSettingsPath: path, cwd: ctx.cwd }), path, options.owns);
			t.after(() => session.dispose());
			return session as { resolve: ToolRendererResolver; dispose(): void };
		},
		tool(name: string, id: string, args: Record<string, unknown> = { path: `${id}.ts` }, renderer?: ToolRenderers, toolScreen = screen) {
			return new ToolExecutionComponent(name, id, args, {}, renderer, toolScreen, h.directory);
		},
		user: (value: string) => new UserMessageComponent(value, theme.getMarkdownTheme()),
		assistant(value: string) {
			const msg = { role: "assistant", content: [{ type: "thinking", thinking: value }], stopReason: "stop", timestamp: 1 };
			const row = new AssistantMessageComponent(msg as ConstructorParameters<typeof AssistantMessageComponent>[0], true, theme.getMarkdownTheme());
			return { row, msg };
		},
		plain: (row: Component) => row.render(80).map((line) => text.stripAnsi(line)).join("\n"),
	};
}
function mouse(type: TuiMouseEvent["type"], y: number, height: number, clickCount = 1): TuiMouseEvent {
	return { type, button: type === "move" ? "none" : "left", x: 3, y, screenX: 9, screenY: y + 8,
		width: 80, height, shift: false, alt: false, ctrl: false, clickCount };
}
test("native tool clicks anchor exactly one expansion, keep nested actions, and leave multi-click selection to Pi", async (t) => {
	const f = await fixture(t); f.grouping(false);
	const painted = (text: string) => ({ render: () => [text], invalidate() {} });
	const row = f.tool("example", "t", {}, { renderShell: "self", renderCall: () => painted("\x1b[38;2;100;50;20mtitle\x1b[39m"), renderResult: () => painted("body") });
	f.chat.addChild(row);
	const anchors: Array<[Component, number]> = [];
	const binding = await f.bindRows((component, e) => anchors.push([component, e.y]));
	const native = (): boolean => Reflect.get(row, "expanded");
	let height = row.render(80).length;
	row.handleMouse(mouse("click", 1, height)); assert.equal(native(), false, "pending result is not togglable");
	row.updateResult({ content: [{ type: "text", text: "result" }], isError: false });
	height = row.render(80).length;
	const click = mouse("click", 1, height);
	row.handleMouse(click); assert.equal(native(), true); assert.deepEqual(anchors, [[row, 1]], "use row coordinates, not nested-region coordinates");
	assert.equal(row.handleMouse(mouse("click", 1, height, 2)), undefined); assert.equal(native(), true);
	row.handleMouse(click); assert.equal(native(), false); assert.equal(anchors.length, 1);
	row.setExpanded(true); assert.equal(anchors.length, 1, "keyboard changes do not claim the pointer");
	binding.beginMove(); row.handleMouse(mouse("move", 1, height)); binding.endMove();
	assert.ok(row.render(80).some(line => line.includes("\x1b[38;2;112;56;22m")));
	binding.beginMove(); binding.endMove();
	assert.ok(row.render(80).some(line => line.includes("\x1b[38;2;100;50;20m")), "moving onto an unrelated row clears the old highlight");
	const child = f.tool("custom", "interactive", {}, { renderShell: "self", renderCall: () => ({ ...painted("custom action"), handleMouse: () => ({ handled: true }) }) });
	f.chat.addChild(child); child.updateResult({ content: [{ type: "text", text: "result" }], isError: false });
	const result = child.handleMouse(mouse("click", 1, child.render(80).length));
	assert.ok(result?.handled); assert.equal(Reflect.get(child, "expanded"), false, "a child action keeps its click"); assert.equal(anchors.length, 1);
	binding.dispose(); row.setExpanded(false); row.render(80); row.handleMouse(click);
	assert.equal(native(), true, "native result region still toggles after disposal"); assert.equal(anchors.length, 1);
});
test("group and thinking clicks anchor their mounted row, not the member or MouseRegion", async (t) => {
	const f = await fixture(t);
	const a = f.tool("read", "one"), b = f.tool("read", "two"), thought = f.assistant("hidden thought");
	for (const row of [a, b, thought.row]) f.chat.addChild(row);
	const anchors: Array<[Component, number]> = [];
	const binding = await f.bindRows((row, event) => anchors.push([row, event.y]));
	const group = f.chat.children[0]; assert.ok(f.isGroup(group));
	const groupHeight = group.render(80).length;
	assert.equal(group.handleMouse(mouse("click", 0, groupHeight))?.handled, true);
	assert.equal(Reflect.get(a, "expanded"), true); assert.deepEqual(anchors, [[group, 0]]);
	group.setExpanded(false); assert.equal(anchors.length, 1);
	const nativeLines = thought.row.render(80); const y = nativeLines.findIndex(line => line.includes("Thought for") || line.includes("Thinking"));
	assert.ok(y >= 0); const event = mouse("click", y, nativeLines.length);
	const before = thought.row.render(80);
	binding.beginMove(); thought.row.handleMouse(mouse("move", y, before.length)); binding.endMove();
	assert.notDeepEqual(thought.row.render(80), before, "hover brightens the mounted thought only");
	binding.clearHover(); assert.deepEqual(thought.row.render(80), before);
	thought.row.handleMouse(event); assert.deepEqual(anchors, [[group, 0], [thought.row, y]]);
	assert.match(f.plain(thought.row), /hidden thought/);
	thought.row.handleMouse({ ...event, clickCount: 2 }); assert.match(f.plain(thought.row), /hidden thought/);
	assert.equal(Reflect.get(thought.row, "lastMessage"), thought.msg);
});
test("the mounted fullscreen root routes raw moves and a one-cell jitter click through the real layout", async (t) => {
	const f = await fixture(t, true); f.grouping(false);
	const row = f.tool("example", "full", {}, { renderShell: "self", renderCall: () => ({ render: () => ["\x1b[38;2;100;50;20mf-s-title\x1b[39m"], invalidate() {} }),
		renderResult: (_result, options) => ({ render: () => Array.from({ length: options.expanded ? 34 : 1 }, () => "detail"), invalidate() {} }) });
	row.updateResult({ content: [{ type: "text", text: "live" }], isError: false });
	f.chat.addChild(row); f.chat.addChild(f.user("unrelated surface"));
	const nativeMouse = Reflect.get(f.screen, "handleMouseEvent");
	const host = f.bind(), viewport = f.fullscreenView();
	const visible = viewport.layout(), title = visible.findIndex(line => line.includes("f-s-title"));
	assert.ok(title >= 0); assert.notEqual(Reflect.get(f.screen, "handleMouseEvent"), nativeMouse);
	viewport.mouse(35, 3, title); assert.ok(viewport.layout()[title].includes("\x1b[38;2;112;56;22m"));
	viewport.mouse(35, 3, 23); assert.ok(viewport.layout()[title].includes("\x1b[38;2;100;50;20m"), "leaving the target clears the old row");
	viewport.mouse(0, 3, title); viewport.mouse(32, 4, title); viewport.mouse(0, 4, title, true);
	assert.equal(Reflect.get(row, "expanded"), true, "Pi handled one click, not a drag");
	assert.ok(viewport.layout().some(line => line.includes("f-s-title")), "a tall expanded result keeps its header in the actual viewport");
	host.dispose(); assert.equal(Reflect.get(f.screen, "handleMouseEvent"), nativeMouse);
});
test("the mounted document scopes historical, live and special cards; teardown restores insertion order across spacers", async (t) => {
	const f = await fixture(t);
	const a = f.tool("read", "a"), b = f.tool("read", "b"), spacer = new f.Spacer(1), agent = f.tool("Agent", "agent");
	const user = f.user("draft"), other = f.user("outside chat");
	f.pending.addChild(other);
	const original = [user, a, spacer, b, agent];
	for (const row of original) f.chat.addChild(row);
	const nativeRender = user.render, nativeAdd = f.chat.addChild;
	const host = f.bind(); host.track({ type: "session_start" }, f.ctx);
	assert.equal(f.locate(f.screen), f.chat);
	assert.notEqual(user.render, nativeRender);
	assert.match(f.plain(user), /❯.*draft/);
	assert.doesNotMatch(f.plain(other), /❯/);
	assert.equal(f.pending.addChild, nativeAdd, "no Container.prototype or sibling hooks");
	const group = f.chat.children[1]; assert.ok(f.isGroup(group));
	assert.deepEqual(group.getTools(), [a, b]); assert.equal(f.chat.children.at(-1), agent);
	group.setExpanded(true);
	assert.equal(Reflect.get(a, "expanded"), true); assert.equal(Reflect.get(b, "expanded"), true);
	const c = f.tool("read", "c"), d = f.tool("find", "d"); f.chat.addChild(c); f.chat.addChild(d);
	const tail = f.chat.children.at(-1); assert.ok(f.isGroup(tail)); assert.deepEqual(tail.getTools(), [c, d]);
	f.grouping(false); host.refresh(); assert.deepEqual(f.chat.children, [...original, c, d]);
	f.grouping(true); host.refresh(); assert.ok(f.isGroup(f.chat.children[1]));
	host.dispose();
	assert.deepEqual(f.chat.children, [...original, c, d]);
	assert.equal(user.render, nativeRender); assert.equal(f.chat.addChild, nativeAdd);
	assert.doesNotMatch(f.plain(user), /❯/); assert.equal(Object.hasOwn(f.chat, "addChild"), false);
	assert.deepEqual(f.pending.children, [other]);
});
test("a partial bash changing into a file edit leaves its group before rendering; removal and clear release hidden rows", async (t) => {
	const f = await fixture(t); const host = f.bind();
	const first = f.tool("read", "first"), bash = f.tool("bash", "b", {}), last = f.tool("read", "last");
	const nativeUpdate = bash.updateArgs;
	for (const row of [first, bash, last]) f.chat.addChild(row);
	assert.ok(f.isGroup(f.chat.children[0]));
	bash.updateArgs({ command: "echo example > notes.txt" }); // SDK state update only; no command runs.
	assert.deepEqual([...f.chat.children], [first, bash, last]);
	f.chat.removeChild(bash); assert.equal(bash.updateArgs, nativeUpdate);
	const pair = f.chat.children[0]; assert.ok(f.isGroup(pair)); assert.deepEqual(pair.getTools(), [first, last]);
	f.chat.removeChild(first); assert.deepEqual(f.chat.children, [last]);
	const user = f.user("replace history"); const render = user.render; f.chat.addChild(user);
	f.chat.clear(); assert.deepEqual(f.chat.children, []); assert.equal(user.render, render);
	const next = f.tool("read", "next"), end = f.tool("read", "end"); f.chat.addChild(next); f.chat.addChild(end);
	assert.ok(f.isGroup(f.chat.children[0])); host.dispose(); assert.deepEqual(f.chat.children, [next, end]);
});
test("reload hands the root to the new binding; merged thought rows recover their original messages and identities", async (t) => {
	const f = await fixture(t);
	const one = f.assistant("First"), two = f.assistant("Second"), gap = new f.Spacer(1);
	const original = [one.row, gap, two.row]; for (const row of original) f.chat.addChild(row);
	const initial = JSON.stringify([one.msg, two.msg]); const render = one.row.render;
	const old = f.bind(); old.track({ type: "session_start" }, f.ctx);
	assert.deepEqual(f.chat.children, [one.row]); assert.notEqual(Reflect.get(one.row, "lastMessage"), one.msg);
	const latest = f.bind();
	old.dispose(); old.refresh(); assert.deepEqual(f.chat.children, [one.row]);
	assert.notEqual(one.row.render, render, "old shutdown cannot remove the new owner");
	latest.dispose(); assert.deepEqual(f.chat.children, original);
	assert.equal(Reflect.get(one.row, "lastMessage"), one.msg); assert.equal(Reflect.get(two.row, "lastMessage"), two.msg);
	assert.equal(one.row.render, render); assert.equal(JSON.stringify([one.msg, two.msg]), initial);
});
test("mounting the root hides historical and late read images; group expansion and removal preserve native images", async (t) => {
	const f = await fixture(t);
	const drawsImage = await f.kittyImageOutput(); // Inspect SDK output only, never write to a terminal.
	const result = { content: [{ type: "image", mimeType: "image/png",
		data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBp8AAAAASUVORK5CYII=" }], isError: false };
	const history = f.tool("read", "history"), outside = f.tool("read", "outside");
	history.updateResult(result); outside.updateResult(result);
	f.chat.addChild(history); f.pending.addChild(outside);
	assert.equal(drawsImage(history), true, "the native SDK renders the preexisting image");
	const host = f.bind();
	assert.equal(drawsImage(history), false, "mounting a collapsed historical read must hide the image");
	assert.equal(drawsImage(outside), true, "a sibling container's read must remain native");
	const late = f.tool("read", "late"); f.chat.addChild(late);
	late.updateResult(result, true); late.updateResult(result);
	assert.equal(drawsImage(late), false, "a late result must inherit the mounted policy");
	const group = f.chat.children[0]; assert.ok(f.isGroup(group));
	group.setExpanded(true); assert.equal(drawsImage(group), true, "expanded groups retain native image output");
	history.setShowImages(false); late.setShowImages(false);
	assert.equal(drawsImage(group), false, "a settled group must not replay cached graphics after its members disable images");
	history.setShowImages(true); late.setShowImages(true); assert.equal(drawsImage(group), true);
	group.setExpanded(false); assert.equal(drawsImage(group), false); assert.equal(drawsImage(late), false);
	f.chat.removeChild(history); assert.equal(drawsImage(history), true); assert.equal(drawsImage(late), false);
	f.chat.clear(); assert.equal(drawsImage(late), true, "clearing history releases the old row");
	f.chat.addChild(late); assert.equal(drawsImage(late), false);
	host.dispose(); assert.equal(drawsImage(late), true, "shutdown restores even a reattached row");
});
test("Pi's settings selector updates image visibility and width inside an existing group without touching detached dialogs", async (t) => {
	const f = await fixture(t); const drawsImage = await f.kittyImageOutput();
	const result = { content: [{ type: "image", mimeType: "image/png",
		data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jBp8AAAAASUVORK5CYII=" }], isError: false };
	const a = f.tool("read", "a"), b = f.tool("read", "b"), solo = f.tool("read", "solo");
	for (const row of [a, b, solo]) row.updateResult(result);
	for (const row of [a, b, f.user("separate"), solo]) f.chat.addChild(row);
	const host = f.bind(), group = f.chat.children[0]; assert.ok(f.isGroup(group));
	group.setExpanded(true); solo.setExpanded(true);
	assert.equal(drawsImage(group), true);
	const changes: string[] = [];
	const menu = f.imageSettingsMenu(id => changes.push(id));
	const list = menu.getSettingsList();
	const change = (id: string) => { list.selectItem(id); list.handleInput(" "); };
	f.editorSlot.addChild(menu);
	change("show-images");
	assert.equal(drawsImage(solo), false, "Pi still receives the original setting callback");
	assert.equal(drawsImage(group), false, "the same setting reaches children hidden inside the group");
	change("show-images"); assert.equal(drawsImage(group), true);
	change("image-width-cells");
	assert.equal(Reflect.get(solo, "imageWidthCells"), 80);
	assert.equal(Reflect.get(a, "imageWidthCells"), 80); assert.equal(Reflect.get(b, "imageWidthCells"), 80);
	assert.deepEqual(changes, ["show-images", "show-images", "image-width-cells"], "each native callback runs exactly once");
	f.editorSlot.removeChild(menu); change("show-images");
	assert.equal(drawsImage(group), true, "a removed menu cannot affect folded rows");
	f.editorSlot.addChild(menu); host.dispose();
	assert.deepEqual(f.chat.children.filter(row => row === a || row === b), [a, b]);
	change("show-images"); assert.equal(drawsImage(a), true, "after release the native callback still works");
});
test("clearing chat releases pending blink and diff redraws while the root session stays open", async (t) => {
	const f = await fixture(t), session = await f.bindSession();
	const paints = { bash: 0, write: 0 };
	const row = (name: keyof typeof paints, args: Record<string, unknown>) => f.tool(name, `detached-${name}`, args,
		session.resolve(name, () => undefined), { requestRender() { paints[name]++; } } as TUI);
	const bash = row("bash", { command: "echo example" });
	f.chat.addChild(bash); bash.markExecutionStarted(); // renderer state only: no shell command runs
	const write = row("write", { path: "example.opaque", content: "two" });
	f.chat.addChild(write);
	write.updateResult({ isError: false, content: [{ type: "text", text: "Written" }], details: {
		_type: "diff", diff: { added: 1, removed: 1, chars: 6, lines: [
			{ type: "del", oldNum: 1, newNum: null, content: "one" }, { type: "add", oldNum: null, newNum: 1, content: "two" },
		] },
	} });
	write.render(80); // schedule the asynchronous diff layout
	f.chat.clear();
	const before = { ...paints };
	await new Promise<void>(done => setImmediate(done));
	assert.deepEqual(paints, before, "detached rows cannot redraw or enroll themselves for future ticks");
	write.updateResult({ isError: false, content: [{ type: "text", text: "File unchanged" }], details: { _type: "noChange" } });
	assert.doesNotMatch(f.plain(write), /No changes/, "a late SDK update stays inert while detached");
	f.chat.addChild(write);
	assert.match(f.plain(write), /No changes/, "reattaching the same row must rebuild from its latest SDK result");
	session.dispose();
});
test("unrecognized private root shapes disable chat adaptation instead of binding an unrelated overlay", async (t) => {
	const f = await fixture(t);
	assert.equal(f.locate({ children: [f.chat] }), undefined);
	assert.equal(f.locate({ children: Array.from({ length: 7 }, () => new f.Container()) }), undefined);
	assert.equal(f.locate({ getMountedRoots: () => [f.chat] }), undefined);
	assert.equal(Object.hasOwn(f.chat, "addChild"), false);
});
