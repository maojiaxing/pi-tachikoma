import { readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

export type HerdrAgentState = "working" | "idle";

/** Structural subset of Pi's session manager; this module does not depend on Pi. */
export interface HerdrSessionManager {
	getSessionFile?(): unknown;
	getSessionId?(): unknown;
}

export type HerdrSessionReference =
	| { agent_session_path: string; agent_session_id?: never }
	| { agent_session_id: string; agent_session_path?: never };

export interface HerdrTransportHandlers {
	connect(): void;
	data(): void;
	disconnect(): void;
	error(): void;
}

export interface HerdrConnection {
	write(payload: string): void;
	/** Close the socket and detach its callbacks. Must be safe after disconnect. */
	dispose(): void;
}

export interface HerdrTransport {
	/** Each attempt opens a fresh connection; callbacks may run synchronously. */
	connect(endpoint: string, handlers: HerdrTransportHandlers): HerdrConnection;
}

export interface HerdrScheduler {
	/** Schedule once, returning an idempotent cancellation function. */
	schedule(delayMs: number, callback: () => void): () => void;
}

export interface HerdrStateReporterOptions {
	env?: Readonly<Record<string, string | undefined>>;
	platform?: NodeJS.Platform;
	homeDirectory?: string;
	/** Override the marker-file probe, e.g. for deterministic tests. */
	hasOfficialIntegration?: () => boolean;
	transport?: HerdrTransport;
	scheduler?: HerdrScheduler;
	now?: () => number;
	/** Session owners may preserve a sequence across disposed/recreated transports. */
	nextSequence?: () => number;
}

export interface HerdrStateReporter {
	/**
	 * Call for the root session only, on session_start/session switch. An idle
	 * initial state means the caller already knows no work is in flight; pass
	 * "working" when loading/switching mid-run. Announces the session first.
	 */
	start(sessionManager?: HerdrSessionManager, reason?: string, initialState?: HerdrAgentState): void;
	/** Call on agent_start/retry/compaction, not for child sessions. */
	working(sessionManager?: HerdrSessionManager): void;
	/**
	 * Call only when the run is truly settled (agent_settled, or agent_end after
	 * the caller has verified no retry/follow-up work remains). Never turn_end.
	 */
	settled(sessionManager?: HerdrSessionManager): void;
	/** Wait for queued attempts to complete, including bounded retries. */
	flush(): Promise<void>;
	/** Cancel queued/in-flight I/O. Does not fabricate an idle transition. */
	dispose(): void;
}

const SOURCE = "herdr:pi";
const INTEGRATION_MARKER = "HERDR_INTEGRATION_ID=pi";

/** Prefer an absolute file path; fall back to an ID, independently of getter failures. */
export function resolveHerdrSessionRef(manager?: HerdrSessionManager): HerdrSessionReference | undefined {
	try {
		const file = manager?.getSessionFile?.();
		// Preserve upstream POSIX paths and also accept fully qualified Windows paths.
		if (typeof file === "string" && (posix.isAbsolute(file) || /^(?:[a-z]:[\\/]|\\\\)/i.test(file))) {
			return { agent_session_path: file };
		}
	} catch {
		// In-memory/stale sessions may not have a usable file.
	}
	try {
		const id = manager?.getSessionId?.();
		if (typeof id === "string" && id.length > 0) return { agent_session_id: id };
	} catch {
		// An absent reference must not prevent lifecycle reporting.
	}
	return undefined;
}

function officialIntegrationInstalled(env: Readonly<Record<string, string | undefined>>, home: string): boolean {
	const agentDir = env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
	try {
		return readFileSync(join(agentDir, "extensions", "herdr-agent-state.ts"), "utf8").includes(INTEGRATION_MARKER);
	} catch {
		return false;
	}
}

function socketTransport(): HerdrTransport {
	return {
		connect(endpoint, handlers) {
			const socket = createConnection(endpoint);
			const onConnect = () => handlers.connect();
			const onData = () => handlers.data();
			const onDisconnect = () => handlers.disconnect();
			const onError = () => handlers.error();
			socket.on("connect", onConnect);
			socket.on("data", onData);
			socket.on("end", onDisconnect);
			socket.on("close", onDisconnect);
			socket.on("error", onError);
			let disposed = false;
			return {
				write: (payload) => { socket.write(payload); },
				dispose() {
					if (disposed) return;
					disposed = true;
					socket.removeListener("connect", onConnect);
					socket.removeListener("data", onData);
					socket.removeListener("end", onDisconnect);
					socket.removeListener("close", onDisconnect);
					socket.removeListener("error", onError);
					// A connection being destroyed can still emit a late error.
					socket.on("error", () => {});
					socket.destroy();
				},
			};
		},
	};
}

function timerScheduler(): HerdrScheduler {
	return {
		schedule(delayMs, callback) {
			const timer = setTimeout(callback, delayMs);
			timer.unref();
			return () => clearTimeout(timer);
		},
	};
}

interface HerdrReport {
	id: string;
	method: "pane.report_agent_session" | "pane.report_agent";
	params: {
		pane_id: string;
		source: typeof SOURCE;
		agent: "pi";
		seq: number;
		state?: HerdrAgentState;
		session_start_source?: string;
		agent_session_path?: string;
		agent_session_id?: string;
	};
}

/**
 * Standalone lifecycle reporter. Importing the module performs no environment,
 * filesystem, socket or timer work. Discovery/probing happens once, at start.
 *
 * HERDR_ENV=1, HERDR_SOCKET_PATH and HERDR_PANE_ID are required. Windows uses
 * \\.\pipe\<HERDR_SOCKET_PATH>, as upstream does. An official marker-bearing
 * herdr-agent-state.ts takes sole authority. No UI or command registration occurs.
 * Session and state reports share a FIFO; failed attempts retry once (500/1500ms)
 * with the same request/sequence, so a stale retry cannot overtake a newer report.
 */
export function createHerdrStateReporter(options: HerdrStateReporterOptions = {}): HerdrStateReporter {
	const transport = options.transport ?? socketTransport();
	const scheduler = options.scheduler ?? timerScheduler();
	const now = options.now ?? Date.now;
	let seq = 0;
	let discovered = false;
	let endpoint: string | undefined;
	let paneId: string | undefined;
	let active = false;
	let disposed = false;
	let sessionRef: HerdrSessionReference | undefined;
	let lastState: HerdrAgentState | undefined;
	let lastStateSeq: number | undefined;
	let draining = false;
	let cancelAttempt: (() => void) | undefined;
	const queue: HerdrReport[] = [];
	const waiters: Array<() => void> = [];

	function discover(): void {
		if (discovered) return;
		discovered = true;
		const env = options.env ?? process.env;
		if (env.HERDR_ENV !== "1" || !env.HERDR_SOCKET_PATH || !env.HERDR_PANE_ID) return;
		const official = options.hasOfficialIntegration
			? options.hasOfficialIntegration()
			: officialIntegrationInstalled(env, options.homeDirectory ?? homedir());
		if (official) return;
		endpoint = (options.platform ?? process.platform) === "win32"
			? `${win32.sep}${win32.sep}.${win32.sep}pipe${win32.sep}${env.HERDR_SOCKET_PATH}`
			: env.HERDR_SOCKET_PATH;
		paneId = env.HERDR_PANE_ID;
		seq = Math.trunc(now()) * 1000;
	}

	function close(connection?: HerdrConnection): void {
		try { connection?.dispose(); } catch { /* Cleanup must not escape into the host. */ }
	}

	function attempt(report: HerdrReport, timeoutMs: number): Promise<boolean> {
		return new Promise((resolve) => {
			let done = false;
			let connected = false;
			let connection: HerdrConnection | undefined;
			let cancelTimeout: (() => void) | undefined;
			const cancel = () => finish(false);
			const finish = (delivered: boolean) => {
				if (done) return;
				done = true;
				cancelTimeout?.();
				close(connection);
				if (cancelAttempt === cancel) cancelAttempt = undefined;
				resolve(delivered);
			};
			const write = () => {
				if (done) return;
				connected = true;
				if (!connection) return;
				try { connection.write(`${JSON.stringify(report)}\n`); } catch { finish(false); }
			};
			cancelAttempt = cancel;
			try {
				connection = transport.connect(endpoint!, {
					connect: write,
					data: () => finish(true),
					disconnect: () => finish(false),
					error: () => finish(false),
				});
				if (done) {
					close(connection);
				} else {
					if (connected) write();
					if (!done) {
						const cancellation = scheduler.schedule(timeoutMs, () => finish(false));
						if (done) cancellation();
						else cancelTimeout = cancellation;
					}
				}
			} catch {
				finish(false);
			}
		});
	}

	function releaseWaiters(): void {
		for (const resolve of waiters.splice(0)) resolve();
	}

	async function drain(): Promise<void> {
		if (draining || disposed) return;
		draining = true;
		try {
			while (!disposed && queue.length > 0) {
				const report = queue.shift()!;
				let delivered = await attempt(report, 500);
				if (!delivered && !disposed) delivered = await attempt(report, 1500);
				// A later lifecycle event may retry an undelivered state; never loop forever.
				if (!delivered && report.params.seq === lastStateSeq) lastState = undefined;
			}
		} finally {
			draining = false;
			releaseWaiters();
		}
	}

	function enqueue(state?: HerdrAgentState, reason?: string): void {
		const nextSeq = options.nextSequence?.() ?? ++seq;
		seq = Math.max(seq, nextSeq);
		queue.push({
			id: `${SOURCE}:${state ? "" : "session:"}${now()}:${nextSeq}`,
			method: state ? "pane.report_agent" : "pane.report_agent_session",
			params: {
				pane_id: paneId!, source: SOURCE, agent: "pi", seq: nextSeq,
				...(state ? { state } : reason === undefined ? {} : { session_start_source: reason }),
				...sessionRef,
			},
		});
		if (state) {
			lastState = state;
			lastStateSeq = nextSeq;
		}
		void drain();
	}

	function updateSession(manager?: HerdrSessionManager): void {
		if (manager !== undefined) {
			const nextRef = resolveHerdrSessionRef(manager);
			if (JSON.stringify(nextRef) !== JSON.stringify(sessionRef)) lastState = undefined;
			sessionRef = nextRef;
		}
	}

	return {
		start(manager, reason, initialState = "idle") {
			if (disposed) return;
			discover();
			if (!endpoint || !paneId) return;
			active = true;
			sessionRef = resolveHerdrSessionRef(manager);
			if (sessionRef) enqueue(undefined, reason);
			enqueue(initialState);
		},
		working(manager) {
			if (!active || disposed) return;
			updateSession(manager);
			if (sessionRef) enqueue();
			if (lastState !== "working") enqueue("working");
		},
		settled(manager) {
			if (!active || disposed) return;
			updateSession(manager);
			if (lastState !== "idle") enqueue("idle");
		},
		flush() {
			if (disposed || !draining) return Promise.resolve();
			return new Promise((resolve) => waiters.push(resolve));
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			active = false;
			queue.length = 0;
			cancelAttempt?.();
			releaseWaiters();
		},
	};
}
