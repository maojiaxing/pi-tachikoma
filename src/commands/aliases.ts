import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { pendingClears, type ClearSnapshot } from "../shared/clear-session.ts";

// Claude Code's own farewells for /exit.
const FAREWELLS = ["Goodbye!", "See ya!", "Bye!", "Catch you later!"];

export function registerCommandAliases(pi: ExtensionAPI): void {
	pi.on("session_start", async (event, ctx) => {
		if (event.reason !== "new") return;
		const pending = pendingClears.get(ctx.sessionManager);
		if (!pending) return;

		if (pending.model && (ctx.model?.provider !== pending.model.provider || ctx.model?.id !== pending.model.id)) {
			const model = ctx.modelRegistry?.find?.(pending.model.provider, pending.model.id) ?? pending.model;
			try { await pi.setModel(model); } catch { /* Keep the new session usable if auth/model changed. */ }
		}
		if (pending.thinkingLevel) {
			try {
				if (pi.getThinkingLevel() !== pending.thinkingLevel) pi.setThinkingLevel(pending.thinkingLevel);
			} catch { /* Ignore hosts that do not expose thinking level. */ }
		}
	});

	pi.registerCommand("clear", {
		description: "Start a fresh session, keeping the model, thinking level and active Lonewolf settings",
		handler: async (_args, ctx) => {
			let thinkingLevel: ClearSnapshot["thinkingLevel"];
			try { thinkingLevel = pi.getThinkingLevel(); } catch { /* Unbound or older host. */ }
			const snapshot: ClearSnapshot = { model: ctx.model, thinkingLevel };
			let manager = ctx.sessionManager;
			// The source's shutdown hook supplies the active Lonewolf settings before setup runs.
			pendingClears.set(manager, snapshot);
			try {
				const result = await ctx.newSession({
					async setup(target) {
						pendingClears.delete(manager);
						manager = target;
						pendingClears.set(manager, snapshot);
					},
				});
				// A successful replacement invalidates ctx; only a cancelled switch may use its UI.
				if (result.cancelled) ctx.ui.notify("New session cancelled", "info");
			} finally {
				pendingClears.delete(manager);
			}
		},
	});

	pi.registerCommand("exit", {
		description: "Exit Pi (alias of /quit)",
		handler: async (_args, ctx) => {
			try { ctx.ui.notify(FAREWELLS[Math.floor(Math.random() * FAREWELLS.length)], "info"); }
			catch { /* Farewell feedback must not prevent graceful shutdown on a stale/no-UI host. */ }
			finally { ctx.shutdown(); }
		},
	});
}
