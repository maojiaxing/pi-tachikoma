import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createTestHarness } from "../../support/harness.mts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { WorkflowRecord } from "../../../src/agents/domain/workflow/run-record.ts";

test("workflow view has phase, agent and result levels with keyboard controls at narrow widths", async (t) => {
	const harness = createTestHarness(); t.after(() => harness.dispose()); harness.copyExtension("agents.ts", "agents.ts");
	const { WorkflowView }: typeof import("../../../src/agents/backends/in-process/ui/workflow-view.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/backends/in-process/ui/workflow-view.ts")).href);
	const tui: typeof import("@earendil-works/pi-tui") = await import(harness.moduleUrl("@earendil-works/pi-tui"));
	const record: WorkflowRecord = { version:1,id:"id",taskId:"workflow-id",sessionId:"s",ownerPid:1,meta:{name:"audit",description:"Audit",phases:["Check"]},state:"running",directory:"x",scriptPath:"x/script.js",args:null,startedAt:1,logs:[],agents:[{index:0,prompt:"prompt",options:{},label:"路由审计",phase:"Check",state:"running",attempts:1,toolCount:2,tokenCount:8}] };
	const events: string[] = [];
	const theme = { fg: (_color: string, text: string) => text } as unknown as Theme;
	const view = new WorkflowView({ theme, onClose:()=>events.push("close"), actions: { list:()=>[record],pause:()=>events.push("pause"),resume:()=>events.push("resume"),stop:async()=>events.push("stop"),stopAgent:()=>events.push("stop-agent"),restartAgent:()=>events.push("restart"),save:async()=>{events.push("save");} } });
	view.handleInput("p"); view.handleInput("\r");
	assert.ok(view.render(80).some(line=>line.includes("Check")));
	view.handleInput("\r"); assert.ok(view.render(80).some(line=>line.includes("路由审计")));
	view.handleInput("r"); view.handleInput("x"); view.handleInput("\r");
	for(let width=1;width<=80;width++) for (const line of view.render(width)) assert.ok(tui.visibleWidth(line) <= width);
	view.handleInput("\u001b");view.handleInput("\u001b");view.handleInput("\u001b");view.handleInput("\u001b");
	assert.deepEqual(events,["pause","restart","stop-agent","close"]);
});

test("ultracode only matches an explicit whole keyword outside code quotes", async (t) => {
	const harness = createTestHarness(); t.after(() => harness.dispose()); harness.copyExtension("agents.ts", "agents.ts");
	const { hasUltracode }: typeof import("../../../src/agents/commands/workflow-commands.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/commands/workflow-commands.ts")).href);
	assert.equal(hasUltracode("ultracode: audit routes"), true);
	assert.equal(hasUltracode("use ULTRACODE now"), true);
	assert.equal(hasUltracode("example \u0060ultracode\u0060"), false);
	assert.equal(hasUltracode("not-ultracode-tool"), false);
	assert.equal(hasUltracode("ultracodex"), false);
});
