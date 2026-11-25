import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Claude Code's own farewells for /exit.
const FAREWELLS = ["Goodbye!", "See ya!", "Bye!", "Catch you later!"];

/** Aliases of built-in commands: /clear → /new, /exit → /quit. */
export function registerCommandAliases(pi: ExtensionAPI): void {
	pi.registerCommand("clear", {
		description: "Start a new session with empty context (alias of /new)",
		handler: async (_args, ctx) => {
			const result = await ctx.newSession();
			// A successful replacement invalidates ctx; only a cancelled switch may use its UI.
			if (result.cancelled) ctx.ui.notify("New session cancelled", "info");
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
