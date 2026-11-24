import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { WorkflowEngine } from "../../../../src/agents/domain/workflow/engine.ts";
import { compileOutputSchema } from "../../../../src/agents/domain/workflow/output-schema.ts";
import type { WorkflowAgentLauncher } from "../../../../src/agents/domain/workflow/run-record.ts";

const header = 'export const meta={name:"fixture",description:"Workflow fixture",phases:["Check"]};';
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function waitFor(condition: () => boolean, label: string) { const deadline = Date.now() + 5000; while (!condition()) { if (Date.now() > deadline) throw new Error("Timed out: " + label); await delay(10); } }
function fixture(t: TestContext, launch: WorkflowAgentLauncher, body: string, extra: Partial<ConstructorParameters<typeof WorkflowEngine>[0]> = {}) {
	const directory = mkdtempSync(join(tmpdir(), "pi-cockpit-workflow-"));
	const engine = new WorkflowEngine({ sessionId: "session-fixture", directory, script: header + body, launch, ...extra });
	t.after(async () => { await engine.stop(); rmSync(directory, { recursive: true, force: true }); });
	return engine;
}

test("workflow workers bound agent concurrency and retain an ordered pipeline result", async (t) => {
	let active = 0, maximum = 0;
	const launch: WorkflowAgentLauncher = async (prompt) => { active++; maximum = Math.max(active, maximum); await delay(prompt === "a" ? 20 : 5); active--; return { value: prompt + "!" }; };
	const engine = fixture(t, launch, 'phase("Check"); const result=await pipeline(args, (item)=>agent(item), (prior, original, index)=>agent(prior+":"+index)); log(result);', { args: ["a", "b", "c"], concurrency: 2 });
	const result = await engine.settled;
	assert.equal(result.state, "completed");
	assert.equal(result.agents.length, 6);
	assert.equal(maximum, 2);
	assert.deepEqual(JSON.parse(result.logs[0].text), ["a!:0!", "b!:1!", "c!:2!"]);
	assert.equal(JSON.parse(readFileSync(join(result.directory, "run.json"), "utf8")).state, "completed");
});

test("parallel failures become null while a direct agent failure ends the run", async (t) => {
	const launch: WorkflowAgentLauncher = async (prompt) => { if (prompt === "bad") throw new Error("fixture failure"); return { value: "ok" }; };
	const parallel = fixture(t, launch, 'const results=await parallel(["good","bad"], item=>agent(item)); log(results);');
	const result = await parallel.settled;
	assert.equal(result.state, "completed");
	assert.deepEqual(JSON.parse(result.logs[0].text), ["ok", null]);
	const direct = fixture(t, launch, 'await agent("bad");');
	assert.equal((await direct.settled).state, "failed");
});

test("the worker rejects non-deterministic and Node capabilities without launching agents", async (t) => {
	for (const expression of ['Date.now()', 'Math.random()', 'new Date()', 'Date()', 'process.cwd()', 'globalThis.constructor.constructor("return process")()']) {
		let launched = 0;
		const engine = fixture(t, async () => { launched++; return { value: "bad" }; }, expression + '; await agent("must not run");');
		assert.equal((await engine.settled).state, "failed", expression);
		assert.equal(launched, 0, expression);
	}
});

test("oversized fan-outs and more than 1000 ordered calls are explicit errors", async (t) => {
	for (const body of ['await parallel(Array(4097).fill("x"), item=>agent(item));', 'await pipeline(Array(4097).fill("x"), item=>agent(item));']) {
		const engine = fixture(t, async () => ({ value: "not reached" }), body);
		assert.match((await engine.settled).error!, /4096/);
		assert.equal(engine.record.agents.length, 0);
	}
	const runaway = fixture(t, async () => ({ value: "ok" }), 'const results=await parallel(Array.from({length:1001},(_,i)=>i), (item)=>agent(String(item))); log(results);', { concurrency: 4 });
	assert.match((await runaway.settled).error!, /1000/);
	assert.ok(runaway.record.agents.length <= 1000);
});

