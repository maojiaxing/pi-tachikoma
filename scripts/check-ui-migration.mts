/** Opt-in real CLI/PTY acceptance. Never load the user's packages, provider credentials or Core terminals. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createTestHarness, resolvePiRoot } from "../tests/support/harness.mts";
import { createPseudoTerminals, waitUntil, type PseudoTerminals } from "../tests/support/pseudo-terminals.mts";

const args = new Set(process.argv.slice(2));
for (const flag of args) if (!["--run", "--screens", "--headless-only", "--help"].includes(flag)) throw new Error(`Unknown flag: ${flag}`);
if (!args.has("--run") || args.has("--help")) {
	console.log("Usage: node --experimental-strip-types scripts/check-ui-migration.mts --run [--screens] [--headless-only]");
	process.exit(0);
}
const model = "ui-migration-fixture", provider = "ui-migration-local";
const cases = ["PRINT", "RPC", "WARMUP", "REGULAR", "FULLSCREEN", "GROUP", "WORKFLOW", "CHILD_A", "CHILD_B", "DELIVERY"] as const;
type Case = typeof cases[number];
type Message = { role?: string; content?: unknown };
const prompt = (name: Case) => `UI_CHECK_${name}`;
const reply = (name: Case) => `OBSERVED_${name}_ANSWER`;
const result = (name: Case) => `NATIVE_${name}_RESULT`;
const entries = ["context-meter", "footer", "agents", "command-aliases", "terminal-ui", "spinner"].map(s => `./extensions/${s}.ts`);
const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
const messageText = (m: Message): string => typeof m.content === "string" ? m.content : Array.isArray(m.content)
	? m.content.map(v => v && typeof v === "object" && typeof v.text === "string" ? v.text : "").join("") : "";

/** Whitelist executable/OS prerequisites, not the environment of the developer's current Pi session. */
function environment(root: string, agentDir: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const key of ["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "LANG", "LC_ALL", "SHELL", "TERM"]) {
		if (process.env[key]) env[key] = process.env[key];
	}
	env.PATH = [dirname(process.execPath), env.PATH].filter(Boolean).join(delimiter);
	for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "HERDR_APP_HOME"]) {
		const path = join(root, key === "USERPROFILE" ? "home" : key.toLowerCase()); mkdirSync(path, { recursive: true }); env[key] = path;
	}
	return { ...env, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", NO_PROXY: "127.0.0.1,localhost" };
}

