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
writeFileSync(join(workspace, "notes.txt"), "notes\n");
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
			reply = job === "fg" && !answered ? { name: "read", parameters: { path: "notes.txt" } } : `CHILD_${job.toUpperCase()}_OK`;
		} else {
			parentRequests++;
			const prompt = users.at(-1) ?? "";
			const codemode = payload.tools?.find((tool) => tool.function.name === "codemode");
			codemodeArgument ??= Object.keys(codemode?.function.parameters?.properties ?? {})[0];
			if (answered) {
				if (prompt.includes("CODEMODE")) scriptResult = textOf(payload.messages.at(-1)?.content);
				reply = "PARENT_DONE";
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
	terminals = await createPseudoTerminals({ directory: harness.directory, cliPath: join(piRoot, cliManifest.bin.pi), cwd: workspace, environment: { PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
	if (!terminals) {
		console.log("SKIP: this check needs Herdr Core's hc on Windows for a pseudo-terminal.");
	} else {
		const terminal = terminals;
		const NAME = "display";
		/** The screen with runs of spaces collapsed, so a wrapped or padded line still matches. */
		const screen = async (label?: string): Promise<string> => {
			const text = await terminal.screen(NAME);
			if (label && process.argv.includes("--screens")) console.log(`--- ${label} ---\n${text.split("\n").filter((line) => line.trim()).join("\n")}`);
			return text.replace(/[ \t]+/g, " ");
		};
		const shows = (pattern: RegExp, description: string, timeoutMs?: number): Promise<void> =>
			waitUntil(async () => pattern.test(await screen()), `${description} on the screen`, timeoutMs, () => terminal.screen(NAME));
		/** Sends a prompt once the previous run has had its answer. */
		const prompt = async (text: string): Promise<void> => {
			const before = parentRequests;
			await terminal.send(NAME, text);
			await waitUntil(() => parentRequests > before, `the model request for ${text}`, 30_000, () => terminal.screen(NAME));
		};

		await terminal.start(NAME, ["--offline", "--no-approve", "--no-context-files", "--no-session"]);
		await shows(/fixture/, "the started session");

		await prompt("FOREGROUND");
		await shows(/PARENT_DONE/, "the answer after the waited-for agent");
		let text = await screen("an agent the model waited for");
		assert.match(text, /Explore\(Inspect notes\)/);
		assert.match(text, /⎿ Done \(1 tool use · [\d.]+k? tokens · \d+s\)/);
		assert.doesNotMatch(text, /run_in_background|FIXTURE_JOB:fg/, "the call is a card, not its JSON arguments");
		passed.push("a waited-for Agent call is one card: type(description), then Done with its counts");

		const beforeBackground = parentRequests;
		await prompt("BACKGROUND");
		await waitUntil(() => jobs.get("bg") === 1, "the background agent's request");
		await shows(/Running in the background \(↓ to manage\)/, "the background card");
		text = await screen("a background agent while it runs");
		assert.match(text, /Agent\(Survey code\) @surveyor/);
		assert.match(text, /surveyor/, "the agent has its row below the editor");
		gates.get("bg")!.release();
		await shows(/Agent "surveyor" completed \(/, "the result notice");
		await waitUntil(() => parentRequests >= beforeBackground + 3, "the parent's turn for the result");
		text = await screen("a background agent's result");
		assert.match(text, /✔ Agent "surveyor" completed \([\d.]+k? tokens · \d+s\)/);
		assert.doesNotMatch(text, /To continue its work, send it a message/, "the collapsed notice holds no result text");
		passed.push("a background Agent call says where it runs, and its result arrives as a one-line notice that wakes the parent");

		if (!codemodeArgument) console.log("SKIP: this Pi offers no codemode tool, so calling Agent from a script could not be tried.");
		else {
			await prompt("CODEMODE");
			await waitUntil(() => scriptResult !== undefined, "the script's result", 30_000, () => terminal.screen(NAME));
			assert.doesNotMatch(scriptResult!, /CALLED/, scriptResult);
			assert.equal(jobs.get("script"), undefined, "no agent was started from inside a script");
			passed.push(`a codemode script cannot call Agent (${scriptResult!.split("\n").find((line) => /REFUSED|not |fail/i.test(line))?.trim().slice(0, 90) ?? "refused"})`);
			await shows(/PARENT_DONE[\s\S]*PARENT_DONE/, "the answer after the script");
		}

		await prompt("WORKFLOW");
		await waitUntil(() => jobs.get("wf") === 2, "both workflow agents' requests", 30_000, () => terminal.screen(NAME));
		await shows(/Running in the background \(\/workflows to view\)/, "the workflow card");
		text = await screen("a workflow launch");
		assert.match(text, /Workflow\(audit\)/);
		assert.doesNotMatch(text, /export const meta/, "the call is a card, not its script");
		assert.match(text, /audit · running · 0\/2 agents · \/workflows/, "the running workflow has its line above the editor");
		// The open view redraws its spinner and clock several times a second, and `hc read` waits for a quiet screen.
		// So the view is read once the run has finished and nothing on it moves.
		gates.get("wf")!.release();
		await shows(/Workflow "audit" completed \(2 agents · /, "the workflow's result notice");
		await screen("a workflow's result");
		await terminal.send(NAME, "/workflows");
		await shows(/audit · Audit two files/, "the workflow view");
		text = await screen("/workflows: the run");
		assert.match(text, /✔ completed · 2\/2 agents · [\d.]+k? tokens · \d+s/);
		assert.match(text, /Found 2 files/);
		assert.match(text, /Phase done running failed/);
		assert.match(text, /❯ ✔ Check 2\/2/);
		await terminal.keys(NAME, "enter");
		await shows(/audit › Check filter: all · 2\/2/, "the phase's agents");
		text = await screen("/workflows: a phase");
		assert.match(text, /❯ ✔ a [\d.]+k? tokens · \d+s/);
		assert.match(text, / ✔ b [\d.]+k? tokens · \d+s/);
		await terminal.keys(NAME, "enter");
		await shows(/audit › Check › a completed/, "the agent's detail");
		text = await screen("/workflows: an agent");
		assert.match(text, /Prompt\s+FIXTURE_JOB:wf a/);
		assert.match(text, /Result\s+CHILD_WF_OK/);
		await terminal.keys(NAME, "esc");
		await terminal.keys(NAME, "esc");
		await terminal.keys(NAME, "esc");
		await waitUntil(async () => !/esc close/.test(await screen()), "the workflow view to close", 10_000, () => terminal.screen(NAME));
		passed.push("a Workflow call is one card, /workflows shows run, phase and agent levels, and the result arrives as a one-line notice");
		assert.deepEqual(requestErrors, []);
	}
	for (const line of passed) console.log(`PASS: ${line}`);
	console.log(`Pi ${cliManifest.version}; no provider account was called.`);
} finally {
	for (const gate of gates.values()) gate.release();
	if (terminals) {
		await terminals.dispose();
		console.log(`Original Core PID unchanged: ${terminals.originalCorePid ?? "(not running)"}`);
	}
	httpServer.closeAllConnections();
	await new Promise<void>((resolve) => httpServer.close(() => resolve()));
	await new Promise((resolve) => setTimeout(resolve, 200));
	harness.dispose();
}
