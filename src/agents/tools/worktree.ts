/** Worktree files are created by Git; Pi's native session switch owns the cwd change. */
import { existsSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { WorktreeRecord } from "../contracts.ts";
import { createWorktree, finishWorktree } from "../core/worktree.ts";
import { renderWorkspaceDetails, renderWorktreeCompletionNotice } from "../presentation/worktree/details.ts";
import { inspectWorktree } from "../presentation/worktree/view.ts";

const KEY = "pi-tachikoma:worktree-session";
const UI_KEY = Symbol.for("pi-tachikoma:worktree-current-context");
const shared = globalThis as typeof globalThis & { [UI_KEY]?: ExtensionContext };
interface WorkingCopy { workspace: WorktreeRecord; returnSession: string; }
type CommandContext = ExtensionContext & { switchSession(path: string): Promise<{ cancelled: boolean }> };

function switchContext(context: ExtensionContext): CommandContext {
	if (!("switchSession" in context) || typeof context.switchSession !== "function") throw new Error("Pi changes cwd through session switching. Use /enter-worktree or /exit-worktree in the terminal.");
	return context as CommandContext;
}
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object"; }
function current(context: ExtensionContext): WorkingCopy | undefined {
	const entry = context.sessionManager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === KEY).at(-1);
	const data: unknown = entry?.type === "custom" ? entry.data : undefined;
	if (!isRecord(data) || typeof data.returnSession !== "string" || !data.returnSession || !isRecord(data.workspace)) return undefined;
	const workspace = data.workspace;
	if (!["path", "branch", "repository", "baseCommit"].every((key) => typeof workspace[key] === "string" && workspace[key]) || !["active", "retained", "removed"].includes(String(workspace.state))) return undefined;
	return data as unknown as WorkingCopy;
}
function ownsWorkspace(saved: WorkingCopy, cwd: string): boolean {
	// A deleted workspace must not prevent returning to the original session. Avoid realpath on missing paths.
	if (resolve(saved.workspace.path) === resolve(cwd)) return true;
	try { return realpathSync(saved.workspace.path) === realpathSync(cwd); } catch { return false; }
}
function removeSessionClone(path: string): void {
	try { unlinkSync(path); } catch { /* A failed/cancelled switch must not mask the original outcome. */ }
}

