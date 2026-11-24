import assert from "node:assert/strict";
import { test } from "node:test";
import { parseWorkflowScript } from "../../../../src/agents/domain/workflow/script-meta.ts";

test("workflow metadata is parsed without evaluating script expressions", () => {
	const script = parseWorkflowScript('// comment\nexport const meta = { name: "route-audit", description: "Audit", phases: ["Find", "Check"] };\nawait agent("find routes");');
	assert.equal(script.meta.name, "route-audit");
	assert.deepEqual(script.meta.phases, ["Find", "Check"]);
	assert.ok(script.body.startsWith("const meta"));
	for (const source of [
		'log("before"); export const meta={name:"audit",description:"Audit"};',
		'export const meta={name:"audit",description:process.env.SECRET};',
		'export const meta={name:"audit",description:"Audit", ...args};',
		'export const meta={name:"audit",description:"Audit", phases:[args.phase]};',
		'export const meta={name:"audit",description:"Audit"}; await import("node:fs");',
		'export const meta={name:"audit",description:"Audit"}; import fs from "node:fs";',
		'export const meta={name:"audit",description:"Audit"}; export const secret=1;',
		'export const meta={name:"../escape",description:"Audit"};',
		'export const meta={name:"audit",description:"Audit", __proto__: {}};',
	]) assert.throws(() => parseWorkflowScript(source));
});