/** The only model endpoint, bound to an ephemeral loopback port; every unexpected request fails the check. */
function loopback() {
	const counts = new Map<Case, number>(), errors: string[] = [];
	let releaseChildren!: () => void;
	const childrenDone = new Promise<void>(resolve => { releaseChildren = resolve; });
	const script = [
		'export const meta = { name: "package-audit", description: "Review two fixtures", phases: ["Audit"] };',
		'return await parallel(["A", "B"], tag => agent("UI_CHECK_CHILD_" + tag, { label: "review-" + tag, phase: "Audit" }));',
	].join("\n");
	const server = createServer(async (req, res) => {
		try {
			assert.equal(req.method, "POST"); assert.equal(req.url, "/v1/chat/completions");
			let body = ""; for await (const chunk of req) body += String(chunk);
			const { messages } = JSON.parse(body) as { messages: Message[] };
			const latest = messages.findLast(m => m.role === "user"); assert.ok(latest);
			const text = messageText(latest);
			const which = text.includes("package-audit") && text.includes(reply("CHILD_B")) ? "DELIVERY" : cases.find(name => text.includes(prompt(name)));
			assert.ok(which, `unknown scripted prompt: ${text.slice(0, 260)}`);
			const n = (counts.get(which) ?? 0) + 1; counts.set(which, n);
			const bash = which === "REGULAR" || which === "FULLSCREEN";
			const tools = bash || which === "GROUP" || which === "WORKFLOW";
			assert.ok(n <= (tools ? 2 : 1), `unexpected additional model request for ${which}`);
			if (tools && n === 2) {
				const outputs = messages.slice(messages.indexOf(latest) + 1).filter(m => m.role === "tool").map(messageText);
				assert.equal(outputs.length, which === "GROUP" ? 2 : 1, `native tool results for ${which}`);
				if (bash) assert.ok(outputs[0].includes(result(which)), "Bash stdout must reach the next model request");
				if (which === "GROUP") for (const file of ["a", "b"]) assert.ok(outputs.some(out => out.includes(`READ_FIXTURE_${file}`)));
			}
			if (which === "CHILD_A" || which === "CHILD_B") await childrenDone;
			res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
			const id = `chat-${randomUUID()}`;
			const emit = (delta: object, reason: string | null) => res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1_700_000_000, model,
				choices: [{ index: 0, delta, finish_reason: reason }], usage: { prompt_tokens: 1200, completion_tokens: 35, total_tokens: 1235 } })}\n\n`);
			if (tools && n === 1) {
				const calls = bash ? [{ name: "bash", args: { command: `node ui-work.cjs ${which}`, displaySummary: "Run the local display check" } }]
					: which === "GROUP" ? ["a", "b"].map(file => ({ name: "read", args: { path: `${file}.txt` } })) : [{ name: "Workflow", args: { script } }];
				emit({ role: "assistant", content: null, tool_calls: calls.map((call, index) => ({ index, id: `call_${which}_${index}`, type: "function",
					function: { name: call.name, arguments: JSON.stringify(call.args) } })) }, null); emit({}, "tool_calls");
			} else { emit({ role: "assistant", content: reply(which) }, null); emit({}, "stop"); }
			res.end("data: [DONE]\n\n");
		} catch (e) { errors.push(e instanceof Error ? e.message : String(e)); if (!res.headersSent) res.writeHead(500); res.end("fixture assertion failed"); }
	});
	return { counts, errors, releaseChildren, async start() {
		await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
		const addr = server.address(); assert.ok(addr && typeof addr !== "string"); return `http://127.0.0.1:${addr.port}/v1`;
	}, async close() { releaseChildren(); if (!server.listening) return; server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

async function headless(name: "PRINT" | "RPC", cli: string, common: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<void> {
	const rpc = name === "RPC";
	const child = spawn(process.execPath, [cli, ...common, ...(rpc ? ["--mode", "rpc"] : ["--print", prompt(name)])], { cwd, env, stdio: "pipe", windowsHide: true });
	const closed = new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
	const timer = setTimeout(() => child.kill(), 90_000);
	let stdout = "", stderr = "", consumed = 0, badJson = false, settled = false;
	const records: Array<{ id?: string; type?: string; success?: boolean }> = [];
	child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
	child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
		stdout += chunk; if (!rpc) return;
		for (let i = stdout.indexOf("\n", consumed); i >= 0; i = stdout.indexOf("\n", consumed)) {
			const line = stdout.slice(consumed, i).trim(); consumed = i + 1; if (!line) continue;
			try { const record = JSON.parse(line); records.push(record); if (!settled && record.type === "agent_settled") { settled = true; child.stdin.end(); } }
			catch { badJson = true; }
		}
	});
	child.stdin.on("error", () => {}); // A spawn/CLI failure is reported via closed/stderr.
	try {
		if (rpc) child.stdin.write(JSON.stringify({ id: "smoke", type: "prompt", message: prompt(name) }) + "\n"); else child.stdin.end();
		const code = await closed; assert.equal(code, 0, `${name} failed: ${stderr.slice(-1500)}; output: ${stdout.slice(-600)}`);
		assert.ok(stdout.includes(reply(name)), `${name} must produce the scripted reply`);
		assert.doesNotMatch(stdout, /\x1b/, `no terminal escape sequence on ${name} stdout`);
		assert.doesNotMatch(stderr, /Extension error|Failed to load extension|Cannot find (?:module|package)/i);
		if (rpc) { assert.ok(settled && !badJson && !stdout.slice(consumed).trim()); assert.equal(records.filter(r => r.type === "response" && r.id === "smoke" && r.success).length, 1); }
		else assert.equal(stdout.trim(), reply(name));
		console.log(`PASS ${name}: real CLI exit 0, expected reply, no terminal controls on stdout.`);
	} finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); }
}