export function registerWorktreeTools(api: ExtensionAPI): void {
	// Switching cwd reloads the extension. Its successor publishes the current context before switchSession resolves.
	let bound: ExtensionContext | undefined;
	const bind = (_event: unknown, context: ExtensionContext): void => { shared[UI_KEY] = bound = context; };
	api.on("session_start", bind);
	api.on("session_shutdown", () => { if (shared[UI_KEY] === bound) delete shared[UI_KEY]; });
	const notifyCurrent = (sessionFile: string, text: string): void => {
		const context = shared[UI_KEY];
		if (context?.sessionManager.getSessionFile() && resolve(context.sessionManager.getSessionFile()!) === resolve(sessionFile)) context.ui.notify(text, "info");
	};
	const enter = async (name: string | undefined, context: ExtensionContext) => {
		const commands = switchContext(context);
		if (current(context)) throw new Error("This session is already in a managed worktree.");
		const previous = context.sessionManager.getSessionFile();
		if (!previous || !existsSync(previous)) throw new Error("A persisted session is required before entering a worktree.");
		const workspace = await createWorktree(context.cwd, name ?? "session");
		let sessionPath: string | undefined;
		try {
			const directory = join(context.sessionManager.getSessionDir(), "worktree-sessions");
			mkdirSync(directory, { recursive: true });
			const id = randomUUID();
			sessionPath = join(directory, `${id}.jsonl`);
			const entries = structuredClone(context.sessionManager.getBranch());
			const leaf = entries.at(-1)?.id ?? null;
			const metadata = { type: "custom", customType: KEY, id: randomUUID().slice(0, 8), parentId: leaf, timestamp: new Date().toISOString(), data: { workspace, returnSession: previous } };
			const header = { type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd: workspace.path, parentSession: previous };
			writeFileSync(sessionPath, [header, ...entries, metadata].map((entry) => JSON.stringify(entry)).join("\n") + "\n", { mode: 0o600 });
			const result = await commands.switchSession(sessionPath);
			const actual = result.cancelled ? await finishWorktree(workspace) : workspace;
			if (result.cancelled) removeSessionClone(sessionPath);
			return { cancelled: result.cancelled, cwdSwitched: !result.cancelled, workspace: actual, sessionFile: sessionPath };
		} catch (error) {
			await finishWorktree(workspace);
			if (sessionPath) removeSessionClone(sessionPath);
			throw error;
		}
	};
	const exit = async (action: "keep" | "remove", context: ExtensionContext) => {
		const commands = switchContext(context);
		const saved = current(context);
		if (!saved || !ownsWorkspace(saved, context.cwd)) throw new Error("This is not a managed worktree session.");
		if (!existsSync(saved.returnSession)) throw new Error(`The original session file is missing: ${saved.returnSession}. No switch or removal was performed; workspace path: ${saved.workspace.path}.`);
		const result = await commands.switchSession(saved.returnSession);
		// Cancellation leaves both cwd and the suite-owned record unchanged; it is not a successful exit/keep.
		const workspace = result.cancelled ? saved.workspace : action === "keep" ? { ...saved.workspace, state: "retained" as const } : await finishWorktree(saved.workspace);
		return { cancelled: result.cancelled, cwdSwitched: !result.cancelled, workspace, sessionFile: saved.returnSession };
	};
	const commandRequired = async (command: string, context: ExtensionContext) => {
		const saved = current(context);
		const workspace = saved && ownsWorkspace(saved, context.cwd) ? await inspectWorktree(saved.workspace) : undefined;
		const details = { commandRequired: true, cwdSwitched: false, command, cwd: context.cwd, ...(workspace ? { workspace } : {}) };
		return { content: [{ type: "text" as const, text: [`No session or cwd switch was performed. Use ${command} in the terminal.`, ...renderWorkspaceDetails(workspace)].join("\n") }], details };
	};
	api.registerTool({ name: "EnterWorktree", label: "Enter worktree", description: "Pi's tool context cannot switch sessions. Use /enter-worktree to change the terminal's cwd. For an agent, use Agent isolation: worktree.", parameters: Type.Object({ name: Type.Optional(Type.String()) }),
		async execute(_id, _args, _signal, _update, context) { return commandRequired("/enter-worktree", context); } });
	api.registerTool({ name: "ExitWorktree", label: "Exit worktree", description: "Return to the original session with /exit-worktree keep or /exit-worktree remove. Modified files or new commits are retained; discard_changes is not supported.", parameters: Type.Object({ action: Type.Union([Type.Literal("keep"), Type.Literal("remove")]), discard_changes: Type.Optional(Type.Boolean()) }),
		async execute(_id, { action, discard_changes }, _signal, _update, context) {
			if (discard_changes) throw new Error("Modified worktrees are retained; discard_changes is not supported.");
			return commandRequired(`/exit-worktree ${action}`, context);
		} });
	api.registerCommand("enter-worktree", { description: "Create an isolated worktree and switch this session into it", handler: async (args, context) => {
		await context.waitForIdle();
		const result = await enter(args.trim() || undefined, context);
		const workspace = await inspectWorktree(result.workspace);
		if (result.cancelled) context.ui.notify(["Worktree switch cancelled; cwd unchanged.", ...renderWorktreeCompletionNotice(workspace)].join("\n"), "info");
		else notifyCurrent(result.sessionFile, ["Entered worktree.", ...renderWorkspaceDetails(workspace)].join("\n"));
	} });
	api.registerCommand("exit-worktree", { description: "Return to the original session, keeping or removing the worktree", handler: async (args, context) => {
		await context.waitForIdle();
		const action = args.trim() || "keep";
		if (action !== "keep" && action !== "remove") throw new Error("Usage: /exit-worktree [keep|remove]");
		const result = await exit(action, context);
		const workspace = await inspectWorktree(result.workspace);
		if (result.cancelled) context.ui.notify(["Worktree switch cancelled; cwd and workspace state unchanged.", ...renderWorkspaceDetails(workspace)].join("\n"), "info");
		else notifyCurrent(result.sessionFile, ["Returned to the original session.", ...renderWorktreeCompletionNotice(workspace), ...renderWorkspaceDetails(workspace)].join("\n"));
	} });
}
