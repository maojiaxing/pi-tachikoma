/** Focus resync behavior ported from pi-claude-code-ui, with explicit-owner lifecycle coverage. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
	activeThemeName, createFocusResync, requestTerminalColorScheme, startFocusResync, SYSTEM_THEME_NAME, systemThemeAvailable,
} from "../../src/terminal-ui/theme/terminal-theme.ts";

function fixture() {
	const input = new EventEmitter();
	const exit = new EventEmitter();
	const writes: string[] = [];
	let listener: ((data: string) => unknown) | undefined;
	let unsubscribed = 0;
	let clock = 0;
	const ui = {
		onTerminalInput: (fn: (data: string) => unknown) => {
			listener = fn;
			return () => { listener = undefined; unsubscribed++; };
		},
	};
	const io = { input, write: (data: string) => { writes.push(data); } };
	const owner = createFocusResync(io, { now: () => clock, exit });
	return { input, exit, writes, ui, io, owner, key: (data: string) => listener?.(data), unsubscribeCount: () => unsubscribed, advance: (ms: number) => { clock += ms; } };
}

test("construction does not write terminal sequences or install raw-input/exit listeners", () => {
	const { input, exit, writes, owner } = fixture();
	assert.equal(input.listenerCount("data"), 0);
	assert.equal(exit.listenerCount("exit"), 0);
	assert.deepEqual(writes, []);
	owner.dispose();
	assert.deepEqual(writes, []);
});

test("focus-in requests the color scheme while exact focus events never reach the editor", () => {
	const f = fixture();
	let enabled = true;
	f.owner.start(f.ui, () => enabled);
	assert.deepEqual(f.writes, ["\x1b[?1004h"]);
	f.input.emit("data", "\x1b[I");
	assert.deepEqual(f.writes.slice(1), ["\x1b[?996n"], "first event is not lost even with clock=0");
	f.input.emit("data", Buffer.from("\x1b[I"));
	assert.equal(f.writes.length, 2, "bursts are throttled");
	assert.deepEqual(f.key("\x1b[I"), { consume: true });
	assert.deepEqual(f.key("\x1b[O"), { consume: true });
	assert.equal(f.key("a"), undefined);
	assert.equal(f.key("a\x1b[I"), undefined, "normal input with a focus suffix is not consumed wholesale");
	enabled = false;
	f.advance(250);
	f.input.emit("data", "\x1b[I");
	assert.equal(f.writes.length, 2);
	f.owner.dispose();
});

test("requests throttle at 250ms and clock rollback does not freeze resync", () => {
	const f = fixture();
	f.owner.start(f.ui, () => true);
	f.owner.requestTerminalColorScheme();
	f.advance(249);
	requestTerminalColorScheme(f.owner);
	assert.equal(f.writes.length, 2);
	f.advance(1);
	requestTerminalColorScheme(f.owner);
	assert.equal(f.writes.length, 3);
	f.advance(-1);
	requestTerminalColorScheme(f.owner);
	assert.equal(f.writes.length, 4);
	f.owner.dispose();
});

test("repeat start rebinds the UI hook without stacking stdin or exit listeners", () => {
	const f = fixture();
	f.owner.start(f.ui, () => true);
	f.owner.start(f.ui, () => false);
	assert.equal(f.input.listenerCount("data"), 1);
	assert.equal(f.exit.listenerCount("exit"), 1);
	assert.equal(f.unsubscribeCount(), 1);
	f.input.emit("data", "\x1b[I");
	assert.deepEqual(f.writes, ["\x1b[?1004h", "\x1b[?1004h"]);
	f.owner.dispose();
	assert.equal(f.unsubscribeCount(), 2);
});

test("disposal and exit remove only owned hooks and disable focus reporting exactly once", () => {
	const f = fixture();
	const other = () => {};
	f.input.on("data", other);
	f.owner.start(f.ui, () => true);
	f.exit.emit("exit");
	assert.equal(f.input.listenerCount("data"), 1, "unrelated listener survives");
	assert.equal(f.exit.listenerCount("exit"), 0);
	assert.equal(f.key("\x1b[I"), undefined);
	assert.equal(f.writes.at(-1), "\x1b[?1004l");
	const count = f.writes.length;
	f.owner.dispose();
	f.input.emit("data", "\x1b[I");
	assert.equal(f.writes.length, count);
});

test("disposed owners can rebind, and separate terminal owners never mix streams", () => {
	const first = fixture();
	const second = fixture();
	first.owner.start(first.ui, () => true);
	first.owner.dispose();
	first.owner.start(first.ui, () => true);
	second.owner.start(second.ui, () => true);
	first.input.emit("data", "\x1b[I");
	assert.equal(first.writes.at(-1), "\x1b[?996n");
	assert.deepEqual(second.writes, ["\x1b[?1004h"]);
	first.owner.dispose();
	second.owner.dispose();
});

test("headless/getter failures and terminal disappearance degrade without throwing", () => {
	const input = new EventEmitter();
	const owner = createFocusResync({ input, write: () => { throw new Error("terminal gone"); } }, { now: () => 0 });
	assert.doesNotThrow(() => owner.start({ onTerminalInput: () => { throw new Error("headless"); } }, () => true));
	assert.doesNotThrow(() => input.emit("data", "\x1b[I"));
	assert.doesNotThrow(() => owner.dispose());
	assert.equal(activeThemeName({ get theme() { throw new Error("gone"); } }), undefined);
	assert.equal(systemThemeAvailable({ getAllThemes: () => { throw new Error("gone"); } }), false);
});

test("availability uses active theme or named installed themes and tolerates unknown shapes", () => {
	assert.equal(SYSTEM_THEME_NAME, "system");
	assert.equal(activeThemeName({ theme: { name: "dark" } }), "dark");
	assert.equal(activeThemeName({ theme: { name: 42 } }), undefined);
	assert.equal(activeThemeName(undefined), undefined);
	assert.equal(systemThemeAvailable({ theme: { name: "system" } }), true);
	assert.equal(systemThemeAvailable({ getAllThemes: () => [{ name: "dark" }, null, { name: "system" }] }), true);
	assert.equal(systemThemeAvailable({ getAllThemes: () => [{ name: "dark" }] }), false);
	assert.equal(systemThemeAvailable({ getAllThemes: () => "system" }), false);
});

test("activation convenience returns an owner with explicit cleanup", () => {
	const f = fixture();
	const owner = startFocusResync(f.ui, () => true, f.io, { now: () => 0 });
	assert.equal(f.input.listenerCount("data"), 1);
	owner.dispose();
	assert.equal(f.input.listenerCount("data"), 0);
});
