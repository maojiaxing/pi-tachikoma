/**
 * pi-cockpit — context meter
 *
 * Floats the current conversation context usage on the right end of the input
 * box's top border, like a box label embedded in the rule itself:
 *
 *   ───────────────────────────── 296k (59%) ──
 *   > your prompt
 *
 * No extra rows, no progress bar. The extension patches
 * Editor and CustomEditor top borders, preserving Pi's working-status label.
 */

import { CustomEditor, type ContextUsage, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { Editor, sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { EDITOR_PATCH_SYMBOL_KEY, REFRESH_ERROR_ENTRY_TYPE } from "../shared/legacy-names.ts";

const REFRESH_MS = 1000;
const MIN_PREFIX_WIDTH = 8;
// Keep the pre-rename symbol so reloading an existing Pi session reuses its border wrapper.
const PATCH_FLAG = Symbol.for(EDITOR_PATCH_SYMBOL_KEY);
const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** Adopt fresh lifecycle contexts rather than retaining only session_start's ctx. */
let activeContext: ExtensionContext | undefined;
/** Live ui context of the active session; `theme` is a getter so colors stay current. */
let meterUi: { readonly theme: Theme } | undefined;
let cachedUsage: ContextUsage | undefined;
let lastKey = "";
/** Retry failed paints even when the next usage reading has not changed. */
let repaintPending = false;
/** The editor's TUI, captured from the patched render; drives repaints on change. */
let lastTui: { requestRender(): void } | undefined;
let refreshTimer: ReturnType<typeof setInterval> | undefined;

function stripAnsi(text: string): string {
	return text.replace(ANSI_RE, "");
}

/** 296340 -> "296k", 5123 -> "5.1k", 963 -> "963", 1_050_000 -> "1.05M" */
function formatTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) {
		const value = n / 1000;
		return `${n < 100_000 ? value.toFixed(1) : value.toFixed(0)}k`;
	}
	return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

function formatPercent(pct: number): string {
	// Keep over-limit usage visible as its real percentage, e.g. 110%.
	if (pct >= 10) return `${Math.round(pct)}%`;
	return `${pct.toFixed(1)}%`;
}

/** Green up to 120k tokens, yellow up to 160k, red above. */
function meterColor(tokens: number): "success" | "warning" | "error" {
	if (tokens <= 120_000) return "success";
	if (tokens <= 160_000) return "warning";
	return "error";
}

/** "296k (59%)", colored green/yellow/red by token count — or "" while unknown or zero. */
function buildMeterText(usage: ContextUsage | undefined, theme: Theme): string {
	if (!usage || usage.tokens === null || usage.percent === null || usage.tokens === 0) return "";
	const pct = Math.max(0, usage.percent);
	return theme.style(
		`${formatTokens(usage.tokens)} (${formatPercent(pct)})`,
		{ fg: meterColor(usage.tokens) },
	);
}

/** Reserve the right-hand meter; shorten long working labels instead of hiding it. */
function renderMeter(this: any, base: string, width: number, hiddenLineCount: number): string {
	lastTui = this.tui;
	if (hiddenLineCount > 0 || !meterUi) return base;
	let meter: string;
	try {
		meter = buildMeterText(cachedUsage, meterUi.theme);
	} catch {
		// A render can race session replacement; never read stale UI unsafely.
		return base;
	}
	if (!meter) return base;

	const plainBase = stripAnsi(base);
	// CustomEditor may delegate to the already-patched parent. Do not decorate twice.
	if (plainBase.endsWith(` ${stripAnsi(meter)} ──`)) return base;
	const labelWidth = visibleWidth(meter) + 4;
	const prefixWidth = width - labelWidth;
	if (prefixWidth < MIN_PREFIX_WIDTH) return base;

	const trailingRuleWidth = plainBase.match(/─+$/)?.[0].length ?? 0;
	let prefix: string;
	if (trailingRuleWidth >= labelWidth + 2) {
		prefix = sliceByColumn(base, 0, prefixWidth);
	} else {
		// Truncate with ANSI/wide-character awareness and fill any half-cell gap.
		prefix = truncateToWidth(base, prefixWidth - 2, this.borderColor("…"));
		prefix += this.borderColor("─".repeat(prefixWidth - visibleWidth(prefix)));
	}
	return prefix + ` ${meter} ` + this.borderColor("──");
}

function patchEditorTopBorder(): void {
	// CustomEditor overrides the parent method while showing working status.
	// Patch both own methods; an inherited marker must not skip the child.
	for (const proto of [Editor.prototype, CustomEditor.prototype] as any[]) {
		const patch = Object.prototype.hasOwnProperty.call(proto, PATCH_FLAG) ? proto[PATCH_FLAG] : undefined;
		if (patch && typeof patch === "object") {
			// Prototypes outlive extension reloads. Point the existing wrapper at
			// this module's fresh state instead of retaining a stale ctx closure.
			patch.renderMeter = renderMeter;
			continue;
		}
		const original = proto.renderTopBorder;
		const state = { renderMeter };
		proto[PATCH_FLAG] = state;
		proto.renderTopBorder = function patchedTopBorder(this: any, width: number, hiddenLineCount: number): string {
			const base = original.call(this, width, hiddenLineCount) as string;
			return state.renderMeter.call(this, base, width, hiddenLineCount);
		};
	}
}

function usageKey(usage: ContextUsage | undefined): string {
	return usage ? `${usage.tokens ?? "?"}|${usage.contextWindow}|${usage.percent ?? "?"}` : "none";
}

/** Only Pi's explicit stale-context error ends session-bound polling. */
function isStaleContext(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return message.startsWith("This extension ctx is stale after session replacement or reload.");
}

/** Keep diagnostic entries useful without recording credential values. */
function diagnosticMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	return message
		.replace(/\bBearer\s+[^\s,;]+/gi, "Bearer <REDACTED>")
		.replace(/\b((?:api[_-]?key|access[_-]?token|password|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1<REDACTED>")
		.slice(0, 500);
}

export function registerContextMeter(pi: ExtensionAPI): void {
	const reportedErrors = new Map<"usage" | "render", string>();

	const stopPolling = (): void => {
		if (refreshTimer !== undefined) clearInterval(refreshTimer);
		refreshTimer = undefined;
	};

	/** Cleanup is best-effort: a stopped TUI must not break shutdown/reload. */
	const clearMeter = (): void => {
		stopPolling();
		activeContext = undefined;
		meterUi = undefined;
		cachedUsage = undefined;
		lastKey = "";
		repaintPending = true;
		try { lastTui?.requestRender(); } catch { /* The old TUI may already be stopped. */ }
	};

	/** Deduplicate failures per phase; entries are persisted but not sent to the model. */
	const reportFailure = (phase: "usage" | "render", error: unknown): void => {
		const message = diagnosticMessage(error);
		if (reportedErrors.get(phase) === message) return;
		reportedErrors.set(phase, message);
		try { pi.appendEntry(REFRESH_ERROR_ENTRY_TYPE, { phase, message }); }
		catch { /* Diagnostics must not interrupt recovery. */ }
		try { activeContext?.ui.notify("Context usage could not be refreshed; retrying automatically.", "warning"); }
		catch { /* UI feedback is optional while a session is changing. */ }
	};

	const repaint = (): void => {
		if (!repaintPending || !lastTui) return;
		try {
			lastTui.requestRender();
			repaintPending = false;
			reportedErrors.delete("render");
		} catch (error) {
			reportFailure("render", error);
		}
	};

	/** Transient failures retain the last reading and retry on the next tick/event. */
	const refreshUsage = (ctx?: ExtensionContext): void => {
		if (ctx) activeContext = ctx;
		const current = activeContext;
		if (!current) return;
		try {
			if (!current.hasUI || current.mode !== "tui") {
				clearMeter();
				return;
			}
			meterUi = current.ui;
			const usage = current.getContextUsage();
			const key = usageKey(usage);
			cachedUsage = usage;
			if (key !== lastKey) repaintPending = true;
			lastKey = key;
			reportedErrors.delete("usage");
		} catch (error) {
			if (isStaleContext(error)) {
				clearMeter();
				return;
			}
			reportFailure("usage", error);
		}
		repaint();
	};

	const ensurePolling = (): void => {
		if (activeContext && refreshTimer === undefined) {
			refreshTimer = setInterval(() => refreshUsage(), REFRESH_MS);
		}
	};

	pi.on("session_shutdown", () => {
		clearMeter();
		lastTui = undefined;
		reportedErrors.clear();
	});

	pi.on("session_start", (_event, ctx) => {
		clearMeter();
		reportedErrors.clear();
		if (!ctx.hasUI || ctx.mode !== "tui") return;
		patchEditorTopBorder();
		refreshUsage(ctx);
		ensurePolling();
	});

	/** Fresh event contexts also recover polling without requiring a manual /reload. */
	const refreshFromEvent = (_event: unknown, ctx: ExtensionContext): void => {
		refreshUsage(ctx);
		ensurePolling();
	};
	pi.on("turn_end", refreshFromEvent);
	pi.on("agent_settled", refreshFromEvent);
	pi.on("model_select", refreshFromEvent);
	pi.on("session_compact", refreshFromEvent);
	pi.on("session_tree", refreshFromEvent);
}
