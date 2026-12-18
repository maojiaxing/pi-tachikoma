/** Event assembly. Each root session owns its reducer, one deadline timer, indicator, and reporter. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { activeBackgroundWorkCount, BACKGROUND_ACTIVITY_EVENT } from "../shared/background-activity.ts";
import { isChildSessionContext } from "../shared/child-session-context.ts";
import { createHerdrStateReporter, type HerdrStateReporter, type HerdrStateReporterOptions } from "./herdr-state.ts";
import { canUseActivityUI, createActivityIndicator, createActivityScheduler, type ActivityIndicator, type ActivityScheduler } from "./indicator.ts";
import { colorSpinnerFrames, extractThinkingHeading, formatActivityMessage, resolveActivityPalette, type ActivityTheme } from "./presentation.ts";
import { acquireHostStatusBridge, attachWorkingMessageBridge, type HostStatusBridgeHandle } from "./host-status-bridge.ts";
import { createSpinnerSettingsLoader, type SpinnerSettingsLoader } from "./settings.ts";
import { createActivityState, isActivityWorking, nextActivityDelay, reduceActivityState, type ActivityEvent, type ActivityState, type HostActivityStatus } from "./state.ts";
import { getSpinnerFrames, pickSpinnerVerb } from "./verbs.ts";
import type { TokenStreamEvent } from "./tokens.ts";

export interface ActivitySpinnerOptions {
	readonly now?: () => number;
	readonly scheduler?: ActivityScheduler;
	readonly settings?: SpinnerSettingsLoader;
	readonly frames?: readonly string[];
	readonly random?: () => number;
	readonly createIndicator?: (onDetached: () => void) => ActivityIndicator;
	readonly createReporter?: () => HerdrStateReporter;
	readonly herdr?: HerdrStateReporterOptions;
}
export interface ActivitySpinnerRegistration {
	dispose(): void;
	/** Read-only reducer snapshot useful to deterministic host-boundary tests. */
	snapshot(): ActivityState;
}
type ActivityHandler = (event: Record<string, unknown>, ctx: ExtensionContext) => void;
const REGISTRATION_KEY = Symbol.for("pi.tachikoma.activityRegistration");

const THINKING_BUFFER_MAX_CHARS = 4_096;
function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" ? value as Record<string, unknown> : undefined;
}
function stringField(source: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
	for (const key of keys) {
		if (typeof source?.[key] === "string" && source[key].trim()) return source[key].trim();
	}
	return undefined;
}
function todoSnapshot(args: unknown): { activeLabel?: string; nextPendingLabel?: string } {
	const todos = record(args)?.todos;
	if (!Array.isArray(todos)) return {};
	let activeLabel: string | undefined;
	let nextPendingLabel: string | undefined;
	for (const item of todos) {
		const entry = record(item);
		if (!entry) continue;
		if (entry.status === "in_progress" && !activeLabel) {
			activeLabel = stringField(entry, "activeForm", "content", "subject");
		} else if (entry.status === "pending" && !nextPendingLabel) {
			nextPendingLabel = stringField(entry, "content", "subject", "activeForm");
		}
	}
	return { activeLabel, nextPendingLabel };
}
function turnId(event: Record<string, unknown>): number | undefined {
	return typeof event.turnIndex === "number" && Number.isInteger(event.turnIndex) ? event.turnIndex : undefined;
}
/** Pi 1.6.1 unregisters listeners; retain guarded no-op closures for older void-returning hosts. */
function subscribe(pi: ExtensionAPI, name: string, handler: ActivityHandler): (() => void) | undefined {
	const on = pi.on as unknown as (event: string, callback: ActivityHandler) => unknown;
	const unsubscribe = on.call(pi, name, handler);
	return typeof unsubscribe === "function" ? unsubscribe as () => void : undefined;
}

