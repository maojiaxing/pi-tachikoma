/** Real-Pi checks for fullscreen-local mouse state and native ScrollView measurement. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createTestHarness } from "../support/harness.mts";

interface Raw { button: number; x: number; y: number; release?: boolean; }
interface RenderRow { render(width: number): readonly string[]; invalidate(): void; }

async function loadRuntime() {
	const harness = createTestHarness();
	const [tui, adapter] = await Promise.all([
		import(harness.moduleUrl("@earendil-works/pi-tui")),
		import(pathToFileURL(join(harness.directory, "src/terminal-ui/pi/fullscreen-pointer.ts")).href),
	]);
	return { harness, tui, adapter };
}

function send(screen: object, raw: Raw): unknown {
	const handle = Reflect.get(screen, "handleMouseEvent");
	assert.equal(typeof handle, "function");
	return Reflect.apply(handle as (...args: unknown[]) => unknown, screen, [raw]);
}

function primaryView(screen: object): object {
	const get = Reflect.get(screen, "getPrimaryScrollView");
	assert.equal(typeof get, "function");
	return Reflect.apply(get as (...args: unknown[]) => unknown, screen, []) as object;
}

function update(screen: object): void {
	const render = Reflect.get(screen, "doRender");
	assert.equal(typeof render, "function");
	Reflect.apply(render as (...args: unknown[]) => unknown, screen, []);
}

test("two actual fullscreen renderers keep interleaved click slop isolated", async (t) => {
	const { harness, tui, adapter } = await loadRuntime();
	t.after(() => harness.dispose());
	const terminal = { columns: 80, rows: 24, write() {} };
	const first = new tui.TuiAltScreen(terminal, false);
	const second = new tui.TuiAltScreen(terminal, false);
	const seenFirst: Raw[] = [], seenSecond: Raw[] = [];
	const nativeFirst = (raw: Raw) => { seenFirst.push({ ...raw }); return raw; };
	const nativeSecond = (raw: Raw) => { seenSecond.push({ ...raw }); return raw; };
	Reflect.set(first, "handleMouseEvent", nativeFirst);
	Reflect.set(second, "handleMouseEvent", nativeSecond);
	const order: string[] = [];
	const firstBinding = adapter.bindFullscreenPointer(first, {
		beforeMove() { order.push("before"); },
		afterMove() { order.push("after"); },
		hoverExit() { order.push("exit"); },
	});
	const secondBinding = adapter.bindFullscreenPointer(second);
	assert.ok(firstBinding); assert.ok(secondBinding);
	t.after(() => { firstBinding.dispose(); secondBinding.dispose(); });

	send(first, { button: 0, x: 10, y: 4 });
	send(second, { button: 0, x: 30, y: 8 });
	send(first, { button: 32, x: 11, y: 4 }); // within one cell: dropped only for the first screen
	send(second, { button: 32, x: 33, y: 8 }); // real drag: native selection receives it
	send(first, { button: 0, x: 11, y: 4, release: true }); // release snaps to its own press
	send(second, { button: 0, x: 33, y: 8, release: true }); // drag stays at the pointer

	assert.deepEqual(seenFirst, [
		{ button: 0, x: 10, y: 4 },
		{ button: 0, x: 10, y: 4, release: true },
	]);
	assert.deepEqual(seenSecond, [
		{ button: 0, x: 30, y: 8 },
		{ button: 32, x: 33, y: 8 },
		{ button: 0, x: 33, y: 8, release: true },
	]);
	assert.deepEqual(order, []);
	send(first, { button: 35, x: 11, y: 4 });
	assert.deepEqual(order, ["before", "after"]);
	const input = Reflect.get(first, "handleViewportInput");
	assert.equal(typeof input, "function");
	Reflect.apply(input as (...args: unknown[]) => unknown, first, ["\x1b[O"]);
	assert.deepEqual(order, ["before", "after", "exit"]);
	const installedHandler = Reflect.get(first, "handleMouseEvent");
	let laterCalls = 0;
	const laterWrapper = function (this: object, raw: Raw) {
		laterCalls++;
		return Reflect.apply(installedHandler as (...args: unknown[]) => unknown, this, [raw]);
	};
	Reflect.set(first, "handleMouseEvent", laterWrapper);
	send(first, { button: 35, x: 12, y: 4 });
	assert.equal(laterCalls, 1);
	firstBinding.dispose();
	secondBinding.dispose();
	assert.equal(Reflect.get(first, "handleMouseEvent"), laterWrapper, "disposing preserves a later instance wrapper");
	assert.equal(Reflect.get(second, "handleMouseEvent"), nativeSecond, "the untouched instance method is restored");
	assert.deepEqual(order, ["before", "after", "exit", "before", "after", "exit"]);
});

test("real Pi keeps far motion as native text selection while slop only drops near motion", async (t) => {
	const { harness, tui, adapter } = await loadRuntime();
	t.after(() => harness.dispose());
	const terminal = { columns: 12, rows: 4, write() {} };
	const near = new tui.TuiAltScreen(terminal, false);
	Reflect.set(near, "previousScreen", ["abcdef"]);
	const nearBinding = adapter.bindFullscreenPointer(near);
	assert.ok(nearBinding);
	t.after(() => nearBinding.dispose());
	send(near, { button: 0, x: 1, y: 0 });
	assert.equal(send(near, { button: 32, x: 2, y: 0 }), undefined, "one-cell motion is dropped before native selection");
	assert.equal(send(near, { button: 0, x: 2, y: 0, release: true }), undefined);
	assert.equal(Reflect.apply(Reflect.get(near, "getActiveSelectionText") as (...args: unknown[]) => unknown, near, []), undefined);

	const native = new tui.TuiAltScreen(terminal, false);
	const bound = new tui.TuiAltScreen(terminal, false);
	Reflect.set(native, "previousScreen", ["abcdef"]);
	Reflect.set(bound, "previousScreen", ["abcdef"]);
	const boundBinding = adapter.bindFullscreenPointer(bound);
	assert.ok(boundBinding);
	t.after(() => boundBinding.dispose());
	for (const screen of [native, bound]) {
		send(screen, { button: 0, x: 1, y: 0 });
		send(screen, { button: 32, x: 4, y: 0 });
		send(screen, { button: 0, x: 4, y: 0, release: true });
	}
	const nativeText = Reflect.apply(Reflect.get(native, "getActiveSelectionText") as (...args: unknown[]) => unknown, native, []);
	const boundText = Reflect.apply(Reflect.get(bound, "getActiveSelectionText") as (...args: unknown[]) => unknown, bound, []);
	assert.equal(typeof nativeText, "string");
	assert.notEqual(nativeText, "");
	assert.equal(boundText, nativeText, "the adapter preserves native drag-selection output");
	assert.equal(Reflect.get(native, "selectionDragged"), true);
	assert.equal(Reflect.get(bound, "selectionDragged"), true);
});

test("expansion uses Pi's measured row height and never renders a removed row", async (t) => {
	const { harness, tui, adapter } = await loadRuntime();
	t.after(() => harness.dispose());
	const terminal = { columns: 24, rows: 5, write() {} };
	const screen = new tui.TuiAltScreen(terminal, false);
	Reflect.set(screen, "altScreenActive", true);
	let rowHeight = 2;
	let rowRenders = 0;
	const row: RenderRow = {
		render: () => { rowRenders++; return Array.from({ length: rowHeight }, (_, i) => `row ${i}`); },
		invalidate() {},
	};
	let attached = true;
	const document = {
		render(width: number) {
			const prefix = Array.from({ length: 8 }, (_, i) => `prefix ${i}`);
			return attached ? [...prefix, ...row.render(width)] : prefix;
		},
		invalidate() {},
	};
	const view = new tui.ScrollView(document, { follow: "end", primary: true });
	screen.setLayoutRoot(view);
	update(screen);
	assert.equal(Reflect.get(view, "scrollTop"), 5);
	assert.equal(Reflect.get(view, "isFollowingEnd"), true);
	const originalScrollToEnd = Reflect.get(view, "scrollToEnd");
	const originalRowRender = row.render;
	const scrollCalls: unknown[][] = [];
	const nativeScrollTo = Reflect.get(view, "scrollTo");
	Reflect.set(view, "scrollTo", function (this: object, ...args: unknown[]) {
		scrollCalls.push(args);
		return Reflect.apply(nativeScrollTo as (...args: unknown[]) => unknown, this, args);
	});
	const binding = adapter.bindFullscreenPointer(screen);
	assert.ok(binding);
	t.after(() => binding.dispose());
	const beforeRenderCount = rowRenders;
	binding.beforeExpand(row as never, {
		type: "click", button: "left", x: 0, y: 0, screenX: 0, screenY: 3,
		width: 24, height: 5, shift: false, alt: false, ctrl: false,
	} as never);
	assert.equal(Object.hasOwn(row, "render"), true, "measurement observer is instance-owned");
	assert.equal(Object.hasOwn(view, "updateLayout"), true, "viewport observer is instance-owned");
	rowHeight = 8;
	row.invalidate();
	Reflect.set(screen, "contentChanged", true);
	update(screen);
	assert.equal(rowRenders, beforeRenderCount + 1, "only Pi's layout pass renders the row");
	assert.equal(Reflect.get(view, "scrollTop"), 8, "overflow reveals the expanded row without scrolling past its heading");
	assert.deepEqual(scrollCalls, [[5, { disableFollow: true }], [8]]);
	assert.equal(Reflect.get(row, "render"), originalRowRender, "measurement wrapper is restored after layout");
	assert.equal(Object.hasOwn(view, "updateLayout"), false, "viewport wrapper is restored after layout");
	assert.equal(Reflect.get(view, "scrollToEnd"), originalScrollToEnd, "native scrollToEnd ownership is unchanged");
	binding.dispose();
	assert.equal(Reflect.get(view, "scrollToEnd"), originalScrollToEnd);
});

test("removed rows are neither re-rendered nor used to move the viewport", async (t) => {
	const { harness, tui, adapter } = await loadRuntime();
	t.after(() => harness.dispose());
	const terminal = { columns: 24, rows: 5, write() {} };
	const screen = new tui.TuiAltScreen(terminal, false);
	Reflect.set(screen, "altScreenActive", true);
	let rowRenders = 0;
	const row: RenderRow = {
		render: () => { rowRenders++; return ["collapsed", "row"]; },
		invalidate() {},
	};
	let attached = true;
	const document = {
		render(width: number) {
			const prefix = Array.from({ length: 8 }, (_, i) => `prefix ${i}`);
			return attached ? [...prefix, ...row.render(width)] : prefix;
		},
		invalidate() {},
	};
	const view = new tui.ScrollView(document, { follow: "end", primary: true });
	screen.setLayoutRoot(view);
	update(screen);
	const originalRowRender = row.render;
	const binding = adapter.bindFullscreenPointer(screen);
	assert.ok(binding);
	t.after(() => binding.dispose());
	binding.beforeExpand(row as never, {
		type: "click", button: "left", x: 0, y: 0, screenX: 0, screenY: 3,
		width: 24, height: 5, shift: false, alt: false, ctrl: false,
	} as never);
	const renderedBeforeRemoval = rowRenders;
	const topBeforeRemoval = Reflect.get(view, "scrollTop");
	const scrollTo = Reflect.get(view, "scrollTo");
	const calls: unknown[][] = [];
	Reflect.set(view, "scrollTo", function (this: object, ...args: unknown[]) {
		calls.push(args);
		return Reflect.apply(scrollTo as (...args: unknown[]) => unknown, this, args);
	});
	attached = false;
	Reflect.set(screen, "contentChanged", true);
	update(screen);
	assert.equal(rowRenders, renderedBeforeRemoval, "a detached row must not be rendered as part of reveal");
	assert.equal(Reflect.get(view, "scrollTop"), 3, "native layout clamps the viewport; the adapter performs no reveal scroll");
	assert.deepEqual(calls, []);
	assert.equal(Reflect.get(row, "render"), originalRowRender);
	assert.equal(Object.hasOwn(view, "updateLayout"), false);
	assert.equal(Reflect.get(view, "scrollToEnd") instanceof Function, true);
});

test("later row and viewport wrappers remain owned by their installers", async (t) => {
	const { harness, tui, adapter } = await loadRuntime();
	t.after(() => harness.dispose());
	const terminal = { columns: 24, rows: 5, write() {} };
	const screen = new tui.TuiAltScreen(terminal, false);
	Reflect.set(screen, "altScreenActive", true);
	let rowRenders = 0;
	const row: RenderRow = { render: () => { rowRenders++; return ["row", "detail"]; }, invalidate() {} };
	const view = new tui.ScrollView(row, { follow: "end", primary: true });
	screen.setLayoutRoot(view);
	update(screen);
	const originalRender = row.render;
	const originalScrollToEnd = Reflect.get(view, "scrollToEnd");
	const binding = adapter.bindFullscreenPointer(screen);
	assert.ok(binding);
	t.after(() => binding.dispose());
	binding.beforeExpand(row as never, {
		type: "click", button: "left", x: 0, y: 0, screenX: 0, screenY: 0,
		width: 24, height: 5, shift: false, alt: false, ctrl: false,
	} as never);
	const pointerRender = Reflect.get(row, "render") as (width: number) => readonly string[];
	const pointerUpdateLayout = Reflect.get(view, "updateLayout") as (...args: unknown[]) => unknown;
	let lateRenderCalls = 0, lateLayoutCalls = 0;
	const laterRender = function (this: object, width: number) {
		lateRenderCalls++;
		return Reflect.apply(pointerRender, this, [width]);
	};
	const laterUpdateLayout = function (this: object, ...args: unknown[]) {
		lateLayoutCalls++;
		return Reflect.apply(pointerUpdateLayout, this, args);
	};
	Reflect.set(row, "render", laterRender);
	Reflect.set(view, "updateLayout", laterUpdateLayout);
	Reflect.set(screen, "contentChanged", true);
	update(screen);
	assert.ok(rowRenders > 1, "Pi measured the expanded row normally");
	assert.equal(lateRenderCalls, 1);
	assert.equal(lateLayoutCalls, 1);
	assert.equal(Reflect.get(row, "render"), laterRender);
	assert.equal(Reflect.get(view, "updateLayout"), laterUpdateLayout);
	binding.dispose();
	assert.equal(Reflect.get(row, "render"), laterRender);
	assert.equal(Reflect.get(view, "updateLayout"), laterUpdateLayout);
	assert.equal(Reflect.get(view, "scrollToEnd"), originalScrollToEnd);
	assert.equal(Reflect.get(row, "render") instanceof Function, true);
	assert.equal(originalRender instanceof Function, true);
});

test("focus loss clears pending instance wrappers and exits hover", async (t) => {
	const { harness, tui, adapter } = await loadRuntime();
	t.after(() => harness.dispose());
	const terminal = { columns: 24, rows: 5, write() {} };
	const screen = new tui.TuiAltScreen(terminal, false);
	Reflect.set(screen, "altScreenActive", true);
	const row: RenderRow = { render: () => ["row"], invalidate() {} };
	const view = new tui.ScrollView(row, { follow: "end", primary: true });
	screen.setLayoutRoot(view);
	update(screen);
	const originalRowRender = row.render;
	let exits = 0;
	const binding = adapter.bindFullscreenPointer(screen, { hoverExit() { exits++; } });
	assert.ok(binding);
	binding.beforeExpand(row as never, {
		type: "click", button: "left", x: 0, y: 0, screenX: 0, screenY: 0,
		width: 24, height: 5, shift: false, alt: false, ctrl: false,
	} as never);
	assert.equal(Object.hasOwn(row, "render"), true);
	assert.equal(Object.hasOwn(view, "updateLayout"), true);
	const input = Reflect.get(screen, "handleViewportInput");
	Reflect.apply(input as (...args: unknown[]) => unknown, screen, ["\x1b[O"]);
	assert.equal(exits, 1);
	assert.equal(Reflect.get(row, "render"), originalRowRender);
	assert.equal(Object.hasOwn(view, "updateLayout"), false);
	binding.dispose();
	assert.equal(exits, 2, "binding disposal is also an unconditional hover exit");
	assert.equal(Reflect.get(view, "scrollToEnd") instanceof Function, true);
});
