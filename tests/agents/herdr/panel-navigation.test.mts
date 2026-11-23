/** Public Herdr command contracts: fullscreen panel navigation without tabs, splits or agent termination. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";

async function navigationFixture() {
	let paneSnapshots: Array<{ pane: string; terminal: string | null; zoomed: boolean; tab: string; focused?: boolean }> = [];
	let focusSnapshot: { pane: string | null; terminal?: string; shown?: string | null } | null = null;
	let terminalSnapshots: Array<{ address: string; parent: string | null; state: string; labels?: Record<string, string> }> = [];
	const commands: Array<{ name: string; arguments: Record<string, unknown> }> = [];
	const source = readFileSync(new URL("../../../herdr/panel.js", import.meta.url), "utf8");
	const interfaceSource = source.replace(/^import .* from "herdr";\r?\n/m, "").replaceAll("export function", "function");
	const navigation = new Function("run", "panes", "terminals", "focused", `${interfaceSource}; return { openAgentPanel, restoreAgentPanel };`)(
		(name: string, argumentsObject: Record<string, unknown>) => commands.push({ name, arguments: argumentsObject }),
		() => paneSnapshots,
		() => terminalSnapshots,
		() => focusSnapshot,
	) as { openAgentPanel(address: string, pane?: string): boolean; restoreAgentPanel(pane: string): boolean };
	return { navigation, commands,
		setFocus(value: typeof focusSnapshot) { focusSnapshot = value; },
		setPanes(value: typeof paneSnapshots) { paneSnapshots = value; },
		setTerminals(value: typeof terminalSnapshots) { terminalSnapshots = value; },
	};
}

test("sidebar switches background children into the ancestor panel and ensures fullscreen on every selection", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([{ pane: "parent-pane", terminal: "t1", zoomed: false, tab: "parent-tab" }]);
	fixture.setTerminals([{ address: "t1", parent: null, state: "live" }, { address: "t2", parent: "t1", state: "live" }, { address: "t3", parent: "t1", state: "live" }]);
	assert.equal(fixture.navigation.openAgentPanel("t2"), true);
	assert.deepEqual(fixture.commands, [
		{ name: "pane.zoom", arguments: { pane: "parent-pane" } },
		{ name: "terminal.show", arguments: { pane: "parent-pane", terminal: "t2" } },
	]);
	fixture.setPanes([{ pane: "parent-pane", terminal: "t1", zoomed: true, tab: "parent-tab" }]);
	assert.equal(fixture.navigation.openAgentPanel("t3"), true);
	assert.deepEqual(fixture.commands.at(-1), { name: "terminal.show", arguments: { pane: "parent-pane", terminal: "t3" } });
	assert.equal(fixture.commands.filter(({ name }) => name === "pane.zoom").length, 1, "selecting another child must not toggle fullscreen off");
});

test("existing and remotely qualified panels are explicitly focused and fullscreen, never duplicated", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([{ pane: "machine/pane", terminal: "machine/t2", zoomed: false, tab: "machine/tab" }]);
	fixture.setTerminals([{ address: "machine/t2", parent: "machine/t1", state: "live" }]);
	assert.equal(fixture.navigation.openAgentPanel("machine/t2"), true);
	assert.deepEqual(fixture.commands, [
		{ name: "pane.zoom", arguments: { pane: "machine/pane" } },
		{ name: "pane.focus", arguments: { pane: "machine/pane" } },
	]);
});

test("restoring the parent is non-destructive and another selection restores fullscreen after manual unzoom", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([{ pane: "parent-pane", terminal: "t1", zoomed: false, tab: "parent-tab" }]);
	fixture.setTerminals([{ address: "t1", parent: null, state: "live" }, { address: "t2", parent: "t1", state: "live" }]);
	assert.equal(fixture.navigation.restoreAgentPanel("parent-pane"), true);
	assert.equal(fixture.navigation.openAgentPanel("t2"), true);
	assert.ok(fixture.commands.every(({ name }) => !["terminal.keep", "tab.new", "pane.split", "pane.close", "terminal.kill"].includes(name)));
	assert.equal(fixture.commands.at(-2)?.name, "pane.zoom");
	assert.equal(fixture.commands.at(-1)?.name, "terminal.show");
});

test("top-level agent selection keeps its own panel instead of replacing an unrelated one", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([
		{ pane: "current-pane", terminal: "t9", zoomed: true, tab: "current-tab" },
		{ pane: "parent-pane", terminal: "t1", zoomed: true, tab: "parent-tab" },
	]);
	fixture.setFocus({ pane: "current-pane", terminal: "t9" });
	fixture.setTerminals([{ address: "t1", parent: null, state: "live" }]);
	assert.equal(fixture.navigation.openAgentPanel("t1"), true);
	assert.deepEqual(fixture.commands, [{ name: "terminal.show", arguments: { pane: "parent-pane" } }]);
});

test("sidebar replaces the current panel even when the child and its parent have other panels", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([
		{ pane: "current-pane", terminal: "t9", zoomed: false, tab: "current-tab" },
		{ pane: "parent-pane", terminal: "t1", zoomed: false, tab: "parent-tab" },
		{ pane: "child-pane", terminal: "t2", zoomed: false, tab: "child-tab" },
	]);
	fixture.setFocus({ pane: "current-pane", terminal: "t9" });
	fixture.setTerminals([
		{ address: "t9", parent: null, state: "live" },
		{ address: "t1", parent: null, state: "live" },
		{ address: "t2", parent: "t1", state: "live" },
		{ address: "t3", parent: "t1", state: "live" },
	]);
	assert.equal(fixture.navigation.openAgentPanel("t2"), true);
	assert.deepEqual(fixture.commands, [
		{ name: "pane.zoom", arguments: { pane: "current-pane" } },
		{ name: "terminal.show", arguments: { pane: "current-pane", terminal: "t2" } },
	]);
	fixture.setPanes([{ pane: "current-pane", terminal: "t9", zoomed: true, tab: "current-tab" }]);
	fixture.setFocus({ pane: "current-pane", terminal: "t9", shown: "t2" });
	assert.equal(fixture.navigation.openAgentPanel("t3"), true);
	assert.deepEqual(fixture.commands.at(-1), { name: "terminal.show", arguments: { pane: "current-pane", terminal: "t3" } });
	assert.equal(fixture.commands.filter(({ name }) => name === "pane.zoom").length, 1);
	assert.equal(fixture.navigation.restoreAgentPanel("current-pane"), true);
	assert.deepEqual(fixture.commands.at(-1), { name: "terminal.show", arguments: { pane: "current-pane" } });
});

test("selecting the parent clears the child replacement in its panel", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([{ pane: "parent-pane", terminal: "t1", zoomed: true, tab: "parent-tab" }]);
	fixture.setFocus({ pane: "parent-pane", terminal: "t1", shown: "t2" });
	fixture.setTerminals([{ address: "t1", parent: null, state: "live" }, { address: "t2", parent: "t1", state: "live" }]);
	assert.equal(fixture.navigation.openAgentPanel("t1"), true);
	assert.deepEqual(fixture.commands, [{ name: "terminal.show", arguments: { pane: "parent-pane" } }]);
});

test("returning to a non-focused parent panel clears any previous child replacement", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([
		{ pane: "other-pane", terminal: "t9", zoomed: true, tab: "other-tab" },
		{ pane: "parent-pane", terminal: "t1", zoomed: true, tab: "parent-tab" },
	]);
	fixture.setFocus({ pane: "other-pane", terminal: "t9", shown: "t8" });
	fixture.setTerminals([{ address: "t1", parent: null, state: "live" }]);
	assert.equal(fixture.navigation.openAgentPanel("t1"), true);
	assert.deepEqual(fixture.commands, [{ name: "terminal.show", arguments: { pane: "parent-pane" } }]);
});

test("explicit header panels never select a different panel", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([
		{ pane: "other-pane", terminal: "t9", zoomed: true, tab: "other-tab" },
		{ pane: "parent-pane", terminal: "t1", zoomed: true, tab: "parent-tab" },
		{ pane: "focused-parent", terminal: "t4", zoomed: true, tab: "parent-tab", focused: true },
	]);
	fixture.setFocus({ pane: "other-pane", terminal: "t9" });
	fixture.setTerminals([{ address: "t1", parent: null, state: "live" }, { address: "t2", parent: "t1", state: "live" }]);
	assert.equal(fixture.navigation.openAgentPanel("t2", "parent-pane"), true);
	assert.deepEqual(fixture.commands, [{ name: "terminal.show", arguments: { pane: "parent-pane", terminal: "t2" } }]);
	assert.equal(fixture.navigation.openAgentPanel("t2", "missing-pane"), false);
	fixture.setFocus({ pane: null });
	assert.equal(fixture.navigation.openAgentPanel("t2"), true);
	assert.deepEqual(fixture.commands.at(-1), { name: "terminal.show", arguments: { pane: "focused-parent", terminal: "t2" } });
});

test("child sidebar clicks stop bubbling and never open a terminal overlay", () => {
	const selections: string[] = [];
	const source = readFileSync(new URL("../../../herdr/mods/cockpit-agents/main.js", import.meta.url), "utf8");
	const executable = source.replace(/^import .*;\r?\n/gm, "").replace("export default class Agents", "class Agents");
	let clicked: (() => void) | undefined;
	let propagationStopped = false;
	const chain: unknown = new Proxy({}, {
		get: (_target, key) => (...args: unknown[]) => {
			if (key === "on_click") clicked = () => (args[0] as Function)({}, { stop_propagation() { propagationStopped = true; } });
			if (key === "when" && args[0]) (args[1] as Function)(chain);
			return chain;
		},
	});
	const fixture = runInNewContext(`${executable}; new Agents()`, {
		View: class {}, h_flex: () => chain, div: () => chain,
		openAgentPanel(address: string) { selections.push(address); return true; },
		notify() {}, openOverlay() { assert.fail("child selection must not open a floating window"); },
	});
	fixture.listed = new Map();
	fixture.status = () => chain;
	fixture.subRow({}, { t: { address: "t2", status: "idle" }, lines: [] }, "t1", false);
	assert.ok(clicked);
	clicked();
	assert.equal(propagationStopped, true);
	assert.deepEqual(selections, ["t2"]);
});

test("missing, finished and cyclic parent chains without a focused terminal panel do nothing", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([{ pane: "unrelated-pane", terminal: "t1", zoomed: false, tab: "other-tab" }]);
	fixture.setTerminals([{ address: "t1", parent: null, state: "live" }, { address: "t2", parent: "t3", state: "live" }, { address: "t3", parent: "t2", state: "live" }, { address: "t4", parent: "t1", state: "finished" }]);
	for (const address of ["missing", "t2", "t4"]) assert.equal(fixture.navigation.openAgentPanel(address), false);
	assert.equal(fixture.navigation.restoreAgentPanel("missing-pane"), false);
	assert.deepEqual(fixture.commands, []);
});

test("mod-only panels never receive agent replacements or restore commands", async () => {
	const fixture = await navigationFixture();
	fixture.setPanes([{ pane: "mod-pane", terminal: null, zoomed: false, tab: "tab" }]);
	fixture.setFocus({ pane: "mod-pane" });
	fixture.setTerminals([{ address: "t2", parent: "t1", state: "live" }]);
	assert.equal(fixture.navigation.openAgentPanel("t2"), false);
	assert.equal(fixture.navigation.openAgentPanel("t2", "mod-pane"), false);
	assert.equal(fixture.navigation.restoreAgentPanel("mod-pane"), false);
	assert.deepEqual(fixture.commands, []);
});
