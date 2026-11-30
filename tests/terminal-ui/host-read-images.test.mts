/** Native Image/ToolExecutionComponent boundaries; no real Kitty or iTerm2 terminal is contacted. */
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import type { Component } from "@earendil-works/pi-tui";
import { createTestHarness } from "../support/harness.mts";

/** A valid transparent PNG with enough pixels to exercise native responsive geometry. */
function png(width = 640, height = 320): string {
	function chunk(type: string, data: Buffer): Buffer {
		const kind = Buffer.from(type); const payload = Buffer.concat([kind, data]);
		let crc = 0xffffffff;
		for (const byte of payload) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? crc >>> 1 ^ 0xedb88320 : crc >>> 1; }
		const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
		const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
		return Buffer.concat([length, payload, checksum]);
	}
	const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.alloc((width * 4 + 1) * height))), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
const IMAGE_DATA = png();
const RESULT = Object.freeze({ content: Object.freeze([Object.freeze({ type: "text", text: "Read image result" }), Object.freeze({ type: "image", data: IMAGE_DATA, mimeType: "image/png" })]), details: Object.freeze({ path: "image.png", untouched: true }), isError: false });

async function fixture(t: TestContext) {
	const harness = createTestHarness(); t.after(() => harness.dispose());
	const [tui, pi, theme, adapter, terminalImage, child] = await Promise.all([
		import(harness.moduleUrl("@earendil-works/pi-tui")), import(harness.moduleUrl("@earendil-works/pi-coding-agent")),
		import(new URL("modes/interactive/theme/theme.js", harness.moduleUrl("@earendil-works/pi-coding-agent")).href),
		import(pathToFileURL(join(harness.directory, "src", "terminal-ui", "pi", "read-images.ts")).href),
		import(new URL("terminal-image.js", harness.moduleUrl("@earendil-works/pi-tui")).href),
		import(pathToFileURL(join(harness.directory, "src", "shared", "child-session-context.ts")).href),
	]);
	const previous = tui.getCapabilities(); const cellDimensions = tui.getCellDimensions();
	t.after(() => { tui.setCapabilities(previous); tui.setCellDimensions(cellDimensions); });
	tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false }); tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
	theme.initTheme("dark", false);
	const screen = { requestRender() {}, terminal: { columns: 100, rows: 40 } };
	const releases: Array<() => void> = [];
	t.after(() => { for (const release of releases.reverse()) release(); });
	return {
		...tui, screen,
		row(name = "read", options: Record<string, unknown> = {}, definition?: unknown) { return new pi.ToolExecutionComponent(name, `tool-${name}`, { path: "image.png" }, options, definition, screen, harness.directory); },
		bind(row: Component) { const release = adapter.bindReadImages(row); if (release) releases.push(release); return release; },
		images: (row: object): Component[] => Reflect.get(row, "imageComponents"),
		spacers: (row: object): Component[] => Reflect.get(row, "imageSpacers"),
		hasImage(lines: readonly string[]): boolean { return lines.some((line) => terminalImage.isImageLine(line)); },
		extent(lines: readonly string[]): { columns: number; rows: number } | undefined {
			for (const line of lines) { const extent = terminalImage.getImageLineExtent(line); if (extent) return { columns: extent.endCol - extent.startCol, rows: extent.lastRow - extent.firstRow + 1 }; }
			return undefined;
		},
		plain(lines: readonly string[]): string { return lines.join("\n").replace(/\x1b\[[0-9;]*m/g, ""); },
		async reloadBind(row: Component) {
			const entry = harness.copyExtension("read-images-reloaded.ts", "context-meter.ts");
			const reloaded = await import(new URL("../src/terminal-ui/pi/read-images.ts", entry).href);
			const release = reloaded.bindReadImages(row); if (release) releases.push(release); return release;
		},
		runInChildSessionContext: child.runInChildSessionContext as <Result>(run: () => Promise<Result>) => Promise<Result>,
	};
}

