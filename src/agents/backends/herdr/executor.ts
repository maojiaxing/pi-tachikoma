/** Windows Core execution inside pi-cockpit. Reference: 0xRichardH/pi-herdr-subagents's CLI transport. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { getAgentDir, getPackageDir, parseFrontmatter, SessionManager, truncateHead,
	type ExtensionAPI, type ExtensionContext, type ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { createCoreBootstrap, type CoreRuntimeAuth } from "./credential-bootstrap.ts";
import { backendForSource } from "../../routing/provenance.ts";
import { CORE_THINKING_LEVELS, isRecord, readJson, readLaunch, readOutcome, redactDiagnostic, writeArtifact,
	type CoreLaunch, type CoreOutcome } from "./protocol.ts";

const executeFile = promisify(execFile);
const THINKING_SCHEMA = Type.Union(CORE_THINKING_LEVELS.map((level) => Type.Literal(level)));
const LAUNCH_SCHEMA = Type.Object({
	name: Type.String({ minLength: 1 }), task: Type.String({ minLength: 1 }),
	agent: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()), model: Type.Optional(Type.String()),
	thinking: Type.Optional(THINKING_SCHEMA), tools: Type.Optional(Type.String()),
	systemPrompt: Type.Optional(Type.String()), interactive: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
const TARGET_SCHEMA = Type.Object({ id: Type.Optional(Type.String()), name: Type.Optional(Type.String()) }, { additionalProperties: false });
const CONTROL_TOOLS = ["core_subagent_done", "core_caller_ping"];

interface CoreTerminal { address: string; state: "live" | "finished"; exitCode?: number; }
interface CoreRun {
	launch: CoreLaunch;
	resourceName: string;
	terminal?: string;
	status: string;
	cancelled: boolean;
	cancellationDispatched?: boolean;
	outcome?: CoreOutcome;
	delivered?: boolean;
	rmAttempted?: boolean;
	cleanupWarning?: string;
	reservationFile?: string;
	monitorGeneration?: number;
	finishedAt?: number;
	interruptedAt?: number;
	timer?: ReturnType<typeof setTimeout>;
	closeBootstrap?: () => void;
}
interface CoreRuntime {
	id: string;
	binding: string;
	environment: NodeJS.ProcessEnv;
	executable?: string;
	api?: ExtensionAPI;
	deliver: boolean;
	runs: Map<string, CoreRun>;
}
interface CoreRole {
	name: string; description: string; body: string; hidden: boolean;
	model?: string; thinking?: string; tools?: string; cwd?: string;
}
const globalState = globalThis as typeof globalThis & { __piContextMeterCoreRuntimes?: Map<string, CoreRuntime> };
const runtimes = globalState.__piContextMeterCoreRuntimes ??= new Map<string, CoreRuntime>();

function nativeBinding(): string {
	return JSON.stringify([process.env.HC_TERMINAL_ID, process.env.HC_TERMINAL_SOCKET || process.env.HC_SOCKET, process.env.HC_SESSION]);
}

async function coreCommand(runtime: CoreRuntime, argumentsList: string[], signal?: AbortSignal): Promise<string> {
	if (!runtime.executable) {
		const environment = { ...runtime.environment, HC_SOCKET: runtime.environment.HC_TERMINAL_SOCKET || runtime.environment.HC_SOCKET };
		for (const candidate of ["hc", "herdr-core"]) {
			try {
				await executeFile(candidate, ["--version"], { env: environment, timeout: 3000, windowsHide: true });
				runtime.executable = candidate;
				break;
			} catch { /* Try the other installed CLI, never a different agent backend. */ }
		}
		if (!runtime.executable) throw new Error("Windows Core requires hc.exe or herdr-core.exe on PATH");
	}
	const environment = { ...runtime.environment, HC_SOCKET: runtime.environment.HC_TERMINAL_SOCKET || runtime.environment.HC_SOCKET };
	const result = await executeFile(runtime.executable, argumentsList, {
		env: environment, encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true, signal,
	});
	return result.stdout;
}

