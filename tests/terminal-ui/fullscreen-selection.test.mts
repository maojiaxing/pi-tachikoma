/** Exercise selection reconstruction in Pi's renderer without touching a real clipboard or terminal. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { TUI } from "@earendil-works/pi-tui";
import { selectionWithoutChrome } from "../../src/terminal-ui/interaction/selection.ts";
import { copySkip, COPY_DROP_LINE, sliceByColumn, stripAnsi, visibleWidth } from "../../src/terminal-ui/render/text.ts";
import { createTestHarness } from "../support/harness.mts";

test("copy removes partial gutters, not adjacent double-width characters or emoji", () => {
	const line = `${copySkip("123 │ ")}中文 🙂 end`;
	const start = 3, end = visibleWidth(line) - 4;
	const original = stripAnsi(sliceByColumn(line, start, end - start, true)).trimEnd();
	assert.equal(selectionWithoutChrome(original, [{ line, start, end }]), "中文 🙂");
	assert.equal(selectionWithoutChrome("another extension", [{ line, start, end }]), "another extension");
	assert.equal(selectionWithoutChrome("123", [{ line, start: 0, end: 3 }]), "123", "a chrome-only selection keeps its native fallback");
});
test("actual fullscreen proxy and selection methods: only the mounted renderer loses chrome, across renderer switches and reload", async (t) => {
	const h = createTestHarness(); t.after(() => h.dispose());
	const [tui, adapter, reference] = await Promise.all([import(h.moduleUrl("@earendil-works/pi-tui")),
		import(pathToFileURL(join(h.directory, "src/terminal-ui/pi/fullscreen.ts")).href),
		import(new URL("modes/interactive/tui-renderer.js", h.moduleUrl("@earendil-works/pi-coding-agent")).href)]);
	const terminal = { columns: 80, rows: 24, write() { assert.fail("this test must not write to the terminal"); } };
	const a = new tui.TuiAltScreen(terminal, false), b = new tui.TuiAltScreen(terminal, false);
	const main = new tui.TuiMainScreen(terminal, false);
	let active: TUI = a;
	const proxy = reference.createInteractiveTuiReference(() => active);
	const line = `${copySkip(" ❯ ")}图🙂 example`;
	const lines = [line, `${COPY_DROP_LINE}────`, `${copySkip("   ")}last`];
	function select(screen: object, output: string[]) {
		Reflect.set(screen, "previousScreen", output);
		Reflect.set(screen, "selectionAnchor", { row: 0, col: 0 });
		Reflect.set(screen, "selectionFocus", { row: output.length - 1, col: visibleWidth(output.at(-1)!), boundary: true });
		return Reflect.get(screen, "getActiveSelectionText").call(screen) as string;
	}
	assert.equal(adapter.currentRenderer(proxy), a);
	assert.equal(adapter.currentRenderer(a), a);
	const original = a.getActiveSelectionText;
	const baseline = select(a, lines);
	assert.match(baseline, /❯/); assert.match(baseline, /────/);
	const first = adapter.followFullscreenRenderer(); t.after(() => first.dispose()); first.sync(proxy);
	assert.equal(select(a, lines), "图🙂 example\nlast");
	assert.equal(Object.hasOwn(a, "getSelectionColumns"), false, "temporary recorder is always removed");
	assert.equal(select(b, lines), baseline, "unmounted or child renderer remains native");
	assert.equal(select(a, ["内🙂 unchanged"]), "内🙂 unchanged");
	active = main; first.sync(proxy);
	assert.equal(a.getActiveSelectionText, original);
	assert.equal(select(a, lines), baseline);
	assert.equal(Object.hasOwn(main, "getActiveSelectionText"), false);
	active = b; first.sync(proxy); assert.equal(select(b, lines), "图🙂 example\nlast");
	const next = adapter.followFullscreenRenderer(); t.after(() => next.dispose()); next.sync(proxy);
	first.dispose(); assert.equal(select(b, lines), "图🙂 example\nlast", "old shutdown cannot undo the new binding");
	next.dispose(); assert.equal(select(b, lines), baseline); assert.equal(Object.hasOwn(b, "getActiveSelectionText"), false);
});
