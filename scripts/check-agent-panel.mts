/**
 * Opt-in system check of the in-process agent list with real keys: the real Pi CLI in a pseudo-terminal of a
 * disposable Herdr Core, against a loopback model. No provider account is called.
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

const harness = createTestHarness();
const agentDirectory = join(harness.directory, "agent");
const workspace = join(harness.directory, "workspace");
for (const path of [agentDirectory, workspace]) mkdirSync(path, { recursive: true });
const piRoot = resolvePiRoot();
const cliManifest: { bin: { pi: string }; version: string } = JSON.parse(readFileSync(join(piRoot, "package.json"), "utf8"));
const textOf = (content: unknown): string => typeof content === "string" ? content
	: Array.isArray(content) ? content.map((part) => typeof part?.text === "string" ? part.text : "").join("") : "";

/** The agent's requests in order. Each waits until it is released, or until the agent gives it up. */
const agentRequests: Array<{ users: string[]; release(text: string): void; abandoned: boolean }> = [];
let parentRequests = 0;
const requestErrors: string[] = [];
const httpServer = createServer(async (request, response) => {
	try {
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const payload: { messages: ChatMessage[] } = JSON.parse(body);
		const users = payload.messages.filter((message) => message.role === "user").map((message) => textOf(message.content));
		const answered = payload.messages.at(-1)?.role === "tool";
		let message: Record<string, unknown>;
		if (users.some((text) => text.includes("FIXTURE_JOB:hold"))) {
			const entry = { users, release: (_text: string): void => {}, abandoned: false };
			const reply = new Promise<string>((resolve) => { entry.release = resolve; });
			response.on("close", () => { if (!response.writableEnded) entry.abandoned = true; });
			agentRequests.push(entry);
			message = { role: "assistant", content: await reply };
		} else {
			parentRequests++;
			message = (users.at(-1) ?? "").includes("START") && !answered
				? { role: "assistant", content: null, tool_calls: [{ index: 0, id: randomUUID(), type: "function", function: { name: "Agent", arguments: JSON.stringify({ description: "Watch", prompt: "FIXTURE_JOB:hold", name: "watcher" }) } }] }
				: { role: "assistant", content: "PARENT_ACK" };
		}
		if (response.destroyed) return;
		const completion = { id: randomUUID(), object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: "fixture", usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } };
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write(`data: ${JSON.stringify({ ...completion, choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
		response.write(`data: ${JSON.stringify({ ...completion, choices: [{ index: 0, delta: {}, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] })}\n\n`);
		response.end("data: [DONE]\n\n");
	} catch (error) {
		requestErrors.push(error instanceof Error ? error.message : String(error));
		response.destroy();
	}
});
await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
const port = (httpServer.address() as { port: number }).port;
writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({
	extensions: [fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"))],
	defaultProvider: "panel-check", defaultModel: "fixture", defaultProjectTrust: "never", cacheWarming: "off", quietStartup: true, lastChangelogVersion: cliManifest.version,
}));
writeFileSync(join(agentDirectory, "models.json"), JSON.stringify({ providers: { "panel-check": {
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
		const NAME = "panel";
		const screen = async (label?: string): Promise<string> => {
			const text = await terminal.screen(NAME);
			if (label && process.argv.includes("--screens")) console.log(`--- ${label} ---\n${text.split("\n").filter((line) => line.trim()).join("\n")}`);
			return text.replace(/[ \t]+/g, " ");
		};
		const shows = (pattern: RegExp, description: string): Promise<void> =>
			waitUntil(async () => pattern.test(await screen()), `${description} on the screen`, 30_000, () => terminal.screen(NAME));
		const agentRequest = async (number: number): Promise<typeof agentRequests[number]> => {
			await waitUntil(() => agentRequests.length >= number, `request ${number} of the agent`, 30_000, () => terminal.screen(NAME));
			return agentRequests[number - 1];
		};

		await terminal.start(NAME, ["--offline", "--no-approve", "--no-context-files", "--no-session"]);
		await shows(/fixture/, "the started session");
		await terminal.send(NAME, "START");
		const first = await agentRequest(1);
		await shows(/● main[\s\S]*watcher[\s\S]*↓ select/, "the agent's row below the editor");
		await screen("the list under the editor");

		await terminal.keys(NAME, "down");
		await shows(/❯ . watcher[\s\S]*↑↓ select · ⏎ open · x stop · esc back/, "the selected row");
		await screen("Down from the empty prompt selects the row");
		passed.push("Down from the empty prompt moves into the list and shows its keys");

		// The open transcript redraws on a clock, and `hc read` waits for a quiet screen; what the keys did is seen at the model instead.
		await terminal.keys(NAME, "enter");
		await new Promise((resolve) => setTimeout(resolve, 1000));
		await terminal.send(NAME, "USER_STEER");
		await new Promise((resolve) => setTimeout(resolve, 500));
		first.release("FIRST_REPLY");
		const second = await agentRequest(2);
		assert.ok(second.users.some((text) => text.includes("USER_STEER")), JSON.stringify(second.users));
		passed.push("Enter opens the transcript, and a line typed there reaches the running agent as its next turn");

		await terminal.keys(NAME, "ctrl+c");
		await waitUntil(() => second.abandoned, "the agent to give up its interrupted request");
		await terminal.keys(NAME, "esc");
		await shows(/watcher[^\n]*interrupted/, "the interrupted agent's row");
		await screen("after ctrl+c in the transcript and Esc");
		passed.push("ctrl+c in the transcript interrupts the agent's turn, and Esc returns to the prompt");

		const parentRequestsBefore = parentRequests;
		await terminal.keys(NAME, "down");
		await terminal.keys(NAME, "x");
		await shows(/watcher[^\n]*stopped/, "the stopped agent's row");
		await screen("x on a live row");
		await terminal.keys(NAME, "x");
		await waitUntil(async () => !/watcher[^\n]*stopped/.test(await screen()), "the dismissed row to go", 10_000, () => terminal.screen(NAME));
		const text = await screen("x on a finished row");
		assert.doesNotMatch(text, /● main/, "the list is gone with its last row");
		await new Promise((resolve) => setTimeout(resolve, 1500));
		assert.equal(parentRequests, parentRequestsBefore, "an agent the user stopped sends the model no result");
		assert.equal(agentRequests.length, 2);
		passed.push("x stops the selected agent, x again removes its row, and the model is not woken for it");
		assert.deepEqual(requestErrors, []);
	}
	for (const line of passed) console.log(`PASS: ${line}`);
	console.log(`Pi ${cliManifest.version}; no provider account was called.`);
} finally {
	for (const entry of agentRequests) entry.release("RELEASED");
	if (terminals) {
		await terminals.dispose();
		console.log(`Original Core PID unchanged: ${terminals.originalCorePid ?? "(not running)"}`);
	}
	httpServer.closeAllConnections();
	await new Promise<void>((resolve) => httpServer.close(() => resolve()));
	await new Promise((resolve) => setTimeout(resolve, 200));
	harness.dispose();
}
