/**
 * pi-tachikoma — minimal footer
 *
 * Replaces pi's two-line footer with a single line:
 *
 *   ~/Store/Workspace.localized/research (main)
 *
 * - Left:  current directory (~-shortened, forward slashes), git branch, session
 *          name — when wider than the terminal, the left side is folded away with
 *          a "..." marker so only complete path segments remain.
 * - Model name and thinking level live on the input box's top border next to
 *   context usage (`src/hud/context-meter.ts`).
 * - The built-in token/cost statistics line is removed entirely.
 * - Explicit HERDR_ENV overrides detection: only "1" hides the footer.
 * - Otherwise, both Herdr Core terminal markers hide the footer automatically.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { isAbsolute, relative, resolve, sep } from "node:path";

const REFRESH_MS = 1000;

function formatCwdForFooter(cwd: string, home: string | undefined): string {
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const rel = relative(resolvedHome, resolvedCwd);
	const insideHome =
		rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
	// Always display with forward slashes (Linux style) regardless of platform.
	if (!insideHome) return cwd.replace(/\\/g, "/");
	return rel === "" ? "~" : `~/${rel.replace(/\\/g, "/")}`;
}

/** Last complete segment of a path, e.g. "~/a/b" or "C:\\a\\b" -> "b". */
function lastSegment(path: string): string {
	const parts = path.replace(/\\/g, "/").split("/").filter((p) => p.length > 0);
	return parts.length > 0 ? parts[parts.length - 1] : "";
}

/**
 * Truncate the left side of a path line: keep the right (deepest folders), fold the
 * left with an ellipsis marker. The kept tail is aligned forward to the nearest
 * path separator so it always starts with complete path segments — falling back to
 * a space boundary (branch/session suffix) when the cut lands inside the last segment.
 */
function truncatePathKeepRight(text: string, maxWidth: number, ellipsis: string): string {
	if (visibleWidth(text) <= maxWidth) return text;
	const budget = maxWidth - visibleWidth(ellipsis) - 1; // -1 for the space after the marker
	if (budget <= 0) return truncateToWidth(ellipsis, maxWidth, "");
	const chars = Array.from(text);
	const isSep = (ch: string) => ch === "/" || ch === "\\";
	// Greedily take characters from the right while they fit the budget.
	let width = 0;
	let start = chars.length;
	for (let i = chars.length - 1; i >= 0; i--) {
		const charWidth = visibleWidth(chars[i]);
		if (width + charWidth > budget) break;
		width += charWidth;
		start = i;
	}
	// Align forward: prefer the nearest path separator (dropping it).
	let sepIdx = -1;
	let spaceIdx = -1;
	for (let i = start; i < chars.length; i++) {
		if (isSep(chars[i])) {
			sepIdx = i;
			break;
		}
		if (spaceIdx === -1 && chars[i] === " ") spaceIdx = i;
	}
	const cut = sepIdx !== -1 ? sepIdx + 1 : spaceIdx !== -1 ? spaceIdx + 1 : start;
	const tail = chars.slice(cut).join("");
	// If alignment consumed everything, fall back to the raw cut.
	return `${ellipsis} ${tail || chars.slice(start).join("")}`;
}

/** Reads live session values; tolerates the brief window between sessions. */
function safe<T>(read: () => T, fallback: T): T {
	try {
		return read();
	} catch {
		return fallback;
	}
}

function stateSignature(ctx: any, footerData: any): string {
	return safe(() => {
		return [
			ctx.cwd,
			ctx.sessionManager.getSessionName() ?? "",
			footerData.getGitBranch() ?? "",
		].join("|");
	}, "");
}

function renderLine(width: number, ctx: any, theme: any, footerData: any): string {
	const home = process.env.HOME || process.env.USERPROFILE;
	const cwd = safe(() => ctx.sessionManager.getCwd(), safe(() => ctx.cwd, ""));
	let pwd = safe(() => formatCwdForFooter(cwd, home), cwd);
	// Add git branch unless it equals the last folder of the cwd (redundant).
	const branch = safe(() => footerData.getGitBranch(), null);
	if (branch && branch !== lastSegment(pwd)) {
		pwd = `${pwd} (${branch})`;
	}
	const sessionName = safe(() => ctx.sessionManager.getSessionName(), undefined);
	if (sessionName) pwd = `${pwd} • ${sessionName}`;

	return theme.fg("dim", truncatePathKeepRight(pwd, width, "..."));
}

export function registerFooter(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;

		ctx.ui.setFooter((tui, _factoryTheme, footerData) => {
			const herdrEnvironment = process.env.HERDR_ENV;
			const hideFooter = herdrEnvironment !== undefined
				? herdrEnvironment === "1"
				: Boolean(process.env.HC_TERMINAL_ID && process.env.HC_TERMINAL_SOCKET);
			if (hideFooter) {
				// An empty component hides the footer without reserving a blank row.
				return {
					invalidate() {},
					render(): string[] { return []; },
				};
			}

			let lastKey = "";
			const unsubBranch = footerData.onBranchChange(() => tui.requestRender());
			const timer = setInterval(() => {
				const key = stateSignature(ctx, footerData);
				if (key !== lastKey) {
					lastKey = key;
					tui.requestRender();
				}
			}, REFRESH_MS);
			timer.unref?.();

			return {
				invalidate() {
					lastKey = "";
				},
				dispose() {
					unsubBranch();
					clearInterval(timer);
				},
				render(width: number): string[] {
					// ctx.ui.theme is a live getter, so colors follow theme switches.
					const theme = safe(() => ctx.ui.theme, _factoryTheme);
					return [renderLine(width, ctx, theme, footerData)];
				},
			};
		});
	});
}