test("resume replays only the unchanged successful prefix", async (t) => {
	let starts = 0;
	const launch: WorkflowAgentLauncher = async (prompt) => { starts++; return { value: prompt }; };
	const first = fixture(t, launch, 'await agent("a"); await agent("b"); await agent("c");');
	const previous = await first.settled;
	const same = fixture(t, launch, 'await agent("a"); await agent("b"); await agent("c");', { previous });
	assert.equal((await same.settled).state, "completed");
	assert.equal(starts, 3);
	const changed = fixture(t, launch, 'await agent("a"); await agent("b changed"); await agent("c");', { previous });
	await changed.settled;
	assert.equal(starts, 5);
	assert.deepEqual(changed.record.agents.map((call) => call.state), ["replayed", "completed", "completed"]);
});

test("pause queues new agents and stop waits for active cancellation before permitting resume", async (t) => {
	let active = 0;
	const launch: WorkflowAgentLauncher = async (_prompt, _options, signal) => {
		active++;
		await new Promise<void>((resolve) => { if (signal.aborted) resolve(); else signal.addEventListener("abort", () => resolve(), { once: true }); });
		await delay(15); active--; throw new Error("aborted");
	};
	const engine = fixture(t, launch, 'await parallel(["a","b","c"], item=>agent(item));', { concurrency: 1 });
	engine.pause();
	await waitFor(() => engine.record.agents.length === 3, "queued agent calls");
	assert.equal(active, 0);
	engine.resume();
	await waitFor(() => active === 1, "first agent started");
	assert.throws(() => fixture(t, launch, 'await agent("a");', { previous: engine.record }), /live agents/);
	const result = await engine.stop();
	assert.equal(active, 0);
	assert.equal(result.state, "stopped");
});

test("contradictory schemas fail before launch and invalid outputs get at most five retries", async (t) => {
	assert.throws(() => compileOutputSchema({ type: "string", minLength: 3, maxLength: 1 }), /contradicts/);
	assert.throws(() => compileOutputSchema({ type: "object", required: ["x"], additionalProperties: false }), /forbids/);
	assert.throws(() => compileOutputSchema({ type: "string", enum: [1, 2] }), /contradicts/);
	assert.throws(() => compileOutputSchema({ allOf: [{ type: "string" }, { type: "object" }] }), /incompatible/);
	assert.throws(() => compileOutputSchema({ type: "number", minimum: 2, exclusiveMaximum: 2 }), /empty/);
	let launches = 0;
	const bad = fixture(t, async () => { launches++; return { value: {} }; }, 'await agent("json", {schema:{type:"string",minLength:3,maxLength:1}});');
	assert.equal((await bad.settled).state, "failed");
	assert.equal(launches, 0);
	const retry = fixture(t, async () => { launches++; return { value: {} }; }, 'await agent("json", {schema:{type:"object",required:["ok"],properties:{ok:{type:"boolean"}}}});');
	assert.equal((await retry.settled).state, "failed");
	assert.equal(launches, 6);
});

test("stalled attempts restart at most five times while time in an agent tool is excluded", async (t) => {
	let launches = 0;
	const stalled: WorkflowAgentLauncher = async (_prompt, _options, signal) => { launches++; await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })); throw new Error("stopped stalled attempt"); };
	const engine = fixture(t, stalled, 'await agent("silent", {stallMs:20});');
	assert.match((await engine.settled).error!, /stalled on all 6/);
	assert.equal(launches, 6);
	const tooling = fixture(t, async (_prompt, _options, _signal, progress) => { progress({ waitingOnTool: true }); await delay(80); progress({ waitingOnTool: false }); return { value: "ok" }; }, 'await agent("tool", {stallMs:20});');
	assert.equal((await tooling.settled).state, "completed");
	assert.equal(tooling.record.agents[0].attempts, 1);
});


test("a 40-file audit completes ordered findings and one report", async(t)=>{
 const files=Array.from({length:40},(_,i)=>"route-"+i+".ts");
 const engine=fixture(t,async(prompt)=>({value:prompt}),'const findings=await parallel(args, file=>agent("AUDIT "+file,{phase:"Check"})); await agent("REPORT "+JSON.stringify(findings));',{args:files,concurrency:4});
 const result=await engine.settled;
 assert.equal(result.state,"completed");
 assert.equal(result.agents.length,41);
 assert.ok(String(result.result).includes("route-0.ts")&&String(result.result).includes("route-39.ts"));
});
