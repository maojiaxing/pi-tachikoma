/** Terminal focus/palette resync extracted from pi-claude-code-ui; resources belong to an explicit owner. */
const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";
const ENABLE_FOCUS_REPORTING = "\x1b[?1004h";
const DISABLE_FOCUS_REPORTING = "\x1b[?1004l";
const REQUEST_COLOR_SCHEME = "\x1b[?996n";
const MIN_REQUEST_INTERVAL_MS = 250;

export const SYSTEM_THEME_NAME = "system";

export interface TerminalIo {
	input: {
		on(event: "data", listener: (chunk: unknown) => void): unknown;
		off(event: "data", listener: (chunk: unknown) => void): unknown;
	};
	write(data: string): void;
}

export interface FocusResyncOptions {
	now?: () => number;
	/** The host may mutate the current theme after a color-scheme reply. */
	onFocus?: () => void;
	/** Defaults to process only for the default process terminal. */
	exit?: {
		once(event: "exit", listener: () => void): unknown;
		off(event: "exit", listener: () => void): unknown;
	};
}

export interface FocusResync {
	/** Repeatable: rebind the UI input hook while retaining exactly one raw-input listener. */
	start(ui: unknown, isEnabled: () => boolean): void;
	requestTerminalColorScheme(): void;
	/** Removes this owner's hooks and turns off focus reporting; safe to repeat. */
	dispose(): void;
}

function processTerminalIo(): TerminalIo {
	return {
		input: process.stdin,
		write: (data) => {
			try { if (process.stdout.isTTY) process.stdout.write(data); }
			catch { /* terminal gone */ }
		},
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object";
}

/** No input/exit listeners or terminal writes are installed by importing or constructing this owner. */
export function createFocusResync(io?: TerminalIo, options: FocusResyncOptions = {}): FocusResync {
	const terminal = io ?? processTerminalIo();
	const exit = options.exit ?? (io === undefined ? process : undefined);
	const now = options.now ?? Date.now;
	let lastRequestAt: number | undefined;
	let enabled: () => boolean = () => false;
	let active = false;
	let unsubscribeInput: (() => void) | undefined;
	const write = (data: string): void => { try { terminal.write(data); } catch { /* terminal gone */ } };
	const request = (): void => {
		const timestamp = now();
		if (lastRequestAt !== undefined && timestamp >= lastRequestAt && timestamp - lastRequestAt < MIN_REQUEST_INTERVAL_MS) return;
		lastRequestAt = timestamp;
		write(REQUEST_COLOR_SCHEME);
	};
	const onInput = (chunk: unknown): void => {
		const text = typeof chunk === "string" ? chunk : Buffer.isBuffer(chunk) ? chunk.toString("latin1") : "";
		if (text.includes(FOCUS_IN)) {
			try { if (enabled()) { request(); options.onFocus?.(); } } catch { /* disposed session predicate */ }
		}
	};
	const unsubscribe = (): void => {
		try { unsubscribeInput?.(); } catch { /* UI already disposed */ }
		unsubscribeInput = undefined;
	};
	const dispose = (): void => {
		unsubscribe();
		if (!active) return;
		active = false;
		enabled = () => false;
		terminal.input.off("data", onInput);
		exit?.off("exit", dispose);
		lastRequestAt = undefined;
		write(DISABLE_FOCUS_REPORTING);
	};
	return {
		start: (ui, isEnabled) => {
			enabled = isEnabled;
			if (!active) {
				active = true;
				terminal.input.on("data", onInput);
				exit?.once("exit", dispose);
			}
			// Pi drops extension input subscriptions on session replacement/reload.
			unsubscribe();
			try {
				if (isRecord(ui) && typeof ui.onTerminalInput === "function") {
					const subscription: unknown = ui.onTerminalInput((data: string) => data === FOCUS_IN || data === FOCUS_OUT ? { consume: true } : undefined);
					if (typeof subscription === "function") unsubscribeInput = subscription as () => void;
				}
			} catch { /* headless or no longer interactive */ }
			write(ENABLE_FOCUS_REPORTING);
		},
		requestTerminalColorScheme: request,
		dispose,
	};
}

/** One-shot activation convenience; retain the returned owner to restart/rebind or dispose it. */
export function startFocusResync(ui: unknown, isEnabled: () => boolean, io?: TerminalIo, options?: FocusResyncOptions): FocusResync {
	const owner = createFocusResync(io, options);
	owner.start(ui, isEnabled);
	return owner;
}

/** Requests are scoped to a terminal owner, never a global singleton. */
export function requestTerminalColorScheme(owner: FocusResync): void {
	owner.requestTerminalColorScheme();
}

export function activeThemeName(ui: unknown): string | undefined {
	try {
		if (!isRecord(ui) || !isRecord(ui.theme)) return undefined;
		return typeof ui.theme.name === "string" ? ui.theme.name : undefined;
	} catch { return undefined; }
}

export function systemThemeAvailable(ui: unknown): boolean {
	try {
		if (activeThemeName(ui) === SYSTEM_THEME_NAME) return true;
		if (!isRecord(ui) || typeof ui.getAllThemes !== "function") return false;
		const themes: unknown = ui.getAllThemes();
		return Array.isArray(themes) && themes.some((theme: unknown) => isRecord(theme) && theme.name === SYSTEM_THEME_NAME);
	} catch { return false; }
}