test("historical read images hide while collapsed, expand responsively and reuse native image/cache/ID", async (t) => {
	const f = await fixture(t); const row = f.row(); row.updateResult(RESULT);
	const image = f.images(row)[0]; const spacer = f.spacers(row)[0];
	const render = image.render; const descriptor = Object.getOwnPropertyDescriptor(image, "render");
	const nativeUpdate = Reflect.get(row, "updateDisplay");
	assert.equal(f.hasImage(row.render(80)), true, "native collapsed read displays the image before binding");
	const id = Reflect.get(image, "getImageId").call(image);
	const release = f.bind(row); assert.ok(release);
	assert.equal(f.hasImage(row.render(80)), false);
	assert.deepEqual(image.render(80), []); assert.deepEqual(spacer.render(80), []);
	assert.equal(Reflect.get(row, "result"), RESULT); assert.equal(Reflect.get(row, "showImages"), true);
	row.setExpanded(true);
	assert.equal(f.images(row)[0], image); assert.equal(f.spacers(row).length, 1);
	const narrow = f.extent(row.render(20)); const wide = f.extent(row.render(100));
	assert.ok(narrow && wide); assert.ok(narrow.columns <= 18); assert.ok(wide.columns > narrow.columns);
	assert.equal(Reflect.get(image, "getImageId").call(image), id, "SDK retains its image ID across collapse/resize");
	row.setExpanded(false); assert.equal(f.hasImage(row.render(100)), false);
	release();
	assert.equal(image.render, render); assert.deepEqual(Object.getOwnPropertyDescriptor(image, "render"), descriptor);
	assert.equal(Reflect.get(row, "updateDisplay"), nativeUpdate);
	assert.equal(f.hasImage(row.render(100)), true, "release restores the original native collapsed behavior");
});

test("an initially empty read row hides late/partial/final images without changing result content or details", async (t) => {
	const f = await fixture(t); const row = f.row(); assert.ok(f.bind(row));
	row.updateResult(RESULT, true); assert.equal(f.hasImage(row.render(80)), false);
	const image = f.images(row)[0];
	row.updateResult(RESULT, false); assert.equal(f.images(row)[0], image); assert.equal(f.hasImage(row.render(80)), false);
	row.invalidate(); row.updateArgs({ path: "other.png" }); row.setArgsComplete();
	assert.equal(f.hasImage(row.render(80)), false);
	assert.equal(Reflect.get(row, "result"), RESULT); assert.equal(Reflect.get(row, "result").content, RESULT.content); assert.equal(Reflect.get(row, "result").details, RESULT.details);
	row.setExpanded(true); assert.equal(f.hasImage(row.render(80)), true);
});

test("expanded reads obey host showImages and preserve the SDK's existing capability fallback", async (t) => {
	const f = await fixture(t); const row = f.row("read", { showImages: false }); assert.ok(f.bind(row));
	row.updateResult(RESULT); row.setExpanded(true);
	assert.equal(f.hasImage(row.render(80)), false); assert.match(f.plain(row.render(80)), /image\/png/i);
	assert.equal(Reflect.get(row, "showImages"), false); assert.equal(f.images(row).length, 0);
	row.setShowImages(true); assert.equal(f.hasImage(row.render(80)), true);
	row.setShowImages(false); assert.equal(f.hasImage(row.render(80)), false); assert.match(f.plain(row.render(80)), /image\/png/i);
	f.setCapabilities({ images: null, trueColor: true, hyperlinks: false }); row.setShowImages(true);
	assert.equal(f.hasImage(row.render(80)), false); assert.match(f.plain(row.render(80)), /image\/png/i);
	row.setExpanded(false); assert.match(f.plain(row.render(80)), /image\/png/i, "the existing text fallback remains usable while collapsed");
});

test("only exact native read rows are adapted; other image tools and plain components are independent", async (t) => {
	const f = await fixture(t); const read = f.row(); const write = f.row("write"); const custom = f.row("mcp__server__read");
	const prototype = Object.getPrototypeOf(read); const update = Reflect.get(prototype, "updateDisplay");
	for (const row of [read, write, custom]) row.updateResult(RESULT);
	assert.ok(f.bind(read)); assert.equal(f.bind(write), undefined); assert.equal(f.bind(custom), undefined);
	assert.equal(f.bind(new f.Text("read", 0, 0)), undefined);
	assert.equal(f.hasImage(read.render(80)), false); assert.equal(f.hasImage(write.render(80)), true); assert.equal(f.hasImage(custom.render(80)), true);
	assert.equal(Reflect.get(prototype, "updateDisplay"), update);
});


test("both SDK renderer shells hide only native images/spacers and leave custom renderer content alone", async (t) => {
	const f = await fixture(t);
	for (const renderShell of ["default", "self"]) {
		const customImage = new f.Image(IMAGE_DATA, "image/png", { fallbackColor: (text: string) => text });
		const definition = { renderShell, renderCall: () => new f.Text("Read image.png", 0, 0), renderResult: () => customImage };
		const row = f.row("read", {}, definition); row.updateResult(RESULT);
		const image = f.images(row)[0]; const source = Reflect.get(row, "imageSources")[0];
		const release = f.bind(row); assert.ok(release);
		assert.deepEqual(image.render(80), []);
		assert.equal(f.hasImage(row.render(80)), true, "the custom renderer's image is outside native read image ownership");
		row.setExpanded(true); assert.equal(f.hasImage(image.render(80)), true);
		assert.equal(f.images(row)[0], image); assert.deepEqual(Reflect.get(row, "imageSources")[0], source);
		release(); assert.equal(f.hasImage(image.render(80)), true);
	}
});

