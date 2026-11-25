/** Real SDK parent and real Pi children, with one shared scenario for both executors.
 * No model accounts or user Core endpoints are used. Run: node --experimental-strip-types scripts/check-team-system.mts --run
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "../tests/support/harness.mts";
import { isolatedCore } from "../tests/support/isolated-core.mts";
import type { AgentSession, AgentSessionRuntime, ExtensionUIContext } from "@earendil-works/pi-coding-agent";

if (!process.argv.includes("--run")) { console.log("Opt in with --run; local provider only, isolated Windows Core for Herdr."); process.exit(0); }
const selected = process.argv.find((arg) => arg.startsWith("--backend="))?.split("=")[1];
assert.ok(!selected || ["in-process", "herdr"].includes(selected), "unknown backend");
const evidence = resolve(process.env.PI_COCKPIT_ACCEPTANCE_DIR ?? join(tmpdir(), "pi-cockpit-r2", `acceptance-team-${Date.now()}`));
mkdirSync(evidence, { recursive: true });
console.log(`Evidence: ${evidence}`);
type Call = { name: string; parameters: Record<string, unknown> };
type Request = { member: string; users: string[]; tools: string[] };
const members = ["alpha", "beta", "gamma"];
const summary: Array<{ backend: string; passed: string[]; error?: string }> = [];
const textOf = (content: unknown): string => typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => part.text ?? "").join("\n") : JSON.stringify(content ?? "");

async function check(backend: "in-process" | "herdr") {
	const directory = join(evidence, backend); mkdirSync(directory, { recursive: true });
	const original = { ...process.env };
	const harness = createTestHarness();
	const extension = fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"));
	const agentDirectory = join(directory, "agent"); mkdirSync(agentDirectory, { recursive: true });
	let core: Awaited<ReturnType<typeof isolatedCore>> | undefined;
	let parent: AgentSession | undefined;
	let runtime: AgentSessionRuntime | undefined;
	const passed: string[] = [];
	const errors: string[] = [];
	const requests: Request[] = [];
	const handled = new Set<string>();
	const claims = new Map<string, string>();
	const completed: string[] = [];
	let calls: Call[] = [];
	const log = (message: string) => { console.log(`[${backend}] ${message}`); };
	const pass = (message: string) => { passed.push(message); log(`PASS ${message}`); };
	const server = createServer(async (request, response) => {
		try {
			let body = ""; for await (const chunk of request) body += chunk;
			const payload = JSON.parse(body);
			assert.equal(request.headers.authorization, "Bearer acceptance-local-only");
			const users: string[] = payload.messages.filter((m: { role: string }) => m.role === "user").map((m: { content: unknown }) => textOf(m.content));
			const system = payload.messages.filter((m: { role: string }) => ["system", "developer"].includes(m.role)).map((m: { content: unknown }) => textOf(m.content)).join("\n");
			const child = system.includes("You are a delegated agent");
			const member = child ? users.join("\n").match(/ACCEPTANCE_MEMBER:(alpha|beta|gamma)/)?.[1] ?? "unknown" : "parent";
			const tools: string[] = (payload.tools ?? []).map((t: { function: { name: string } }) => t.function.name);
			requests.push({ member, users, tools });
			writeFileSync(join(directory, "requests.json"), JSON.stringify(requests, null, 2));
			let next: Call[] = [];
			let answer = child ? `IDLE_${member}` : "PARENT_ACK";
			if (!child) { next = calls; calls = []; }
			else {
				const once = (key: string) => { const id = `${member}:${key}`; if (handled.has(id)) return false; handled.add(id); return true; };
				// Pi can batch several inbox messages into one request; the scripted provider must handle each unread instruction.
				for (const latest of users) {
					const ring = latest.match(/RING_TO:(alpha|beta|gamma)/)?.[1];
					if (ring && once(`ring-${ring}`)) next.push({ name: "SendMessage", parameters: { to: ring, message: `PEER_FROM:${member}` } });
					const assigned = latest.match(/Task (\d+) assigned:/)?.[1];
					if (assigned) claims.set(assigned, member);
					if (latest.includes("COMPLETE_ASSIGNED")) {
						const task = [...claims].find(([id, owner]) => owner === member && !completed.includes(id));
						if (task && once(`complete-${task[0]}`)) { completed.push(task[0]); next.push({ name: "TaskUpdate", parameters: { taskId: task[0], status: "completed" } }); }
					}
					const shutdown = latest.match(/Shutdown requested \(([a-f0-9-]+)\)/)?.[1];
					if (shutdown && once(shutdown)) next.push({ name: "SendMessage", parameters: { to: "team-lead", message: { type: "shutdown_response", requestId: shutdown, approve: !latest.includes("DENY_ONCE"), reason: "scripted decision" } } });
				}
			}
			const toolCalls = next.map((call, index) => ({ index, id: randomUUID(), type: "function", function: { name: call.name, arguments: JSON.stringify(call.parameters) } }));
			const message = { role: "assistant", content: toolCalls.length ? null : answer, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
			const base = { id: randomUUID(), object: "chat.completion", created: Math.floor(Date.now() / 1000), model: "fixture", usage: { prompt_tokens: 16, completion_tokens: 8, total_tokens: 24 } };
			const reason = toolCalls.length ? "tool_calls" : "stop";
			if (payload.stream) {
				response.writeHead(200, { "content-type": "text/event-stream" });
				response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
				response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: reason }] })}\n\n`);
				response.end("data: [DONE]\n\n");
			} else { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ ...base, choices: [{ index: 0, message, finish_reason: reason }] })); }
		} catch (error) { errors.push(String(error)); response.writeHead(500); response.end("scripted provider failed"); }
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;
	const wait = async (condition: () => boolean, description: string, timeout = 90_000) => {
		const deadline = Date.now() + timeout;
		while (!condition()) {
			assert.deepEqual(errors, []);
			if (Date.now() > deadline) throw new Error(`Timed out: ${description}`);
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
	};
	try {
		delete process.env.PI_CONTEXT_METER_CORE_CHILD;
		for (const key of Object.keys(process.env)) if (/^(HC_|HERDR_)/.test(key)) delete process.env[key];
		if (backend === "herdr") {
			core = await isolatedCore(directory);
			const anchor = await core.json(["run", "--bg", "--no-parent", "--no-notify", "--name", "acceptance-parent", "--cwd", harness.directory, "--", process.execPath, "-e", "setInterval(()=>{},1000)"]);
			Object.assign(process.env, core.environment, { HC_TERMINAL_ID: anchor.address, HC_TERMINAL_SOCKET: core.socket });
		}
		Object.assign(process.env, { PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", PI_COCKPIT_AGENT_TEAMS: "1" });
		writeFileSync(join(agentDirectory, "models.json"), JSON.stringify({ providers: { "acceptance-local": { api: "openai-completions", apiKey: "acceptance-local-only", baseUrl: `http://127.0.0.1:${port}/v1`, models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 }] } } }));
		writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({ extensions: [harness.directory], defaultProvider: "acceptance-local", defaultModel: "fixture", defaultProjectTrust: "never", cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false }, quietStartup: true }));
		const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
		const services = await sdk.createAgentSessionServices({ cwd: harness.directory, agentDir: agentDirectory, resourceLoaderOptions: { additionalExtensionPaths: [extension], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
		assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
		const model = services.modelRuntime.getModel("acceptance-local", "fixture"); assert.ok(model);
		parent = (await sdk.createAgentSessionFromServices({ services, model, thinkingLevel: "off", sessionManager: sdk.SessionManager.create(harness.directory, join(directory, "parents")) })).session;
		runtime = new sdk.AgentSessionRuntime(parent, services, async () => { throw new Error("unexpected replacement"); });
		const methods = ["select", "confirm", "input", "notify", "setStatus", "setWorkingMessage", "setWorkingVisible", "setWorkingIndicator", "setHiddenThinkingLabel", "setWidget", "setFooter", "setHeader", "setTitle", "custom", "pasteToEditor", "setEditorText", "editor", "addAutocompleteProvider", "setEditorComponent", "getEditorComponent", "getTheme", "setTheme", "setToolsExpanded"];
		const ui = { ...Object.fromEntries(methods.map((name) => [name, () => undefined])), onTerminalInput: () => () => {}, getEditorText: () => "", getAllThemes: () => [], getToolsExpanded: () => false } as unknown as ExtensionUIContext;
		await parent.bindExtensions({ mode: "tui", uiContext: ui, onError: (error) => errors.push(error.error) });
		const lastTool = (name: string) => { const result = parent!.messages.findLast((message) => message.role === "toolResult" && message.toolName === name); assert.ok(result?.role === "toolResult", `missing ${name}`); return result; };
		const call = async (...next: Call[]) => { await parent!.waitForIdle(); calls = next; await parent!.prompt(`ACCEPTANCE_STEP:${randomUUID()}`); await parent!.waitForIdle(); assert.deepEqual(errors, []); };
		const custom = (text: string) => parent!.messages.some((message) => message.role === "custom" && textOf(message.content).includes(text));
		for (const member of members) {
			log(`launch ${member}`);
			await call({ name: "Agent", parameters: { name: member, description: `acceptance ${member}`, prompt: `ACCEPTANCE_MEMBER:${member}` } });
			assert.equal(lastTool("Agent").isError, false, textOf(lastTool("Agent").content));
			assert.equal((lastTool("Agent").details as { backend: string }).backend, backend);
			await wait(() => requests.some((r) => r.member === member), `${member} first request`);
		}
		pass("three real teammates started on requested backend");
		for (const [index, member] of members.entries()) await call({ name: "SendMessage", parameters: { to: member, message: `RING_TO:${members[(index + 1) % members.length]}` } });
		for (const [index, member] of members.entries()) {
			const receiver = members[(index + 1) % members.length];
			await wait(() => requests.some((r) => r.member === receiver && r.users.some((text) => text.includes(`PEER_FROM:${member}`) && text.includes(`agent "${member}"`))), `${member} to ${receiver} with sender identity`);
		}
		pass("three-way peer messages preserve sender identities and live conversations");
		assert.ok(requests.filter((r) => members.includes(r.member)).every((r) => !r.tools.includes("Agent")), "teammates must not create nested teams");
		await call({ name: "TaskCreate", parameters: { subject: "Acceptance gate", description: "Lead-owned dependency gate" } });
		const gate = (lastTool("TaskCreate").details as { id: string }).id;
		await call({ name: "TaskUpdate", parameters: { taskId: gate, owner: "team-lead", status: "in_progress" } });
		const ids: string[] = [];
		for (const member of members) {
			await call({ name: "TaskCreate", parameters: { subject: `Acceptance work ${member}`, description: "Claim once after gate completes" } });
			const id = (lastTool("TaskCreate").details as { id: string }).id; ids.push(id);
			await call({ name: "TaskUpdate", parameters: { taskId: id, addBlockedBy: [gate] } });
		}
		await call({ name: "TaskUpdate", parameters: { taskId: ids[0], owner: "alpha", status: "in_progress" } });
		assert.equal(lastTool("TaskUpdate").isError, true, "blocked task claim must fail");
		assert.equal(claims.size, 0, "blocked tasks must not be dispatched");
		await call({ name: "TaskUpdate", parameters: { taskId: gate, status: "completed" } });
		for (const member of members) await call({ name: "SendMessage", parameters: { to: member, message: "CHECK_AVAILABLE_TASKS" } });
		await wait(() => ids.every((id) => claims.has(id)), "one unblocked task claimed per member");
		assert.equal(new Set(ids.map((id) => claims.get(id))).size, 3, "in-progress tasks must have three distinct owners");
		await call({ name: "TaskList", parameters: {} });
		const claimed = lastTool("TaskList").details as Array<{ id: string; status: string; owner: string; blockedBy: string[] }>;
		for (const id of ids) { const task = claimed.find((t) => t.id === id)!; assert.equal(task.status, "in_progress"); assert.equal(task.owner, claims.get(id)); assert.deepEqual(task.blockedBy, []); }
		for (const member of members) await call({ name: "SendMessage", parameters: { to: member, message: "COMPLETE_ASSIGNED" } });
		await wait(() => completed.length === 3, "all members issued completion");
		await wait(() => {
			const team = `session-${parent!.sessionManager.getSessionId().slice(0, 8)}`;
			const tasks = JSON.parse(readFileSync(join(agentDirectory, "tasks", team, "tasks.json"), "utf8")).tasks;
			return ids.every((id) => tasks.find((t: { id: string }) => t.id === id)?.status === "completed");
		}, "all three task completions committed");
		pass("dependencies block early claims; three distinct members claim once and complete shared tasks");
		await call({ name: "SendMessage", parameters: { to: "alpha", message: { type: "shutdown_request", reason: "DENY_ONCE" } } });
		await wait(() => custom("Shutdown declined"), "shutdown refusal delivered");
		await call({ name: "ListAgents", parameters: {} });
		const deniedList = textOf(lastTool("ListAgents").content);
		writeFileSync(join(directory, "after-denial.txt"), deniedList);
		assert.ok(deniedList.split("\n").some((line) => line.includes("alpha") && !line.includes("stopped")), "a declined shutdown must keep alpha live");
		for (const member of members) await call({ name: "SendMessage", parameters: { to: member, message: { type: "shutdown_request", reason: "All work completed" } } });
		await wait(() => parent!.messages.filter((m) => m.role === "custom" && textOf(m.content).includes("Shutdown accepted")).length === 3, "all matching approvals delivered");
		await call({ name: "ListAgents", parameters: {} });
		const finalList = textOf(lastTool("ListAgents").content); writeFileSync(join(directory, "final-agents.txt"), finalList);
		for (const member of members) assert.ok(finalList.split("\n").some((line) => line.includes(member) && line.includes("stopped")), `${member} must be stopped: ${finalList}`);
		pass("shutdown refusal keeps member alive; matching approvals stop all three");
		const team = `session-${parent.sessionManager.getSessionId().slice(0, 8)}`;
		await runtime.dispose(); runtime = undefined;
		await wait(() => !existsSync(join(agentDirectory, "teams", team, "config.json")), "team cleanup");
		assert.ok(existsSync(join(agentDirectory, "tasks", team, "tasks.json")), "task history survives team cleanup");
		pass("parent shutdown removes team configuration and preserves completed task history");
		summary.push({ backend, passed });
	} catch (error) {
		const message = error instanceof Error ? error.stack ?? error.message : String(error);
		summary.push({ backend, passed, error: message });
		writeFileSync(join(directory, "failure.txt"), message);
		console.error(message);
	} finally {
		if (parent) writeFileSync(join(directory, "parent-messages.json"), JSON.stringify(parent.messages, null, 2));
		await parent?.abort().catch(() => {});
		await runtime?.dispose().catch((error) => errors.push(`dispose: ${error}`));
		server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve()));
		await core?.dispose();
		for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
		Object.assign(process.env, original);
		writeFileSync(join(directory, "errors.json"), JSON.stringify(errors, null, 2));
		assert.deepEqual(errors, [], "provider, extension and cleanup errors must fail acceptance");
		writeFileSync(join(directory, "harness.json"), JSON.stringify({ directory: harness.directory }));
		// Keep the copied package and session artifacts for reproducible evidence.
	}
}
for (const backend of ["in-process", "herdr"] as const) {
	if (selected && backend !== selected) continue;
	if (backend === "herdr" && process.platform !== "win32") { summary.push({ backend, passed: [], error: "UNIMPLEMENTED: non-Windows Herdr acceptance" }); continue; }
	await check(backend);
	writeFileSync(join(evidence, "summary.json"), JSON.stringify(summary, null, 2));
}
console.log(JSON.stringify(summary, null, 2));
if (summary.some((result) => result.error)) process.exitCode = 1;
