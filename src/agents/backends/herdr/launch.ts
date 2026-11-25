/** Admission, policy checks and dispatch of one owned Core child. */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, getPackageDir, SessionManager,
	type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentKind, McpAccess, TeamContext } from "../../contracts.ts";
import { teamInbox } from "../../domain/team.ts";
import { BOARD_TOOLS } from "../../tools/task-board.ts";
import { discoverDefinitions } from "../../domain/definitions.ts";
import { delegationPackageForSource } from "../../domain/tool-provenance.ts";
import { createCredentialBootstrap, type HerdrRuntimeAuth } from "./credential-bootstrap.ts";
import { performance } from "node:perf_hooks";
import { cliFailure, runHc } from "./hc-cli.ts";
import { startMonitor } from "./monitor.ts";
import { THINKING_LEVELS } from "../../domain/policy.ts";
import { isRecord, readJson, writeArtifact, type HerdrLaunch, type HerdrOutcome } from "./protocol.ts";
import { persistStartup, type HerdrRun, type HerdrRuntime } from "./run-state.ts";
import { ownedTerminal } from "./terminal-ownership.ts";
import { TERMINAL_OWNER_LABEL } from "../../../shared/legacy-names.ts";

/** Lifecycle tools every child receives in addition to its bounded tool set. */
export const CONTROL_TOOLS = ["core_subagent_done"];
/** Control tools of earlier versions. A session stored back then lists them, and they must not count as requested tools on resume. */
const RETIRED_CONTROL_TOOLS = ["core_caller_ping"];

export interface LaunchParameters {
	name: string; task: string;
	agent?: string; cwd?: string; model?: string; thinking?: string; tools?: string;
	systemPrompt?: string; interactive?: boolean;
	kind?: AgentKind; depth?: number; maxDepth?: number; agentId?: string; maxTurns?: number; omitContextFiles?: boolean; skills?: string[];
	team?: TeamContext; teamMemberName?: string; sessionDefinitions?: string; mcp?: McpAccess;
}

/** The suite receives completion once the monitor confirms exit. */
export interface SuiteLaunchOptions {
	onOutcome: (outcome: HerdrOutcome) => void;
}

