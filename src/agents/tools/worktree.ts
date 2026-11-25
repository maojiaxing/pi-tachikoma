/** Worktree files are created by Git; Pi's native session switch owns the cwd change. */
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { WorktreeRecord } from "../contracts.ts";
import { createWorktree, finishWorktree } from "../domain/worktree.ts";

const KEY = "pi-cockpit:worktree-session";
const UI_KEY = Symbol.for("pi-cockpit:worktree-current-context");
const shared = globalThis as typeof globalThis & { [UI_KEY]?: ExtensionContext };
interface WorkingCopy { workspace: WorktreeRecord; returnSession: string; }
type CommandContext = ExtensionContext & { switchSession(path: string): Promise<{ cancelled: boolean }> };

function switchContext(context: ExtensionContext): CommandContext {
	if (!("switchSession" in context) || typeof context.switchSession !== "function") throw new Error("Pi changes cwd through session switching. Use /enter-worktree or /exit-worktree in the terminal.");
	return context as CommandContext;
}
function current(context: ExtensionContext): WorkingCopy | undefined {
	const entry = context.sessionManager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === KEY).at(-1);
	return entry?.type === "custom" ? entry.data as WorkingCopy : undefined;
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
		const directory = join(context.sessionManager.getSessionDir(), "worktree-sessions");
		mkdirSync(directory, { recursive: true });
		const id = randomUUID();
		const sessionPath = join(directory, `${id}.jsonl`);
		const entries = structuredClone(context.sessionManager.getBranch());
		const leaf = entries.at(-1)?.id ?? null;
		const metadata = { type: "custom", customType: KEY, id: randomUUID().slice(0, 8), parentId: leaf, timestamp: new Date().toISOString(), data: { workspace, returnSession: previous } };
		const header = { type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd: workspace.path, parentSession: previous };
		writeFileSync(sessionPath, [header, ...entries, metadata].map((entry) => JSON.stringify(entry)).join("\n") + "\n", { mode: 0o600 });
		try {
			const result = await commands.switchSession(sessionPath);
			if (result.cancelled) await finishWorktree(workspace);
			return { cancelled: result.cancelled, workspace, sessionFile: sessionPath };
		} catch (error) { await finishWorktree(workspace); throw error; }
	};
	const exit = async (action: "keep" | "remove", context: ExtensionContext) => {
		const commands = switchContext(context);
		const saved = current(context);
		if (!saved || realpathSync(saved.workspace.path) !== realpathSync(context.cwd)) throw new Error("This is not a managed worktree session.");
		if (!existsSync(saved.returnSession)) throw new Error("The original session file is missing; the worktree is retained.");
		const result = await commands.switchSession(saved.returnSession);
		if (result.cancelled || action === "keep") return { cancelled: result.cancelled, workspace: { ...saved.workspace, state: "retained" as const }, sessionFile: saved.returnSession };
		return { cancelled: false, workspace: await finishWorktree(saved.workspace), sessionFile: saved.returnSession };
	};
	api.registerTool({ name: "EnterWorktree", label: "Enter worktree", description: "Enter an isolated working copy. Pi's tool context cannot switch sessions: use /enter-worktree to change the terminal's cwd. For an agent, use Agent isolation: worktree.", parameters: Type.Object({ name: Type.Optional(Type.String()) }),
		async execute(_id, { name }, _signal, _update, context) { const value = await enter(name, context); return { content: [{ type: "text", text: JSON.stringify(value) }], details: value }; } });
	api.registerTool({ name: "ExitWorktree", label: "Exit worktree", description: "Return to the original session with /exit-worktree keep or /exit-worktree remove. Modified files or new commits are retained; discard_changes is not supported.", parameters: Type.Object({ action: Type.Union([Type.Literal("keep"), Type.Literal("remove")]), discard_changes: Type.Optional(Type.Boolean()) }),
		async execute(_id, { action, discard_changes }, _signal, _update, context) { if (discard_changes) throw new Error("Modified worktrees are retained; discard_changes is not supported."); const value = await exit(action, context); return { content: [{ type: "text", text: JSON.stringify(value) }], details: value }; } });
	api.registerCommand("enter-worktree", { description: "Create an isolated worktree and switch this session into it", handler: async (args, context) => {
		await context.waitForIdle();
		const result = await enter(args.trim() || undefined, context);
		if (result.cancelled) context.ui.notify("Worktree switch cancelled.", "info");
		else notifyCurrent(result.sessionFile, `Entered worktree at ${result.workspace.path} on branch ${result.workspace.branch}.`);
	} });
	api.registerCommand("exit-worktree", { description: "Return to the original session, keeping or removing the worktree", handler: async (args, context) => {
		await context.waitForIdle();
		const action = args.trim() || "keep";
		if (action !== "keep" && action !== "remove") throw new Error("Usage: /exit-worktree [keep|remove]");
		const result = await exit(action, context);
		if (result.cancelled) context.ui.notify("Worktree switch cancelled; worktree retained.", "info");
		else notifyCurrent(result.sessionFile, result.workspace.state === "removed" ? `Exited and removed worktree at ${result.workspace.path}.` : `Exited worktree. Your work is preserved at ${result.workspace.path} on branch ${result.workspace.branch}.`);
	} });
}
