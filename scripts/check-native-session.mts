/** Real keyboard checks in a private Herdr parent: native worktree switching, Workflow views, full-process restart.
 * Run with --run; no user GUI/Core or external model account is touched.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, readdirSync, cpSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createTestHarness, resolvePiRoot } from "../tests/support/harness.mts";
import { isolatedCore } from "../tests/support/isolated-core.mts";
if (!process.argv.includes("--run") || process.platform !== "win32") { console.log("Requires --run on Windows. Non-Windows Herdr acceptance is unimplemented."); process.exit(0); }
const executeFile = promisify(execFile);
const directory = resolve(process.env.PI_COCKPIT_ACCEPTANCE_DIR ?? join(tmpdir(), "pi-cockpit-r2", `acceptance-native-${Date.now()}`));
mkdirSync(directory, { recursive: true });
const workspace = join(directory, "workspace"); mkdirSync(workspace, { recursive: true });
const agentDirectory = join(directory, "agent"); mkdirSync(agentDirectory, { recursive: true });
// Keep durable artifacts below SQLite's Windows path limit instead of the encoded cwd default.
const sessionDirectory = join(directory, "sessions"); mkdirSync(sessionDirectory, { recursive: true });
const harness = createTestHarness(); harness.copyExtension("agents.ts", "agents.ts");
// Optional staged product recovery patch: overlay only the disposable harness, not either checkout.
const recoveryOverlay = process.env.PI_COCKPIT_ACCEPTANCE_RECOVERY_OVERLAY;
if (recoveryOverlay) {
	const files = ["src/agents/core/recovery.ts", "src/agents/suite.ts", "src/agents/backends/herdr/executor.ts", "src/agents/contracts.ts"];
	for (const file of files) assert.ok(existsSync(join(resolve(recoveryOverlay), file)), `Missing recovery overlay ${file}`);
	cpSync(join(resolve(recoveryOverlay), "src"), join(harness.directory, "src"), { recursive: true });
	writeFileSync(join(directory, "recovery-overlay.json"), JSON.stringify({ source: resolve(recoveryOverlay), copied: "src/**", required: files }, null, 2));
}
// Worktree snapshots do not contain node_modules. Reuse installed dependencies read-only;
// never install packages or link into the source/working tree.
for (const dependency of ["acorn", "ajv"]) {
	const target = join(harness.directory, "node_modules", dependency);
	if (existsSync(target)) continue;
	let ancestor = process.cwd();
	let source: string | undefined;
	while (true) {
		const candidate = join(ancestor, "node_modules", dependency);
		if (existsSync(join(candidate, "package.json"))) { source = candidate; break; }
		const parent = dirname(ancestor); if (parent === ancestor) break; ancestor = parent;
	}
	assert.ok(source, `Missing ${dependency} in the development dependency tree; do not use the live extension or install during acceptance`);
	symlinkSync(source, target, "junction");
}
const stateFile = join(directory, "parent-state.json");
const eventsFile = join(directory, "session-events.jsonl");
const probe = join(directory, "acceptance-observer.ts");
writeFileSync(probe, `import {writeFileSync,appendFileSync} from "node:fs";
export default function(api){
 const capture=(ctx)=>{const value={observedAt:Date.now(),pid:process.pid,cwd:ctx.cwd,id:ctx.sessionManager.getSessionId(),sessionFile:ctx.sessionManager.getSessionFile(),agents:[...(globalThis.__piCockpitAgentSuites?.get(ctx.sessionManager.getSessionId())?.records?.values()??[])],agentResults:ctx.sessionManager.getBranch().filter(entry=>entry.type==="custom_message"&&entry.customType==="pi-cockpit:agent-result").map(entry=>({content:entry.content,details:entry.details}))};writeFileSync(${JSON.stringify(stateFile)},JSON.stringify(value,null,2));return value;};
 api.on("session_start",(_event,ctx)=>{if(ctx.mode!=="tui"||process.env.PI_CONTEXT_METER_CORE_CHILD)return;const value=capture(ctx);appendFileSync(${JSON.stringify(eventsFile)},JSON.stringify(value)+"\\n");});
 api.registerCommand("acceptance-state",{description:"Write isolated acceptance observation",handler:(_args,ctx)=>{capture(ctx);ctx.ui.notify("ACCEPTANCE_STATE_WRITTEN","info");}});
}`);
const providerErrors: string[] = [];
let childRequests = 0;
const treeWrite = { prompt: "ACCEPTANCE_WRITE_IN_WORKTREE", path: "keep-this-change.txt", content: "Retain this native worktree write.\n", ack: "NATIVE_WORKTREE_WRITE_ACK" };
const parentWrite = { prompt: "ACCEPTANCE_WRITE_AFTER_RETURN", path: "only-in-parent.txt", content: "Written by the restored parent.\n", ack: "NATIVE_RESTORED_PARENT_WRITE_ACK" };
const writeRequests = new Map<string, number>();
const sockets = new Set<import("node:http").ServerResponse>();
const http = createServer(async (request, response) => {
	try {
		let body = ""; for await (const chunk of request) body += chunk;
		const payload = JSON.parse(body);
		assert.equal(request.headers.authorization, "Bearer acceptance-local-only");
		const users = payload.messages.filter((m: { role: string }) => m.role === "user").map((m: { content: unknown }) => typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((part) => part.text ?? "").join("\n") : JSON.stringify(m.content));
		const latest: string = users.at(-1) ?? "";
		const system = JSON.stringify(payload.messages.filter((m: { role: string }) => ["system", "developer"].includes(m.role)));
		const child = system.includes("You are a delegated agent");
		let calls: Array<{ name: string; args: object }> = [];
		if (child && users.some((text: string) => text.includes("ACCEPTANCE_RESTART_HOLD"))) {
			childRequests++; sockets.add(response); response.on("close", () => sockets.delete(response));
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.write(`data: ${JSON.stringify({ id: randomUUID(), object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: "RESTART_CHILD_RUNNING" }, finish_reason: null }] })}\n\n`);
			return;
		}
		const probeWrite = !child ? [treeWrite, parentWrite].find(probe => probe.prompt === latest) : undefined;
		if (probeWrite) {
			const round = (writeRequests.get(latest) ?? 0) + 1; writeRequests.set(latest, round);
			if (round === 1) {
				assert.notEqual(payload.messages.at(-1)?.role, "tool");
				calls = [{ name: "write", args: { path: probeWrite.path, content: probeWrite.content } }];
			} else {
				assert.equal(round, 2, "exactly one native write and one result per prompt");
				const result = payload.messages.at(-1); assert.equal(result?.role, "tool");
				assert.ok(JSON.stringify(result.content).includes(probeWrite.path), "the native result names the written file");
			}
		} else if (!child && payload.messages.at(-1)?.role !== "tool") {
			if (latest === "ACCEPTANCE_WORKFLOW") calls = [{ name: "Workflow", args: { script: 'export const meta={name:"acceptance-keyboard",description:"Keyboard acceptance",phases:["Audit"]}; phase("Audit"); await agent("ACCEPTANCE_WORKFLOW_CHILD");' } }];
			if (latest === "ACCEPTANCE_RESTART") calls = [{ name: "Agent", args: { name: "restart-watcher", description: "Full process restart probe", prompt: "ACCEPTANCE_RESTART_HOLD" } }];
		}
		const toolCalls = calls.map((call, index) => ({ index, id: randomUUID(), type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }));
		const message = { role: "assistant", content: calls.length ? null : child ? "WORKFLOW_CHILD_RESULT" : probeWrite?.ack ?? "ACCEPTANCE_PARENT_ACK", ...(calls.length ? { tool_calls: toolCalls } : {}) };
		const base = { id: randomUUID(), object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "fixture", usage: { prompt_tokens: 16, completion_tokens: 8, total_tokens: 24 } };
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
		response.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: calls.length ? "tool_calls" : "stop" }] })}\n\n`);
		response.end("data: [DONE]\n\n");
	} catch (error) { providerErrors.push(String(error)); response.writeHead(500); response.end("scripted provider error"); }
});
await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
const port = (http.address() as { port: number }).port;
writeFileSync(join(agentDirectory, "models.json"), JSON.stringify({ providers: { "acceptance-local": { api: "openai-completions", apiKey: "acceptance-local-only", baseUrl: `http://127.0.0.1:${port}/v1`, models: [{ id: "fixture", name: "fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 }] } } }));
writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({ extensions: [harness.directory, probe], defaultProvider: "acceptance-local", defaultModel: "fixture", defaultProjectTrust: "never", cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false }, quietStartup: true, lastChangelogVersion: "1.6.0" }));
await executeFile("git", ["init", workspace]);
await executeFile("git", ["-C", workspace, "-c", "user.name=Acceptance", "-c", "user.email=acceptance@example.invalid", "commit", "--allow-empty", "-m", "Isolated acceptance base"]);
const piRoot = resolvePiRoot();
const cli = join(piRoot, JSON.parse(readFileSync(join(piRoot, "package.json"), "utf8")).bin.pi);
const launcher = join(directory, "parent-launcher.mjs");
writeFileSync(launcher, `Object.assign(process.env,${JSON.stringify({ PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_COCKPIT_AGENT_TEAMS: "0" })});process.argv=[process.argv[0],${JSON.stringify(cli)},...process.argv.slice(2)];await import(${JSON.stringify(pathToFileURL(cli).href)});`);
const supervisor = join(directory, "parent-supervisor.mjs");
writeFileSync(supervisor, `import {spawn} from "node:child_process";import {readFileSync,writeFileSync,existsSync} from "node:fs";
let resume;for(;;){const child=spawn(process.execPath,[${JSON.stringify(launcher)},...process.argv.slice(2),...(resume?["--session",resume]:[])],{stdio:"inherit",env:process.env});await new Promise(resolve=>child.once("exit",resolve));if(!existsSync(${JSON.stringify(join(directory, "restart-request.json"))}))break;const request=JSON.parse(readFileSync(${JSON.stringify(join(directory, "restart-request.json"))},"utf8"));if(request.consumed)break;request.consumed=true;writeFileSync(${JSON.stringify(join(directory, "restart-request.json"))},JSON.stringify(request));resume=request.sessionFile;}`);
let core: Awaited<ReturnType<typeof isolatedCore>> | undefined;
let terminal = "";
const results: Array<{ check: string; status: string; detail?: string }> = [];
const state = () => JSON.parse(readFileSync(stateFile, "utf8")) as { pid: number; cwd: string; id: string; sessionFile: string; agents: Array<{ id: string; name: string; state: string }>; agentResults: Array<{ details?: { agentId?: string; exitConfirmed?: boolean } }> };
const wait = async (condition: () => boolean | Promise<boolean>, description: string, timeout = 90_000) => {
	const deadline = Date.now() + timeout;
	while (!await condition()) { assert.deepEqual(providerErrors, []); if (Date.now() > deadline) throw new Error(`Timed out: ${description}`); await new Promise((resolve) => setTimeout(resolve, 150)); }
};
const screen = async (label?: string) => { const text = await core!.hc(["read", terminal, "--lines", "300"]); if (label) writeFileSync(join(directory, `${label}.txt`), text); return text.replace(/[ \t]+/g, " "); };
const send = (text: string) => core!.hc(["send", terminal, text]);
const keys = (...keys: string[]) => core!.hc(["keys", terminal, ...keys]);
const shows = (pattern: RegExp, label: string) => wait(async () => pattern.test(await screen()), label);
const observe = async () => { const before = existsSync(stateFile) ? readFileSync(stateFile, "utf8") : ""; await send("/acceptance-state"); await wait(() => existsSync(stateFile) && readFileSync(stateFile, "utf8") !== before, "state observation"); return state(); };
const only = process.argv.find((arg) => arg.startsWith("--only="))?.split("=")[1];
const run = async (name: string, fn: () => Promise<void>) => { if (only && only !== name) return; try { await fn(); results.push({ check: name, status: "PASS" }); console.log(`PASS ${name}`); } catch (error) { const detail = error instanceof Error ? error.stack ?? error.message : String(error); results.push({ check: name, status: "FAIL", detail }); console.error(detail); await screen(`failure-${name}`).catch(() => {}); } writeFileSync(join(directory, "summary.json"), JSON.stringify(results, null, 2)); };
try {
	core = await isolatedCore(directory);
	const start = async (resume?: string) => { const record = await core!.json(["run", "--bg", "--no-parent", "--no-notify", "--name", `acceptance-${randomUUID().slice(0, 6)}`, "--cwd", workspace, "--", process.execPath, supervisor, "--offline", "--no-approve", "--no-context-files", "--session-dir", sessionDirectory, ...(resume ? ["--session", resume] : [])]); terminal = record.address; };
	await start();
	await wait(() => existsSync(stateFile), "real parent session startup");
	await send("ACCEPTANCE_PERSIST"); await shows(/ACCEPTANCE_PARENT_ACK/, "first persisted turn");
	const original = state();
	await run("worktree-native-switching", async () => {
		await send("/enter-worktree keyboard-check");
		await wait(() => state().id !== original.id, "native new session id");
		const entered = state(); assert.notEqual(resolve(entered.cwd), resolve(workspace));
		assert.ok(entered.cwd.includes("worktrees")); assert.equal(entered.pid, original.pid);
		await shows(/Entered worktree\.[\s\S]*Workspace[\s\S]*State\s+active/, "worktree entry feedback on the new context");
		await screen("worktree-entered");
		await send("/exit-worktree remove");
		await wait(() => state().id === original.id && !existsSync(entered.cwd), "native original session and clean worktree deletion");
		assert.equal(resolve(state().cwd), resolve(workspace));
		await shows(/Returned to the original session\.[\s\S]*Worktree removed/, "worktree removal feedback on the restored context");
		await screen("worktree-returned");
		await send("/enter-worktree keyboard-dirty");
		await wait(() => state().id !== original.id, "dirty worktree session");
		const retained = state();
		await send(treeWrite.prompt); await shows(new RegExp(treeWrite.ack), "the native worktree write returned to the model");
		assert.equal(writeRequests.get(treeWrite.prompt), 2);
		assert.equal(readFileSync(join(retained.cwd, treeWrite.path), "utf8"), treeWrite.content);
		assert.ok(!existsSync(join(workspace, treeWrite.path)), "a write in the entered worktree must not touch the parent");
		await send("/exit-worktree remove");
		await wait(() => state().id === original.id, "return from dirty worktree");
		assert.equal(readFileSync(join(retained.cwd, treeWrite.path), "utf8"), treeWrite.content);
		await shows(/Returned to the original session\.[\s\S]*Worktree retained/, "retained worktree path feedback");
		await screen("worktree-retained");
		await send(parentWrite.prompt); await shows(new RegExp(parentWrite.ack), "the restored parent's native write returned to the model");
		assert.equal(writeRequests.get(parentWrite.prompt), 2);
		assert.equal(readFileSync(join(workspace, parentWrite.path), "utf8"), parentWrite.content);
		assert.ok(!existsSync(join(retained.cwd, parentWrite.path)), "the restored parent must not write into the retained worktree");
		assert.equal(state().pid, original.pid); assert.equal(resolve(state().cwd), resolve(workspace));
		writeFileSync(join(directory, "worktree-tool-cwd.json"), JSON.stringify({ parent: workspace, retained: retained.cwd,
			worktreeFile: treeWrite.path, parentFile: parentWrite.path, modelRequestCounts: Object.fromEntries(writeRequests) }, null, 2));
	});
	await run("herdr-workflow-keyboard", async () => {
		// Inspect only the current screen: an earlier overlay in scrollback must not satisfy a transition.
		const viewport = async () => (await core!.hc(["read", terminal])).replace(/[ \t]+/g, " ");
		const displayed = async (pattern: RegExp, label: string): Promise<string> => {
			let text = "";
			await wait(async () => { text = await viewport(); return pattern.test(text); }, label);
			writeFileSync(join(directory, `${label}.txt`), text);
			return text;
		};
		// A trailing space bypasses slash-name completion, so Core's Enter executes the command.
		await send("/agent-backend ");
		const backend = await displayed(/Herdr backend available[\s\S]*Subagents and teammates[^\n]*Herdr terminal/, "herdr-parent-backend");
		assert.match(backend, /Forks and workflow agents[^\n]*in-process/, "workflow workers keep their native in-process backend inside a real Herdr parent");
		await send("ACCEPTANCE_WORKFLOW");
		const workflowRoot = join(sessionDirectory, "workflows");
		let completedPath = "";
		let completed: import("../src/agents/core/workflow/run-record.ts").WorkflowRecord | undefined;
		await wait(() => {
			if (!existsSync(workflowRoot)) return false;
			for (const path of readdirSync(workflowRoot, { recursive: true }).filter((path) => String(path).endsWith("run.json"))) {
				const filename = join(workflowRoot, String(path));
				const record = JSON.parse(readFileSync(filename, "utf8")) as import("../src/agents/core/workflow/run-record.ts").WorkflowRecord;
				if (record.meta.name === "acceptance-keyboard" && record.state === "completed") { completedPath = filename; completed = record; return true; }
			}
			return false;
		}, "durable workflow completion");
		assert.ok(completed);
		assert.equal(completed.sessionId, original.id);
		assert.equal(completed.agents.length, 1);
		assert.equal(completed.agents[0].state, "completed");
		assert.ok(completed.agents[0].transcriptFile && existsSync(completed.agents[0].transcriptFile), "completed worker has a real durable transcript");
		writeFileSync(join(directory, "workflow-durable-completion.json"), JSON.stringify({ path: completedPath, record: completed }, null, 2));
		await screen("workflow-parent-completed");
		await send("/workflows ");
		const overview = /Phases 1\/1[^\n]*[┬│|+][^\n]*Agents 1\/1 · all/;
		const phases = await displayed(overview, "workflow-phases-and-agents");
		assert.match(phases, /Audit 1\/1[^\n]*[│|][^\n]*Done/, "phase and completed agent appear in separate panes on the same row");
		assert.match(phases, /S save command/);
		await keys("right");
		await displayed(/❯ Agents 1\/1 · all/, "workflow-agent-pane-focus");
		for (const filter of ["running", "queued", "done", "failed", "blocked", "skipped", "interrupted", "all"] as const) {
			await keys("f");
			const populated = filter === "done" || filter === "all";
			const text = await displayed(new RegExp(`Agents ${populated ? "1/1" : "0/0"} · ${filter}`), `workflow-filter-${filter}`);
			assert.match(text, populated ? /Done/ : new RegExp(`No ${filter} agents\\.`), "filter changes both the pane count and its rows");
		}
		await keys("enter");
		const detail = /Agents 1\/1 · all[^\n]*[┬│|+][^\n]*Prompt \/ Activity \/ Outcome/;
		const collapsed = await displayed(detail, "workflow-agent-detail");
		assert.match(collapsed, /Workflow acceptance-keyboard > Audit/);
		assert.match(collapsed, /ACCEPTANCE_WORKFLOW_CHILD/);
		assert.match(collapsed, /enter\/e expand/);
		await keys("right");
		await displayed(/↑↓ scroll[\s\S]*enter\/e collapse/, "workflow-agent-detail-expanded");
		await keys("end");
		const outcome = await displayed(/Outcome[\s\S]*WORKFLOW_CHILD_RESULT/, "workflow-agent-outcome");
		assert.match(outcome, detail);
		await displayed(/c conversation/, "workflow-conversation-available");
		await keys("c");
		await displayed(/Read-only conversation/, "workflow-conversation-opened");
		await keys("end");
		await displayed(/Read-only conversation[\s\S]*assistant[\s\S]*WORKFLOW_CHILD_RESULT/, "workflow-agent-transcript");
		await keys("esc");
		const restored = await displayed(detail, "workflow-agent-detail-restored");
		assert.doesNotMatch(restored, /Read-only conversation/);
		assert.match(restored, /↑↓ scroll[\s\S]*enter\/e collapse/, "returning from conversation restores the detail focus and expanded state");
		assert.match(restored, /WORKFLOW_CHILD_RESULT/, "returning from conversation restores detail scroll");
		await keys("left", "esc");
		await displayed(overview, "workflow-phases-restored");
		await keys("esc");
		const beforeObservation = readFileSync(stateFile, "utf8");
		await send("/acceptance-state ");
		await wait(() => readFileSync(stateFile, "utf8") !== beforeObservation, "restored parent state observation");
		const parent = await displayed(/ACCEPTANCE_STATE_WRITTEN/, "workflow-parent-prompt-restored");
		assert.doesNotMatch(parent, /Phases 1\/1|Read-only conversation/);
		assert.equal(state().id, original.id);
		assert.equal(state().pid, original.pid);
		assert.equal(resolve(state().cwd), resolve(workspace));
		assert.deepEqual(providerErrors, []);
	});
	await run("full-parent-process-restart", async () => {
		await send("ACCEPTANCE_RESTART"); await wait(() => childRequests === 1, "real Herdr child streaming");
		const before = await observe(); const watcher = before.agents.find((agent) => agent.name === "restart-watcher"); assert.ok(watcher); writeFileSync(join(directory, "before-restart.json"), JSON.stringify(before, null, 2));
		const persisted = JSON.parse(readFileSync(`${(watcher as { sessionFile?: string }).sessionFile}.core.json`, "utf8"));
		writeFileSync(join(directory, "restart-launch.json"), JSON.stringify(persisted, null, 2));
		writeFileSync(join(directory, "terminals-before-restart.json"), JSON.stringify(await core!.json(["ls", "--all"]), null, 2));
		if (process.argv.includes("--restart-new-terminal")) {
			await core!.hc(["kill", terminal]); await core!.hc(["rm", terminal]); await start(before.sessionFile);
		} else {
			// A Core terminal is the stable ownership boundary. Kill the actual CLI parent, not
			// the terminal supervisor; the next CLI process reopens the exact saved session.
			assert.equal((await core!.json(["server", "status"])).pid, core!.pid);
			assert.equal((await core!.json(["get", terminal])).state, "live");
			assert.equal(state().pid, before.pid); assert.notEqual(before.pid, process.pid);
			writeFileSync(join(directory, "restart-request.json"), JSON.stringify({ sessionFile: before.sessionFile }));
			process.kill(before.pid);
		}
		await wait(() => state().pid !== before.pid, "new parent process");
		const after = state(); assert.equal(after.id, before.id, "must reopen the same session");
		await send("/list-agents"); await screen("after-restart-list");
		writeFileSync(join(directory, "after-restart.json"), JSON.stringify(after, null, 2));
		writeFileSync(join(directory, "terminals-after-restart.json"), JSON.stringify(await core!.json(["ls", "--all"]), null, 2));
		const recordsRestored = after.agents.some((agent) => agent.id === watcher.id);
		for (const response of sockets) { response.write(`data: ${JSON.stringify({ id: randomUUID(), object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, delta: { content: "RESTART_CHILD_COMPLETED" }, finish_reason: "stop" }] })}\n\n`); response.end("data: [DONE]\n\n"); }
		await wait(() => existsSync(persisted.resultFile), "surviving real child writes completed result");
		writeFileSync(join(directory, "restart-child-result.json"), readFileSync(persisted.resultFile));
		let delivered = false;
		const deliveryDeadline = Date.now() + 15_000;
		while (Date.now() < deliveryDeadline && !delivered) { delivered = /RESTART_CHILD_COMPLETED/.test(await screen()); if (!delivered) await new Promise((resolve) => setTimeout(resolve, 500)); }
		if (!delivered) {
			const entries = readFileSync(after.sessionFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
			delivered = entries.some((entry) => entry.type === "custom_message" && entry.customType === "pi-cockpit:agent-result" && entry.details?.agentId === watcher.id);
		}
		writeFileSync(join(directory, "restart-delivery-detection.json"), JSON.stringify({ delivered, screenMayCollapseResult: true }));
		await screen("recovered-monitor-result");
		const completed = await observe(); const restoredWatcher = completed.agents.find((agent) => agent.id === watcher.id);
		const deliveries = completed.agentResults.filter((message) => message.details?.agentId === watcher.id);
		writeFileSync(join(directory, "after-restart-completed.json"), JSON.stringify(completed, null, 2));
		writeFileSync(join(directory, "restart-recovery.json"), JSON.stringify({ recordsRestored, delivered, terminalState: restoredWatcher?.state, deliveryCount: deliveries.length, exitConfirmed: deliveries[0]?.details?.exitConfirmed, beforePid: before.pid, afterPid: after.pid, sameSession: after.id === before.id, watcherId: watcher.id, childResult: JSON.parse(readFileSync(persisted.resultFile, "utf8")) }, null, 2));
		assert.ok(recordsRestored, "full restart must restore persisted agent record before monitoring can resume");
		assert.ok(delivered, "recovered monitor must deliver surviving child completion");
		assert.equal(restoredWatcher?.state, "completed", "recovered monitor updates restored registry record");
		assert.equal(deliveries.length, 1, "recovered child result delivered exactly once");
		assert.equal(deliveries[0]?.details?.exitConfirmed, true, "monitor confirms owned terminal exit before delivery");
	});
} finally {
	for (const response of sockets) response.destroy(); http.closeAllConnections(); await new Promise<void>((resolve) => http.close(() => resolve()));
	await core?.dispose();
	writeFileSync(join(directory, "provider-errors.json"), JSON.stringify(providerErrors));
	writeFileSync(join(directory, "harness.json"), JSON.stringify({ directory: harness.directory }));
	console.log(`Evidence: ${directory}`);
}
if (results.some((r) => r.status === "FAIL")) process.exitCode = 1;
