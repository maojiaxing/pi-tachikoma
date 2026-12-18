/** Spinner settings remain independent: either layer can veto theme adaptation. */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const SPINNER_SETTINGS_TTL_MS = 1_000;
export const SPINNER_SETTINGS_REVISION_KEY = Symbol.for("pi.tachikoma.settingsRevision");
export interface SpinnerSettings {
	readonly adaptive: boolean;
	readonly verbColor: string;
	readonly statusColor: string;
	/** Effective terminal-theme preference, not permission for the spinner to change Pi's theme. */
	readonly terminalTheme: boolean;
}
export interface SpinnerSettingsLoaderOptions {
	readonly now?: () => number;
	readonly getAgentDirectory?: () => string;
	readonly readFile?: (path: string) => string;
	readonly readRevision?: () => unknown;
}
export interface SpinnerSettingsLoader {
	read(cwd?: string): SpinnerSettings;
	invalidate(): void;
}
export function createSpinnerSettingsLoader(options: SpinnerSettingsLoaderOptions = {}): SpinnerSettingsLoader {
	const now = options.now ?? Date.now;
	const agentDirectory = options.getAgentDirectory ?? getAgentDir;
	const readFile = options.readFile ?? ((path: string) => readFileSync(path, "utf8"));
	const readRevision = options.readRevision ?? (() => Reflect.get(globalThis, SPINNER_SETTINGS_REVISION_KEY) ?? 0);
	let cache: { key: string; revision: unknown; at: number; value: SpinnerSettings } | undefined;
	return {
		invalidate() { cache = undefined; },
		read(cwd = process.cwd()) {
			const paths = [resolve(cwd, ".pi", "settings.json"), join(agentDirectory(), "settings.json")];
			const key = paths.join("\u0000");
			const revision = readRevision();
			const at = now();
			if (cache && cache.key === key && cache.revision === revision && at >= cache.at && at - cache.at < SPINNER_SETTINGS_TTL_MS) return cache.value;
			let adaptive = true;
			let verbColor = "borderAccent";
			let statusColor = "muted";
			let terminalTheme = true;
			for (const path of paths) {
				try {
					const raw: unknown = JSON.parse(readFile(path));
					if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
					const value = raw as Record<string, unknown>;
					if (value.themeAdaptive === false) adaptive = false;
					if (typeof value.spinnerVerbColor === "string" && value.spinnerVerbColor.length > 0) verbColor = value.spinnerVerbColor;
					if (typeof value.spinnerStatusColor === "string" && value.spinnerStatusColor.length > 0) statusColor = value.spinnerStatusColor;
					if (typeof value.terminalTheme === "boolean") terminalTheme = value.terminalTheme;
				} catch { /* Missing, incomplete, or invalid settings leave the other layer intact. */ }
			}
			const value = { adaptive, verbColor, statusColor, terminalTheme };
			cache = { key, revision, at, value };
			return value;
		},
	};
}
