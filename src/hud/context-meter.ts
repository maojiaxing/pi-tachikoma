/**
 * pi-tachikoma — context meter
 *
 * Floats the current conversation context usage alongside the active model and
 * thinking level on the right end of the input box's top border, like a box
 * label embedded in the rule itself:
 *
 *   ───────────────────────────────── deepseek-v4-pro (max) • 296k (59%) ──
 *   > your prompt
 *
 * No extra rows, no progress bar. The extension patches
 * Editor and CustomEditor top borders, preserving Pi's working-status label.
 */

import { CustomEditor, type ContextUsage, type ExtensionAPI, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { Editor, sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { EDITOR_PATCH_SYMBOL_KEY, REFRESH_ERROR_ENTRY_TYPE } from "../shared/legacy-names.ts";
import { getLonewolfHudState, LONEWOLF_HUD_EVENT, type LonewolfHudEvent, type LonewolfHudSnapshot } from "../shared/lonewolf-hud.ts";

const REFRESH_MS = 1000;
const MIN_PREFIX_WIDTH = 8;
// Keep the pre-rename symbol so reloading an existing Pi session reuses its border wrapper.
const PATCH_FLAG = Symbol.for(EDITOR_PATCH_SYMBOL_KEY);
const ANSI_RE = /\x1b\[[0-9;]*m/g;

interface MeterModelInfo {
	readonly id: string;
	readonly reasoning: boolean;
}

/** Adopt fresh lifecycle contexts rather than retaining only session_start's ctx. */
let activeContext: ExtensionContext | undefined;
/** Live ui context of the active session; `theme` is a getter so colors stay current. */
let meterUi: { readonly theme: Theme } | undefined;
let cachedUsage: ContextUsage | undefined;
let cachedModel: MeterModelInfo | undefined;
let cachedThinkingLevel: string | undefined;
let cachedLonewolf: LonewolfHudSnapshot | undefined;
let lastKey = "";
/** Retry failed paints even when the next usage reading has not changed. */
let repaintPending = false;
/** The editor's TUI, captured from the patched render; drives repaints on change. */
let lastTui: { requestRender(): void } | undefined;
let refreshTimer: ReturnType<typeof setInterval> | undefined;
let unsubscribeLonewolfHud: (() => void) | undefined;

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

/** Compact token label for threshold hints, e.g. 120000 -> "120k", 20000 -> "20k", 5500 -> "5.5k". */
function formatThresholdTokens(n: number): string {
	if (n < 1000) return `${n}`;
	if (n < 1_000_000) {
		const value = n / 1000;
		return `${n < 100_000 && n % 1000 !== 0 ? value.toFixed(1) : Math.round(value)}k`;
	}
	return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

function dimText(theme: Theme, text: string): string {
	return typeof theme.fg === "function" ? theme.fg("dim", text) : text;
}

function lonewolfColor(snapshot: LonewolfHudSnapshot): "accent" | "warning" | "success" {
	if (snapshot.phase === "handoff_ready") return "success";
	if (
		snapshot.phase === "handoff_required" ||
		snapshot.enhancement === "submission_unconfirmed" ||
		snapshot.waitingForMinTokens ||
		snapshot.goal?.status === "blocked" ||
		snapshot.goal?.status === "paused"
	) {
		return "warning";
	}
	return "accent";
}

function styleLonewolfText(theme: Theme, text: string, color: "accent" | "warning" | "success"): string {
	if (typeof theme.style === "function") return theme.style(text, { fg: color });
	return typeof theme.fg === "function" ? theme.fg(color, text) : text;
}

function lonewolfPrefixLevels(snapshot: LonewolfHudSnapshot): readonly [string, string, string, string] {
	const { phase, chainId, chainIndex, turnCount, maxTurns, minHandoffTokens, waitingForMinTokens, goal } = snapshot;
	if (phase === "handoff_ready") {
		return [
			`LONEWOLF READY #${chainIndex} switching...`,
			`LONEWOLF READY #${chainIndex}`,
			`LONEWOLF READY #${chainIndex}`,
			"LONEWOLF READY",
		];
	}
	if (phase === "handoff_required") {
		return [
			`LONEWOLF HANDOFF #${chainIndex} ${turnCount}/${maxTurns}t`,
			`LONEWOLF HANDOFF #${chainIndex}`,
			`LONEWOLF HANDOFF #${chainIndex}`,
			"LONEWOLF HANDOFF",
		];
	}
	if (snapshot.enhancement && snapshot.enhancement !== "executing") {
		const label = snapshot.enhancement.replaceAll("_", " ").toUpperCase();
		return [
			`LONEWOLF ${label} #${chainIndex} ${turnCount}/${maxTurns}t`,
			`LONEWOLF ${label} #${chainIndex}`,
			`LONEWOLF ${label}`,
			"LONEWOLF",
		];
	}
	if (waitingForMinTokens) {
		const minLabel = formatThresholdTokens(minHandoffTokens);
		return [
			`LONEWOLF [${chainId}] #${chainIndex} ${turnCount}/${maxTurns}t (wait ${minLabel})`,
			`LONEWOLF #${chainIndex} ${turnCount}/${maxTurns}t (wait ${minLabel})`,
			`LONEWOLF #${chainIndex} (wait ${minLabel})`,
			`LONEWOLF #${chainIndex}`,
		];
	}
	if (goal) {
		const progress = `(${goal.verified}/${goal.total})`;
		if (goal.status === "blocked" || goal.status === "paused") {
			const label = goal.status.toUpperCase();
			return [
				`LONEWOLF [${chainId}] #${chainIndex} ${label} ${progress}`,
				`LONEWOLF #${chainIndex} ${label} ${progress}`,
				`LONEWOLF #${chainIndex} ${label}`,
				`LONEWOLF ${label}`,
			];
		}
		const focusPart = goal.focus ? `${goal.focus} ` : "";
		return [
			`LONEWOLF [${chainId}] #${chainIndex} ${turnCount}/${maxTurns}t · ${focusPart}${progress}`,
			`LONEWOLF #${chainIndex} ${turnCount}/${maxTurns}t · ${focusPart}${progress}`,
			`LONEWOLF #${chainIndex} ${progress}`,
			`LONEWOLF #${chainIndex}`,
		];
	}
	return [
		`LONEWOLF [${chainId}] #${chainIndex} ${turnCount}/${maxTurns}t`,
		`LONEWOLF #${chainIndex} ${turnCount}/${maxTurns}t`,
		`LONEWOLF #${chainIndex} ${turnCount}/${maxTurns}t`,
		`LONEWOLF #${chainIndex}`,
	];
}

/** "296k (59%)", colored green/yellow/red by token count — or "" while unknown or zero. */
function buildUsageText(usage: ContextUsage | undefined, theme: Theme): string {
	if (!usage || usage.tokens === null || usage.percent === null || usage.tokens === 0) return "";
	const pct = Math.max(0, usage.percent);
	return theme.style(
		`${formatTokens(usage.tokens)} (${formatPercent(pct)})`,
		{ fg: meterColor(usage.tokens) },
	);
}

/** "deepseek-v4-pro (high)", "deepseek-v4-pro (thinking off)", or "gpt-4o" — or "" when no model. */
function formatModelInfo(model: MeterModelInfo | undefined, thinkingLevel: string | undefined): string {
	if (!model) return "";
	if (!model.reasoning) return model.id;
	const level = thinkingLevel || "off";
	return level === "off" ? `${model.id} (thinking off)` : `${model.id} (${level})`;
}

/**
 * Returns candidate right-hand labels in preference order:
 * Without lonewolf:
 * 1. "deepseek-v4-pro (high) • 296k (59%)"
 * 2. "296k (59%)" (graceful fallback on narrow terminals)
 * With lonewolf:
 * Prepends segmented-color LONEWOLF status prefix with 4-state progressive width degradation.
 */
function buildMeterCandidates(
	usage: ContextUsage | undefined,
	model: MeterModelInfo | undefined,
	thinkingLevel: string | undefined,
	lonewolf: LonewolfHudSnapshot | undefined,
	theme: Theme,
): string[] {
	const usageText = buildUsageText(usage, theme);
	const modelText = formatModelInfo(model, thinkingLevel);
	const candidates: string[] = [];
	const pushUnique = (value: string): void => {
		if (value && !candidates.includes(value)) candidates.push(value);
	};

	if (!lonewolf) {
		if (usageText && modelText) {
			pushUnique(`${dimText(theme, `${modelText} • `)}${usageText}`);
			pushUnique(usageText);
		} else if (usageText) {
			pushUnique(usageText);
		} else if (modelText) {
			pushUnique(dimText(theme, modelText));
		}
		return candidates;
	}

	const color = lonewolfColor(lonewolf);
	const colorize = (text: string): string => styleLonewolfText(theme, text, color);
	const sep = dimText(theme, " • ");
	const [level1, level2, level3, level4] = lonewolfPrefixLevels(lonewolf);

	if (usageText && modelText) {
		const modelAndUsage = `${dimText(theme, `${modelText} • `)}${usageText}`;
		pushUnique(`${colorize(level1)}${sep}${modelAndUsage}`);
		pushUnique(`${colorize(level2)}${sep}${modelAndUsage}`);
		pushUnique(`${colorize(level3)}${sep}${usageText}`);
		pushUnique(`${colorize(level4)}${sep}${usageText}`);
		pushUnique(usageText);
	} else if (usageText) {
		pushUnique(`${colorize(level1)}${sep}${usageText}`);
		pushUnique(`${colorize(level2)}${sep}${usageText}`);
		pushUnique(`${colorize(level3)}${sep}${usageText}`);
		pushUnique(`${colorize(level4)}${sep}${usageText}`);
		pushUnique(usageText);
	} else if (modelText) {
		const dimModel = dimText(theme, modelText);
		pushUnique(`${colorize(level1)}${sep}${dimModel}`);
		pushUnique(`${colorize(level2)}${sep}${dimModel}`);
		pushUnique(colorize(level3));
		pushUnique(colorize(level4));
		pushUnique(colorize(`LONEWOLF #${lonewolf.chainIndex}`));
		pushUnique(colorize("LONEWOLF"));
	} else {
		pushUnique(colorize(level1));
		pushUnique(colorize(level2));
		pushUnique(colorize(level3));
		pushUnique(colorize(level4));
		pushUnique(colorize(`LONEWOLF #${lonewolf.chainIndex}`));
		pushUnique(colorize("LONEWOLF"));
	}

	return candidates;
}

/** Reserve the right-hand meter; shorten long working labels instead of hiding it. */
function renderMeter(this: any, base: string, width: number, hiddenLineCount: number): string {
	lastTui = this.tui;
	if (hiddenLineCount > 0 || !meterUi) return base;
	let candidates: string[];
	try {
		candidates = buildMeterCandidates(cachedUsage, cachedModel, cachedThinkingLevel, cachedLonewolf, meterUi.theme);
	} catch {
		// A render can race session replacement; never read stale UI unsafely.
		return base;
	}
	if (candidates.length === 0) return base;

	const plainBase = stripAnsi(base);
	// CustomEditor may delegate to the already-patched parent. Do not decorate twice.
	for (const candidate of candidates) {
		if (plainBase.endsWith(` ${stripAnsi(candidate)} ──`)) return base;
	}

	const meter = candidates.find((candidate) => width - (visibleWidth(candidate) + 4) >= MIN_PREFIX_WIDTH);
	if (!meter) return base;

	const labelWidth = visibleWidth(meter) + 4;
	const prefixWidth = width - labelWidth;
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

function readModel(ctx: ExtensionContext): MeterModelInfo | undefined {
	const model = (ctx as { model?: { id?: unknown; reasoning?: unknown } }).model;
	if (!model || typeof model.id !== "string" || model.id.length === 0) return undefined;
	return { id: model.id, reasoning: Boolean(model.reasoning) };
}

function readThinkingLevel(pi: ExtensionAPI, ctx: ExtensionContext): string | undefined {
	try {
		if (typeof pi.getThinkingLevel === "function") {
			const level = pi.getThinkingLevel();
			if (typeof level === "string" && level.length > 0) return level;
		}
	} catch { /* Older hosts or test mocks may not implement getThinkingLevel. */ }
	try {
		const fallback = (ctx as { thinkingLevel?: unknown }).thinkingLevel;
		if (typeof fallback === "string" && fallback.length > 0) return fallback;
	} catch { /* Ignore unavailable context property. */ }
	return undefined;
}

function readSessionId(ctx: ExtensionContext): string | undefined {
	try {
		const id = ctx.sessionManager?.getSessionId?.();
		return typeof id === "string" && id.length > 0 ? id : undefined;
	} catch {
		return undefined;
	}
}

function readLonewolfSnapshot(ctx: ExtensionContext): LonewolfHudSnapshot | undefined {
	const sessionId = readSessionId(ctx);
	return sessionId ? getLonewolfHudState(sessionId) : undefined;
}

function stateKey(
	usage: ContextUsage | undefined,
	model: MeterModelInfo | undefined,
	thinkingLevel: string | undefined,
	lonewolf: LonewolfHudSnapshot | undefined,
): string {
	const usagePart = usage ? `${usage.tokens ?? "?"}|${usage.contextWindow}|${usage.percent ?? "?"}` : "none";
	const modelPart = model ? `${model.id}|${model.reasoning ? "1" : "0"}|${thinkingLevel ?? ""}` : "none";
	const goalPart = lonewolf?.goal
		? `${lonewolf.goal.status}|${lonewolf.goal.verified}/${lonewolf.goal.total}|${lonewolf.goal.focus ?? ""}`
		: "";
	const lonewolfPart = lonewolf
		? `${lonewolf.phase}|${lonewolf.enhancement ?? ""}|${goalPart}|${lonewolf.chainId}|${lonewolf.chainIndex}|${lonewolf.turnCount}|${lonewolf.maxTurns}|${lonewolf.minHandoffTokens}|${lonewolf.maxTokens}|${lonewolf.waitingForMinTokens ? "1" : "0"}`
		: "none";
	return `${usagePart}#${modelPart}#${lonewolfPart}`;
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
		if (unsubscribeLonewolfHud) {
			try { unsubscribeLonewolfHud(); } catch { /* Best-effort unsubscribe. */ }
			unsubscribeLonewolfHud = undefined;
		}
		activeContext = undefined;
		meterUi = undefined;
		cachedUsage = undefined;
		cachedModel = undefined;
		cachedThinkingLevel = undefined;
		cachedLonewolf = undefined;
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
			const model = readModel(current);
			const thinkingLevel = readThinkingLevel(pi, current);
			const lonewolf = readLonewolfSnapshot(current);
			const key = stateKey(usage, model, thinkingLevel, lonewolf);
			cachedUsage = usage;
			cachedModel = model;
			cachedThinkingLevel = thinkingLevel;
			cachedLonewolf = lonewolf;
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
		const subscribe = pi.events?.on?.bind(pi.events);
		if (typeof subscribe === "function") {
			unsubscribeLonewolfHud = subscribe(LONEWOLF_HUD_EVENT, (data: unknown) => {
				if (!activeContext) return;
				const event = data as Partial<LonewolfHudEvent> | undefined;
				const currentSessionId = readSessionId(activeContext);
				if (event?.sessionId && currentSessionId && event.sessionId !== currentSessionId) return;
				refreshUsage();
			});
		}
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