export function registerActivitySpinner(pi: ExtensionAPI, options: ActivitySpinnerOptions = {}): ActivitySpinnerRegistration {
	// The mark covers child construction and remains visible in child handler async contexts.
	if (isChildSessionContext()) return { dispose() {}, snapshot: () => createActivityState() };
	const previous = Reflect.get(pi, REGISTRATION_KEY) as ActivitySpinnerRegistration | undefined;
	previous?.dispose();
	const now = options.now ?? Date.now;
	const scheduler = options.scheduler ?? createActivityScheduler();
	const settings = options.settings ?? createSpinnerSettingsLoader();
	const frames = options.frames ?? getSpinnerFrames();
	const listeners: Array<() => void> = [];
	let disposed = false;
	let state = createActivityState();
	let activeContext: ExtensionContext | undefined;
	let retiredContexts = new WeakSet<object>();
	let ownerKey: string | object | undefined;
	let indicator: ActivityIndicator | undefined;
	let hostStatusBridge: HostStatusBridgeHandle | undefined;
	let detachWorkingMessage: (() => void) | undefined;
	let reporter: HerdrStateReporter | undefined;
	let cancelTimer: (() => void) | undefined;
	let timerDue: number | undefined;
	let timerGeneration = 0;
	let lastTickAt = now();
	let messageSerial = 0;
	let currentMessageId: string | undefined;
	let messageObjects = new WeakMap<object, string>();
	let messageKeys = new Map<string, string>();
	let messageTurns = new Map<string, number | undefined>();
	let ignoredMessageKeys = new Set<string>();
	let thinkingBuffer = "";
	let sessionOpen = false;
	let rootWorking = false;
	let backgroundWorking = false;
	let reportSequence = 0;
	function nextReportSequence(): number {
		reportSequence = Math.max(reportSequence + 1, Math.trunc(now()) * 1_000 + 1);
		return reportSequence;
	}

	function stopTimer(): void { timerGeneration++; cancelTimer?.(); cancelTimer = undefined; timerDue = undefined; }
	function clearSession(): void {
		stopTimer();
		state = createActivityState(state.generation + 1);
		const previousHostBridge = hostStatusBridge;
		hostStatusBridge = undefined;
		try { previousHostBridge?.dispose(); } catch { /* Continue releasing the remaining session resources. */ }
		const previousWorkingDetach = detachWorkingMessage;
		detachWorkingMessage = undefined;
		try { previousWorkingDetach?.(); } catch { /* Continue releasing the remaining session resources. */ }
		const previousIndicator = indicator;
		indicator = undefined;
		try { previousIndicator?.dispose(); } catch { /* Continue releasing the remaining session resources. */ }
		try { reporter?.dispose(); } catch { /* Transport cleanup is isolated from UI cleanup. */ }
		reporter = undefined;
		if (activeContext) retiredContexts.add(activeContext);
		activeContext = undefined;
		ownerKey = undefined;
		resetMessageAccounting();
		sessionOpen = false;
		rootWorking = false;
		backgroundWorking = false;
		try { settings.invalidate(); } catch { /* An injectable settings source must not block session disposal. */ }
	}
	function sessionIdOf(ctx: ExtensionContext): string | undefined {
		try {
			const id = ctx.sessionManager?.getSessionId?.();
			return typeof id === "string" && id.length > 0 ? id : undefined;
		} catch { return undefined; }
	}
	function syncBackgroundState(ctx: ExtensionContext): boolean {
		const id = sessionIdOf(ctx);
		backgroundWorking = id !== undefined && activeBackgroundWorkCount(id) > 0;
		return backgroundWorking;
	}
	function reportAggregatedState(ctx: ExtensionContext): void {
		if (rootWorking || backgroundWorking) reporter?.working(ctx.sessionManager);
		else reporter?.settled(ctx.sessionManager);
	}
	function contextKey(ctx: ExtensionContext): string | object {
		const id = ctx.sessionManager?.getSessionId?.();
		if (typeof id === "string" && id.length > 0) return `id:${id}`;
		const file = ctx.sessionManager?.getSessionFile?.();
		return typeof file === "string" && file.length > 0 ? `file:${file}` : ctx.ui;
	}
	function acceptContext(ctx: ExtensionContext, replace = false): boolean {
		if (disposed || isChildSessionContext() || (!replace && retiredContexts.has(ctx))) return false;
		try {
			if (!canUseActivityUI(ctx)) { if (replace || ctx === activeContext) clearSession(); return false; }
			const key = contextKey(ctx);
			if (!replace && ownerKey !== undefined && ownerKey !== key) return false;
			if (replace) { clearSession(); retiredContexts.delete(ctx); }
			ownerKey = key;
			activeContext = ctx;
			if (!indicator) indicator = options.createIndicator?.(clearSession) ?? createActivityIndicator({
				scheduler,
				onDetached: clearSession,
				onTui: (tui) => hostStatusBridge?.attachTui(tui),
			});
			if (!indicator.bind(ctx)) { clearSession(); return false; }
			if (!hostStatusBridge) {
				hostStatusBridge = acquireHostStatusBridge({
					onStart(status) {
						if (disposed || !activeContext) return;
						rootWorking = true;
						lastTickAt = now();
						dispatch({ type: "host-status-start", now: lastTickAt, status });
						reportAggregatedState(activeContext);
					},
					onUpdate(status) {
						if (disposed || !activeContext) return;
						lastTickAt = now();
						dispatch({ type: "host-status-update", now: lastTickAt, status });
					},
					onEnd(kind) {
						if (disposed || !activeContext) return;
						dispatch({ type: "host-status-end", now: now(), kind });
					},
				});
			}
			if (!detachWorkingMessage) {
				detachWorkingMessage = attachWorkingMessageBridge(
					ctx.ui as unknown as { setWorkingMessage?: (message?: string) => void },
					(message) => {
						if (disposed || !activeContext) return;
						dispatch({ type: "working-message", now: now(), message });
					},
				);
			}
			if (!reporter) reporter = options.createReporter?.() ?? createHerdrStateReporter({ ...options.herdr, nextSequence: nextReportSequence });
			if (!sessionOpen) {
				sessionOpen = true;
				// No session_start (older host): the first activity event proves work, not idle.
				if (!replace) {
					rootWorking = true;
					syncBackgroundState(ctx);
					reporter.start(ctx.sessionManager, undefined, "working");
				}
			}
			return true;
		} catch { if (activeContext === ctx || replace) clearSession(); return false; }
	}
	function explicitMessageKey(message: unknown): string | undefined {
		const value = record(message);
		return typeof value?.id === "string" ? `id:${value.id}` : typeof value?.timestamp === "number" ? `ts:${value.timestamp}` : undefined;
	}
	function messageBelongsHere(message: unknown): boolean {
		const value = record(message);
		if (!value) return true;
		const explicit = explicitMessageKey(value);
		if (explicit && ignoredMessageKeys.has(explicit)) return false;
		const id = messageObjects.get(value) ?? (explicit ? messageKeys.get(explicit) : undefined);
		if (id && !state.tokens.messages.has(id)) return false;
		return !id || messageTurns.get(id) === state.turnId;
	}
	function resetMessageAccounting(): void {
		ignoredMessageKeys = new Set(messageKeys.keys());
		messageKeys = new Map();
		currentMessageId = undefined;
		messageTurns = new Map();
		thinkingBuffer = "";
	}
	function messageId(message: unknown, start = false): string {
		const value = record(message);
		if (value) {
			const known = messageObjects.get(value);
			if (known) return known;
			const explicit = explicitMessageKey(value);
			if (explicit && messageKeys.has(explicit)) {
				const id = messageKeys.get(explicit)!;
				messageObjects.set(value, id);
				return id;
			}
			const id = explicit ?? (!start && currentMessageId ? currentMessageId : `message:${++messageSerial}`);
			messageObjects.set(value, id);
			if (explicit) messageKeys.set(explicit, id);
			messageTurns.set(id, state.turnId);
			return id;
		}
		const id = !start && currentMessageId ? currentMessageId : `message:${++messageSerial}`;
		messageTurns.set(id, state.turnId);
		return id;
	}
	function render(): boolean {
		const ctx = activeContext;
		if (!ctx || !indicator) return false;
		try {
			const generation = state.generation;
			const palette = resolveActivityPalette(settings.read(ctx.cwd), ctx.ui.theme as unknown as ActivityTheme);
			let effort: string | undefined;
			try { effort = pi.getThinkingLevel(); } catch { /* Older hosts may not expose effort. */ }
			const message = formatActivityMessage(state, { now: now(), palette, effort });
			if (generation !== state.generation) return false;
			if (isActivityWorking(state) && message) return indicator.working(message, colorSpinnerFrames(frames, palette));
			if (message) return indicator.completion(message);
			return indicator.clear();
		} catch { clearSession(); return false; }
	}
	function scheduleTick(): void {
		if (!activeContext || !indicator || disposed) return;
		const at = now();
		const delay = nextActivityDelay(state, at);
		if (delay === undefined) { stopTimer(); return; }
		const due = at + delay;
		if (cancelTimer && timerDue !== undefined && timerDue <= due) return;
		stopTimer();
		const generation = state.generation;
		const scheduledGeneration = timerGeneration;
		timerDue = due;
		cancelTimer = scheduler.schedule(delay, () => {
			if (disposed || state.generation !== generation || timerGeneration !== scheduledGeneration) return;
			timerGeneration++;
			cancelTimer = undefined; timerDue = undefined;
			const tickAt = now();
			state = reduceActivityState(state, { type: "tick", now: tickAt, elapsedMs: Math.max(0, tickAt - lastTickAt), generation });
			lastTickAt = tickAt;
			if (render()) scheduleTick();
		});
	}
	function dispatch(event: ActivityEvent): void {
		const previous = state;
		state = reduceActivityState(state, event);
		if (state !== previous && render()) scheduleTick();
	}
	function on(name: string, handle: ActivityHandler): void {
		const unsubscribe = subscribe(pi, name, (event, ctx) => { if (!disposed && !isChildSessionContext()) handle(event, ctx); });
		if (unsubscribe) listeners.push(unsubscribe);
	}
	function startSession(event: Record<string, unknown>, ctx: ExtensionContext): void {
		if (!acceptContext(ctx, true)) return;
		try {
			rootWorking = ctx.isIdle() === false;
			syncBackgroundState(ctx);
			reporter?.start(ctx.sessionManager, typeof event.reason === "string" ? event.reason : undefined, (rootWorking || backgroundWorking) ? "working" : "idle");
			if (rootWorking) dispatch({ type: "request-start", now: now() });
		} catch { clearSession(); }
	}
	if (typeof pi.events?.on === "function") {
		const unsubscribeBackground = pi.events.on(BACKGROUND_ACTIVITY_EVENT, (raw: unknown) => {
			if (disposed || !activeContext || !reporter || isChildSessionContext()) return;
			const payload = record(raw);
			const id = sessionIdOf(activeContext);
			if (!id || payload?.sessionId !== id || typeof payload.activeCount !== "number") return;
			const next = payload.activeCount > 0;
			if (next === backgroundWorking) return;
			backgroundWorking = next;
			reportAggregatedState(activeContext);
		});
		if (typeof unsubscribeBackground === "function") listeners.push(unsubscribeBackground);
	}
	on("session_start", startSession);
	on("session_switch", startSession); // Forward-compatible alias; 1.6.1 uses shutdown + start.
	on("session_shutdown", (event, ctx) => {
		if (ctx && retiredContexts.has(ctx)) return;
		if (activeContext) {
			try { if (ctx && contextKey(ctx) !== ownerKey) return; } catch { if (ctx !== activeContext) return; }
		}
		// Session replacement keeps subscriptions for the next start; final unload releases them.
		if (event.reason === "quit" || event.reason === "reload") registration.dispose();
		else clearSession(); // No invented idle; settled is the only lifecycle authority.
	});
	const requestStart: ActivityHandler = (_event, ctx) => {
		if (!acceptContext(ctx)) return;
		rootWorking = true;
		if (!state.requestActive) resetMessageAccounting();
		lastTickAt = now();
		dispatch({ type: "request-start", now: lastTickAt });
		reportAggregatedState(ctx);
	};
	on("before_agent_start", requestStart);
	on("agent_start", requestStart);
	on("turn_start", (event, ctx) => {
		if (!acceptContext(ctx)) return;
		const id = turnId(event);
		if (id !== undefined && (state.completedTurns.has(id) || (state.turnActive && id === state.turnId) || (state.turnId !== undefined && id < state.turnId))) return;
		rootWorking = true;
		if (!state.requestActive) resetMessageAccounting();
		currentMessageId = undefined;
		thinkingBuffer = "";
		const at = now(); lastTickAt = at;
		dispatch({ type: "turn-start", now: at, turnId: id, verb: pickSpinnerVerb(options.random) });
		reportAggregatedState(ctx);
	});
	on("message_start", (event, ctx) => {
		if (record(event.message)?.role !== "assistant" || !acceptContext(ctx)) return;
		if (!messageBelongsHere(event.message)) return;
		currentMessageId = messageId(event.message, true);
		thinkingBuffer = "";
		dispatch({ type: "message-start", now: now(), messageId: currentMessageId });
	});
	on("message_update", (event, ctx) => {
		if (!acceptContext(ctx)) return;
		const stream = record(event.assistantMessageEvent);
		if (typeof stream?.type !== "string") return;
		const message = event.message ?? stream.partial ?? stream.message ?? stream.error;
		if (!messageBelongsHere(message)) return;
		currentMessageId = messageId(message, stream.type === "start");
		const at = now();
		dispatch({ type: "message-update", now: at, messageId: currentMessageId, event: stream as unknown as TokenStreamEvent });
		if (stream.type === "thinking_delta" && typeof stream.delta === "string" && stream.delta) {
			thinkingBuffer += stream.delta;
			if (thinkingBuffer.length > THINKING_BUFFER_MAX_CHARS) {
				thinkingBuffer = thinkingBuffer.slice(-THINKING_BUFFER_MAX_CHARS);
			}
			const heading = extractThinkingHeading(thinkingBuffer);
			if (heading && heading !== state.thinkingHeading) {
				dispatch({ type: "thinking-heading", now: at, heading });
			}
		}
	});
	on("message_end", (event, ctx) => {
		if (record(event.message)?.role !== "assistant" || !acceptContext(ctx)) return;
		if (!messageBelongsHere(event.message)) return;
		const id = messageId(event.message);
		dispatch({ type: "message-end", now: now(), messageId: id, message: event.message });
	});
	on("tool_execution_start", (event, ctx) => {
		if (typeof event.toolCallId !== "string" || !acceptContext(ctx)) return;
		const toolName = typeof event.toolName === "string" ? event.toolName : "";
		const at = now();
		dispatch({ type: "tool-start", now: at, toolCallId: event.toolCallId, name: toolName, args: event.args });
		if (toolName === "TodoWrite" || toolName === "todo_write") {
			const snap = todoSnapshot(event.args);
			dispatch({ type: "task-sync", now: at, activeLabel: snap.activeLabel, nextPendingLabel: snap.nextPendingLabel });
		} else if (toolName === "TaskUpdate") {
			const args = record(event.args);
			const taskId = stringField(args, "taskId", "task_id");
			const status = stringField(args, "status");
			const subject = stringField(args, "subject");
			const activeForm = stringField(args, "activeForm");
			if (taskId && (status || subject || activeForm)) dispatch({ type: "task-update", now: at, taskId, status, subject, activeForm });
		}
	});
	on("tool_execution_end", (event, ctx) => {
		if (typeof event.toolCallId !== "string" || !acceptContext(ctx)) return;
		const at = now();
		const toolName = typeof event.toolName === "string" ? event.toolName : "";
		if (event.isError !== true && (toolName === "TaskCreate" || toolName === "TaskUpdate")) {
			const details = record(record(event.result)?.details);
			const taskId = stringField(details, "id", "taskId");
			const status = stringField(details, "status");
			const subject = stringField(details, "subject");
			const activeForm = stringField(details, "activeForm");
			if (taskId && (status || subject || activeForm)) dispatch({ type: "task-update", now: at, taskId, status, subject, activeForm });
		}
		dispatch({ type: "tool-end", now: at, toolCallId: event.toolCallId });
	});
	on("turn_end", (event, ctx) => {
		if (!acceptContext(ctx)) return;
		dispatch({ type: "turn-end", now: now(), turnId: turnId(event) });
	});
	on("agent_end", (_event, ctx) => {
		if (!acceptContext(ctx)) return;
		dispatch({ type: "request-end", now: now() });
	});
	on("agent_settled", (_event, ctx) => {
		if (!acceptContext(ctx)) return;
		try { if (ctx.isIdle() !== true) return; } catch { clearSession(); return; }
		rootWorking = false;
		syncBackgroundState(ctx);
		dispatch({ type: "settled", now: now() });
		reportAggregatedState(ctx);
	});
	on("auto_retry_start", (event, ctx) => {
		if (!acceptContext(ctx)) return;
		rootWorking = true;
		const at = now();
		lastTickAt = at;
		const attempt = typeof event.attempt === "number" && Number.isFinite(event.attempt) ? event.attempt : undefined;
		const maxAttempts = typeof event.maxAttempts === "number" && Number.isFinite(event.maxAttempts) ? event.maxAttempts : undefined;
		const delayMs = typeof event.delayMs === "number" && Number.isFinite(event.delayMs) && event.delayMs > 0 ? event.delayMs : undefined;
		const status: HostActivityStatus = { kind: "retry", attempt, maxAttempts, retryAt: delayMs !== undefined ? at + delayMs : undefined };
		dispatch({ type: "host-status-start", now: at, status });
		reportAggregatedState(ctx);
	});
	on("auto_retry_end", (_event, ctx) => {
		if (!acceptContext(ctx)) return;
		dispatch({ type: "host-status-end", now: now(), kind: "retry" });
	});
	on("compaction_start", (event, ctx) => {
		if (!acceptContext(ctx)) return;
		rootWorking = true;
		const at = now();
		lastTickAt = at;
		const reason = typeof event.reason === "string" ? event.reason : undefined;
		const message = reason === "manual" ? "Compacting context" : reason === "overflow" ? "Context overflow detected, Auto-compacting" : "Auto-compacting";
		dispatch({ type: "host-status-start", now: at, status: { kind: "compaction", message, cancelHint: "esc to cancel" } });
		reportAggregatedState(ctx);
	});
	on("compaction_end", (_event, ctx) => {
		if (!acceptContext(ctx)) return;
		dispatch({ type: "host-status-end", now: now(), kind: "compaction" });
	});
	for (const eventName of ["model_select", "session_compact"]) on(eventName, (_event, ctx) => {
		if (!acceptContext(ctx)) return;
		if (render()) scheduleTick();
	});
	const registration: ActivitySpinnerRegistration = {
		snapshot: () => state,
		dispose() {
			if (disposed) return;
			disposed = true;
			clearSession();
			messageObjects = new WeakMap(); retiredContexts = new WeakSet();
			messageKeys.clear(); messageTurns.clear(); ignoredMessageKeys.clear();
			for (const unsubscribe of listeners.splice(0)) { try { unsubscribe(); } catch { /* One listener must not block the rest of cleanup. */ } }
			if (Reflect.get(pi, REGISTRATION_KEY) === registration) Reflect.deleteProperty(pi, REGISTRATION_KEY);
		},
	};
	Reflect.set(pi, REGISTRATION_KEY, registration);
	return registration;
}
