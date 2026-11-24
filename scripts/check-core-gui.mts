/** Opt-in system check: background Core/Pi children, sidebar-driven fullscreen panels, local provider only. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir, homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { AssistantMessage, AssistantMessageEventStream, ToolCall } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { isRecord, readLaunch, redactDiagnostic, type HerdrLaunch } from "../src/agents/backends/herdr/protocol.ts";
import { equalizeTeamColumn, layoutDocumentRpc } from "../src/agents/backends/herdr/team-column.ts";
import { suiteStateFor } from "../src/agents/domain/registry.ts";
import { createTestHarness } from "../tests/support/harness.mts";

if (process.platform !== "win32" || !process.argv.includes("--run")) {
	console.log("SKIP: use --run in an existing Windows Herdr GUI terminal; this check temporarily switches panels via the Agents sidebar.");
	process.exit(0);
}
const option = (name: string): string | undefined => {
	const index = process.argv.indexOf(name);
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	assert.ok(value && !value.startsWith("--"), `Missing ${name} value`);
	return value;
};
const appExecutable = option("--app") ?? join(process.env.LOCALAPPDATA ?? "", "Programs", "herdr-app", "herdr-app.exe");
assert.ok(isAbsolute(appExecutable) && existsSync(appExecutable), "Supply the trusted installed Herdr App executable with --app");
const appHome = option("--home") ?? process.env.HERDR_APP_HOME ?? join(homedir(), ".config", "herdr-app");
assert.ok(isAbsolute(appHome) && existsSync(join(appHome, "herdr.d.ts")), "Supply the existing Herdr App home with --home");
const appEnvironment = { ...process.env, HERDR_APP_HOME: appHome };
const pluginRoot = resolve(option("--plugin-root") ?? fileURLToPath(new URL("..", import.meta.url)));
const parentAddress = process.env.HC_TERMINAL_ID;
assert.ok(parentAddress && /^t[0-9a-z]+$/.test(parentAddress), "The check requires the caller's local Core terminal");
assert.ok(process.env.HC_TERMINAL_SOCKET || process.env.HC_SOCKET, "The check requires the caller's Core endpoint");
const originalEnvironment = { ...process.env };
const coreEnvironment = { ...process.env, HC_SOCKET: process.env.HC_TERMINAL_SOCKET || process.env.HC_SOCKET };
const executeFile = promisify(execFile);
const runHc = async (argumentsList: string[]): Promise<unknown> => JSON.parse((await executeFile("hc", argumentsList, {
	env: coreEnvironment, timeout: 15_000, encoding: "utf8", windowsHide: true,
})).stdout);
const appCommand = async (argumentsList: string[]): Promise<string> => (await executeFile(appExecutable, argumentsList, {
	env: appEnvironment, timeout: 15_000, encoding: "utf8", windowsHide: true,
})).stdout;
interface GuiTerminal { address: string; pane: string; tab: string; space: string; children: string[]; }
const guiTerminals = async (): Promise<Map<string, GuiTerminal>> => {
	const world: unknown = JSON.parse(await appCommand(["ls"]));
	assert.ok(isRecord(world) && Array.isArray(world.spaces), "Herdr App must provide its public spaces model");
	const terminals = new Map<string, GuiTerminal>();
	for (const space of world.spaces) {
		if (!isRecord(space) || typeof space.id !== "string" || !Array.isArray(space.tabs)) continue;
		for (const tab of space.tabs) {
			if (!isRecord(tab) || typeof tab.id !== "string" || !Array.isArray(tab.terminals)) continue;
			for (const terminal of tab.terminals) {
				if (!isRecord(terminal) || typeof terminal.terminal !== "string" || typeof terminal.pane !== "string") continue;
				terminals.set(terminal.terminal, { address: terminal.terminal, pane: terminal.pane, tab: tab.id, space: space.id,
					children: Array.isArray(terminal.sub_agents) ? terminal.sub_agents.filter((value): value is string => typeof value === "string") : [] });
			}
		}
	}
	return terminals;
};
const originalCoreStatus = await runHc(["server", "status", "--json"]);
assert.ok(isRecord(originalCoreStatus) && typeof originalCoreStatus.pid === "number");
const parentTerminal = await runHc(["get", parentAddress, "--json"]);
assert.ok(isRecord(parentTerminal) && parentTerminal.address === parentAddress && parentTerminal.state === "live" && isRecord(parentTerminal.labels));
const parentLabels = parentTerminal.labels;
const parentPane = (await guiTerminals()).get(parentAddress);
assert.ok(parentPane, "The bound parent must already have a GUI pane; this check never creates a window or adopts another terminal");
assert.equal(parentPane.space, parentLabels["herdr.space"], "Core and App must refer to the same space on the same endpoint");
assert.equal(parentPane.tab, parentLabels["herdr.tab"], "Core and App must refer to the same parent tab");

const harness = createTestHarness();
const evidenceDirectory = mkdtempSync(join(tmpdir(), "pi-cockpit-gui-evidence-"));
let panelSnapshot = 0;
const publicPanelSnapshot = async () => {
	const path = join(evidenceDirectory, `panel-${++panelSnapshot}.json`);
	await appCommand(["do", `cockpit-agents.snapshot:${path}`]);
	const deadline = Date.now() + 10_000;
	while (!existsSync(path)) {
		if (Date.now() > deadline) throw new Error("Timed out: public GUI panel snapshot");
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	const value: unknown = JSON.parse(readFileSync(path, "utf8"));
	assert.ok(isRecord(value) && Array.isArray(value.panels));
	return { panels: value.panels, focus: value.focus };
};
const initialPanelSnapshot = await publicPanelSnapshot();
const originalPanel = initialPanelSnapshot.panels.find((candidate: unknown) => isRecord(candidate) && candidate.pane === parentPane.pane);
assert.ok(isRecord(originalPanel));
const originallyZoomed = originalPanel.zoomed === true;
const agentDirectory = join(harness.directory, "agent config 中文");
const copiedPlugin = join(harness.directory, "pi-cockpit");
mkdirSync(agentDirectory);
for (const part of ["extensions", "src", "skills", "workflows"]) cpSync(join(pluginRoot, part), join(copiedPlugin, part), { recursive: true });
cpSync(join(pluginRoot, "package.json"), join(copiedPlugin, "package.json"));
for (const dependency of ["acorn", "ajv"]) { const source = join(pluginRoot, "node_modules", dependency); if (existsSync(source)) { const target = join(harness.directory, "node_modules", dependency); if (!existsSync(target)) symlinkSync(source, target, "junction"); } }
const launches: HerdrLaunch[] = [];
let runtime: import("@earendil-works/pi-coding-agent").AgentSessionRuntime | undefined;
let parent: AgentSession | undefined;
let childRequests = 0;
let parentPanelZoomed = false;
const originalTabIds = [...new Set([...await guiTerminals()].map(([, terminal]) => terminal.tab))];
const providerErrors: string[] = [];
const releaseRequests = new Map<string, () => void>();
const server = createServer(async (request, response) => {
	try {
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const payload: unknown = JSON.parse(body);
		assert.ok(isRecord(payload) && Array.isArray(payload.messages));
		const latestUser = payload.messages.findLast((message: unknown) => isRecord(message) && message.role === "user");
		assert.ok(isRecord(latestUser));
		const userText = typeof latestUser.content === "string" ? latestUser.content : JSON.stringify(latestUser.content);
		const requestName = userText.includes("GUI_FIXTURE_RESUMED") ? "resumed" : userText.includes("gui-one") ? "gui-one" : "gui-two";
		childRequests++;
		await new Promise<void>((release) => { releaseRequests.set(requestName, release); response.once("close", release); });
		if (response.destroyed) return;
		const message = { role: "assistant", content: "GUI_COMPLETED" };
		response.writeHead(200, { "content-type": "text/event-stream" });
		for (const [delta, finishReason] of [[message, null], [{}, "stop"]]) {
			response.write(`data: ${JSON.stringify({ id: randomUUID(), object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`);
		}
		response.end("data: [DONE]\n\n");
	} catch (error) {
		providerErrors.push(redactDiagnostic(error instanceof Error ? error.message : String(error)));
		response.writeHead(500); response.end("Local GUI fixture failed");
	}
});
const recordRequestTimeout = async (stage: string): Promise<void> => {
	const records = parent ? [...suiteStateFor(parent.sessionId).records.values()].map((record) => ({
		id: record.id, name: record.name, state: record.state, activity: record.activity, error: record.error,
	})) : [];
	const terminals = await Promise.all(launches.map(async (launch) => {
		let terminal: unknown;
		try { terminal = await runHc(["get", launch.resourceName!, "--json"]); } catch { terminal = "not available"; }
		return { id: launch.id, name: launch.name, terminal,
			outcome: existsSync(launch.resultFile) ? JSON.parse(readFileSync(launch.resultFile, "utf8")) : undefined,
			activity: existsSync(launch.activityFile) ? JSON.parse(readFileSync(launch.activityFile, "utf8")) : undefined };
	}));
	writeFileSync(join(evidenceDirectory, "request-timeout.json"), redactDiagnostic(JSON.stringify({ stage, records, terminals, childRequests, providerErrors }, null, 2)));
};
const waitFor = async (condition: () => boolean | Promise<boolean>, label: string): Promise<void> => {
	const deadline = Date.now() + 30_000;
	while (!(await condition())) {
		assert.deepEqual(providerErrors, []);
		if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
};
try {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address && typeof address === "object");
	const modelDefinition = { id: "fixture", name: "GUI fixture", reasoning: false, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 65536, maxTokens: 512 };
	writeFileSync(join(agentDirectory, "models.json"), JSON.stringify({ providers: { "core-gui": {
		api: "openai-completions", apiKey: "local-gui-fixture", baseUrl: `http://127.0.0.1:${address.port}/v1`, models: [modelDefinition],
	} } }));
	const settings = { extensions: [copiedPlugin], quietStartup: true, defaultProjectTrust: "never" as const, cacheWarming: "off" as const,
		retry: { enabled: false }, compaction: { enabled: false }, lastChangelogVersion: "1.6.0" };
	writeFileSync(join(agentDirectory, "settings.json"), JSON.stringify(settings));
	Object.assign(process.env, { PI_COCKPIT_AGENT_TEAMS: "0", PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" });
	delete process.env.PI_CONTEXT_METER_CORE_CHILD;
	const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
	const ai: typeof import("@earendil-works/pi-ai") = await import(harness.moduleUrl("@earendil-works/pi-ai"));
	let nextCalls: Array<{ name: string; parameters: ToolCall["arguments"]; id: string }> = [];
	const services = await sdk.createAgentSessionServices({ cwd: process.cwd(), agentDir: agentDirectory, settingsManager: sdk.SettingsManager.inMemory(settings), resourceLoaderOptions: {
		noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [(api) => {
			api.registerProvider("core-gui", { apiKey: "local-gui-fixture", api: "openai-completions", baseUrl: `http://127.0.0.1:${address.port}/v1`, models: [modelDefinition],
				streamSimple(model): AssistantMessageEventStream {
					const calls = nextCalls;
					nextCalls = [];
					const stream = ai.createAssistantMessageEventStream();
					const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id,
						content: calls.length ? calls.map((call) => ({ type: "toolCall", id: call.id, name: call.name, arguments: call.parameters })) : [{ type: "text", text: "GUI_PARENT_ACK" }],
						stopReason: calls.length ? "toolUse" : "stop", timestamp: Date.now(),
						usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
					stream.push({ type: "done", reason: calls.length ? "toolUse" : "stop", message });
					return stream;
				},
			});
		}],
	} });
	assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
	const model = services.modelRuntime.getModel("core-gui", "fixture");
	assert.ok(model);
	const created = await sdk.createAgentSessionFromServices({ services, model, thinkingLevel: "off", sessionManager: sdk.SessionManager.create(process.cwd(), join(harness.directory, "parent sessions")) });
	parent = created.session;
	runtime = new sdk.AgentSessionRuntime(parent, services, async () => { throw new Error("No session replacement in this check"); });
	const uiMethods = ["select", "confirm", "input", "notify", "setStatus", "setWorkingMessage", "setWorkingVisible", "setWorkingIndicator", "setHiddenThinkingLabel", "setWidget", "setFooter", "setHeader", "setTitle", "custom", "pasteToEditor", "setEditorText", "editor", "addAutocompleteProvider", "setEditorComponent", "getEditorComponent", "getTheme", "setTheme", "setToolsExpanded"];
	const uiContext = { ...Object.fromEntries(uiMethods.map((name) => [name, () => undefined])), onTerminalInput: () => () => {}, getEditorText: () => "", getAllThemes: () => [], getToolsExpanded: () => false } as unknown as import("@earendil-works/pi-coding-agent").ExtensionUIContext;
	await parent.bindExtensions({ mode: "tui", uiContext, onError: ({ error }) => { providerErrors.push(redactDiagnostic(error)); } });
	const results = () => parent!.messages.filter((message) => message.role === "custom" && message.customType === "pi-cockpit:agent-result");
	const request = async (calls: Array<{ name: string; parameters: ToolCall["arguments"] }>) => {
		await parent!.waitForIdle();
		nextCalls = calls.map((call) => ({ ...call, id: randomUUID() }));
		const ids = nextCalls.map((call) => call.id);
		const stage = calls.map((call) => `${call.name}:${call.parameters.name ?? call.parameters.task_id ?? call.parameters.to ?? ""}`).join(", ");
		writeFileSync(join(evidenceDirectory, "request-stage.json"), JSON.stringify({ stage, updatedAt: Date.now() }));
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			await Promise.race([
				parent!.prompt("Run the authorized local GUI fixture"),
				new Promise<never>((_resolve, reject) => {
					timer = setTimeout(() => { void recordRequestTimeout(stage).finally(() => reject(new Error(`Timed out during ${stage}. See ${evidenceDirectory}/request-timeout.json`))); }, 60_000);
				}),
			]);
		} finally { clearTimeout(timer); }
		return ids.map((id) => {
			const result = parent!.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
			assert.ok(result && result.role === "toolResult" && !result.isError, "The public Core tool must succeed");
			if (result.toolName === "Agent" || (result.toolName === "SendMessage" && isRecord(result.details) && result.details.resumed)) {
				assert.ok(isRecord(result.details) && typeof result.details.agentId === "string");
				const record = suiteStateFor(parent!.sessionId).records.get(result.details.agentId);
				assert.ok(record?.sessionFile);
				launches.push(readLaunch(`${record.sessionFile}.core.json`));
			}
			return result;
		});
	};
	const children = await request(["gui-one", "gui-two"].map((name) => ({ name: "Agent", parameters: { name, description: "GUI fixture", prompt: `GUI_FIXTURE ${name}`, run_in_background: true } })));
	const terminalAddress = (result: (typeof children)[number]): string => {
		assert.ok(isRecord(result.details) && typeof result.details.agentId === "string");
		const handle = suiteStateFor(parent!.sessionId).handles.get(result.details.agentId) as { terminalAddress?: string } | undefined;
		assert.ok(handle?.terminalAddress);
		return handle.terminalAddress;
	};
	const initialAddresses = children.map(terminalAddress);
	for (const childAddress of initialAddresses) {
		const terminal = await runHc(["get", childAddress, "--json"]);
		assert.ok(isRecord(terminal));
		assert.equal(terminal.parent, parentAddress, "Agents sidebar needs the real Core parent, not a parallel host list");
		assert.ok(isRecord(terminal.labels));
		assert.equal(terminal.labels["herdr.space"], undefined, "background launch must not auto-adopt a pane");
		assert.equal(terminal.labels["herdr.tab"], undefined);
	}
	await waitFor(async () => {
		const terminals = await guiTerminals();
		return initialAddresses.every((childAddress) => !terminals.has(childAddress))
			&& initialAddresses.every((childAddress) => terminals.get(parentAddress)?.children.includes(childAddress));
	}, "background children in the native Agents tree without automatic panes");
	const childStatuses = new Map<string, string>();
	await waitFor(async () => {
		const terminals = await Promise.all(initialAddresses.map((childAddress) => runHc(["get", childAddress, "--json"])));
		for (const [index, terminal] of terminals.entries()) {
			if (isRecord(terminal) && terminal.state === "finished") {
				writeFileSync(join(evidenceDirectory, `failed-start-${index}.json`), JSON.stringify({ childRequests, terminal, outcome: existsSync(launches[index].resultFile) ? JSON.parse(readFileSync(launches[index].resultFile, "utf8")) : undefined }, null, 2));
				try { writeFileSync(join(evidenceDirectory, `failed-start-${index}.txt`), redactDiagnostic(JSON.stringify(await runHc(["read", initialAddresses[index], "--json"])))); } catch {}
				throw new Error(`Owned GUI child exited during startup. See ${evidenceDirectory}/failed-start-${index}.json`);
			}
			if (isRecord(terminal) && isRecord(terminal.status) && typeof terminal.status.state === "string") childStatuses.set(initialAddresses[index], terminal.status.state);
		}
		return childRequests >= initialAddresses.length && terminals.every((terminal) => isRecord(terminal) && isRecord(terminal.status)
			&& terminal.status.app === "pi" && ["working", "running", "busy", "idle", "done"].includes(String(terminal.status.state)));
	}, "real Pi status so the native Agents sidebar lists the children");
	const shownInParent = async (expected: string): Promise<boolean> => {
		const snapshot = await publicPanelSnapshot();
		const panel = snapshot.panels.find((candidate: unknown) => isRecord(candidate) && candidate.pane === parentPane.pane);
		assert.ok(isRecord(panel));
		parentPanelZoomed = panel.zoomed === true || snapshot.panels.filter((candidate: unknown) => isRecord(candidate) && candidate.tab === panel.tab).length === 1;
		return isRecord(snapshot.focus) && snapshot.focus.pane === parentPane.pane && snapshot.focus.shown === expected && parentPanelZoomed;
	};
	const selectPanel = async (childAddress: string): Promise<void> => {
		await appCommand(["do", `cockpit-agents.panel:${childAddress}`]);
		await waitFor(async () => {
			const terminals = await guiTerminals();
			const current = await runHc(["get", childAddress, "--json"]);
			return !terminals.has(childAddress) && isRecord(current) && current.state === "live" && await shownInParent(childAddress);
		}, "sidebar selection in the existing fullscreen parent panel");
	};
	await appCommand(["do", "pane.focus", "--pane", parentPane.pane]);
	await selectPanel(initialAddresses[0]);
	await selectPanel(initialAddresses[1]);
	await appCommand(["do", `cockpit-agents.panel:${parentAddress}`]);
	await waitFor(async () => {
		const snapshot = await publicPanelSnapshot();
		return isRecord(snapshot.focus) && snapshot.focus.pane === parentPane.pane && snapshot.focus.shown == null;
	}, "parent sidebar selection clears the child replacement without opening a different panel");
	await selectPanel(initialAddresses[0]);
	const screenshot = join(evidenceDirectory, "fullscreen-panel-and-agents-tree.png");
	await appCommand(["shot", screenshot]);
	await appCommand(["do", "cockpit-agents.restore"]);
	await waitFor(async () => {
		const snapshot = await publicPanelSnapshot();
		return isRecord(snapshot.focus) && snapshot.focus.pane === parentPane.pane && snapshot.focus.shown == null;
	}, "return to the parent without closing either child");
	for (const childAddress of initialAddresses) {
		const restoredChild = await runHc(["get", childAddress, "--json"]);
		assert.ok(isRecord(restoredChild) && restoredChild.state === "live", "closing the child view must not terminate the child");
	}
	await parent.reload();
	const afterReload = await guiTerminals();
	assert.ok(initialAddresses.every((childAddress) => !afterReload.has(childAddress)));
	assert.ok(initialAddresses.every((childAddress) => afterReload.get(parentAddress)?.children.includes(childAddress)));
	assert.equal(launches.length, 2, "reload must never start replacement children");
	releaseRequests.get("gui-one")!();
	await waitFor(() => results().length === 1, "automatic child completion with owned exit evidence");
	await waitFor(async () => !(await guiTerminals()).get(parentAddress)?.children.includes(initialAddresses[0]), "completed child's tree removal");
	const resumed = (await request([{ name: "SendMessage", parameters: { to: "gui-one", message: "GUI_FIXTURE_RESUMED" } }]))[0];
	const resumedAddress = terminalAddress(resumed);
	await waitFor(async () => {
		const terminals = await guiTerminals();
		return !terminals.has(resumedAddress) && Boolean(terminals.get(parentAddress)?.children.includes(resumedAddress));
	}, "resumed child stays background-only in the parent tree");
	await selectPanel(resumedAddress);
	const stops = await request(["gui-one", "gui-two"].map((name) => ({ name: "TaskStop", parameters: { task_id: name } })));
	assert.ok(stops.every((result) => isRecord(result.details) && result.details.confirmed === true));
	assert.equal(results().length, 1, "a stop is reported by the tool, without a second result notification");
	await parent.waitForIdle();
	const ownedAddresses = [...initialAddresses, resumedAddress];
	await waitFor(async () => {
		const terminals = await guiTerminals();
		return ownedAddresses.every((childAddress) => !terminals.has(childAddress) && !terminals.get(parentAddress)?.children.includes(childAddress));
	}, "completed and cancelled children leave no panes or sidebar descendants");
	const finalTabs = [...new Set([...(await guiTerminals())].map(([, terminal]) => terminal.tab))];
	assert.deepEqual(finalTabs.sort(), originalTabIds.sort(), "sidebar selections must not create or persist tabs");
	const completedStatuses = results().map((result) => {
		assert.ok(result.role === "custom" && isRecord(result.details));
		assert.equal(result.details.exitConfirmed, true);
		if (result.details.status === "completed") assert.equal(result.details.exitCode, 0);
		return result.details.status;
	});
	assert.deepEqual(completedStatuses, ["completed"]);
	assert.ok([...suiteStateFor(parent.sessionId).records.values()].every((record) => record.state === "stopped"));
	process.env.PI_COCKPIT_AGENT_TEAMS = "1";
	await parent.reload();
	await appCommand(["do", "pane.focus", "--pane", parentPane.pane]);
	const beforeTeam = await guiTerminals();
	const startMembers = async (...names: string[]) => (await request(names.map((name) => ({ name: "Agent", parameters: { name, description: "Team GUI fixture", prompt: `GUI_FIXTURE ${name}` } })))).map(terminalAddress);
	const initialTeam = await startMembers("team-alpha", "team-beta", "team-gamma");
	const teamPanes = async (addresses: string[]) => {
		await waitFor(async () => {
			const terminals = await guiTerminals();
			return addresses.every((address) => terminals.get(address)?.tab === parentPane.tab);
		}, "all teammate panes in the lead's tab");
		const terminals = await guiTerminals();
		return addresses.map((address) => terminals.get(address)!.pane);
	};
	const equalHeights = async (addresses: string[]): Promise<number[]> => {
		let rows: number[] = [];
		await waitFor(async () => {
			const { value } = await layoutDocumentRpc("doc.get");
			if (equalizeTeamColumn(value, parentAddress, addresses) !== "balanced") return false;
			const terminals = await Promise.all(addresses.map((address) => runHc(["get", address, "--json"])));
			rows = terminals.map((terminal) => isRecord(terminal) ? Number(terminal.rows) : 0);
			return rows.every((n) => n > 0) && Math.max(...rows) - Math.min(...rows) <= 1;
		}, "equal persisted weights and teammate terminal heights within one character row");
		return rows;
	};
	const firstPanes = await teamPanes(initialTeam);
	const heights = { three: await equalHeights(initialTeam), afterRemoval: [] as number[], afterAppend: [] as number[] };
	const focusPane = (pane: string) => appCommand(["do", "pane.focus", "--pane", pane]);
	const neighbor = async (pane: string, direction: string): Promise<string> => {
		await focusPane(pane);
		await appCommand(["do", "pane.go", "--direction", direction]);
		const status = JSON.parse(await appCommand(["status"]));
		return status.focused_pane;
	};
	const order = [...(await guiTerminals()).values()].filter((t) => initialTeam.includes(t.address));
	for (const member of order) assert.equal(await neighbor(member.pane, "left"), parentPane.pane, "lead is directly left of every teammate");
	for (let i = 1; i < order.length; i++) assert.equal(await neighbor(order[i - 1].pane, "down"), order[i].pane, "teammates share one vertical column");
	await focusPane(parentPane.pane);
	const teamScreenshot = join(evidenceDirectory, "three-teammates-right.png");
	await appCommand(["shot", teamScreenshot]);
	const teamNames = ["team-alpha", "team-beta", "team-gamma"];
	const middle = initialTeam.indexOf(order[1].address);
	await request([{ name: "TaskStop", parameters: { task_id: teamNames[middle] } }]);
	await waitFor(async () => !(await guiTerminals()).has(order[1].address), "closed teammate pane disappears");
	const remainingTeam = initialTeam.filter((_, i) => i !== middle);
	heights.afterRemoval = await equalHeights(remainingTeam);
	const appended = await startMembers("team-delta");
	const [bottom] = await teamPanes(appended);
	heights.afterAppend = await equalHeights([...remainingTeam, ...appended]);
	assert.equal(await neighbor(order[2].pane, "down"), bottom);
	assert.equal(await neighbor(bottom, "left"), parentPane.pane);
	const afterTeam = await guiTerminals();
	for (const [address, old] of beforeTeam) assert.equal(afterTeam.get(address)?.pane, old.pane);
	for (const [i, address] of initialTeam.entries()) if (i !== middle) assert.equal(afterTeam.get(address)?.pane, firstPanes[i]);
	await request([...teamNames.filter((_, i) => i !== middle), "team-delta"].map((name) => ({ name: "TaskStop", parameters: { task_id: name } })));
	await waitFor(async () => {
		const remaining = await guiTerminals();
		return [...initialTeam, ...appended].every((address) => !remaining.has(address));
	}, "team panels removed after confirmed exits");
	const finalCoreStatus = await runHc(["server", "status", "--json"]);
	assert.ok(isRecord(finalCoreStatus));
	assert.equal(finalCoreStatus.pid, originalCoreStatus.pid);
	writeFileSync(join(evidenceDirectory, "passed.json"), JSON.stringify({ backgroundChildren: 2, nativeAgentsTree: true, realPiStatus: true,
		fullscreenSidebarSelection: true, currentPanelReplacement: true, parentRowRestoresPanel: true, parentPanelZoomed, noNewTabs: true, reloadWithoutDuplicates: true,
		resume: true, completion: true, cancel: true, ownedExitEvidence: true, noRemainingPanesOrDescendants: true,
		uniqueResults: 1, confirmedStops: 2, childRequests, initialStatuses: Object.fromEntries(childStatuses), exits: results().map((result) => result.role === "custom" ? result.details : undefined),
		teamColumn: { parentLeft: true, threeStacked: true, equalRows: heights, middleRemoved: true, bottomAppended: true, screenshot: teamScreenshot },
		appVersion: (await appCommand(["--version"])).trim(), coreVersion: finalCoreStatus.version, screenshot }, null, 2));
	console.log("PASS: background Pi children, native Agents tree, fullscreen navigation, three stacked teammate panes to the right, removal and append, reload, resume and confirmed exits.");
} finally {
	await appCommand(["do", "terminal.show", "--pane", parentPane.pane]).catch(() => {});
	const cleanupSnapshot = await publicPanelSnapshot().catch(() => undefined);
	const cleanupPanel = cleanupSnapshot?.panels.find((candidate: unknown) => isRecord(candidate) && candidate.pane === parentPane.pane);
	if (isRecord(cleanupPanel) && cleanupPanel.zoomed === true && !originallyZoomed) {
		await appCommand(["do", "pane.zoom", "--pane", parentPane.pane]);
	}
	await runtime?.dispose();
	for (const launch of launches) {
		try {
			const terminal = await runHc(["get", launch.resourceName!, "--json"]);
			assert.ok(isRecord(terminal) && typeof terminal.address === "string" && isRecord(terminal.labels) && terminal.labels.pi_context_meter_owner === launch.id);
			if (terminal.state === "live") await runHc(["kill", terminal.address]);
			await runHc(["rm", terminal.address]);
		} catch (error) {
			const missing = isRecord(error) && typeof error.stderr === "string" && error.stderr.includes('"not_found"');
			if (!missing) throw error;
		}
	}
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	for (const name of Object.keys(process.env)) if (!(name in originalEnvironment)) delete process.env[name];
	Object.assign(process.env, originalEnvironment);
	harness.dispose();
	console.log(`GUI evidence retained: ${evidenceDirectory}`);
}
