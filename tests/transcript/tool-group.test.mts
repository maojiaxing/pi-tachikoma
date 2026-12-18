/** CC-03 tool grouping, status rendering, cache invalidation and strict mouse interaction. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import {
	countToolStatuses, formatBranchedToolLines, formatToolGroupCounts, getCollapsedToolEntryLine,
	getCompactToolLine, getExpandedToolGroupLines, getToolGroupLabel, getToolGroupOverallStatus,
	getToolStatusForGroup, GroupManager, groupSentence, isToolGroupComponent, ToolGroupComponent,
	TOOL_GROUP_MARKER, TOOL_SEPARATOR_MARKER, type GroupContainer, type GroupRenderSnapshot,
	type GroupTool, type GroupToolResult, type ToolStatus,
} from "../../src/transcript/groups/tool-group.ts";
import { ToolText, type ToolRenderState } from "../../src/transcript/render/tool-text.ts";
import { stripAnsi, TRAILING_MARK, visibleWidth, WRAP_MARK } from "../../src/transcript/render/text.ts";

let sequence = 0;
class ToolRow implements GroupTool {
	toolName: string;
	toolCallId: string;
	args: Record<string, unknown>;
	argsComplete = true;
	executionStarted = true;
	isPartial = false;
	expanded = false;
	result?: GroupToolResult;
	state: ToolRenderState = {};
	callRendererComponent?: ToolText;
	rendered = 0;
	invalidated = 0;
	expansionCalls = 0;
	constructor(name: string, args: Record<string, unknown> = {}, status: ToolStatus = "success") {
		this.toolName = name;
		this.toolCallId = `tool-${++sequence}`;
		this.args = args;
		this.setStatus(status);
	}
	setStatus(status: ToolStatus): void {
		this.state._toolStatus = status;
		this.isPartial = status === "pending";
		this.result = status === "pending" ? undefined : { content: [{ type: "text", text: "output" }], isError: status === "error", cancelled: status === "cancelled" };
	}
	setExpanded(expanded: boolean): void { this.expanded = expanded; this.expansionCalls++; }
	invalidate(): void { this.invalidated++; }
	render(_width: number): readonly string[] {
		this.rendered++;
		const header = this.callRendererComponent?.getText().replaceAll(WRAP_MARK, "") ?? ` ● ${this.toolName} ${String(this.args.path ?? this.args.command ?? "argument")}`;
		return Object.freeze(["", header, ...(this.expanded ? ["   └ output"] : []), ""]);
	}
}
const separator: Component & { [TOOL_SEPARATOR_MARKER]: boolean } = { [TOOL_SEPARATOR_MARKER]: true, render: () => [""], invalidate: () => {} };
const boundary: Component = { render: () => ["Thinking: visible"], invalidate: () => {} };
function visible(lines: readonly string[]): string[] { return lines.map((line) => stripAnsi(line).trimEnd()).filter(Boolean); }
function mouse(type: TuiMouseEvent["type"] = "click", y = 1, extra: Partial<TuiMouseEvent> = {}): TuiMouseEvent {
	return { type, button: "left", x: 1, y, screenX: 1, screenY: y, width: 120, height: 20, shift: false, alt: false, ctrl: false, clickCount: 1, ...extra };
}
function groupRows(rows: ToolRow[], snapshot: () => GroupRenderSnapshot = () => ({ workInFlight: true, nowMs: 0 })): { parent: GroupContainer; manager: GroupManager; group: ToolGroupComponent } {
	const parent: GroupContainer = { children: [...rows] };
	const manager = new GroupManager({}, { snapshot });
	for (const row of rows) manager.maybeGroupToolComponent(parent, row);
	const group = parent.children.find(isToolGroupComponent);
	assert.ok(group);
	return { parent, manager, group };
}

test("group modules evaluate without timers or host prototype patches", () => {
	const url = new URL("../../src/transcript/groups/tool-group.ts", import.meta.url).href;
	const script = `globalThis.setTimeout = () => { throw new Error('timer at import'); }; globalThis.setInterval = () => { throw new Error('interval at import'); }; await import(${JSON.stringify(url)}); console.log('pure import');`;
	const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /pure import/);
});

test("sentence groups searches and repeated custom tool names in first-appearance order", () => {
	const rows = [new ToolRow("read"), new ToolRow("bash"), new ToolRow("find"), new ToolRow("grep"), new ToolRow("ctx_reduce"), new ToolRow("ctx_reduce"), new ToolRow("Agent"), new ToolRow("ls")];
	assert.equal(groupSentence(rows, false), "Read 1 file, ran 1 shell command, searched 2 patterns, called Ctx Reduce ×2, launched 1 agent, listed 1 directory");
	assert.equal(groupSentence(rows, true), "Reading 1 file, running 1 shell command, searching 2 patterns, calling Ctx Reduce ×2, launching 1 agent, listing 1 directory");
	assert.equal(groupSentence([], false), "");
	assert.equal(getToolGroupLabel(rows), "Multiple Tools");
	assert.equal(getToolGroupLabel([new ToolRow("read"), new ToolRow("read")]), "Read");
	assert.equal(groupSentence([new ToolRow("mcp__server__search__files")], false), "Called Search Files");
});

test("pending, partial completion, failure and cancellation remain distinct", () => {
	const rows = [new ToolRow("read", {}, "pending"), new ToolRow("bash"), new ToolRow("grep", {}, "error"), new ToolRow("ls", {}, "cancelled")];
	const snapshot = { workInFlight: true };
	assert.deepEqual(countToolStatuses(rows, snapshot), { pending: 1, success: 1, error: 1, cancelled: 1 });
	assert.equal(stripAnsi(formatToolGroupCounts(rows, snapshot)), "1 running · 1 done · 1 failed · 1 cancelled");
	assert.equal(getToolGroupOverallStatus(rows, snapshot), "error");
	rows[2].setStatus("success");
	assert.equal(getToolGroupOverallStatus(rows, snapshot), "pending");
	rows[0].setStatus("success");
	assert.equal(getToolGroupOverallStatus(rows, snapshot), "cancelled");
	rows[3].setStatus("success");
	assert.equal(getToolGroupOverallStatus(rows, snapshot), "success");
});

test("unstarted argument partials and interrupted historical rows never become live pending again", () => {
	const row = new ToolRow("read", {}, "pending");
	row.executionStarted = false;
	assert.equal(getToolStatusForGroup(row, { workInFlight: true }), "success");
	row.executionStarted = true;
	assert.equal(getToolStatusForGroup(row), "success", "unknown work ownership is historical, not live");
	assert.equal(getToolStatusForGroup(row, { workInFlight: false }), "success");
	assert.equal(getToolStatusForGroup(row, { workInFlight: true }), "pending");
	row.result = { details: { status: "stopped" } };
	assert.equal(getToolStatusForGroup(row, { workInFlight: false }), "cancelled", "terminal result metadata supersedes a stale pending marker");
	row.result = { details: { status: "failed" } };
	assert.equal(getToolStatusForGroup(row), "error");
});

test("consecutive rows join a group with stable object identity and injected hover/cache callbacks", () => {
	const first = new ToolRow("read", { path: "a.ts" });
	const second = new ToolRow("ls", { path: "src" });
	const parent: GroupContainer = { children: [first, separator, second] };
	const calls: string[] = [];
	const manager = new GroupManager({
		setToolHover: (tool, hovered) => { assert.equal(hovered, false); calls.push(`hover:${tool.toolCallId}`); return true; },
		clearToolRenderCache: (tool) => calls.push(`cache:${tool.toolCallId}`),
		clearHoveredClickTarget: (tool) => calls.push(`click:${(tool as ToolRow).toolCallId}`),
	});
	const group = manager.maybeGroupToolComponent(parent, second);
	assert.ok(group);
	assert.deepEqual(parent.children, [group, separator]);
	assert.deepEqual(group.getTools(), [first, second]);
	assert.equal(manager.getParent(first), group);
	assert.equal(manager.getParent(group), parent);
	assert.equal(manager.activeGroups.size, 1);
	assert.equal(calls.length, 6);
	assert.equal(first.invalidated, 0, "group insertion does not rerender every child");
	const renderedGroup = group.render(120);
	assert.match(visible(renderedGroup)[0], /^ ● Read 1 file, listed 1 directory \(ctrl\+o to expand\)$/);
	assert.ok(renderedGroup.some((line) => line.includes("\x1b[90m(ctrl+o to expand)")), "expand hint is dimmed gray");
	manager.dispose();
	assert.deepEqual(parent.children, [first, second, separator]);
});

test("visible assistant boundaries and explicit exclusions prevent grouping", () => {
	const manager = new GroupManager({}, { excludedTools: new Set(["Agent", "special_card"]) });
	for (const name of ["bash", "codemode", "Workflow", "edit", "write", "apply_patch", "Agent", "special_card"]) assert.equal(manager.isGroupableTool(new ToolRow(name)), false, name);
	assert.equal(manager.isGroupableTool(new ToolRow("read", { path: "/skills/ponytail-audit/SKILL.md" })), false, "SKILL.md read stays standalone");
	assert.equal(manager.isGroupableTool(new ToolRow("read", { path: "src/app.ts" })), true, "ordinary read remains groupable");
	assert.equal(manager.isGroupableTool(new ToolRow("grep")), true);
	assert.equal(manager.isGroupableTool({ toolName: "grep", render: () => [] }), false);
	const a = new ToolRow("read");
	const b = new ToolRow("ls");
	const parent = { children: [a, boundary, b] };
	assert.equal(manager.maybeGroupToolComponent(parent, b), undefined);
	assert.equal(parent.children.length, 3);
	assert.equal(manager.activeGroups.size, 0);
	manager.dispose();
});

test("Workflow and bash always keep their own cards and split groups on either side", () => {
	for (const divider of [new ToolRow("Workflow"), new ToolRow("bash", { command: "npm test" })]) {
		const rows = [new ToolRow("read"), new ToolRow("grep"), divider, new ToolRow("find"), new ToolRow("ls")];
		const parent: GroupContainer = { children: [...rows] };
		const manager = new GroupManager();
		for (const row of rows) manager.maybeGroupToolComponent(parent, row);
		assert.equal(parent.children.length, 3);
		assert.ok(isToolGroupComponent(parent.children[0]));
		assert.equal(parent.children[1], rows[2]);
		assert.ok(isToolGroupComponent(parent.children[2]));
		assert.equal(manager.activeGroups.size, 2);
		manager.dispose();
		assert.deepEqual(parent.children, rows);
	}
});

test("bash commands are never groupable so every running and completed command stays visible", () => {
	const manager = new GroupManager();
	for (const command of ["git status", "npm test", "sed -i 's/a/b/g' a.ts", "cat a.ts | sed 's/a/b/'"]) {
		assert.equal(manager.isGroupableTool(new ToolRow("bash", { command })), false, command);
	}
	manager.dispose();
});

test("ejecting a middle tool splits the existing group while preserving expansion state", () => {
	const rows = [new ToolRow("read"), new ToolRow("grep"), new ToolRow("find", { pattern: "foo" }, "pending"), new ToolRow("ls"), new ToolRow("read")];
	const { parent, manager, group } = groupRows(rows);
	group.setExpanded(true);
	manager.ejectToolFromGroup(rows[2]);
	assert.equal(parent.children.length, 3);
	const [before, ejected, after] = parent.children;
	assert.ok(isToolGroupComponent(before));
	assert.ok(isToolGroupComponent(after));
	assert.deepEqual(before.getTools(), rows.slice(0, 2));
	assert.deepEqual(after.getTools(), rows.slice(3));
	assert.equal(ejected, rows[2]);
	assert.equal(manager.getParent(ejected), parent);
	assert.equal(before.expanded, true);
	assert.equal(after.expanded, true);
	assert.equal(manager.activeGroups.size, 2);
	manager.dispose();
	assert.deepEqual(parent.children, rows);
});

test("ejecting either end preserves single rows and leaves no stale active group", () => {
	for (const at of [0, 1]) {
		const rows = [new ToolRow("read"), new ToolRow("ls")];
		const { parent, manager, group } = groupRows(rows);
		manager.ejectToolFromGroup(rows[at]);
		assert.deepEqual(parent.children, rows);
		assert.equal(group.getTools().length, 0);
		assert.equal(manager.activeGroups.size, 0);
		manager.dispose();
	}
});

test("repeated reads collapse to one subject with a leading spacer and hide differing read ranges", () => {
	const rows = [new ToolRow("read", { path: "a.ts", offset: 1, limit: 3 }), new ToolRow("read", { path: "a.ts", offset: 4, limit: 3 })];
	const { manager, group } = groupRows(rows);
	const raw = group.render(120);
	assert.equal(raw.length, 2, "collapsed repeated group keeps the same leading blank line as normal groups");
	assert.equal(raw[0].trim(), "");
	const lines = visible(raw);
	assert.equal(lines.length, 1);
	assert.match(lines[0], /Read a\.ts ×2/);
	assert.doesNotMatch(lines[0], /offset=|limit=/);
	group.setExpanded(true);
	const expanded = visible(group.render(120));
	assert.match(expanded[0], /^ ● Read 2 files/);
	assert.equal(expanded.filter((line) => /[├└] ✔/.test(line)).length, 2);
	manager.dispose();
});

test("pending group shows its sentence, newest call and deterministic elapsed time", () => {
	let now = 1_000;
	const rows = [new ToolRow("read", { path: "a.ts" }), new ToolRow("grep", { pattern: "needle", path: "src" }, "pending")];
	const { manager, group } = groupRows(rows, () => ({ nowMs: now, workInFlight: true }));
	let lines = visible(group.render(120));
	assert.match(lines[0], /Reading 1 file, searching 1 pattern… · 0s/);
	assert.match(lines[1], /└ Grep "needle" in src$/);
	now += 3_200;
	lines = visible(group.render(120));
	assert.match(lines[0], /· 3s/);
	rows[1].setStatus("success");
	lines = visible(group.render(120));
	assert.match(lines[0], /Read 1 file, searched 1 pattern/);
	assert.doesNotMatch(lines[0], /· 3s|…/);
	assert.equal(lines.length, 1);
	manager.dispose();
});

test("failed and cancelled group members remain disclosed in collapsed sentence summaries", () => {
	const { manager, group } = groupRows([new ToolRow("read", {}, "error"), new ToolRow("ls", {}, "cancelled")]);
	const [line] = visible(group.render(120));
	assert.match(line, /· 1 failed/);
	assert.match(line, /· 1 cancelled/);
	manager.dispose();
});

test("expand/collapse and invalidation do not cascade unnecessary child rebuilds", () => {
	const rows = [new ToolRow("read", { path: "a.ts" }), new ToolRow("ls", { path: "src" })];
	const { manager, group } = groupRows(rows);
	group.render(120);
	assert.deepEqual(rows.map((row) => row.rendered), [0, 0], "collapsed sentence uses calls, not child renders");
	group.setExpanded(true);
	const first = group.render(120);
	const count = rows.map((row) => row.rendered);
	assert.equal(group.render(120), first);
	assert.deepEqual(rows.map((row) => row.rendered), count);
	group.invalidate();
	group.render(120);
	assert.ok(rows.every((row) => row.invalidated === 0));
	group.setExpanded(false);
	assert.ok(rows.every((row) => row.expanded === false));
	manager.dispose();
});

test("long groups use one collapsed sentence and reuse settled expanded child renders", () => {
	const rows = Array.from({ length: 300 }, (_, index) => new ToolRow(index % 2 ? "ls" : "read", index % 2 ? { path: `dir-${index}` } : { path: `file-${index}.ts` }));
	const { manager, group } = groupRows(rows);
	assert.equal(visible(group.render(120)).length, 1);
	assert.equal(rows.reduce((sum, row) => sum + row.rendered, 0), 0);
	group.setExpanded(true);
	const expanded = group.render(120);
	assert.equal(rows.reduce((sum, row) => sum + row.rendered, 0), 300);
	assert.equal(group.render(120), expanded);
	assert.equal(rows.reduce((sum, row) => sum + row.rendered, 0), 300, "warm frames do not re-run the child renderers");
	manager.dispose();
});

test("settled cache detects changed result objects and in-place streaming text/argument updates", () => {
	const rows = [new ToolRow("read", { path: "a.ts" }), new ToolRow("ls", { path: "src" })];
	const { manager, group } = groupRows(rows);
	group.setExpanded(true);
	let previous = group.render(100);
	(rows[0].result!.content![0] as { text: string }).text = "updated";
	let next = group.render(100);
	assert.notEqual(next, previous);
	previous = next;
	rows[1].args.path = "tests";
	next = group.render(100);
	assert.notEqual(next, previous);
	previous = next;
	rows[1].result = { content: [{ type: "text", text: "new result" }] };
	assert.notEqual(group.render(100), previous);
	manager.dispose();
});

test("width/palette changes invalidate group output and all narrow widths remain bounded", () => {
	let revision = 0;
	const { manager, group } = groupRows([new ToolRow("read", { path: "你好-long-file.ts" }), new ToolRow("ls", { path: "long/path" })], () => ({ paletteRevision: revision }));
	group.setExpanded(true);
	const previous = group.render(120);
	revision++;
	assert.notEqual(group.render(120), previous);
	assert.ok(group.getTools().every((tool) => (tool as ToolRow).invalidated === 1), "palette changes rebuild baked child colors once");
	group.invalidate();
	group.render(120);
	assert.ok(group.getTools().every((tool) => (tool as ToolRow).invalidated === 1), "ordinary invalidations do not rebuild child renderers");
	for (let width = 0; width < 25; width++) for (const line of group.render(width)) assert.ok(visibleWidth(line) <= width, JSON.stringify(line));
	manager.dispose();
});

test("compact, expanded and branched helpers retain labels, metadata and literal image protocol lines", () => {
	const row = new ToolRow("read", { path: "a.ts" });
	row.callRendererComponent = new ToolText(` ● Read ${WRAP_MARK}a.ts${TRAILING_MARK}3 lines`);
	const compact = stripAnsi(getCompactToolLine(row, 25, "Read"));
	assert.ok(compact.startsWith("a.ts"));
	assert.ok(compact.endsWith("3 lines"));
	assert.equal(visibleWidth(compact), 25);
	assert.doesNotMatch(getCompactToolLine(row, 25, undefined, false), /3 lines/);
	row.setExpanded(true);
	const expanded = getExpandedToolGroupLines(row, 50, "Read");
	assert.ok(stripAnsi(expanded[0]).startsWith("a.ts"));
	assert.match(stripAnsi(expanded[1]), /└ output/);
	const image = "\x1b_Ga=T;image-data\x1b\\";
	const branched = formatBranchedToolLines([" ● Read a.ts", "output", image], 0, 2, 80, "success");
	assert.match(stripAnsi(branched[0]), /^   ├ ✔ Read a\.ts$/);
	assert.equal(branched[2], image);
	assert.match(stripAnsi(formatBranchedToolLines([" ● Read b.ts"], 0, 2, 80, "error")[0]), /^   ├ ✗ Read b\.ts$/);
	assert.match(stripAnsi(formatBranchedToolLines([" ● Read c.ts"], 1, 2, 80, "cancelled")[0]), /^   └ ○ Read c\.ts$/);
	assert.match(stripAnsi(formatBranchedToolLines([" ● Read d.ts"], 1, 2, 80, "pending")[0]), /^   └ ● Read d\.ts$/);
	const counts = stripAnsi(getCollapsedToolEntryLine({ tools: [row, new ToolRow("read", { path: "a.ts" }, "error")], name: "read", subject: "a.ts" }, 100));
	assert.match(counts, /×2 · 1 done · 1 failed/);
});

test("handleMouse has the exact Pi 1.6.1 return type and toggles on a single primary click", () => {
	const rows = [new ToolRow("read"), new ToolRow("bash")];
	let rendered = 0;
	let beforeToggle = 0;
	const group = new ToolGroupComponent({ requestRender: () => rendered++, beforeToggle: (_group, expanded) => { beforeToggle++; assert.equal(typeof expanded, "boolean"); } });
	for (const row of rows) group.addTool(row);
	const strictComponent: Component = group;
	const handler: (event: TuiMouseEvent) => TuiMouseEventResult | undefined = group.handleMouse.bind(group);
	strictComponent.render(120);
	assert.equal(handler(mouse())?.handled, true);
	assert.ok(group.expanded && rows.every((row) => row.expanded));
	assert.equal(handler(mouse("click", 1, { clickCount: 2 })), undefined);
	assert.equal(group.expanded, true);
	assert.equal(handler(mouse())?.handled, true);
	assert.equal(group.expanded, false);
	assert.equal(rendered, 2);
	assert.equal(beforeToggle, 2);
	group.dispose();
});

test("any expanded line closes the whole group and a partly open group closes on the next click", () => {
	const rows = [new ToolRow("read"), new ToolRow("ls")];
	const { manager, group } = groupRows(rows);
	group.setExpanded(true);
	const lines = group.render(120);
	assert.equal(group.handleMouse(mouse("click", lines.length - 1))?.handled, true);
	assert.equal(group.expanded, false);
	group.render(120);
	rows[0].expanded = true;
	assert.equal(group.handleMouse(mouse())?.handled, true);
	assert.equal(rows.every((row) => !row.expanded), true);
	manager.dispose();
});

test("move hover is host-claimed, brighten-only and released at disposal without storing global callbacks", () => {
	let clearHover: (() => void) | undefined;
	let released = 0;
	let requested = 0;
	const group = new ToolGroupComponent({
		claimClickHover: (_owner, clear) => { clearHover = clear; },
		releaseClickHover: () => released++,
		requestRender: () => requested++,
	});
	group.addTool(new ToolRow("read"));
	group.addTool(new ToolRow("ls"));
	const first = group.render(120);
	assert.equal(group.handleMouse(mouse("move"))?.render, true);
	assert.equal(group.handleMouse(mouse("move")), undefined);
	assert.notEqual(group.render(120), first);
	assert.ok(clearHover);
	clearHover();
	assert.equal(requested, 1);
	assert.equal(group.render(120), first);
	group.dispose();
	assert.equal(released, 1);
	clearHover();
	assert.equal(requested, 1);
});

test("moving between expanded group members highlights only the pointed member, not the group header", () => {
	const paint = "\x1b[38;2;100;50;20m";
	const one = new ToolRow("read", { path: "first.ts" }), two = new ToolRow("ls", { path: "second" });
	one.callRendererComponent = new ToolText(`${paint}first-row\x1b[0m`);
	two.callRendererComponent = new ToolText(`${paint}second-row\x1b[0m`);
	const { manager, group } = groupRows([one, two]);
	try {
		group.setExpanded(true); const original = group.render(120);
		const first = original.findIndex(line => line.includes("first-row")), second = original.findIndex(line => line.includes("second-row"));
		assert.ok(first >= 0 && second > first);
		for (const which of [first, second]) {
			assert.equal(group.handleMouse(mouse("move", which))?.render, true);
			const lines = group.render(120);
			assert.deepEqual(lines.flatMap((line, i) => line === original[i] ? [] : [i]), [which]);
			assert.ok(lines[which].includes("\x1b[38;2;112;56;22m"));
		}
	} finally { manager.dispose(); }
});
test("hover survives zero-width layout and restores its mouse cache when width returns", () => {
	const { manager, group } = groupRows([new ToolRow("read"), new ToolRow("ls")]);
	group.render(120);
	group.handleMouse(mouse("move"));
	assert.deepEqual(group.render(0), []);
	assert.doesNotThrow(() => group.render(120));
	assert.equal(group.handleMouse(mouse())?.handled, true);
	manager.dispose();
});

test("press/drag/release/wheel, non-primary, double clicks and out-of-bounds events do not toggle", () => {
	const { manager, group } = groupRows([new ToolRow("read"), new ToolRow("ls")]);
	group.render(120);
	for (const type of ["press", "release", "drag", "wheel"] as const) assert.equal(group.handleMouse(mouse(type)), undefined);
	for (const extra of [{ button: "right" }, { clickCount: 2 }, { x: -1 }, { y: -1 }, { x: 120 }, { y: 30 }] as Partial<TuiMouseEvent>[]) assert.equal(group.handleMouse(mouse("click", 1, extra)), undefined);
	assert.equal(group.expanded, false);
	manager.dispose();
});

test("the Symbol.for brand works across reload and never falls back to fragile instanceof", async () => {
	const group = new ToolGroupComponent();
	group.addTool(new ToolRow("read"));
	assert.equal(TOOL_GROUP_MARKER, Symbol.for("pi.tachikoma.toolGroup"));
	assert.equal(group[TOOL_GROUP_MARKER], true);
	const reloadUrl = new URL("../../src/transcript/groups/tool-group.ts?tool-group-reload=1", import.meta.url).href;
	const reloaded: typeof import("../../src/transcript/groups/tool-group.ts") = await import(reloadUrl);
	assert.equal(reloaded.isToolGroupComponent(group), true);
	assert.equal(isToolGroupComponent({ constructor: { name: "ToolGroupComponent" } }), false);
	group.dispose();
});

test("thinking-hidden separators merge groups across them while preserving visible boundaries", () => {
	const left = [new ToolRow("read"), new ToolRow("grep")];
	const right = [new ToolRow("find"), new ToolRow("ls")];
	const parent: GroupContainer = { children: [...left, boundary, ...right] };
	const manager = new GroupManager();
	for (const row of [...left, ...right]) manager.maybeGroupToolComponent(parent, row);
	assert.equal(parent.children.length, 3);
	assert.equal(manager.mergeToolRowsAcross(parent, boundary), undefined);
	const merged = manager.mergeToolRowsAcross(parent, boundary, (component) => component === boundary);
	assert.ok(merged);
	assert.deepEqual(merged.getTools(), [...left, ...right]);
	assert.deepEqual(parent.children, [merged, boundary]);
	assert.equal(manager.activeGroups.size, 1);
	manager.dispose();
	assert.deepEqual(parent.children, [...left, ...right, boundary]);
});

test("default empty assistant framing is ignorable and grouping-disabled sessions stay flat", () => {
	const emptyAssistant: Component & { lastMessage: { role: string }; contentContainer: { children: Component[] } } = { lastMessage: { role: "assistant" }, contentContainer: { children: [] }, render: () => [], invalidate: () => {} };
	const a = new ToolRow("read");
	const b = new ToolRow("ls");
	const parent: GroupContainer = { children: [a, emptyAssistant, b] };
	const manager = new GroupManager();
	assert.ok(manager.maybeGroupToolComponent(parent, b));
	manager.dispose();
	const disabled = new GroupManager({}, { enabled: () => false });
	assert.equal(disabled.maybeGroupToolComponent(parent, b), undefined);
	assert.equal(disabled.activeGroups.size, 0);
	disabled.dispose();
});

test("release and dispose clear owner membership, callbacks and stale groups without disposing tool execution", () => {
	const rows = [new ToolRow("read"), new ToolRow("ls")];
	const { parent, manager, group } = groupRows(rows);
	manager.dispose();
	assert.equal(manager.activeGroups.size, 0);
	assert.deepEqual(parent.children, rows);
	assert.equal(manager.getParent(rows[0]), undefined);
	assert.deepEqual(group.render(120), []);
	assert.equal(group.handleMouse(mouse()), undefined);
	assert.equal(manager.maybeGroupToolComponent(parent, rows[1]), undefined);
	assert.deepEqual(rows.map((row) => row.invalidated), [0, 0]);
	manager.dispose();
});