function cleaned(frame: string): string {
	return frame.replace(/\x1b\](?:[^\x07\x1b]|\x1b(?!\\))*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\r/g, "");
}
async function interactive(term: PseudoTerminals, common: string[], workspace: string, settings: string, fixture: ReturnType<typeof loopback>) {
	const name = "ui-migration";
	await term.start(name, [...common, "--no-approve", "--tui-mode", "regular"]);
	let last = "";
	const frame = async () => cleaned(await term.screen(name, 0));
	const match = async (label: string, check: (text: string) => boolean, timeout = 45_000) => {
		await waitUntil(async () => { last = await frame(); return check(last); }, label, timeout, async () => `Visible frame:\n${last}\nrequests=${JSON.stringify([...fixture.counts])}; provider errors=${fixture.errors.join("; ")}`);
		if (args.has("--screens")) console.log(`--- ${label} ---\n${last}`);
	};
	const footer = (line: string) => /workspace/i.test(line) && line.includes(model);
	const readSettings = () => JSON.parse(readFileSync(settings, "utf8")) as { theme?: string; terminalTheme?: boolean; terminalThemePrevious?: string; tuiMode?: string };
	const observedTheme = async (theme: "system" | "dark") => {
		await term.send(name, "/settings");
		await match("settings selector", text => /type to search/i.test(text));
		await term.keys(name, "t", "h", "e", "m", "e");
		await match(`native theme selection: ${theme}`, text => new RegExp(`\\bTheme\\s+${theme}\\b`, "i").test(text));
		await term.keys(name, "esc");
		await match("returned from theme settings", text => !/type to search/i.test(text) && text.split("\n").some(footer));
	};
	const meter = /\d+(?:\.\d+)?[kM]?\s+\(\d+(?:\.\d+)?%\)\s+──/;
	await match("regular: development footer", text => text.split("\n").some(footer));
	await term.send(name, prompt("WARMUP"));
	await match("regular: first reply and metered usage", text => text.includes(reply("WARMUP")) && meter.test(text));
	await waitUntil(() => readSettings().terminalThemePrevious === "dark", "root TUI recorded the previous theme in its isolated settings");
	await observedTheme("system");
	const update = settings + ".tmp";
	json(update, { ...readSettings(), terminalTheme: false }); renameSync(update, settings);
	await waitUntil(() => readSettings().terminalThemePrevious === undefined && readSettings().theme === "dark", "watcher restored the previous native theme");
	await observedTheme("dark");
	console.log("PASS theme: real Pi settings showed system; disabling terminalTheme in the temporary file restored dark without reload.");
	for (const which of ["REGULAR", "FULLSCREEN"] as const) {
		if (which === "FULLSCREEN") {
			await term.send(name, "/settings");
			await match("settings selector", text => /type to search/i.test(text));
			await term.keys(name, "t", "u", "i");
			await match("native TUI mode choice", text => /TUI mode[^\n]*regular/i.test(text));
			await term.keys(name, "enter");
			await waitUntil(() => readSettings().tuiMode === "fullscreen", "Pi persisted the real renderer switch", 20_000);
			await term.keys(name, "esc");
			await match("same session after fullscreen switch", text => !/type to search/i.test(text) && text.includes(reply("REGULAR")));
			console.log("PASS regular → fullscreen: native /settings changed the mounted renderer; the same conversation is still visible.");
		}
		await term.send(name, prompt(which));
		await waitUntil(() => existsSync(join(workspace, `started-${which}`)), `${which} Bash executable started`, 45_000, async () => `requests=${JSON.stringify([...fixture.counts])}; ${fixture.errors.join("; ")}`);
		try {
			if (which === "REGULAR") {
				await match("regular: live status, meter and footer", text => { const rows = text.split("\n");
					const border = rows.findIndex(line => line.includes("Running node ui-work.cjs") && meter.test(line));
					return border >= 0 && rows.some((line, i) => i > border && footer(line));
				});
				console.log("PASS regular PTY: Bash activity and token meter share the editor border; model/workspace footer is below in the same frame.");
			}
		} finally { writeFileSync(join(workspace, `release-${which}`), "go"); }
		await match(`${which}: completed result`, text => text.includes(result(which)) && text.includes(reply(which)) && text.split("\n").some(footer));
		assert.equal(fixture.counts.get(which), 2); console.log(`PASS ${which}: native Bash output reached both the visible transcript and the next model request.`);
	}
	await term.send(name, prompt("GROUP"));
	await match("fullscreen: two native reads in one group", text => /read 2 files/i.test(text) && text.includes(reply("GROUP")));
	console.log("PASS fullscreen PTY: two native reads produced one visible group and two distinct tool results.");
	await term.send(name, prompt("WORKFLOW"));
	try {
		await match("running Workflow card", text => text.includes("package-audit") && /0\/2 agents/.test(text) && text.includes(reply("WORKFLOW")));
		await waitUntil(() => fixture.counts.get("CHILD_A") === 1 && fixture.counts.get("CHILD_B") === 1, "both native workflow children are in flight");
		await term.send(name, "/workflows");
		await match("inspect while both agents are running", text => /Phases 1\/1[^\n]*Agents 1\/2/.test(text) && /running · 0\/2 agents/.test(text));
		await term.keys(name, "esc");
		await match("closed inspector without stopping the workflow", text => !text.includes("Phases 1/1") && /0\/2 agents/.test(text) && text.includes(reply("WORKFLOW")));
		await term.send(name, "/reload");
		await match("reload with both children in flight", text => /Reloaded keybindings, extensions/i.test(text) && /0\/2 agents/.test(text));
	} finally { fixture.releaseChildren(); }
	await match("completed Workflow card and delivery", text => /2\/2 agents/.test(text) && text.includes(reply("DELIVERY")));
	await term.send(name, "/workflows");
	await match("two-pane Workflow inspector", text => text.includes("Workflow package-audit") && /Phases 1\/1[^\n]*Agents 1\/2/.test(text));
	await term.keys(name, "enter");
	await match("agent detail", text => /Agents 1\/2[^\n]*Prompt \/ Activity \/ Outcome/.test(text));
	await term.keys(name, "down");
	const secondAgent = (text: string) => /Agents 2\/2[^\n]*Prompt \/ Activity \/ Outcome/.test(text) && text.includes(prompt("CHILD_B"));
	await match("second agent selected", secondAgent);
	await term.keys(name, "c");
	await match("selected agent's full conversation", text => text.includes("review-B · Read-only conversation") && text.includes(prompt("CHILD_B")) && text.includes(reply("CHILD_B")));
	await term.keys(name, "esc");
	await match("returned to the same agent", text => secondAgent(text) && !text.includes("Read-only conversation"));
	await term.keys(name, "esc");
	await match("returned to selected phase", text => /Phases 1\/1[^\n]*Agents 2\/2/.test(text));
	await term.keys(name, "esc");
	await match("inspector closed", text => !text.includes("Phases 1/1") && text.includes(reply("DELIVERY")) && text.split("\n").some(footer));
	console.log("PASS Workflow PTY: closing the live inspector and typing /reload preserved both children; one completion, two-pane inspector, second agent → full conversation → same agent → chat.");
}

