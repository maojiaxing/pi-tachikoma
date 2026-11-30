/** Opt-in real SDK/native-tool worktree isolation; no account, Core, source checkout or business commit. */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { AgentRecord, WorktreeRecord } from "../src/agents/contracts.ts";
import type { WorkflowRecord } from "../src/agents/core/workflow/run-record.ts";
import { resolvePiRoot } from "../tests/support/harness.mts";
import { createSuiteFixture, waitFor, type FixtureAgentRequest } from "../tests/support/suite-fixture.mts";
import { isolatedPiEnvironment } from "./support/isolated-pi-environment.mts";

if (!process.argv.includes("--run")) {
	console.log("Opt-in only: node --experimental-strip-types scripts/check-worktree-isolation.mts --run");
	process.exit(0);
}
// Simulate a parent only in a disposable subprocess. The live agent's environment and product guard stay intact.
const parentFlag = "--isolated-parent";
const evidenceFlag = "--evidence=";
let evidence = process.argv.find((arg) => arg.startsWith(evidenceFlag))?.slice(evidenceFlag.length);
if (!process.argv.includes(parentFlag)) {
	evidence = mkdtempSync(join(tmpdir(), "cockpit-worktree-isolation-"));
	const environment = isolatedPiEnvironment(evidence, join(evidence, "agent"));
	mkdirSync(environment.PI_CODING_AGENT_DIR!, { recursive: true });
	const gitConfig = join(evidence, "gitconfig"); writeFileSync(gitConfig, "");
	Object.assign(environment, { PI_PKG_ROOT: resolvePiRoot(), PI_COCKPIT_AGENT_BACKEND: "in-process",
		PI_COCKPIT_MAX_SUBAGENT_DEPTH: "1", PI_COCKPIT_AGENT_TEAMS: "0", GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
	assert.equal(environment.PI_CONTEXT_METER_CORE_CHILD, undefined);
	for (const key of ["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"]) {
		assert.ok(environment[key]?.startsWith(evidence), `${key} must be isolated before creating the parent`);
	}
	const args = ["--experimental-strip-types", "--test-reporter=tap", fileURLToPath(import.meta.url), "--run", parentFlag, `${evidenceFlag}${evidence}`];
	writeFileSync(join(evidence, "invocation.json"), JSON.stringify({ executable: process.execPath, args, piRoot: resolvePiRoot(),
		isolatedPaths: Object.fromEntries(["HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "TEMP", "TMP", "TMPDIR"].map((key) => [key, environment[key]])),
		environmentKeys: Object.keys(environment).sort(),
		inheritedChildFlag: Boolean(process.env.PI_CONTEXT_METER_CORE_CHILD), simulatedParentChildFlag: false,
		backend: "in-process", fixtureCommitsOnly: true }, null, 2));
	const result = spawnSync(process.execPath, args, { env: environment, stdio: "inherit" });
	writeFileSync(join(evidence, "process-exit.json"), JSON.stringify({ exitCode: result.status, signal: result.signal, error: result.error?.message }, null, 2));
	console.log(`Evidence: ${evidence}`);
	process.exit(result.status ?? 1);
}
assert.ok(evidence, "the isolated parent requires its temporary evidence directory");
const artifactRoot = resolve(evidence);
const hostVersion: string = JSON.parse(readFileSync(join(resolvePiRoot(), "package.json"), "utf8")).version;
const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true }).trim();
const save = (name: string, data: unknown): void => writeFileSync(join(artifactRoot, name), JSON.stringify(data, null, 2));
const summary: Array<{ scenario: string; status: "PASS" | "FAIL"; evidence: string; error?: string }> = [];
const initialFile = "agent-created.txt", initialContent = "ISOLATED_AGENT_CONTENT\n";
const resumedFile = "agent-resumed.txt", resumedContent = "RESUMED_IN_ORIGINAL_WORKTREE\n";
const workflowFile = "workflow-created.txt", workflowContent = "ISOLATED_WORKFLOW_CONTENT\n";
const schemaValue = { answer: 42, readBack: workflowContent.trim() };
const schema = { type: "object", properties: { answer: { type: "number" }, readBack: { type: "string" } }, required: ["answer", "readBack"], additionalProperties: false };

function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object"; }
function worktree(value: unknown): value is WorktreeRecord {
	return object(value) && typeof value.path === "string" && typeof value.repository === "string" && typeof value.branch === "string"
		&& typeof value.baseCommit === "string" && (value.state === "active" || value.state === "retained" || value.state === "removed");
}
function agentLaunchDetails(value: unknown): asserts value is { agentId: string; outputFile: string; status: string; worktree: WorktreeRecord } {
	assert.ok(object(value) && typeof value.agentId === "string" && typeof value.outputFile === "string" && typeof value.status === "string" && worktree(value.worktree),
		"Agent must return validated identity, output path, status and workspace fields");
}
function workflowLaunchDetails(value: unknown): asserts value is { runId: string; transcriptDir: string; status: string } {
	assert.ok(object(value) && typeof value.runId === "string" && typeof value.transcriptDir === "string" && typeof value.status === "string",
		"Workflow must return validated run identity, journal path and launch status");
}
function inside(root: string, path: string): void {
	assert.ok(resolve(path).startsWith(resolve(root) + (process.platform === "win32" ? "\\" : "/")), `Path must stay below disposable root: ${path}`);
}
async function fixture(t: TestContext, name: string) {
	const f = await createSuiteFixture(t, { tools: ["read", "write", "Agent", "SendMessage", "ListAgents", "Workflow"],
		prepare({ cwd }) {
			git(cwd, "init", "-b", "main");
			const reportedRoot = git(cwd, "rev-parse", "--show-toplevel");
			save(`${name}.git-preflight.json`, { cwd, reportedRoot, gitVersion: git(cwd, "--version") });
			assert.equal(resolve(reportedRoot).toLowerCase(), resolve(cwd).toLowerCase(),
				"Git must report native paths before isolation can safely run; put Git for Windows ahead of MSYS Git in this subprocess PATH");
			writeFileSync(join(cwd, "fixture-base.txt"), "initial fixture only\n");
			git(cwd, "add", "fixture-base.txt");
			git(cwd, "-c", "user.name=Acceptance", "-c", "user.email=acceptance@example.invalid", "commit", "-m", "Isolated fixture base");
		} });
	assert.ok(f.activeTools().includes("read") && f.activeTools().includes("write"));
	assert.ok(f.activeTools().includes("Agent") && f.activeTools().includes("Workflow"));
	return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
function agentRecord(outputFile: string, agentId: string): AgentRecord {
	return JSON.parse(readFileSync(join(dirname(outputFile), `agent-${agentId}.meta.json`), "utf8"));
}
function nativeTranscript(file: string): { calls: string[]; results: string[]; errors: unknown[] } {
	const entries: Array<{ type: string; message?: { role: string; toolName?: string; isError?: boolean; content?: Array<{ type: string; name?: string }> } }> =
		readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
	const messages = entries.filter((entry) => entry.type === "message").map((entry) => entry.message!);
	return { calls: messages.flatMap((message) => message.role === "assistant" ? (message.content ?? []).filter((part) => part.type === "toolCall").map((part) => part.name!) : []),
		results: messages.filter((message) => message.role === "toolResult").map((message) => message.toolName!),
		errors: messages.filter((message) => message.role === "toolResult" && message.isError) };
}
function retainAgentEvidence(name: string, record: AgentRecord): ReturnType<typeof nativeTranscript> {
	assert.ok(record.sessionFile);
	cpSync(record.sessionFile, join(artifactRoot, `${name}.jsonl`));
	save(`${name}.record.json`, record);
	const transcript = nativeTranscript(record.sessionFile); save(`${name}.native-tools.json`, transcript);
	assert.deepEqual(transcript.errors, [], "native tools must actually succeed");
	return transcript;
}
function assertRetained(root: string, record: AgentRecord, file: string, content: string): WorktreeRecord {
	assert.equal(record.backend, "in-process"); assert.equal(record.state, "completed");
	assert.ok(record.worktree); inside(root, record.worktree.path);
	assert.equal(resolve(record.cwd), resolve(record.worktree.path));
	assert.notEqual(resolve(record.cwd), resolve(root));
	assert.equal(record.worktree.state, "retained");
	assert.equal(readFileSync(join(record.cwd, file), "utf8"), content);
	assert.equal(existsSync(join(root, file)), false, "the parent checkout must not receive the child's file");
	assert.equal(git(record.cwd, "rev-list", "--count", `${record.worktree.baseCommit}..HEAD`), "0", "no business changes are committed");
	assert.match(git(record.cwd, "status", "--porcelain"), new RegExp(file.replaceAll(".", "\\.")));
	return record.worktree;
}
async function scenario(name: string, run: (t: TestContext, f: Fixture) => Promise<void>): Promise<void> {
	await test(name, { timeout: 600000 }, async (t) => {
		let f: Fixture | undefined;
		try {
			f = await fixture(t, name); await run(t, f); assert.deepEqual(f.extensionErrors, []);
			summary.push({ scenario: name, status: "PASS", evidence: artifactRoot });
		} catch (error) {
			if (f) { save(`${name}.requests.json`, f.agentRequests); save(`${name}.parent-messages.json`, f.session.messages); }
			summary.push({ scenario: name, status: "FAIL", evidence: artifactRoot, error: error instanceof Error ? error.stack : String(error) });
			throw error;
		} finally { save("summary.json", { hostVersion, layer: "real SDK + AgentSuite + native read/write; UI component, no PTY", results: summary }); }
	});
}

await scenario("agent-isolation-resume", async (_t, f) => {
	let initialRounds = 0, resumedRounds = 0;
	f.setAgentResponder((request: FixtureAgentRequest) => {
		assert.ok(request.tools.includes("read") && request.tools.includes("write"));
		if (request.userTexts.at(-1)?.includes("ISOLATION_RESUME")) {
			resumedRounds++;
			assert.ok(request.userTexts.some((text) => text.includes("ISOLATION_INITIAL")), "resumed SDK conversation retains the original prompt");
			if (resumedRounds === 1) return [{ name: "read", parameters: { path: initialFile } }];
			if (resumedRounds === 2) {
				assert.ok(request.toolResultTexts.at(-1)?.includes(initialContent.trim()));
				return [{ name: "write", parameters: { path: resumedFile, content: resumedContent } }];
			}
			if (resumedRounds === 3) return [{ name: "read", parameters: { path: resumedFile } }];
			assert.equal(resumedRounds, 4); assert.ok(request.toolResultTexts.at(-1)?.includes(resumedContent.trim()));
			return "RESUME_READ_AND_WRITE_VERIFIED";
		}
		assert.ok(request.userTexts.at(-1)?.includes("ISOLATION_INITIAL")); initialRounds++;
		if (initialRounds === 1) return [{ name: "write", parameters: { path: initialFile, content: initialContent } }];
		if (initialRounds === 2) return [{ name: "read", parameters: { path: initialFile } }];
		assert.equal(initialRounds, 3); assert.ok(request.toolResultTexts.at(-1)?.includes(initialContent.trim()));
		return "INITIAL_READ_AND_WRITE_VERIFIED";
	});
	await f.call({ name: "Agent", parameters: { name: "isolated-writer", description: "Write in isolated workspace", prompt: "ISOLATION_INITIAL", isolation: "worktree", run_in_background: false } });
	const launched = f.toolResults("Agent").at(-1)!;
	assert.equal(launched.isError, false, JSON.stringify(launched.content));
	const details = launched.details; agentLaunchDetails(details);
	assert.equal(details.status, "completed");
	const before = agentRecord(details.outputFile, details.agentId);
	const originalWorkspace = assertRetained(f.harness.directory, before, initialFile, initialContent);
	assert.equal(details.worktree.path, originalWorkspace.path); assert.equal(details.worktree.state, "retained");
	assert.deepEqual(retainAgentEvidence("agent-before-resume", before).calls, ["write", "read"]);
	cpSync(join(before.cwd, initialFile), join(artifactRoot, initialFile));
	assert.equal(f.resultMessages().length, 0, "foreground completion has no duplicate background result");

	await f.call({ name: "SendMessage", parameters: { to: details.agentId, message: "ISOLATION_RESUME" } });
	const sent = f.toolResults("SendMessage").at(-1)!;
	assert.equal(sent.isError, false, JSON.stringify(sent.content));
	assert.deepEqual(sent.details, { agentId: details.agentId, name: before.name, resumed: true });
	await waitFor(() => f.resultMessages().some((message) => object(message.details) && message.details.agentId === details.agentId), "resumed isolated agent result", 90000);
	await f.session.waitForIdle();
	const after = agentRecord(details.outputFile, details.agentId);
	assert.equal(after.id, before.id); assert.equal(after.cwd, before.cwd); assert.equal(after.sessionFile, before.sessionFile);
	assert.equal(after.worktree?.path, originalWorkspace.path); assert.equal(after.worktree?.branch, originalWorkspace.branch);
	assertRetained(f.harness.directory, after, initialFile, initialContent);
	assertRetained(f.harness.directory, after, resumedFile, resumedContent);
	assert.deepEqual(retainAgentEvidence("agent-after-resume", after).calls, ["write", "read", "read", "write", "read"]);
	assert.equal(f.resultMessages().filter((message) => object(message.details) && message.details.agentId === after.id).length, 1);
	assert.equal(initialRounds, 3); assert.equal(resumedRounds, 4);
	cpSync(join(after.cwd, resumedFile), join(artifactRoot, resumedFile));
	save("agent-isolation-resume.assertions.json", { agentId: after.id, originalWorkspace: originalWorkspace.path, resumedWorkspace: after.cwd,
		sameSessionFile: after.sessionFile === before.sessionFile, parentHasInitialFile: existsSync(join(f.harness.directory, initialFile)),
		parentHasResumedFile: existsSync(join(f.harness.directory, resumedFile)), initialRounds, resumedRounds, nativeToolCalls: 5,
		retainedBeforeFixtureCleanup: true, cleanup: "registered createSuiteFixture after hook" });
	save("agent-isolation-resume.requests.json", f.agentRequests);
});

await scenario("workflow-isolation-schema", async (t, f) => {
	let rounds = 0;
	f.setAgentResponder((request) => {
		assert.ok(request.userTexts.at(-1)?.includes("ISOLATION_WORKFLOW")); rounds++;
		assert.ok(request.tools.includes("read") && request.tools.includes("write") && request.tools.includes("StructuredOutput"));
		if (rounds === 1) return [{ name: "write", parameters: { path: workflowFile, content: workflowContent } }];
		if (rounds === 2) return [{ name: "read", parameters: { path: workflowFile } }];
		if (rounds === 3) {
			assert.ok(request.toolResultTexts.at(-1)?.includes(workflowContent.trim()));
			return [{ name: "StructuredOutput", parameters: { value: schemaValue } }];
		}
		assert.equal(rounds, 4); return "SCHEMA_RESULT_RECORDED";
	});
	const script = 'export const meta={name:"worktree-isolation",description:"Real isolated schema result",phases:["Write"]}; phase("Write"); return await agent("ISOLATION_WORKFLOW",{isolation:"worktree",schema:' + JSON.stringify(schema) + '});';
	await f.call({ name: "Workflow", parameters: { script } });
	const launched = f.toolResults("Workflow").at(-1)!;
	assert.equal(launched.isError, false, JSON.stringify(launched.content));
	const details = launched.details; workflowLaunchDetails(details);
	assert.equal(details.status, "async_launched"); inside(f.harness.directory, details.transcriptDir);
	const journalPath = join(details.transcriptDir, "run.json");
	await waitFor(() => f.session.messages.some((message) => message.role === "custom" && message.customType === "pi-cockpit:workflow-result"
		&& object(message.details) && message.details.runId === details.runId), "real isolated Workflow completion", 90000);
	await f.session.waitForIdle();
	const journal: WorkflowRecord = JSON.parse(readFileSync(journalPath, "utf8"));
	cpSync(journalPath, join(artifactRoot, "workflow-run.json"));
	assert.equal(journal.state, "completed", journal.error); assert.equal(journal.agents.length, 1);
	const call = journal.agents[0]; assert.equal(call.state, "completed"); assert.ok(call.agentId); assert.ok(call.worktree);
	const record: AgentRecord = JSON.parse(readFileSync(join(details.transcriptDir, "agents", `agent-${call.agentId}.meta.json`), "utf8"));
	const workspace = assertRetained(f.harness.directory, record, workflowFile, workflowContent);
	assert.equal(call.worktree.path, workspace.path); assert.equal(call.worktree.state, "retained");
	assert.deepEqual(call.result, schemaValue); assert.deepEqual(journal.result, schemaValue);
	assert.deepEqual(retainAgentEvidence("workflow-agent", record).calls, ["write", "read", "StructuredOutput"]);
	cpSync(join(record.cwd, workflowFile), join(artifactRoot, workflowFile));
	const viewModule: typeof import("../src/agents/presentation/workflow/view-model.ts") = await import(pathToFileURL(join(f.harness.directory, "src/agents/presentation/workflow/view-model.ts")).href);
	const dialogModule: typeof import("../src/agents/presentation/workflow/dialog.ts") = await import(pathToFileURL(join(f.harness.directory, "src/agents/presentation/workflow/dialog.ts")).href);
	const deliveries = f.session.messages.filter((message) => message.role === "custom" && message.customType === "pi-cockpit:workflow-result"
		&& object(message.details) && message.details.runId === details.runId);
	assert.equal(deliveries.length, 1);
	const delivered = deliveries[0]; assert.equal(delivered.role, "custom");
	assert.ok("content" in delivered && typeof delivered.content === "string");
	assert.deepEqual(JSON.parse(delivered.content.slice(delivered.content.indexOf("\n\n") + 2)), schemaValue,
		"the result delivered to the parent model contains only the schema value");
	assert.ok(!delivered.content.includes(workspace.path)); save("workflow-parent-delivery.json", delivered);
	const view = viewModule.buildWorkflowView(journal, Date.now()); save("workflow-view.json", view);
	assert.equal(view.agents[0].worktree?.path, workspace.path); assert.equal(view.agents[0].worktree?.recordState, "retained");
	assert.deepEqual(view.result, schemaValue); assert.deepEqual(view.agents[0].result, schemaValue);
	assert.doesNotMatch(JSON.stringify(journal.result), /worktree|retained|cockpit|branch|repository/);
	// The SDK execution above is real. Only this static UI host adapter supplies the completed journal to the real inspector.
	const dialog = new dialogModule.WorkflowDialog({ runId: journal.id, suite: { list: () => [journal], find: () => undefined,
		subscribe: () => () => {}, transcriptSource: () => undefined }, theme: { fg: (_color: string, text: string) => text, bold: (text: string) => text } as unknown as Theme,
		terminalRows: () => 120, onClose() {} });
	t.after(() => dialog.dispose()); dialog.handleInput("\r"); dialog.handleInput("\r");
	const outcomeScreen = dialog.render(300).join("\n");
	dialog.handleInput("right"); dialog.handleInput("end"); // Workspace paths sit below the inspector's fixed-height first viewport.
	const workspaceScreen = dialog.render(300).join("\n");
	const screen = outcomeScreen + "\n\n--- DETAIL END VIEWPORT ---\n\n" + workspaceScreen;
	writeFileSync(join(artifactRoot, "workflow-inspector.txt"), screen);
	assert.match(outcomeScreen, /Outcome/); assert.match(workspaceScreen, /Workspace/); assert.ok(workspaceScreen.includes(workspace.path));
	assert.match(screen, /retained/); assert.match(outcomeScreen, /ISOLATED_WORKFLOW_CONTENT/);
	assert.equal(rounds, 4); assert.deepEqual(call.result, schemaValue, "rendering cannot add workspace metadata to the schema value");
	save("workflow-isolation-schema.assertions.json", { runId: journal.id, agentId: record.id, workspace, schemaValue, rounds,
		nativeToolCalls: 3, parentHasWorkflowFile: existsSync(join(f.harness.directory, workflowFile)),
		ui: "real WorkflowDialog + real journal, static suite adapter; no PTY", cleanup: "registered createSuiteFixture after hook" });
	save("workflow-isolation-schema.requests.json", f.agentRequests);
});
