/**
 * Opt-in system check of how agents and workflows appear in the terminal UI: the real Pi CLI in a pseudo-terminal
 * of a disposable Herdr Core, against a loopback model. No provider account is called.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedPiEnvironment } from "./support/isolated-pi-environment.mts";
import { createTestHarness, resolvePiRoot } from "../tests/support/harness.mts";
import { createPseudoTerminals, waitUntil, type PseudoTerminals } from "../tests/support/pseudo-terminals.mts";

if (!process.argv.includes("--run")) {
	console.log("SKIP: use --run to start the real Pi CLI in a pseudo-terminal with isolated settings and a loopback model; add --screens to print the screens.");
	process.exit(0);
}

interface ChatMessage { role: string; content: unknown; }
interface ToolDeclaration { function: { name: string; parameters?: { properties?: Record<string, unknown> } } }
interface ToolCall { name: string; parameters: Record<string, unknown>; }

const WORKFLOW_SCRIPT = [
	`export const meta = { name: "audit", description: "Audit two files", phases: ["Check"] };`,
	`log("Found 2 files");`,
	`return await parallel(["a", "b"], (file) => agent("FIXTURE_JOB:wf " + file, { label: file, phase: "Check" }));`,
].join("\n");
const SCRIPT_CALL = `try { await tools.Agent({ description: "from a script", prompt: "FIXTURE_JOB:script" }); return "CALLED"; } catch (error) { return "REFUSED: " + error.message; }`;

const harness = createTestHarness();
const agentDirectory = join(harness.directory, "agent");
const workspace = join(harness.directory, "workspace");
for (const path of [agentDirectory, workspace]) mkdirSync(path, { recursive: true });
writeFileSync(join(workspace, "notes.txt"), "AGENT_DISPLAY_READ_OK\n");
const piRoot = resolvePiRoot();
const cliManifest: { bin: { pi: string }; version: string } = JSON.parse(readFileSync(join(piRoot, "package.json"), "utf8"));

const textOf = (content: unknown): string => typeof content === "string" ? content
	: Array.isArray(content) ? content.map((part) => typeof part?.text === "string" ? part.text : "").join("") : "";
/** Requests of agents, by the job named in their prompt. A held job answers when its gate is released. */
const jobs = new Map<string, number>();
const gates = new Map<string, { promise: Promise<void>; release(): void }>();
for (const name of ["bg", "wf"]) {
	let release = (): void => {};
	const promise = new Promise<void>((resolve) => { release = resolve; });
	gates.set(name, { promise, release });
}
let parentRequests = 0;
/** What the script that called Agent from inside codemode came back with. */
let scriptResult: string | undefined;
let codemodeArgument: string | undefined;
const requestErrors: string[] = [];

const httpServer = createServer(async (request, response) => {
	try {
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const payload: { messages: ChatMessage[]; tools?: ToolDeclaration[] } = JSON.parse(body);
		const users = payload.messages.filter((message) => message.role === "user").map((message) => textOf(message.content));
		const answered = payload.messages.at(-1)?.role === "tool";
		const job = users.join("\n").match(/FIXTURE_JOB:(\w+)/)?.[1];
		let reply: string | ToolCall;
		if (job) {
			jobs.set(job, (jobs.get(job) ?? 0) + 1);
			await gates.get(job)?.promise;
			if (job === "fg" && answered) assert.match(textOf(payload.messages.at(-1)?.content), /AGENT_DISPLAY_READ_OK/, "the real file content, not its path, reaches the child model");
			reply = job === "fg" && !answered ? { name: "read", parameters: { path: "notes.txt" } } : `CHILD_${job.toUpperCase()}_OK`;
		} else {
			parentRequests++;
			const prompt = users.at(-1) ?? "";
			const codemode = payload.tools?.find((tool) => tool.function.name === "codemode");
			codemodeArgument ??= Object.keys(codemode?.function.parameters?.properties ?? {})[0];
			if (answered) {
				if (prompt.includes("CODEMODE")) scriptResult = textOf(payload.messages.at(-1)?.content);
				reply = `PARENT_${["FOREGROUND", "BACKGROUND", "CODEMODE", "WORKFLOW"].find(key => prompt.includes(key)) ?? "OTHER"}_DONE`;
			} else if (prompt.includes("FOREGROUND")) reply = { name: "Agent", parameters: { description: "Inspect notes", prompt: "FIXTURE_JOB:fg", subagent_type: "Explore", run_in_background: false } };
			else if (prompt.includes("BACKGROUND")) reply = { name: "Agent", parameters: { description: "Survey code", prompt: "FIXTURE_JOB:bg", name: "surveyor" } };
			else if (prompt.includes("WORKFLOW")) reply = { name: "Workflow", parameters: { script: WORKFLOW_SCRIPT } };
			else if (prompt.includes("CODEMODE") && codemodeArgument) reply = { name: "codemode", parameters: { [codemodeArgument]: SCRIPT_CALL } };
			else reply = "PARENT_ACK";
		}
		const message = typeof reply === "string" ? { role: "assistant", content: reply }
			: { role: "assistant", content: null, tool_calls: [{ index: 0, id: randomUUID(), type: "function", function: { name: reply.name, arguments: JSON.stringify(reply.parameters) } }] };
		const finishReason = typeof reply === "string" ? "stop" : "tool_calls";
		const completion = { id: randomUUID(), object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "fixture", usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 } };
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write(`data: ${JSON.stringify({ ...completion, choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
		response.write(`data: ${JSON.stringify({ ...completion, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\n`);
		response.end("data: [DONE]\n\n");
	} catch (error) {
		requestErrors.push(error instanceof Error ? error.message : String(error));
		response.writeHead(500);
		response.end("fixture failed");
	}
});
await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
const port = (httpServer.address() as { port: number }).port;
writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({
	extensions: [fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"))], defaultTools: ["+codemode"],
	defaultProvider: "display-check", defaultModel: "fixture", defaultProjectTrust: "never", cacheWarming: "off", quietStartup: true, lastChangelogVersion: cliManifest.version,
}));
writeFileSync(join(agentDirectory, "models.json"), JSON.stringify({ providers: { "display-check": {
	api: "openai-completions", apiKey: "unused-local-fixture", baseUrl: `http://127.0.0.1:${port}/v1`,
	models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 }],
} } }));