export function createLauncher(extensionApi: ExtensionAPI, runtimeFor: (context: ExtensionContext) => HerdrRuntime) {
	let pendingLaunches = 0;
	return async (parameters: LaunchParameters, context: ExtensionContext, previous?: HerdrLaunch, suite?: SuiteLaunchOptions) => {
		const runtime = runtimeFor(context);
		const startedAt = Date.now();
		const cliCached = Boolean(runtime.executable);
		const pendingCount = [...runtime.runs.values()].filter((run) => !run.outcome).length;
		if (pendingCount + pendingLaunches >= 8) throw new Error("At most eight Core child launches can be tracked concurrently");
		pendingLaunches++;
		let preparing = true;
		try {
		const definition = parameters.agent ? discoverDefinitions(context).find((candidate) => candidate.name === parameters.agent) : undefined;
		if (parameters.agent && !definition) throw new Error(`Unknown Core agent: ${parameters.agent}`);
		if (definition?.hidden) throw new Error("This Core agent disables model invocation");
		const model = previous?.model ?? parameters.model ?? definition?.model ?? (context.model ? `${context.model.provider}/${context.model.id}` : "");
		const separator = model.indexOf("/");
			const selectedModel = context.modelRegistry.getAll().find((candidate) => `${candidate.provider}/${candidate.id}` === model);
			if (separator < 1 || !selectedModel || !context.modelRegistry.hasConfiguredAuth(selectedModel)) throw new Error("Core children require an exact authenticated provider/model-id");
			if (context.scopedModels.length && !context.scopedModels.some((entry) => entry.model.provider === selectedModel.provider && entry.model.id === selectedModel.id)) throw new Error("Child model is outside the parent's scoped model policy");
		let runtimeAuth: HerdrRuntimeAuth | undefined;
		if (context.modelRegistry.getProviderAuthStatus(selectedModel.provider).source === "runtime") {
			const resolvedAuth = await context.modelRegistry.getApiKeyAndHeaders(selectedModel);
			if (!resolvedAuth.ok || !resolvedAuth.apiKey) throw new Error("Cannot resolve the parent's runtime-only credential for this Core child");
			runtimeAuth = { provider: selectedModel.provider, apiKey: resolvedAuth.apiKey, headers: resolvedAuth.headers };
		}
		const thinking = previous?.thinking ?? parameters.thinking ?? definition?.thinking ?? extensionApi.getThinkingLevel();
		if (!THINKING_LEVELS.some((level) => level === thinking)) throw new Error(`Invalid thinking level: ${thinking}`);
		const cwd = previous?.cwd ?? resolve(context.cwd, parameters.cwd ?? definition?.cwd ?? ".");
		if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`Child working directory does not exist: ${cwd}`);
		const toolOwners = new Map(extensionApi.getAllTools().map((tool) => [tool.name, delegationPackageForSource(tool.sourceInfo)]));
		const coordinationTools = parameters.team || previous?.team ? new Set(["SendMessage", ...BOARD_TOOLS]) : new Set<string>();
		if ((previous?.depth ?? parameters.depth ?? 1) < (previous?.maxDepth ?? parameters.maxDepth ?? 1)) coordinationTools.add("Agent");
		const activeTools = extensionApi.getActiveTools().filter((name) => toolOwners.get(name) === undefined || coordinationTools.has(name));
		const requestedTools = previous?.tools.filter((name) => !CONTROL_TOOLS.includes(name) && !RETIRED_CONTROL_TOOLS.includes(name))
			?? (parameters.tools?.split(",") ?? definition?.tools)?.map((name) => name.trim()).filter(Boolean) ?? activeTools;
		if (requestedTools.some((name) => !activeTools.includes(name))) throw new Error("Child tools cannot widen the parent's active tool policy");
		const packageDirectory = getPackageDir();
		const manifest = readJson(join(packageDirectory, "package.json"));
		const executableEntry = isRecord(manifest) && isRecord(manifest.bin) && typeof manifest.bin.pi === "string" ? manifest.bin.pi : undefined;
		if (!executableEntry) throw new Error("Cannot resolve the installed Node Pi CLI");
		const cliPath = resolve(packageDirectory, executableEntry);
		if (!existsSync(cliPath)) throw new Error("The installed Pi CLI entry does not exist");
		// Check the live caller before creating task artifacts. Children keep a parent
		// for the native Agents tree, but no GUI labels: opening a panel is a user action.
		await runHc(runtime, ["ls", "--json"]);
		const parentAddress = runtime.environment.HC_TERMINAL_ID;
		if (!parentAddress || !/^t[0-9a-z]+$/.test(parentAddress)) throw new Error("Core children require a local parent terminal identity");
		const parent: unknown = JSON.parse(await runHc(runtime, ["get", parentAddress, "--json"]));
		if (!isRecord(parent) || parent.address !== parentAddress || parent.state !== "live") throw new Error("The bound Core parent terminal is not live");
		const id = randomUUID();
		const directory = join(context.sessionManager.getSessionDir(), "artifacts", context.sessionManager.getSessionId(), "core-agents", id);
		mkdirSync(directory, { recursive: true });
		const systemPrompt = previous?.systemPromptFile ? readFileSync(previous.systemPromptFile, "utf8") : parameters.systemPrompt ?? definition?.body;
		const systemPromptFile = systemPrompt ? join(directory, "role.md") : undefined;
		if (systemPrompt && systemPromptFile) writeFileSync(systemPromptFile, systemPrompt, { encoding: "utf8", mode: 0o600 });
		const childSession = previous?.sessionFile ?? SessionManager.create(cwd, directory).getSessionFile();
		if (!childSession) throw new Error("Core children require a persistent session path");
		const taskName = parameters.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 9);
		const resourceName = `picm-${taskName ? `${taskName}-` : ""}${id.slice(0, 8)}-${id.slice(-8)}`;
		const child: HerdrLaunch = {
			version: 2, kind: previous?.kind ?? parameters.kind ?? "subagent", depth: previous?.depth ?? parameters.depth ?? 1,
			maxDepth: previous?.maxDepth ?? parameters.maxDepth, agentId: previous?.agentId ?? parameters.agentId,
			sessionDefinitions: previous?.sessionDefinitions ?? parameters.sessionDefinitions, mcp: previous?.mcp ?? parameters.mcp,
			team: previous?.team ?? parameters.team, teamMemberName: previous?.teamMemberName ?? parameters.teamMemberName,
			omitContextFiles: previous?.omitContextFiles ?? parameters.omitContextFiles, skills: previous?.skills ?? parameters.skills,
			maxTurns: previous?.maxTurns ?? parameters.maxTurns, id, name: parameters.name, cwd, agentDir: getAgentDir(), cliPath,
			ownerSessionId: runtime.id, binding: runtime.binding, resourceName,
			childExtensionPath: fileURLToPath(new URL("./child/extension.ts", import.meta.url)),
			sessionFile: childSession, taskFile: join(directory, "task.md"), resultFile: join(directory, "result.json"), activityFile: join(directory, "activity.json"),
			model, thinking: thinking as HerdrLaunch["thinking"], tools: [...new Set([...requestedTools, ...CONTROL_TOOLS])],
			autoExit: parameters.interactive !== true, projectTrusted: (!previous || previous.projectTrusted) && context.isProjectTrusted() && realpathSync(context.cwd) === realpathSync(cwd), systemPromptFile,
		};
		if (suite) child.inboxFile = child.team ? teamInbox(child.team, child.teamMemberName ?? child.name) : join(directory, "inbox.json");
		writeFileSync(child.taskFile, `${parameters.task}\n\n${child.tools.includes("Agent") ? "You may use Agent for a bounded nested task." : "Do not start other agents."} Summarize your result in the final assistant response.`, { encoding: "utf8", mode: 0o600 });
		const metadataPath = join(directory, "launch.json");
		const reservationFile = `${childSession}.core.lock`;
		const reservation = openSync(reservationFile, "wx", 0o600);
		try { writeFileSync(reservation, JSON.stringify({ version: 1, id })); }
		catch (error) { rmSync(reservationFile, { force: true }); throw error; }
		finally { closeSync(reservation); }
		const bootstrap = await createCredentialBootstrap(id, process.env, runtimeAuth).catch((error) => { rmSync(reservationFile, { force: true }); throw error; });
		child.bootstrapSocket = bootstrap.socket;
		try {
			writeArtifact(metadataPath, child);
			writeArtifact(`${child.sessionFile}.core.json`, child);
		} catch (error) { bootstrap.close(); rmSync(reservationFile, { force: true }); throw error; }
		const run: HerdrRun = { launch: child, resourceName, status: "starting", cancelled: false, reservationFile, closeBootstrap: bootstrap.close, onOutcome: suite?.onOutcome,
			startup: { version: 1, id, startedAt, cliCached, cliDetection: runtime.cliDetection } };
		runtime.runs.set(id, run);
		persistStartup(run);
		preparing = false;
		pendingLaunches--;
		let status: "started" | "uncertain" = "started";
		const dispatchStarted = performance.now();
		const dispatchAt = Date.now();
		let dispatched = false;
		let confirmationFailure: "invalid_reply" | "identity_mismatch" | "inspection_failed" | undefined;
		try {
			const reply = await runHc(runtime, [
				"run", "--json", "--bg", "--no-notify", "--parent", parentAddress, "--outlive-parent", "--cwd", cwd,
				"--name", run.resourceName, "--label", `${TERMINAL_OWNER_LABEL}=${id}`,
				"--label", `cockpit_name=${child.name}`, ...(child.kind === "teammate" ? ["--label", "cockpit_kind=teammate"] : []), "--",
				// Node 24 on Windows races V8 background task teardown after fetch (#61999).
				// Disable V8 background tasks only in this child; async I/O and other children remain concurrent.
				process.execPath, "--single-threaded", "--experimental-strip-types", fileURLToPath(new URL("./child/main.ts", import.meta.url)), metadataPath,
			]);
			dispatched = true;
			run.startup!.dispatch = { startedAt: dispatchAt, elapsedMs: Math.round(performance.now() - dispatchStarted), outcome: "acknowledged" };
			confirmationFailure = "invalid_reply";
			const response: unknown = JSON.parse(reply);
			if (!isRecord(response) || typeof response.address !== "string") throw new Error("Core launch returned no terminal identity");
			confirmationFailure = "inspection_failed";
			const terminal = await ownedTerminal(runtime, run);
			confirmationFailure = "identity_mismatch";
			if (terminal.address !== response.address) throw new Error("Core launch identity disagrees with its owned record");
		} catch (error) {
			if (!dispatched) run.startup!.dispatch = { startedAt: dispatchAt, elapsedMs: Math.round(performance.now() - dispatchStarted), outcome: "unconfirmed", failure: cliFailure(error) };
			else {
				run.startup!.confirmationFailure = confirmationFailure;
				if (confirmationFailure === "inspection_failed") run.startup!.inspectionFailure = cliFailure(error);
			}
			// A failed dispatch may already have started a program. Retain its nonce/name and never relaunch it automatically.
			status = "uncertain";
			run.status = "launch unconfirmed";
		}
		persistStartup(run);
		startMonitor(runtime, run);
		return {
			content: [{ type: "text" as const, text: `Core child "${child.name}" ${status}. Results arrive automatically; do not poll or infer its result.${status === "uncertain" ? " Do not retry this launch; its resource acquisition is unconfirmed." : ""}` }],
			details: { id, name: child.name, status, terminal: run.terminal, resourceName: run.resourceName, sessionFile: child.sessionFile },
		};
		} finally { if (preparing) pendingLaunches--; }
	};
}
