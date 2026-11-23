/** Opt-in check against the installed external packages; no installations, provider calls or terminals. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createTestHarness } from "../tests/support/harness.mts";

if (process.platform !== "win32" || !process.argv.includes("--run")) {
	console.log("SKIP: use --run on Windows to inspect coexistence with the installed backend packages.");
	process.exit(0);
}
const packages = join(homedir(), ".pi", "agent", "npm", "node_modules");
const externalPaths = [join(packages, "pi-herdr-agents"), join(packages, "@tintinweb", "pi-subagents")];
for (const path of externalPaths) assert.ok(existsSync(join(path, "package.json")), "both existing backend packages must already be installed");
const harness = createTestHarness();
const previousEnvironment = { ...process.env };
const previousDirectory = process.cwd();
let runtime: import("@earendil-works/pi-coding-agent").AgentSessionRuntime | undefined;
try {
	process.chdir(harness.directory);
	Object.assign(process.env, { HC_TERMINAL_ID: "t1", HC_TERMINAL_SOCKET: String.raw`\\.\pipe\nonexistent-coexistence-fixture`, PI_CODING_AGENT_DIR: join(harness.directory, "agent"), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" });
	delete process.env.HERDR_ENV;
	delete process.env.PI_CONTEXT_METER_CORE_CHILD;
	writeFileSync(join(harness.directory, "package.json"), JSON.stringify({ name: "pi-cockpit", type: "module" }));
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const settingsManager = sdk.SettingsManager.inMemory({ defaultProjectTrust: "never", cacheWarming: "off" });
	const services = await sdk.createAgentSessionServices({ cwd: harness.directory, agentDir: process.env.PI_CODING_AGENT_DIR,
		settingsManager, resourceLoaderOptions: { additionalExtensionPaths: [...externalPaths, fileURLToPath(harness.copyExtension("agents.ts", "agents.ts"))], noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true } });
	const errors = services.resourceLoader.getExtensions().errors;
	assert.equal(errors.length, 1, "only the known external Windows Core restriction should fail");
	assert.match(errors[0].error, /Herdr Core is not supported on Windows/);
	assert.ok(errors[0].path.includes("pi-herdr-agents"));
	const { session } = await sdk.createAgentSessionFromServices({ services, sessionManager: sdk.SessionManager.inMemory(harness.directory), model: {
		id: "fixture", name: "Fixture", provider: "fixture", api: "openai-completions", baseUrl: "https://example.invalid", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 512,
	} });
	runtime = new sdk.AgentSessionRuntime(session, services, async () => { throw new Error("replacement not used"); });
	await session.bindExtensions({ mode: "print", onError: (error) => assert.fail(error.error) });
	const active = session.getActiveToolNames();
	assert.ok(active.includes("core_subagent"));
	assert.ok(!active.includes("Agent"));
	assert.ok(!active.includes("SubagentWorkflow"));
	assert.ok(!active.includes("subagent"));
	assert.ok(session.getAllTools().some((tool) => tool.name === "Agent"), "the existing pi-subagents package stays loaded, not replaced");
	const cliManifest: { bin: { pi: string } } = JSON.parse(readFileSync(join(sdk.getPackageDir(), "package.json"), "utf8"));
	const executeFile = promisify(execFile);
	const cliInvocation = executeFile(process.execPath, [join(sdk.getPackageDir(), cliManifest.bin.pi), "--offline", "--no-approve", "--no-extensions", ...externalPaths.flatMap((path) => ["-e", path]), "-e", fileURLToPath(harness.copyExtension("cli-agents.ts", "agents.ts")), "--no-skills", "--no-context-files", "--mode", "rpc", "--no-session"], {
		cwd: harness.directory, env: process.env, encoding: "utf8", timeout: 30_000, windowsHide: true,
	});
	cliInvocation.child.stdin?.end();
	const cliFailure = await cliInvocation.then(() => undefined, (error: unknown) => error);
	assert.ok(cliFailure && typeof cliFailure === "object" && "code" in cliFailure && "stderr" in cliFailure);
	assert.equal(cliFailure.code, 1, "Pi CLI refuses an extension load error; SDK tool availability alone is insufficient");
	assert.match(String(cliFailure.stderr), /Herdr Core is not supported on Windows/);
	console.log("PASS: loading the unfiltered old package reproduces the real CLI startup blocker (exit 1).");
	await runtime.dispose();
	runtime = undefined;
	const agentDirectory = process.env.PI_CODING_AGENT_DIR!;
	mkdirSync(join(agentDirectory, "npm"), { recursive: true });
	symlinkSync(packages, join(agentDirectory, "npm", "node_modules"), "junction");
	const compatibilityDirectory = join(harness.directory, "compatibility");
	cpSync(fileURLToPath(new URL("../compat/herdr", import.meta.url)), compatibilityDirectory, { recursive: true });
	const sentinelExtension = join(harness.directory, "unrelated-resource.ts");
	writeFileSync(sentinelExtension, 'export default function (api) { api.registerCommand("coexistence-sentinel", { description: "fixture", handler: async () => {} }); }');
	writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify({
		packages: [{ source: "npm:pi-herdr-agents", extensions: [] }, "npm:@tintinweb/pi-subagents"],
		extensions: [compatibilityDirectory, fileURLToPath(harness.copyExtension("filtered-agents.ts", "agents.ts")), sentinelExtension],
		defaultProvider: "coexistence", defaultModel: "fixture", defaultProjectTrust: "never", cacheWarming: "off", quietStartup: true, lastChangelogVersion: "1.6.0",
	}));
	writeFileSync(join(agentDirectory, "models.json"), JSON.stringify({ providers: { coexistence: {
		api: "openai-completions", apiKey: "unused-local-fixture", baseUrl: "http://127.0.0.1:1/v1",
		models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 512 }],
	} } }));
	const filteredServices = await sdk.createAgentSessionServices({ cwd: harness.directory, agentDir: agentDirectory, resourceLoaderOptions: { noContextFiles: true } });
	assert.deepEqual(filteredServices.resourceLoader.getExtensions().errors, [], "the compatibility entry must skip the unsupported factory before it throws");
	assert.ok(filteredServices.resourceLoader.getSkills().skills.some((skill) => skill.name === "pi-herdr-agents"), "filtering extensions must preserve the original package's skills");
	const filteredModel = filteredServices.modelRuntime.getModel("coexistence", "fixture");
	assert.ok(filteredModel);
	const filtered = await sdk.createAgentSessionFromServices({ services: filteredServices, sessionManager: sdk.SessionManager.inMemory(harness.directory), model: filteredModel });
	runtime = new sdk.AgentSessionRuntime(filtered.session, filteredServices, async () => { throw new Error("replacement not used"); });
	await filtered.session.bindExtensions({ mode: "print", onError: (error) => assert.fail(error.error) });
	assert.ok(filtered.session.getActiveToolNames().includes("core_subagent"));
	assert.ok(filtered.session.getAllTools().some((tool) => tool.name === "Agent"));
	assert.ok(!filtered.session.getActiveToolNames().includes("Agent"));
	const filteredCli = executeFile(process.execPath, [join(sdk.getPackageDir(), cliManifest.bin.pi), "--offline", "--no-approve", "--no-context-files", "--mode", "rpc", "--no-session", "--model", "coexistence/fixture"], {
		cwd: harness.directory, env: process.env, encoding: "utf8", timeout: 30_000, windowsHide: true,
	});
	filteredCli.child.stdin?.end(JSON.stringify({ type: "get_commands", id: "resources" }) + "\n");
	const filteredOutput = await filteredCli;
	assert.doesNotMatch(filteredOutput.stderr, /Herdr Core is not supported on Windows/);
	const records: Array<{ command?: string; success?: boolean; data?: { commands: Array<{ name: string }> } }> = filteredOutput.stdout.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
	const commands = records.find((record) => record.command === "get_commands");
	assert.equal(commands?.success, true);
	assert.ok(commands.data?.commands.some((command) => command.name === "agent-backend"));
	assert.ok(commands.data?.commands.some((command) => command.name === "coexistence-sentinel"));
	console.log("PASS: the compatibility configuration starts the real Pi CLI (exit 0), preserves unrelated resources and old-package skills, and exposes built-in Core while gating pi-subagents.");
	console.log("Global settings and installed third-party sources remain unchanged; activation requires the documented two-field configuration patch.");
} finally {
	await runtime?.dispose();
	process.chdir(previousDirectory);
	for (const name of Object.keys(process.env)) if (!(name in previousEnvironment)) delete process.env[name];
	Object.assign(process.env, previousEnvironment);
	await new Promise((resolve) => setTimeout(resolve, 200));
	harness.dispose();
}