function missingTerminal(error: unknown): boolean {
	if (!isRecord(error) || typeof error.stderr !== "string") return false;
	try {
		const failure: unknown = JSON.parse(error.stderr);
		return isRecord(failure) && isRecord(failure.error) && failure.error.kind === "not_found";
	} catch { return false; }
}

async function ownedTerminal(runtime: CoreRuntime, run: CoreRun): Promise<CoreTerminal> {
	const value: unknown = JSON.parse(await coreCommand(runtime, ["get", run.terminal ?? run.resourceName, "--json"]));
	if (!isRecord(value) || typeof value.address !== "string" || !/^t[0-9a-z]+$/.test(value.address)
		|| (value.state !== "live" && value.state !== "finished")
		|| !isRecord(value.labels) || value.labels.pi_context_meter_owner !== run.launch.id
		|| (run.terminal !== undefined && value.address !== run.terminal)) {
		throw new Error("Core terminal ownership changed; refusing to control an unrelated terminal");
	}
	run.terminal = value.address;
	return { address: value.address, state: value.state, exitCode: typeof value.exit_code === "number" ? value.exit_code : undefined };
}

function startMonitor(runtime: CoreRuntime, run: CoreRun): void {
	if (run.timer) clearTimeout(run.timer);
	const generation = (run.monitorGeneration ?? 0) + 1;
	run.monitorGeneration = generation;
	const inspect = async (): Promise<void> => {
		if (run.monitorGeneration !== generation || runtime.runs.get(run.launch.id) !== run) return;
		run.timer = undefined;
		try {
			let terminal: CoreTerminal | undefined;
			if (!run.outcome) {
				try { terminal = await ownedTerminal(runtime, run); }
				catch (error) {
					if (run.terminal && missingTerminal(error)) {
						run.outcome = { version: 1, id: run.launch.id, status: run.cancelled ? "cancelled" : "failed",
							summary: run.cancelled ? "The cancelled owned Core terminal is no longer present." : "The owned Core terminal disappeared without confirmed completion." };
					} else { throw error; }
				}
				if (terminal?.state === "finished") {
					run.finishedAt ??= Date.now();
					run.outcome = readOutcome(run.launch.resultFile, run.launch.id);
					if (run.outcome && (run.outcome.status === "completed" || run.outcome.status === "ping") && terminal.exitCode !== 0) {
						let diagnostic = "";
						try { diagnostic = redactDiagnostic(await coreCommand(runtime, ["read", terminal.address, "--lines", "12"])); } catch { /* Exit evidence remains authoritative. */ }
						run.outcome = { ...run.outcome, status: "failed", summary: `Child exit code ${terminal.exitCode ?? "unknown"} did not confirm a clean completion.\n\n${run.outcome.summary}\n${diagnostic}` };
					}
					if (!run.outcome && run.cancelled) run.outcome = { version: 1, id: run.launch.id, status: "cancelled", summary: "The owned Core child was cancelled." };
					if (!run.outcome && Date.now() - run.finishedAt >= 5000) {
						let diagnostic = "No completion artifact was published.";
						try { diagnostic += `\n${await coreCommand(runtime, ["read", terminal.address, "--lines", "12"])}`; } catch { /* Preserve the exit fact. */ }
						run.outcome = { version: 1, id: run.launch.id, status: "failed",
							summary: redactDiagnostic(`Child exited with code ${terminal.exitCode ?? "unknown"}. ${diagnostic}`) };
					}
					if (run.outcome) { run.outcome.exitConfirmed = true; run.outcome.exitCode = terminal.exitCode; }
				} else if (terminal) {
					if (run.cancelled) {
						run.status = "cancelling";
						if (!run.cancellationDispatched) {
							run.cancellationDispatched = true;
							await coreCommand(runtime, ["kill", terminal.address]);
						}
					} else {
					try {
						const activity = readJson(run.launch.activityFile);
						run.status = isRecord(activity) && activity.id === run.launch.id && typeof activity.phase === "string"
							? run.interruptedAt && typeof activity.updatedAt === "number" && activity.updatedAt <= run.interruptedAt ? "interrupted" : activity.phase
							: "running";
					} catch { run.status = run.interruptedAt ? "interrupted" : "starting"; }
					}
				}
			}
			if (run.monitorGeneration !== generation) return;
			if (run.outcome) {
				run.status = "finalizing";
				if (!run.rmAttempted) {
					writeArtifact(run.launch.resultFile, run.outcome);
					if (run.reservationFile && run.outcome.exitConfirmed) rmSync(run.reservationFile, { force: true });
					run.rmAttempted = true;
					if (run.terminal) {
						try {
							const current = await ownedTerminal(runtime, run);
							if (current.state !== "finished") throw new Error("Owned Core child is still live");
							await coreCommand(runtime, ["rm", current.address]);
						} catch (error) {
							if (!missingTerminal(error)) run.cleanupWarning = `\nTerminal cleanup was not confirmed: ${redactDiagnostic(error instanceof Error ? error.message : String(error))}`;
						}
					}
				}
				if (run.monitorGeneration !== generation) return;
				if (!runtime.deliver || runtime.api) {
					if (runtime.deliver && !run.delivered) {
						const truncation = truncateHead(run.outcome.summary, { maxBytes: 16_000, maxLines: 1000 });
						const truncationNotice = truncation.truncated ? `\n[Result truncated; full summary: ${run.launch.resultFile}]` : "";
						runtime.api?.sendMessage({
							customType: "pi-context-meter:core-result", display: true,
							content: `Core subagent "${run.launch.name}" ${run.outcome.status}.\n\n${truncation.content}${truncationNotice}\n\nSession: ${run.launch.sessionFile}${run.cleanupWarning ?? ""}`,
							details: { id: run.launch.id, name: run.launch.name, status: run.outcome.status, sessionFile: run.launch.sessionFile, terminal: run.terminal, exitConfirmed: run.outcome.exitConfirmed === true, exitCode: run.outcome.exitCode },
						}, { triggerTurn: true, deliverAs: "steer" });
						run.delivered = true;
					}
					run.closeBootstrap?.();
					runtime.runs.delete(run.launch.id);
					if (!runtime.deliver && !runtime.runs.size) runtimes.delete(runtime.id);
					return;
				}
			}
		} catch (error) {
			run.status = missingTerminal(error) ? "launch unconfirmed" : "inspection unavailable";
		}
		if (run.monitorGeneration !== generation || runtime.runs.get(run.launch.id) !== run) return;
		run.timer = setTimeout(() => { void inspect(); }, 1000);
		run.timer.unref();
	};
	run.timer = setTimeout(() => { void inspect(); }, 0);
	run.timer.unref();
}