const passed: string[] = [];
let terminals: PseudoTerminals | undefined;
try {
	terminals = await createPseudoTerminals({ directory: harness.directory, cliPath: join(piRoot, cliManifest.bin.pi), cwd: workspace,
		coreEnvironment: isolatedPiEnvironment(harness.directory, agentDirectory), environment: { PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
	if (!terminals) {
		console.log("SKIP: this check needs Herdr Core's hc on Windows for a pseudo-terminal.");
	} else {
		const terminal = terminals;
		const NAME = "display";
		/** The screen with runs of spaces collapsed, so a wrapped or padded line still matches. */
		const screen = async (label?: string): Promise<string> => {
			const text = await terminal.screen(NAME, 0);
			if (label && process.argv.includes("--screens")) console.log(`--- ${label} ---\n${text.split("\n").filter((line) => line.trim()).join("\n")}`);
			return text.replace(/[ \t]+/g, " ");
		};
		const shows = (pattern: RegExp, description: string, timeoutMs?: number): Promise<void> =>
			waitUntil(async () => pattern.test(await screen()), `${description} on the screen`, timeoutMs, () => terminal.screen(NAME, 0));
		/** Sends a prompt once the previous run has had its answer. */
		const prompt = async (text: string): Promise<void> => {
			const before = parentRequests;
			await terminal.send(NAME, text);
			await waitUntil(() => parentRequests > before, `the model request for ${text}`, 30_000, () => terminal.screen(NAME, 0));
		};

		await terminal.start(NAME, ["--offline", "--no-approve", "--no-context-files", "--no-session"]);
		await shows(/fixture/, "the started session");

		await prompt("FOREGROUND");
		await shows(/PARENT_FOREGROUND_DONE/, "the answer after the waited-for agent");
		assert.equal(jobs.get("fg"), 2, "one child turn before read and one after its result");
		let text = await screen("an agent the model waited for");
		assert.match(text, /Agent Inspect notes Explore/);
		assert.match(text, /└ Done · 1 tool call · [\d.]+[kM]? tokens · \d+s/);
		assert.doesNotMatch(text, /run_in_background|FIXTURE_JOB:fg/, "the call is a card, not its JSON arguments");
		passed.push("a waited-for Agent call is one card: type description, then Done with its counts");

		const beforeBackground = parentRequests;
		await prompt("BACKGROUND");
		await waitUntil(() => jobs.get("bg") === 1, "the background agent's request");
		await shows(/Running in the background \(↓ to manage\)/, "the background card");
		text = await screen("a background agent while it runs");
		assert.match(text, /Agent Survey code @surveyor/);
		assert.match(text, /surveyor general-purpose · Survey code/, "a separate agent row, not the call heading, names the running agent");
		gates.get("bg")!.release();
		await shows(/Agent general-purpose@surveyor · completed/, "the result notice");
		await waitUntil(() => parentRequests >= beforeBackground + 3, "the parent's turn for the result");
		text = await screen("a background agent's result");
		assert.match(text, /● Agent general-purpose@surveyor · completed[\s\S]*└ [\d.]+[kM]? tokens · \d+s/);
		assert.doesNotMatch(text, /To continue its work, send it a message/, "the collapsed notice holds no result text");
		passed.push("a background Agent call says where it runs, and its result arrives as a one-line notice that wakes the parent");

		if (!codemodeArgument) console.log("SKIP: this Pi offers no codemode tool, so calling Agent from a script could not be tried.");
		else {
			await prompt("CODEMODE");
			await waitUntil(() => scriptResult !== undefined, "the script's result", 30_000, () => terminal.screen(NAME, 0));
			assert.match(scriptResult!, /REFUSED:.*Agent/i, "the codemode script caught the Agent boundary, not an unrelated tool failure");
			assert.doesNotMatch(scriptResult!, /CALLED/, scriptResult);
			assert.equal(jobs.get("script"), undefined, "no agent was started from inside a script");
			passed.push(`a codemode script cannot call Agent (${scriptResult!.split("\n").find((line) => /REFUSED|not |fail/i.test(line))?.trim().slice(0, 90) ?? "refused"})`);
			await shows(/PARENT_CODEMODE_DONE/, "the answer to this particular codemode turn");
		}

		await prompt("WORKFLOW");
		await waitUntil(() => jobs.get("wf") === 2, "both workflow agents' requests", 30_000, () => terminal.screen(NAME, 0));
		await shows(/audit 0\/2 agents · [^\n]* · running/, "the live Workflow card's header and counter");
		text = await screen("a workflow launch");
		assert.match(text, /Workflow audit/);
		assert.doesNotMatch(text, /export const meta/, "the call is a card, not its script");
		assert.match(text, /Check · 0\/2/);
		assert.match(text, /a · Running/); assert.match(text, /b · Running/);
		assert.match(text, /audit · running · 0\/2 agents · [^\n]*tokens · \/workflows/, "a separate status line points to the inspector");
		gates.get("wf")!.release();
		await shows(/Workflow audit · completed/, "the workflow's result notice");
		text = await screen("a workflow's result");
		assert.match(text, /audit 2\/2 agents · [^\n]* · done/);
		await terminal.send(NAME, "/workflows");
		await shows(/Phases 1\/1[^\n]*Agents 1\/2 · all/, "phase and agent columns in the same frame");
		text = await screen("/workflows: phases and agents");
		assert.match(text, /Workflow audit/); assert.match(text, /completed · 2\/2 agents · [\d.]+k? tokens/);
		assert.match(text, /Found 2 files/); assert.match(text, /❯ Check 2\/2/);
		assert.match(text, /❯ ✔ a · Done/); assert.match(text, /✔ b · Done/);
		await terminal.keys(NAME, "enter");
		await shows(/Agents 1\/2 · all[^\n]*Prompt \/ Activity \/ Outcome/, "the selected agent detail column");
		text = await screen("/workflows: selected agent details");
		assert.match(text, /Workflow audit > Check/); assert.match(text, /Prompt[\s\S]*FIXTURE_JOB:wf a/);
		assert.match(text, /Outcome[\s\S]*CHILD_WF_OK/);
		await terminal.keys(NAME, "c");
		await shows(/a · Read-only conversation[\s\S]*FIXTURE_JOB:wf a[\s\S]*CHILD_WF_OK/, "selected agent's full transcript");
		await terminal.keys(NAME, "esc");
		await shows(/Agents 1\/2 · all[^\n]*Prompt \/ Activity \/ Outcome/, "return to the originating agent");
		await terminal.keys(NAME, "esc");
		await shows(/Phases 1\/1[^\n]*Agents 1\/2 · all/, "return to the phase overview");
		await terminal.keys(NAME, "esc");
		await waitUntil(async () => { const frame = await screen(); return !frame.includes("Phases 1/1") && frame.includes("Workflow audit · completed"); }, "return to the parent conversation");
		assert.equal(jobs.get("bg"), 1); assert.equal(jobs.get("wf"), 2);
		passed.push("one live Workflow card, one result notice, a two-column inspector and a full conversation with keyboard return");
		assert.deepEqual(requestErrors, []);
	}
	for (const line of passed) console.log(`PASS: ${line}`);
	console.log(`Pi ${cliManifest.version}; no provider account was called.`);
} finally {
	for (const gate of gates.values()) gate.release();
	try {
		if (terminals) {
			await terminals.dispose();
			console.log(`Original Core PID unchanged: ${terminals.originalCorePid ?? "(not running)"}`);
		}
	} finally {
		httpServer.closeAllConnections();
		try { await new Promise<void>((resolve) => httpServer.close(() => resolve())); }
		finally { harness.dispose(); }
	}
}
