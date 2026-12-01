/** All presentation resources for one interactive root session. Tool execution does not depend on this object. */
import { join } from "node:path";
import type { ExtensionContext, Theme, ToolRendererResolver } from "@earendil-works/pi-coding-agent";
import { createLocalIntents, type LocalIntents } from "./bash/intent.ts";
import { BashRewrites, bindRewriteNotices } from "./bash/rewrites.ts";
import { createHighlightCache } from "./diff/highlight.ts";
import { bindTerminalHost } from "./pi/bind.ts";
import type { Preferences, PreferencesSnapshot } from "./preferences.ts";
import { watchPreferences } from "./preferences-watch.ts";
import { BlinkController } from "./render/tool-text.ts";
import { applyTerminalThemeForSession, createPaletteStore, type TerminalThemeSessionState } from "./theme/palette.ts";
import { activeThemeName, createFocusResync, SYSTEM_THEME_NAME } from "./theme/terminal-theme.ts";
import { createToolRendererResolver } from "./tools/renderers.ts";

export interface TerminalSession {
	readonly resolve: ToolRendererResolver;
	track(event: { type: string }, context: ExtensionContext): void;
	toggleDetail(): void;
	dispose(): void;
}

/** Capture only a small set of strings, not the extension context, in delayed callbacks. */
export function bindTerminalSession(initial: ExtensionContext, preferences: Preferences, userPath: string,
	owns: (name: string) => boolean): TerminalSession {
	let context: ExtensionContext | undefined = initial;
	let settings = preferences.snapshot();
	// This field changes the bash model contract; execution and rendering must agree until reload.
	const intentMode = settings.bashIntent;
	const paletteStore = createPaletteStore(settings);
	let theme = initial.ui.theme;
	let palette = paletteStore.snapshot(theme, settings);
	const lifetime = new AbortController();
	const highlights = createHighlightCache();
	const blink = new BlinkController({ isWorking: () => { try { return !!context && !context.isIdle(); } catch { return false; } } });
	const rewrites = new BashRewrites();
	const terminalThemeState: TerminalThemeSessionState = { managed: false };
	const timers = new Set<ReturnType<typeof setTimeout>>();
	let localIntents: LocalIntents | undefined;
	let host: ReturnType<typeof bindTerminalHost> | undefined;
	let unwatch: (() => void) | undefined;
	let unbindNotices: (() => void) | undefined;
	let handledTheme: Theme | undefined;
	let backgroundMode: PreferencesSnapshot["toolBackground"] | undefined;
	let focusEnabled = false;
	const focus = createFocusResync(undefined, { onFocus: () => deferRefresh(48) });

	function refresh(): void {
		if (!context) return;
		const ui = context.ui;
		const next = preferences.snapshot();
		// Host writes (e.g. remembering a previous theme) can invalidate the preferences cache.
		applyTerminalThemeForSession({ hasUI: true, mode: "tui", ui, terminalThemeState }, preferences);
		settings = next.bashIntent === intentMode ? next : { ...next, bashIntent: intentMode };
		theme = ui.theme;
		if (handledTheme !== theme || backgroundMode !== settings.toolBackground) {
			paletteStore.applyToolBackgroundMode(theme, settings.toolBackground);
			handledTheme = theme;
			backgroundMode = settings.toolBackground;
		}
		const nextPalette = paletteStore.snapshot(theme, settings);
		const changed = nextPalette.revision !== palette.revision;
		palette = nextPalette;
		const needsFocus = settings.terminalTheme && terminalThemeState.enabled === true && activeThemeName(ui) === SYSTEM_THEME_NAME;
		if (needsFocus !== focusEnabled) {
			focusEnabled = needsFocus;
			if (needsFocus) { focus.start(ui, () => !!context && focusEnabled); focus.requestTerminalColorScheme(); }
			else focus.dispose();
		}
		if (changed) { highlights.clear(); host?.refresh(); }
	}
	function deferRefresh(delay: number): void {
		const timer = setTimeout(() => {
			timers.delete(timer);
			try { refresh(); } catch { /* TUI/ctx may have been replaced before the callback. */ }
		}, delay);
		timer.unref(); timers.add(timer);
	}
	function dispose(): void {
		if (!context) return;
		context = undefined;
		lifetime.abort();
		for (const timer of timers) clearTimeout(timer);
		timers.clear();
		// Release all other resources even if an older host can no longer restore a component.
		for (const close of [unwatch, unbindNotices, () => focus.dispose(), () => host?.dispose(), () => localIntents?.dispose(),
			() => blink.dispose(), () => highlights.clear(), () => rewrites.clear(), () => paletteStore.dispose()]) {
			try { close?.(); } catch { /* best-effort teardown of an individual host resource */ }
		}
		host = undefined; localIntents = undefined; unwatch = undefined; unbindNotices = undefined; handledTheme = undefined;
	}
	const resolver = createToolRendererResolver((rowTheme) => ({
		preferences: settings, palette: rowTheme === theme ? palette : paletteStore.snapshot(rowTheme, settings),
		blink, highlights, localIntents, signal: lifetime.signal, rtkRewrite: (id) => rewrites.get(id),
	}), owns);
	try {
		refresh();
		host = bindTerminalHost(initial, { preferences: () => settings, palette: () => palette, owns, blink, rendererRows: resolver });
		unbindNotices = bindRewriteNotices(initial.ui, rewrites);
		if (intentMode === "local") {
			localIntents = createLocalIntents();
			localIntents.configure(true, (message) => context?.ui.notify(message, "warning"));
		}
		unwatch = watchPreferences([join(initial.cwd, ".pi", "settings.json"), userPath], () => {
			if (!context) return;
			try { preferences.invalidate(); refresh(); } catch { /* detached UI */ }
		});
		deferRefresh(0); // Other session_start handlers may set the final theme later in the same turn.
	} catch (error) { dispose(); throw error; }
	return {
		resolve: (name, next) => lifetime.signal.aborted ? next() : resolver(name, next),
		track(event, ctx) {
			if (!context) return;
			context = ctx;
			if (["session_start", "turn_start", "before_agent_start", "agent_settled"].includes(event.type)) refresh();
			if (event.type === "agent_end" || event.type === "agent_settled") blink.settle();
			else if (event.type !== "context") blink.markActivity();
			if (event.type === "tool_call" || event.type === "tool_execution_start") {
				const call = event as { type: string; toolName?: string; toolCallId?: string; args?: { command?: unknown }; input?: { command?: unknown } };
				const command = (call.input ?? call.args)?.command;
				if (call.toolName === "bash" && call.toolCallId && typeof command === "string") {
					rewrites.observe(call.toolCallId, command);
					if (event.type === "tool_execution_start") localIntents?.request(command);
				}
			}
			host?.track(event, ctx);
		},
		toggleDetail() {
			if (!context) return;
			const enabled = !preferences.snapshot().extraToolOutputExpanded;
			if (!preferences.writeSettingsKey("extraToolOutputExpanded", enabled)) { context.ui.notify("Could not update extraToolOutputExpanded in settings.json.", "warning"); return; }
			refresh();
			context.ui.setToolsExpanded(context.ui.getToolsExpanded());
			context.ui.notify(`Extra tool detail: ${enabled ? "on" : "off"}`, "info");
		},
		dispose,
	};
}