function discoverRoles(context: ExtensionContext): CoreRole[] {
	const roles = new Map<string, CoreRole>();
	const directories = [join(getAgentDir(), "agents")];
	if (context.isProjectTrusted()) directories.push(join(context.cwd, ".pi", "agents"));
	for (const directory of directories) {
		if (!existsSync(directory)) continue;
		for (const filename of readdirSync(directory).filter((name) => name.endsWith(".md"))) {
			const { frontmatter, body } = parseFrontmatter(readFileSync(join(directory, filename), "utf8"));
			const name = typeof frontmatter.name === "string" ? frontmatter.name : filename.slice(0, -3);
			if (!/^[\w-]+$/.test(name)) continue;
			roles.set(name, {
				name, body, description: typeof frontmatter.description === "string" ? frontmatter.description : "",
				hidden: frontmatter["disable-model-invocation"] === true,
				model: typeof frontmatter.model === "string" ? frontmatter.model : undefined,
				thinking: typeof frontmatter.thinking === "string" ? frontmatter.thinking : undefined,
				tools: typeof frontmatter.tools === "string" ? frontmatter.tools : undefined,
				cwd: typeof frontmatter.cwd === "string" ? frontmatter.cwd : undefined,
			});
		}
	}
	return [...roles.values()];
}

