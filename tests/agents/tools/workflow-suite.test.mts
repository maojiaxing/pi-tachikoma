/** Real Pi tool entry, worker orchestration, in-process agents and durable resume. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createSuiteFixture, waitFor } from "../../support/suite-fixture.mts";

const header = 'export const meta={name:"route-audit",description:"Audit routes",phases:["Audit"]};';
test("Workflow fans out real SDK agents and resume reuses every successful result", { timeout: 90000 }, async (t) => {
	const fixture = await createSuiteFixture(t);
	await fixture.call({ name: "Workflow", parameters: { script: header + 'phase("Audit"); const findings=await parallel(args, item=>agent("AUDIT "+item)); await agent("SUMMARIZE "+JSON.stringify(findings));', args: ["a", "b", "c"] } });
	const launched = fixture.toolResults("Workflow").at(-1)!;
	assert.equal(launched.isError, false);
	const details = launched.details as { runId: string; transcriptDir: string; status: string };
	assert.equal(details.status, "async_launched");
	await waitFor(() => fixture.session.messages.some((m) => m.role === "custom" && m.customType === "pi-tachikoma:workflow-result"), "workflow result", 30000);
	const record = JSON.parse(readFileSync(join(details.transcriptDir, "run.json"), "utf8"));
	assert.equal(record.state, "completed");
	assert.equal(record.agents.length, 4);
	assert.ok(record.agents.every((agent: { state: string; transcriptFile: string }) => agent.state === "completed" && agent.transcriptFile));
	const count = fixture.agentRequests.length;
	await fixture.call({ name: "Workflow", parameters: { script: header + 'phase("Audit"); const findings=await parallel(args, item=>agent("AUDIT "+item)); await agent("SUMMARIZE "+JSON.stringify(findings));', args: ["a", "b", "c"], resumeFromRunId: details.runId } });
	const resumed = fixture.toolResults("Workflow").at(-1)!;
	assert.equal(resumed.isError, false);
	await waitFor(() => fixture.session.messages.filter((m) => m.role === "custom" && m.customType === "pi-tachikoma:workflow-result").length === 2, "resumed workflow result", 10000);
	assert.equal(fixture.agentRequests.length, count);
	assert.deepEqual(fixture.extensionErrors, []);
});

test("a workflow structured result must come from the validated StructuredOutput tool", async (t) => {
	const fixture = await createSuiteFixture(t);
	let recorded = false;
	fixture.setAgentResponder(() => { if (!recorded) { recorded = true; return [{ name: "StructuredOutput", parameters: { value: { ok: true, routes: 3 } } }]; } return "RESULT_RECORDED"; });
	await fixture.call({ name: "Workflow", parameters: { script: header + 'await agent("JSON_RESULT", {schema:{type:"object",required:["ok"],properties:{ok:{type:"boolean"},routes:{type:"integer"}}}});' } });
	const launched = fixture.toolResults("Workflow").at(-1)!;
	assert.equal(launched.isError, false);
	const details = launched.details as { transcriptDir: string };
	await waitFor(() => fixture.session.messages.some((m) => m.role === "custom" && m.customType === "pi-tachikoma:workflow-result"), "structured result", 30000);
	const record = JSON.parse(readFileSync(join(details.transcriptDir, "run.json"), "utf8"));
	assert.equal(record.state, "completed");
	assert.deepEqual(record.result, { ok: true, routes: 3 });
	assert.ok(fixture.agentRequests.some((r) => r.tools.includes("StructuredOutput")));
	assert.ok(fixture.agentRequests.every((r) => !r.tools.includes("Workflow")), "a workflow agent cannot recursively launch Workflow");
	assert.deepEqual(fixture.extensionErrors, []);
});

test("Workflow scriptPath and disabled tool lists follow Pi's existing policy", async (t) => {
	const fixture = await createSuiteFixture(t, { tools: ["Workflow"] });
	await fixture.call({ name: "Workflow", parameters: { scriptPath: "missing.js" } });
	const blocked = fixture.toolResults("Workflow").at(-1)!;
	assert.equal(blocked.isError, true);
	assert.match(JSON.stringify(blocked.content), /read tool/);
	await fixture.call({ name: "Workflow", parameters: { script: header + 'await agent("no tools");' } });
	const allowed = fixture.toolResults("Workflow").at(-1)!;
	assert.equal(allowed.isError, false);
	await waitFor(() => fixture.agentRequests.length === 1, "restricted workflow agent", 30000);
	assert.deepEqual(fixture.agentRequests[0].tools, []);
});

test("Workflow keeps its live agent across reload and TaskStop waits for cancellation", async (t) => {
 const fixture = await createSuiteFixture(t, { mode: "rpc" });
 await fixture.call({name:"Workflow",parameters:{script:header+'await agent("WAIT workflow");'}});
 const details = fixture.toolResults("Workflow").at(-1)!.details as {taskId:string; transcriptDir:string};
 await waitFor(()=>fixture.agentRequests.length===1,"live workflow agent");
 await fixture.session.reload();
 assert.match(await fixture.command("/workflows"), /./);
 await fixture.call({name:"TaskStop",parameters:{task_id:details.taskId}});
 const stopped=fixture.toolResults("TaskStop").at(-1)!;
 assert.equal(stopped.isError,false);
 assert.equal((stopped.details as {confirmed:boolean}).confirmed,true);
 const run = JSON.parse(readFileSync(join(details.transcriptDir, "run.json"), "utf8"));
 const agent = JSON.parse(readFileSync(join(details.transcriptDir, "agents", `agent-${run.agents[0].agentId}.meta.json`), "utf8"));
 assert.equal(agent.state, "stopped");
 assert.equal(agent.cancelledByParent, undefined, "workflow abort is not session cancellation");
 assert.deepEqual(fixture.extensionErrors,[]);
});

test("Workflow environment disable does not register the orchestration tool", async (t) => {
 const fixture=await createSuiteFixture(t,{environment:{PI_TACHIKOMA_DISABLE_WORKFLOWS:"1"}});
 assert.ok(!fixture.activeTools().includes("Workflow"));
});


test("later workflow stages rebind to the new suite after reload", async (t) => {
 const fixture=await createSuiteFixture(t);
 await fixture.call({name:"Workflow",parameters:{script:header+'await agent("WAIT first-stage"); await agent("SECOND_STAGE");'}});
 await waitFor(()=>fixture.agentRequests.length===1,"first stage");
 await fixture.session.reload();
 fixture.releaseWaiting();
 await waitFor(()=>fixture.agentRequests.some(r=>r.userTexts.includes("SECOND_STAGE")),"second stage uses reloaded suite",15000);
 await waitFor(()=>fixture.session.messages.some(m=>m.role==="custom"&&m.customType==="pi-tachikoma:workflow-result"),"reloaded workflow result",10000);
 assert.deepEqual(fixture.extensionErrors,[]);
});


test("Workflow Pi settings disable excludes the tool without widening other tools", async (t)=>{
 const fixture=await createSuiteFixture(t,{settings:{tachikoma:{workflows:{enabled:false}}},tools:["read","Workflow"]});
 assert.deepEqual(fixture.activeTools(),["read"]);
});


test("disabling new workflows during reload still lets an existing run finish", async (t)=>{
 const fixture=await createSuiteFixture(t);
 await fixture.call({name:"Workflow",parameters:{script:header+'await agent("WAIT first-stage"); await agent("AFTER_DISABLE");'}});
 await waitFor(()=>fixture.agentRequests.length===1,"running before disable");
 process.env.PI_TACHIKOMA_DISABLE_WORKFLOWS="1";
 await fixture.session.reload();
 assert.ok(!fixture.activeTools().includes("Workflow"));
 fixture.releaseWaiting();
 await waitFor(()=>fixture.agentRequests.some(r=>r.userTexts.includes("AFTER_DISABLE")),"existing run continues",30000);
 await waitFor(()=>fixture.session.messages.some(m=>m.role==="custom"&&m.customType==="pi-tachikoma:workflow-result"),"disabled reload result",10000);
 assert.deepEqual(fixture.extensionErrors,[]);
});