const pi = resolvePiRoot(), manifest = JSON.parse(readFileSync(join(pi, "package.json"), "utf8"));
const cli = join(pi, manifest.bin.pi);
const harness = createTestHarness(); // Copies the actual manifest and all six entries; links peers from PI_PKG_ROOT.
const root = mkdtempSync(join(tmpdir(), "cockpit-pty-"));
const agent = join(root, "agent"), workspace = join(root, "workspace"), settings = join(agent, "settings.json");
const fixture = loopback(); let term: PseudoTerminals | undefined;
try {
	assert.deepEqual(JSON.parse(readFileSync(join(harness.directory, "package.json"), "utf8")).pi.extensions, entries);
	mkdirSync(agent); mkdirSync(workspace); const env = environment(root, agent); const endpoint = await fixture.start();
	json(settings, { defaultProvider: provider, defaultModel: model, defaultProjectTrust: "never", lastChangelogVersion: manifest.version,
		quietStartup: true, cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false }, theme: "dark", terminalTheme: true,
		themeAdaptive: false, tuiMode: "regular", bashOutputMode: "preview", bashCollapsedLines: 4 });
	json(join(agent, "models.json"), { providers: { [provider]: { api: "openai-completions", baseUrl: endpoint, apiKey: "local-unused",
		models: [{ id: model, name: model, reasoning: false, input: ["text"], contextWindow: 65536, maxTokens: 512,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } });
	for (const file of ["a", "b"]) writeFileSync(join(workspace, `${file}.txt`), `READ_FIXTURE_${file}\n`, { flag: "wx" });
	writeFileSync(join(workspace, "ui-work.cjs"), [
		'const fs = require("node:fs"), tag = process.argv[2];',
		'if (!["REGULAR", "FULLSCREEN"].includes(tag)) process.exit(2);',
		'fs.writeFileSync("started-" + tag, "ready"); const start = Date.now();',
		'const tick = setInterval(() => { if (fs.existsSync("release-" + tag)) { clearInterval(tick); console.log("NATIVE_" + tag + "_RESULT"); } else if (Date.now() - start > 90000) process.exit(3); }, 75);',
	].join("\n"), { flag: "wx" });
	const common = ["--extension", harness.directory, "--provider", provider, "--model", model, "--offline", "--no-session", "--no-context-files", "--no-mcp", "--no-skills"];
	for (const name of ["PRINT", "RPC"] as const) {
		await headless(name, cli, common, workspace, env); assert.equal(fixture.counts.get(name), 1);
		const config = JSON.parse(readFileSync(settings, "utf8")); assert.equal(config.theme, "dark"); assert.equal(config.terminalThemePrevious, undefined);
	}
	if (!args.has("--headless-only")) {
		term = await createPseudoTerminals({ directory: root, cliPath: cli, cwd: workspace, coreEnvironment: env,
			environment: { PI_CODING_AGENT_DIR: agent, PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
		assert.ok(term, "PTY not available: Windows and Herdr Core hc are required (use --headless-only to check just CLI modes)");
		await interactive(term, common, workspace, settings, fixture);
	}
	assert.deepEqual(fixture.errors, []);
	const receipts = args.has("--headless-only") ? { PRINT: 1, RPC: 1 } : { PRINT: 1, RPC: 1, WARMUP: 1, REGULAR: 2, FULLSCREEN: 2,
		GROUP: 2, WORKFLOW: 2, CHILD_A: 1, CHILD_B: 1, DELIVERY: 1 };
	assert.deepEqual(Object.fromEntries(fixture.counts), receipts);
	console.log(`PASS Pi ${manifest.version}: ${entries.length} manifest entries, loopback only. Physical clipboard, images, macOS local intent and the Herdr desktop GUI not tested.`);
} finally {
	for (const which of ["REGULAR", "FULLSCREEN"]) if (existsSync(workspace)) writeFileSync(join(workspace, `release-${which}`), "stop");
	try { await term?.dispose(); } finally { try { await fixture.close(); } finally { try { harness.dispose(); } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 }); } } }
}