function resolveTarget(runtime: CoreRuntime, parameters: Static<typeof TARGET_SCHEMA>): CoreRun {
	if (parameters.id) {
		const run = runtime.runs.get(parameters.id);
		if (!run) throw new Error(`No owned Core child with id ${parameters.id}`);
		return run;
	}
	const matches = [...runtime.runs.values()].filter((run) => run.launch.name === parameters.name);
	if (matches.length !== 1) throw new Error("Provide an owned Core child id or an exact, unambiguous name");
	return matches[0];
}

export function registerCoreAgents(extensionApi: ExtensionAPI): void {
	let currentRuntime: CoreRuntime | undefined;
	let pendingLaunches = 0;
	const runtimeFor = (context: ExtensionContext): CoreRuntime => {
		const id = context.sessionManager.getSessionId();
		let runtime = runtimes.get(id);
		if (runtime && runtime.binding !== nativeBinding()) throw new Error("Core identity changed; restart Pi before launching or controlling children");
		if (!runtime) {
			runtime = { id, binding: nativeBinding(), environment: { ...process.env }, deliver: true, runs: new Map() };
			runtimes.set(id, runtime);
		}
		runtime.api = extensionApi;
		currentRuntime = runtime;
		return runtime;
	};

	const launch = async (parameters: Static<typeof LAUNCH_SCHEMA>, context: ExtensionToolContext, previous?: CoreLaunch) => {
		const runtime = runtimeFor(context);
		const pendingCount = [...runtime.runs.values()].filter((run) => !run.outcome).length;
		if (pendingCount + pendingLaunches >= 8) throw new Error("At most eight Core child launches can be tracked concurrently");
		pendingLaunches++;
		let preparing = true;
		try {
		const role = parameters.agent ? discoverRoles(context).find((candidate) => candidate.name === parameters.agent) : undefined;
		if (parameters.agent && !role) throw new Error(`Unknown Core agent: ${parameters.agent}`);
		if (role?.hidden) throw new Error("This Core agent disables model invocation");
		const model = previous?.model ?? parameters.model ?? role?.model ?? (context.model ? `${context.model.provider}/${context.model.id}` : "");
		const separator = model.indexOf("/");
			const selectedModel = context.modelRegistry.getAll().find((candidate) => `${candidate.provider}/${candidate.id}` === model);
			if (separator < 1 || !selectedModel || !context.modelRegistry.hasConfiguredAuth(selectedModel)) throw new Error("Core children require an exact authenticated provider/model-id");
			if (context.scopedModels.length && !context.scopedModels.some((entry) => entry.model.provider === selectedModel.provider && entry.model.id === selectedModel.id)) throw new Error("Child model is outside the parent's scoped model policy");
		let runtimeAuth: CoreRuntimeAuth | undefined;
		if (context.modelRegistry.getProviderAuthStatus(selectedModel.provider).source === "runtime") {
			const resolvedAuth = await context.modelRegistry.getApiKeyAndHeaders(selectedModel);
			if (!resolvedAuth.ok || !resolvedAuth.apiKey) throw new Error("Cannot resolve the parent's runtime-only credential for this Core child");
			runtimeAuth = { provider: selectedModel.provider, apiKey: resolvedAuth.apiKey, headers: resolvedAuth.headers };
		}
		const thinking = previous?.thinking ?? parameters.thinking ?? role?.thinking ?? extensionApi.getThinkingLevel();
		if (!CORE_THINKING_LEVELS.some((level) => level === thinking)) throw new Error(`Invalid thinking level: ${thinking}`);
		const cwd = previous?.cwd ?? resolve(context.cwd, parameters.cwd ?? role?.cwd ?? ".");
		if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`Child working directory does not exist: ${cwd}`);
		const toolOwners = new Map(extensionApi.getAllTools().map((tool) => [tool.name, backendForSource(tool.sourceInfo)]));
		const activeTools = extensionApi.getActiveTools().filter((name) => toolOwners.get(name) === undefined);
		const requestedTools = previous?.tools.filter((name) => !CONTROL_TOOLS.includes(name))
			?? (parameters.tools ?? role?.tools)?.split(",").map((name) => name.trim()).filter(Boolean) ?? activeTools;
		if (requestedTools.some((name) => !activeTools.includes(name))) throw new Error("Child tools cannot widen the parent's active tool policy");
		const packageDirectory = getPackageDir();
		const manifest = readJson(join(packageDirectory, "package.json"));
		const executableEntry = isRecord(manifest) && isRecord(manifest.bin) && typeof manifest.bin.pi === "string" ? manifest.bin.pi : undefined;
		if (!executableEntry) throw new Error("Cannot resolve the installed Node Pi CLI");
		const cliPath = resolve(packageDirectory, executableEntry);
		if (!existsSync(cliPath)) throw new Error("The installed Pi CLI entry does not exist");
		// Check the live caller before creating task artifacts. Children keep a parent
		// for the native Agents tree, but no GUI labels: opening a panel is a user action.
		await coreCommand(runtime, ["ls", "--json"]);
		const parentAddress = runtime.environment.HC_TERMINAL_ID;
		if (!parentAddress || !/^t[0-9a-z]+$/.test(parentAddress)) throw new Error("Core children require a local parent terminal identity");
		const parent: unknown = JSON.parse(await coreCommand(runtime, ["get", parentAddress, "--json"]));
		if (!isRecord(parent) || parent.address !== parentAddress || parent.state !== "live") throw new Error("The bound Core parent terminal is not live");
		const id = randomUUID();
		const directory = join(context.sessionManager.getSessionDir(), "artifacts", context.sessionManager.getSessionId(), "core-agents", id);
		mkdirSync(directory, { recursive: true });
		const systemPrompt = previous?.systemPromptFile ? readFileSync(previous.systemPromptFile, "utf8") : parameters.systemPrompt ?? role?.body;
		const systemPromptFile = systemPrompt ? join(directory, "role.md") : undefined;
		if (systemPrompt && systemPromptFile) writeFileSync(systemPromptFile, systemPrompt, { encoding: "utf8", mode: 0o600 });
		const childSession = previous?.sessionFile ?? SessionManager.create(cwd, directory).getSessionFile();
		if (!childSession) throw new Error("Core children require a persistent session path");
		const taskName = parameters.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 9);
		const resourceName = `picm-${taskName ? `${taskName}-` : ""}${id.slice(0, 8)}-${id.slice(-8)}`;
		const child: CoreLaunch = {
			version: 1, id, name: parameters.name, cwd, agentDir: getAgentDir(), cliPath,
			ownerSessionId: runtime.id, binding: runtime.binding, resourceName,
			childExtensionPath: fileURLToPath(new URL("./child/extension.ts", import.meta.url)),
			sessionFile: childSession, taskFile: join(directory, "task.md"), resultFile: join(directory, "result.json"), activityFile: join(directory, "activity.json"),
			model, thinking: thinking as CoreLaunch["thinking"], tools: [...new Set([...requestedTools, ...CONTROL_TOOLS])],
			autoExit: parameters.interactive !== true, projectTrusted: (!previous || previous.projectTrusted) && context.isProjectTrusted() && realpathSync(context.cwd) === realpathSync(cwd), systemPromptFile,
		};
		writeFileSync(child.taskFile, `${parameters.task}\n\nDo not start other agents. Summarize your result in the final assistant response.`, { encoding: "utf8", mode: 0o600 });
		const metadataPath = join(directory, "launch.json");
		const reservationFile = `${childSession}.core.lock`;
		const reservation = openSync(reservationFile, "wx", 0o600);
		try { writeFileSync(reservation, JSON.stringify({ version: 1, id })); }
		catch (error) { rmSync(reservationFile, { force: true }); throw error; }
		finally { closeSync(reservation); }
		const bootstrap = await createCoreBootstrap(id, process.env, runtimeAuth).catch((error) => { rmSync(reservationFile, { force: true }); throw error; });
		child.bootstrapSocket = bootstrap.socket;
		try {
			writeArtifact(metadataPath, child);
			writeArtifact(`${child.sessionFile}.core.json`, child);
		} catch (error) { bootstrap.close(); rmSync(reservationFile, { force: true }); throw error; }
		const run: CoreRun = { launch: child, resourceName, status: "starting", cancelled: false, reservationFile, closeBootstrap: bootstrap.close };
		runtime.runs.set(id, run);
		preparing = false;
		pendingLaunches--;
		let status: "started" | "uncertain" = "started";
		try {
			const response: unknown = JSON.parse(await coreCommand(runtime, [
				"run", "--json", "--bg", "--no-notify", "--parent", parentAddress, "--outlive-parent", "--cwd", cwd,
				"--name", run.resourceName, "--label", `pi_context_meter_owner=${id}`, "--",
				// Node 24 on Windows races V8 background task teardown after fetch (#61999).
				// Disable V8 background tasks only in this child; async I/O and other children remain concurrent.
				process.execPath, "--single-threaded", "--experimental-strip-types", fileURLToPath(new URL("./child/main.ts", import.meta.url)), metadataPath,
			]));
			if (!isRecord(response) || typeof response.address !== "string") throw new Error("Core launch returned no terminal identity");
			const terminal = await ownedTerminal(runtime, run);
			if (terminal.address !== response.address) throw new Error("Core launch identity disagrees with its owned record");
		} catch {
			// A failed dispatch may already have started a program. Retain its nonce/name and never relaunch it automatically.
			status = "uncertain";
			run.status = "launch unconfirmed";
		}
		startMonitor(runtime, run);
		return {
			content: [{ type: "text" as const, text: `Core child "${child.name}" ${status}. Results arrive automatically; do not poll or infer its result.${status === "uncertain" ? " Do not retry this launch; its resource acquisition is unconfirmed." : ""}` }],
			details: { id, name: child.name, status, terminal: run.terminal, resourceName: run.resourceName, sessionFile: child.sessionFile },
		};
		} finally { if (preparing) pendingLaunches--; }
	};

	extensionApi.on("session_start", (_event, context) => {
		// The native Agents sidebar owns this list. Remove any widget left by an older load.
		if (context.hasUI && context.mode === "tui") context.ui.setWidget("pi-context-meter-core-agents", undefined);
		const runtime = runtimeFor(context);
		runtime.deliver = true;
		for (const run of runtime.runs.values()) startMonitor(runtime, run);
	});
	extensionApi.on("session_shutdown", (event) => {
		if (!currentRuntime) return;
		for (const run of currentRuntime.runs.values()) {
			if (run.timer) clearTimeout(run.timer);
			run.timer = undefined;
			run.monitorGeneration = (run.monitorGeneration ?? 0) + 1;
			if (event.reason === "quit") run.closeBootstrap?.();
		}
		currentRuntime.api = undefined;
		if (!currentRuntime.runs.size) runtimes.delete(currentRuntime.id);
	});
	extensionApi.registerTool({
		name: "core_subagent", label: "Core subagent", parameters: LAUNCH_SCHEMA,
		description: "Start an asynchronous Pi child in an owned Windows Herdr Core terminal. Returns acquisition only; the full result arrives automatically. Do not poll, infer results, or retry uncertain launches. Named agents come from trusted project or global .pi agents. Children cannot widen the parent's active tool policy.",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) { return launch(parameters, context); },
	});
	extensionApi.registerTool({
		name: "core_subagent_interrupt", label: "Interrupt Core turn", parameters: TARGET_SCHEMA,
		description: "Send Escape to an owned Core child's current turn. This does not stop or close the child session and does not produce a task result.",
		executionMode: "sequential",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) {
			const runtime = runtimeFor(context);
			const run = resolveTarget(runtime, parameters);
			const terminal = await ownedTerminal(runtime, run);
			if (run.cancelled) throw new Error("The owned Core child's cancellation is already pending");
			if (terminal.state !== "live") throw new Error("The owned Core child already exited");
			await coreCommand(runtime, ["keys", terminal.address, "esc"]);
			run.interruptedAt = Date.now(); run.status = "interrupted";
			return { content: [{ type: "text", text: "Interrupt requested; the child session remains open." }], details: { id: run.launch.id, status: "requested" } };
		},
	});
	extensionApi.registerTool({
		name: "core_subagent_cancel", label: "Cancel Core child", parameters: TARGET_SCHEMA,
		description: "Terminate only an owned Core child. Cancellation is not confirmed until Core proves exit; it never retries or changes models.",
		executionMode: "sequential",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) {
			const runtime = runtimeFor(context);
			const run = resolveTarget(runtime, parameters);
			if (run.outcome) return { content: [{ type: "text", text: "The owned Core child already has a finalized outcome; it was not cancelled." }], details: { id: run.launch.id, status: "already-terminal" } };
			run.cancelled = true;
			run.status = "cancelling";
			let terminal: CoreTerminal;
			try { terminal = await ownedTerminal(runtime, run); }
			catch (error) {
				if (!run.terminal && missingTerminal(error)) return { content: [{ type: "text", text: "Cancellation requested; the unconfirmed owned child will be terminated only after its identity is acquired." }], details: { id: run.launch.id, status: "requested" } };
				throw error;
			}
			if (terminal.state === "live") {
				run.cancellationDispatched = true;
				await coreCommand(runtime, ["kill", terminal.address]);
			}
			const confirmed = (await ownedTerminal(runtime, run)).state === "finished";
			return { content: [{ type: "text", text: confirmed ? "Core child exit confirmed; its cancellation result arrives automatically." : "Cancellation requested; child exit is not yet confirmed." }],
				details: { id: run.launch.id, status: confirmed ? "confirmed" : "requested" } };
		},
	});
	extensionApi.registerTool({
		name: "core_subagent_resume", label: "Resume Core child",
		parameters: Type.Object({ sessionPath: Type.String(), name: Type.Optional(Type.String()), message: Type.String(), interactive: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
		description: "Resume a session created by pi-cockpit's Core backend in a new owned terminal. Stored model and tools stay fixed; the current parent policy must still permit them.",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) {
			const sessionPath = realpathSync(resolve(context.cwd, parameters.sessionPath.replace(/^@/, "")));
			const previous = readLaunch(`${sessionPath}.core.json`);
			const runtime = runtimeFor(context);
			if (realpathSync(previous.sessionFile) !== sessionPath || previous.ownerSessionId !== runtime.id || previous.binding !== runtime.binding || !previous.resourceName) {
				throw new Error("Session is not owned by this Pi parent and Core binding");
			}
			if (existsSync(`${sessionPath}.core.lock`) || [...runtimes.values()].some((owner) => [...owner.runs.values()].some((run) => run.launch.sessionFile === sessionPath && !run.outcome))) {
				throw new Error("Cannot resume a Core child until its previous process exit is confirmed");
			}
			const previousRun: CoreRun = { launch: previous, resourceName: previous.resourceName, status: "checking", cancelled: false };
			try {
				if ((await ownedTerminal(runtime, previousRun)).state !== "finished") throw new Error("Cannot resume a Core child while its previous terminal is live");
			} catch (error) { if (!missingTerminal(error)) throw error; }
			if (!readOutcome(previous.resultFile, previous.id)?.exitConfirmed) throw new Error("Stored Core child has no confirmed terminal outcome");
			return launch({ name: parameters.name ?? previous.name, task: parameters.message, interactive: parameters.interactive }, context, previous);
		},
	});
	extensionApi.registerTool({
		name: "core_subagents_list", label: "List Core agents", parameters: Type.Object({}, { additionalProperties: false }),
		description: "List visible named agents and locally tracked Core children. Use on explicit inspection requests, never as a completion polling tool.",
		async execute(_toolCallId, _parameters, _signal, _onUpdate, context) {
			const runtime = runtimeFor(context);
			const agents = discoverRoles(context).filter((role) => !role.hidden).map(({ name, description }) => ({ name, description }));
			const runs = [...runtime.runs.values()].map((run) => ({ id: run.launch.id, name: run.launch.name, status: run.status, terminal: run.terminal }));
			return { content: [{ type: "text", text: JSON.stringify({ agents, runs }) }], details: { agents, runs } };
		},
	});
}
