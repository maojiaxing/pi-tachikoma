/** Register model-facing contracts when the actual session cwd is known; bind presentation only for a root TUI. */
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { isChildSessionContext } from "../shared/child-session-context.ts";
import { scrubMagicContextForDisplay } from "./messages/math.ts";
import { createPreferences } from "./preferences.ts";
import { bindTerminalSession, type TerminalSession } from "./session.ts";
import { registerToolExecutors } from "./tools/execution.ts";

const REGISTERED = Symbol.for("pi.tachikoma.terminal-registration.v1");
function sessionKey(ctx: ExtensionContext): unknown {
	try { return ctx.sessionManager.getSessionId(); } catch { return undefined; }
}

export function registerTranscript(pi: ExtensionAPI, owns: (name: string) => boolean): void {
	// The host creates a fresh API for each reload/child. Do not duplicate a resolver or a shortcut
	// when the same API is accidentally activated twice: neither registration has an unregister API.
	if (Reflect.get(pi, REGISTERED)) return;
	Reflect.set(pi, REGISTERED, true);
	const child = isChildSessionContext();
	let session: TerminalSession | undefined;
	let sessionStarted = false;
	let owner: unknown;
	const pendingInvalidations = new Set<() => void>();
	const current = (ctx: ExtensionContext): boolean => !!session && !child && !isChildSessionContext() && sessionKey(ctx) === owner;
	const deferredRenderer = (name: string, next: () => ToolRenderers | undefined): ToolRenderers | undefined => {
		if (!name || owns(name)) return next();
		let resolvedFor: TerminalSession | undefined;
		let resolved: ToolRenderers | undefined;
		const resolveActive = (): ToolRenderers | undefined => {
			if (!session) return undefined;
			if (resolvedFor !== session) {
				resolvedFor = session;
				resolved = session.resolve(name, next);
			}
			return resolved;
		};
		return {
			renderShell: "self",
			renderCall(args, theme, ctx) {
				const active = resolveActive();
				if (active?.renderCall) return active.renderCall(args, theme, ctx);
				if (!sessionStarted) pendingInvalidations.add(ctx.invalidate);
				const fallback = next();
				return fallback?.renderCall ? fallback.renderCall(args, theme, ctx) : new Text("", 0, 0);
			},
			renderResult(result, options, theme, ctx) {
				const active = resolveActive();
				if (active?.renderResult) return active.renderResult(result, options, theme, ctx);
				if (!sessionStarted) pendingInvalidations.add(ctx.invalidate);
				const fallback = next();
				return fallback?.renderResult ? fallback.renderResult(result, options, theme, ctx) : new Text("", 0, 0);
			},
		};
	};
	pi.on("session_start", (event, ctx) => {
		// Some hosts broadcast root events to extension instances while constructing a child.
		if (!child && isChildSessionContext()) return;
		sessionStarted = true;
		session?.dispose(); session = undefined; owner = sessionKey(ctx);
		const userPath = join(getAgentDir(), "settings.json");
		const preferences = createPreferences({ cwd: ctx.cwd, userSettingsPath: userPath });
		// Pi's public inventory is metadata, not an executable. Bind only SDK built-ins that actually
		// exist in this loadout. A user extension replacing (say) read keeps its original executor.
		const native = new Set(pi.getAllTools().filter(({ name, sourceInfo }) =>
			(sourceInfo.source === "builtin" && sourceInfo.path === `builtin:${name}`)
			|| (name === "codemode" && (sourceInfo.source === "builtin" || sourceInfo.source === "inline"))).map(({ name }) => name));
		registerToolExecutors(pi, { cwd: ctx.cwd, bashIntent: preferences.snapshot().bashIntent, allow: (name) => native.has(name) });
		if (child || !ctx.hasUI || ctx.mode !== "tui") { pendingInvalidations.clear(); return; }
		session = bindTerminalSession(ctx, preferences, userPath, owns);
		session.track(event, ctx);
		// Pi's /reload rebuilds historical tool rows in beforeSessionStart before session_start fires;
		// re-render any rows that received the deferred pre-session shell so they paint with the live session.
		const toFlush = [...pendingInvalidations];
		pendingInvalidations.clear();
		for (const invalidate of toFlush) {
			try { invalidate(); } catch { /* detached row */ }
		}
	});
	if (child) return;
	pi.registerToolRenderer((name, next) => session ? session.resolve(name, next) : sessionStarted ? next() : deferredRenderer(name, next));
	pi.registerMarkdownTransformer((text) => session ? scrubMagicContextForDisplay(text) : text,
		{ messageTypes: ["user", "assistant", "assistant-thinking", "custom", "summary"] });
	pi.registerShortcut("ctrl+shift+o", { description: "Toggle extra tool output detail", handler(ctx) { if (current(ctx)) session?.toggleDetail(); } });
	const track = (event: { type: string }, ctx: ExtensionContext): void => { if (current(ctx)) session?.track(event, ctx); };
	pi.on("context", track);
	pi.on("before_agent_start", track); pi.on("agent_start", track); pi.on("agent_end", track); pi.on("agent_settled", track);
	pi.on("turn_start", track); pi.on("turn_end", track);
	pi.on("message_start", track); pi.on("message_update", track); pi.on("message_end", track);
	pi.on("tool_call", track); pi.on("tool_execution_start", track); pi.on("tool_execution_update", track); pi.on("tool_execution_end", track);
	pi.on("session_shutdown", (_event, ctx) => {
		if (!current(ctx)) return;
		const previous = session;
		session = undefined; owner = undefined;
		previous?.dispose();
	});
}
