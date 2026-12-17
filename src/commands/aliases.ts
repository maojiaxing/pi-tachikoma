import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Claude Code's own farewells for /exit.
const FAREWELLS = ["Goodbye!", "See ya!", "Bye!", "Catch you later!"];

type ClearSnapshot = {
	model?: ExtensionContext["model"];
	thinkingLevel?: ReturnType<ExtensionAPI["getThinkingLevel"]>;
};

// Shared across session replacement because newSession() loads a fresh extension instance.
const PENDING_CLEAR_KEY = Symbol.for("pi-tachikoma:pending-clear-state");
const shared = globalThis as typeof globalThis & { [PENDING_CLEAR_KEY]?: ClearSnapshot };

/** Aliases of built-in commands: /clear → /new, /exit → /quit. */
export function registerCommandAliases(pi: ExtensionAPI): void {
	pi.on("session_start", async (event, ctx) => {
		if (event.reason !== "new") return;
		const pending = shared[PENDING_CLEAR_KEY];
		if (!pending) return;
		delete shared[PENDING_CLEAR_KEY];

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
		description: "Start a new session with empty context (alias of /new)",
		handler: async (_args, ctx) => {
			let thinkingLevel: ClearSnapshot["thinkingLevel"];
			try { thinkingLevel = pi.getThinkingLevel(); } catch { /* Unbound or older host. */ }
			const snapshot: ClearSnapshot = { model: ctx.model, thinkingLevel };
			shared[PENDING_CLEAR_KEY] = snapshot;
			try {
				const result = await ctx.newSession();
				// A successful replacement invalidates ctx; only a cancelled switch may use its UI.
				if (result.cancelled) ctx.ui.notify("New session cancelled", "info");
			} finally {
				if (shared[PENDING_CLEAR_KEY] === snapshot) delete shared[PENDING_CLEAR_KEY];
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