test("native cached image arrays survive repeated collapse/expand and host image width changes follow SDK rules", async (t) => {
	const f = await fixture(t); const row = f.row("read", { imageWidthCells: 40 }); row.updateResult(RESULT); assert.ok(f.bind(row));
	row.setExpanded(true); const image = f.images(row)[0]; const lines = image.render(80);
	for (let i = 0; i < 10; i++) {
		row.setExpanded(false); assert.deepEqual(image.render(80), []);
		row.setExpanded(true); assert.equal(f.images(row)[0], image); assert.equal(image.render(80), lines, "keep the SDK's cached encoded output");
	}
	assert.ok(f.extent(row.render(80))!.columns <= 40);
	row.setImageWidthCells(15); const changed = f.images(row)[0];
	assert.notEqual(changed, image, "the native width option controls SDK image recreation");
	assert.ok(f.extent(row.render(80))!.columns <= 15);
	assert.equal(image.render, f.Image.prototype.render, "a detached old image's owned wrapper is released");
	row.setExpanded(false); assert.equal(f.hasImage(row.render(80)), false);
});

test("SDK iTerm2 output and unsupported-image fallback remain native on expansion", async (t) => {
	const f = await fixture(t); f.setCapabilities({ images: "iterm2", trueColor: true, hyperlinks: false });
	const row = f.row(); row.updateResult(RESULT); assert.ok(f.bind(row));
	assert.equal(f.hasImage(row.render(80)), false);
	row.setExpanded(true);
	assert.ok(row.render(80).some((line: string) => line.includes("\x1b]1337;File=")));
	assert.ok(f.extent(row.render(24))!.columns <= 22);
	// An Image leaf already present when capabilities change must retain its SDK fallback,
	// rather than the binding inventing a protocol or fallback string.
	f.setCapabilities({ images: null, trueColor: true, hyperlinks: false });
	const image = f.images(row)[0]; image.invalidate();
	assert.match(f.plain(image.render(24)), /image/i);
	assert.equal(f.hasImage(image.render(24)), false);
});

test("release preserves later instance wrappers and late native result updates return to ordinary SDK behavior", async (t) => {
	const f = await fixture(t); const row = f.row(); row.updateResult(RESULT);
	const image = f.images(row)[0]; const native = image.render;
	const release = f.bind(row); assert.ok(release);
	const saved = image.render;
	const later = function (this: Component, width: number) { return saved.call(this, width); };
	image.render = later;
	const display = Reflect.get(row, "updateDisplay");
	const laterDisplay = function (this: object) { return Reflect.apply(display, this, []); };
	Reflect.set(row, "updateDisplay", laterDisplay);
	release(); release();
	assert.equal(image.render, later); assert.equal(Reflect.get(row, "updateDisplay"), laterDisplay);
	assert.notEqual(image.render, native); assert.equal(f.hasImage(row.render(80)), true);
	row.updateResult({ ...RESULT, details: { newer: true } });
	assert.equal(f.hasImage(row.render(80)), true);
});

test("duplicate and independently reloaded bindings share one policy until the final release", async (t) => {
	const f = await fixture(t); const row = f.row(); row.updateResult(RESULT);
	const native = Reflect.get(row, "updateDisplay"); const first = f.bind(row); assert.ok(first);
	const wrapped = Reflect.get(row, "updateDisplay"); const second = await f.reloadBind(row); assert.ok(second);
	assert.equal(Reflect.get(row, "updateDisplay"), wrapped);
	first(); assert.equal(f.hasImage(row.render(80)), false);
	second(); assert.equal(Reflect.get(row, "updateDisplay"), native); assert.equal(f.hasImage(row.render(80)), true);
	assert.equal(Object.getOwnPropertyDescriptor(row, Symbol.for("pi.cockpit.read-images.v1")), undefined);
});

test("children, frozen tool rows and text-shaped read impostors never receive an image policy", async (t) => {
	const f = await fixture(t); const row = f.row(); row.updateResult(RESULT);
	const display = Reflect.get(row, "updateDisplay");
	await f.runInChildSessionContext(async () => { assert.equal(f.bind(row), undefined); });
	assert.equal(Reflect.get(row, "updateDisplay"), display); assert.equal(f.hasImage(row.render(80)), true);
	const fake = Object.assign(new f.Text("ordinary custom read", 0, 0), { toolName: "read", toolCallId: "fake" });
	assert.equal(f.bind(fake), undefined);
	const frozen = f.row(); Object.freeze(frozen); assert.equal(f.bind(frozen), undefined);
});
