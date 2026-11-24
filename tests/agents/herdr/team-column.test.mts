import assert from "node:assert/strict";
import { test } from "node:test";
import { equalizeTeamColumn } from "../../../src/agents/backends/herdr/team-column.ts";

const pane = (terminal: string, weight = 1) => ({ type: "block", content: { terminal }, size: { weight } });
const docWith = (children: unknown[]) => ({ spaces: [{ tabs: [{ root: { type: "row", children } }] }] });

test("only the right column gets equal relative heights; the lead, its width and other panes keep their sizes", () => {
	const lead = pane("t1", 3);
	const other = pane("unrelated", 1.25);
	const members = [pane("t2"), pane("t3", 0.5), pane("t4", 0.5)];
	const column = { type: "column", size: { weight: 2 }, children: members };
	const doc = docWith([lead, column, other]);
	const addresses = members.map((p) => p.content.terminal);
	assert.equal(equalizeTeamColumn(doc, "t1", addresses), "changed");
	assert.deepEqual(members.map((p) => p.size.weight), [1, 1, 1]);
	assert.deepEqual([lead.size.weight, column.size.weight, other.size.weight], [3, 2, 1.25]);
	assert.equal(equalizeTeamColumn(doc, "t1", addresses), "balanced");
});

test("a partial roster, another tab or another user's pane never qualifies for a resize", () => {
	const members = [pane("t2"), pane("other", 0.25), pane("t3", 0.75)];
	const doc = docWith([pane("t1"), { type: "column", children: members }]);
	const copy = structuredClone(doc);
	assert.equal(equalizeTeamColumn(doc, "t1", ["t2", "t3"]), "pending");
	assert.equal(equalizeTeamColumn(doc, "t8", ["t2", "t3", "other"]), "pending");
	assert.deepEqual(doc, copy);
});
