/**
 * Herdr Core transport for terminal labels and event subscriptions.
 * Primary: direct JSON-RPC over HC_TERMINAL_SOCKET / HC_SOCKET (Windows named pipe or Unix socket),
 * using one connection for RPC calls and one plain-mode connection for `events.subscribe`.
 * Fallback: `hc get` / `hc label` CLI when the socket is unavailable.
 */
import { execFile } from "node:child_process";
import { createConnection, type Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";

const executeFile = promisify(execFile);
const RPC_TIMEOUT_MS = 5_000;
const CLI_TIMEOUT_MS = 5_000;
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 5_000] as const;

export interface HerdrEndpoint {
	readonly terminalId: string;
	readonly socketPath?: string;
}

export interface HerdrSocketLike {
	write(chunk: string): boolean;
	destroy(): void;
	on(event: "connect", listener: () => void): unknown;
	on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
	on(event: "error", listener: (error: Error) => void): unknown;
	on(event: "close", listener: () => void): unknown;
	removeAllListeners?(): unknown;
}

export type HerdrLabelsListener = (labels: Record<string, string>, source: "snapshot" | "event") => void;

export interface HerdrTransport {
	readonly terminalId: string;
	getLabels(): Promise<Record<string, string> | undefined>;
	setLabels(patch: Readonly<Record<string, string>>): Promise<boolean>;
	subscribeLabels(onLabels: HerdrLabelsListener): () => void;
	dispose(): void;
}

export interface HerdrTransportOptions {
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly connectSocket?: (endpoint: string) => HerdrSocketLike;
	readonly execHc?: (args: string[], env: Readonly<Record<string, string | undefined>>) => Promise<string>;
	readonly rpcTimeoutMs?: number;
	readonly reconnectDelaysMs?: readonly number[];
}

export function resolveHerdrEndpoint(env: Readonly<Record<string, string | undefined>> = process.env): HerdrEndpoint | undefined {
	const terminalId = env.HC_TERMINAL_ID?.trim();
	if (!terminalId) return undefined;
	const socketPath = (env.HC_TERMINAL_SOCKET || env.HC_SOCKET)?.trim() || undefined;
	return { terminalId, socketPath };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractStringMap(value: unknown): Record<string, string> | undefined {
	if (!isRecord(value)) return undefined;
	const out: Record<string, string> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry === "string") out[key] = entry;
	}
	return out;
}

function extractTerminalLabels(terminals: unknown, terminalId: string): Record<string, string> | undefined {
	if (!Array.isArray(terminals)) return undefined;
	const matched = terminals.find((item) => isRecord(item) && item.address === terminalId) ?? (terminals.length === 1 ? terminals[0] : undefined);
	return isRecord(matched) ? extractStringMap(matched.labels) : undefined;
}

async function defaultExecHc(args: string[], env: Readonly<Record<string, string | undefined>>): Promise<string> {
	const mappedEnv: NodeJS.ProcessEnv = { ...env };
	const socket = env.HC_TERMINAL_SOCKET || env.HC_SOCKET;
	if (socket) mappedEnv.HC_SOCKET = socket;
	let lastError: unknown;
	for (const executable of ["hc", "herdr-core"] as const) {
		try {
			const result = await executeFile(executable, args, { env: mappedEnv, encoding: "utf8", timeout: CLI_TIMEOUT_MS, windowsHide: true });
			return result.stdout;
		} catch (error) {
			lastError = error;
			const code = isRecord(error) ? error.code : undefined;
			if (code !== "ENOENT") throw error;
		}
	}
	throw lastError ?? new Error("Herdr CLI not found");
}

function defaultConnectSocket(endpoint: string): HerdrSocketLike {
	const socket: Socket = createConnection(endpoint);
	socket.unref();
	return socket;
}

interface PendingRpc {
	readonly resolve: (value: unknown) => void;
	readonly reject: (error: Error) => void;
	readonly timer: ReturnType<typeof setTimeout>;
}

class HerdrJsonRpcConnection {
	private socket: HerdrSocketLike | undefined;
	private buffer = "";
	private decoder = new StringDecoder("utf8");
	private nextId = 0;
	private readyPromise: Promise<void> | undefined;
	private readonly pending = new Map<number, PendingRpc>();
	private readonly socketPath: string;
	private readonly connectSocket: (endpoint: string) => HerdrSocketLike;
	private readonly timeoutMs: number;
	private disposed = false;

	constructor(socketPath: string, connectSocket: (endpoint: string) => HerdrSocketLike, timeoutMs: number) {
		this.socketPath = socketPath;
		this.connectSocket = connectSocket;
		this.timeoutMs = timeoutMs;
	}

	async call(method: string, params: Record<string, unknown>): Promise<unknown> {
		if (this.disposed) throw new Error("Herdr transport disposed");
		await this.ensureReady();
		return this.sendRequest(method, params);
	}

	private ensureReady(): Promise<void> {
		if (this.readyPromise) return this.readyPromise;
		const ready = new Promise<void>((resolve, reject) => {
			let settled = false;
			const fail = (error: Error): void => {
				if (settled) return;
				settled = true;
				this.reset(error);
				reject(error);
			};
			let socket: HerdrSocketLike;
			try { socket = this.connectSocket(this.socketPath); }
			catch (error) { fail(error instanceof Error ? error : new Error(String(error))); return; }
			this.socket = socket;
			this.buffer = "";
			const connectTimer = setTimeout(() => fail(new Error("Herdr socket connect timeout")), this.timeoutMs);
			connectTimer.unref();
			socket.on("data", (chunk) => this.onData(chunk));
			socket.on("error", (error) => {
				clearTimeout(connectTimer);
				if (!settled) fail(error);
				else this.reset(error);
			});
			socket.on("close", () => {
				clearTimeout(connectTimer);
				const error = new Error("Herdr socket closed");
				if (!settled) fail(error);
				else this.reset(error);
			});
			socket.on("connect", () => {
				void this.sendRequest("hello", { generation: 1, framed: false }).then(() => {
					clearTimeout(connectTimer);
					if (!settled) { settled = true; resolve(); }
				}, (error: unknown) => {
					clearTimeout(connectTimer);
					fail(error instanceof Error ? error : new Error(String(error)));
				});
			});
		});
		this.readyPromise = ready;
		return ready;
	}

	private sendRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
		const socket = this.socket;
		if (!socket) return Promise.reject(new Error("Herdr socket not connected"));
		const id = ++this.nextId;
		return new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`Herdr RPC ${method} timed out`));
			}, this.timeoutMs);
			timer.unref();
			this.pending.set(id, { resolve, reject, timer });
			try {
				socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
			} catch (error) {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(error instanceof Error ? error : new Error(String(error)));
			}
		});
	}

	private onData(chunk: Buffer | string): void {
		this.buffer += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
		let newline = this.buffer.indexOf("\n");
		while (newline !== -1) {
			const line = this.buffer.slice(0, newline).trim();
			this.buffer = this.buffer.slice(newline + 1);
			if (line) this.handleLine(line);
			newline = this.buffer.indexOf("\n");
		}
	}

	private handleLine(line: string): void {
		let message: unknown;
		try { message = JSON.parse(line); }
		catch { return; }
		if (!isRecord(message) || typeof message.id !== "number") return;
		const waiter = this.pending.get(message.id);
		if (!waiter) return;
		this.pending.delete(message.id);
		clearTimeout(waiter.timer);
		if (isRecord(message.error)) {
			const msg = typeof message.error.message === "string" ? message.error.message : "Herdr RPC error";
			waiter.reject(new Error(msg));
		} else {
			waiter.resolve(message.result);
		}
	}

	reset(reason?: Error): void {
		const socket = this.socket;
		this.socket = undefined;
		this.readyPromise = undefined;
		this.buffer = "";
		this.decoder = new StringDecoder("utf8");
		if (socket) {
			try { socket.removeAllListeners?.(); } catch { /* ignore */ }
			try { socket.destroy(); } catch { /* ignore */ }
		}
		const error = reason ?? new Error("Herdr connection reset");
		for (const waiter of this.pending.values()) {
			clearTimeout(waiter.timer);
			waiter.reject(error);
		}
		this.pending.clear();
	}

	dispose(): void {
		this.disposed = true;
		this.reset(new Error("Herdr transport disposed"));
	}
}

export function createHerdrTransport(options: HerdrTransportOptions = {}): HerdrTransport | undefined {
	const env = options.env ?? process.env;
	const endpoint = resolveHerdrEndpoint(env);
	if (!endpoint) return undefined;
	const connectSocket = options.connectSocket ?? defaultConnectSocket;
	const execHc = options.execHc ?? defaultExecHc;
	const timeoutMs = options.rpcTimeoutMs ?? RPC_TIMEOUT_MS;
	const reconnectDelays = options.reconnectDelaysMs ?? RECONNECT_DELAYS_MS;
	const rpc = endpoint.socketPath ? new HerdrJsonRpcConnection(endpoint.socketPath, connectSocket, timeoutMs) : undefined;
	const subscriptions = new Set<() => void>();
	let disposed = false;

	async function rpcCallWithRetry(method: string, params: Record<string, unknown>): Promise<unknown> {
		if (!rpc) throw new Error("No Herdr socket path");
		try {
			return await rpc.call(method, params);
		} catch {
			rpc.reset();
			return rpc.call(method, params);
		}
	}

	return {
		terminalId: endpoint.terminalId,
		async getLabels(): Promise<Record<string, string> | undefined> {
			if (disposed) return undefined;
			if (rpc) {
				try {
					const result = await rpcCallWithRetry("terminal.get", { terminal: endpoint.terminalId });
					const labels = isRecord(result) ? extractStringMap(result.labels) : undefined;
					if (labels) return labels;
				} catch { /* Fall back to hc CLI below. */ }
			}
			try {
				const raw = await execHc(["get", endpoint.terminalId, "--json"], env);
				const parsed: unknown = JSON.parse(raw);
				return isRecord(parsed) ? extractStringMap(parsed.labels) : undefined;
			} catch {
				return undefined;
			}
		},
		async setLabels(patch: Readonly<Record<string, string>>): Promise<boolean> {
			if (disposed) return false;
			const entries = Object.entries(patch);
			if (entries.length === 0) return true;
			if (rpc) {
				try {
					await rpcCallWithRetry("terminal.label", { terminal: endpoint.terminalId, labels: patch });
					return true;
				} catch { /* Fall back to hc CLI below. */ }
			}
			try {
				const pairs = entries.map(([key, value]) => `${key}=${value}`);
				await execHc(["label", endpoint.terminalId, ...pairs], env);
				return true;
			} catch {
				return false;
			}
		},
		subscribeLabels(onLabels: HerdrLabelsListener): () => void {
			if (disposed || !endpoint.socketPath) return () => {};
			const socketPath = endpoint.socketPath;
			let active = true;
			let socket: HerdrSocketLike | undefined;
			let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
			let attempt = 0;

			const cleanupSocket = (): void => {
				const current = socket;
				socket = undefined;
				if (!current) return;
				try { current.removeAllListeners?.(); } catch { /* ignore */ }
				try { current.destroy(); } catch { /* ignore */ }
			};

			const scheduleReconnect = (): void => {
				if (!active || disposed || reconnectTimer) return;
				const delay = reconnectDelays[Math.min(attempt, reconnectDelays.length - 1)] ?? 5_000;
				attempt++;
				reconnectTimer = setTimeout(() => {
					reconnectTimer = undefined;
					connect();
				}, delay);
				reconnectTimer.unref();
			};

			const connect = (): void => {
				if (!active || disposed) return;
				cleanupSocket();
				let buffer = "";
				const decoder = new StringDecoder("utf8");
				let current: HerdrSocketLike;
				try { current = connectSocket(socketPath); }
				catch { scheduleReconnect(); return; }
				socket = current;

				const handleLine = (line: string): void => {
					let message: unknown;
					try { message = JSON.parse(line); }
					catch { return; }
					if (!isRecord(message)) return;
					// Response to hello (id=1) -> send events.subscribe (id=2).
					if (message.id === 1 && !message.error) {
						try {
							current.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "events.subscribe", params: { terminal: endpoint.terminalId } })}\n`);
						} catch {
							cleanupSocket();
							scheduleReconnect();
						}
						return;
					}
					// Response to events.subscribe (id=2) carries initial terminal snapshot.
					if (message.id === 2 && isRecord(message.result)) {
						attempt = 0;
						const labels = extractTerminalLabels(message.result.terminals, endpoint.terminalId);
						if (labels) onLabels(labels, "snapshot");
						return;
					}
					if (message.method === "event" && isRecord(message.params)) {
						if (message.params.type === "labels" && message.params.terminal === endpoint.terminalId && isRecord(message.params.data)) {
							const labels = extractStringMap(message.params.data.labels);
							if (labels) onLabels(labels, "event");
						}
						return;
					}
					if (message.method === "missed" && isRecord(message.params)) {
						const labels = extractTerminalLabels(message.params.terminals, endpoint.terminalId);
						if (labels) onLabels(labels, "snapshot");
					}
				};

				current.on("connect", () => {
					try {
						current.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1, framed: false } })}\n`);
					} catch {
						cleanupSocket();
						scheduleReconnect();
					}
				});
				current.on("data", (chunk) => {
					buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
					let newline = buffer.indexOf("\n");
					while (newline !== -1) {
						const line = buffer.slice(0, newline).trim();
						buffer = buffer.slice(newline + 1);
						if (line) handleLine(line);
						newline = buffer.indexOf("\n");
					}
				});
				current.on("error", () => {
					if (socket === current) cleanupSocket();
					scheduleReconnect();
				});
				current.on("close", () => {
					if (socket === current) cleanupSocket();
					scheduleReconnect();
				});
			};

			connect();
			const stop = (): void => {
				if (!active) return;
				active = false;
				subscriptions.delete(stop);
				if (reconnectTimer) clearTimeout(reconnectTimer);
				reconnectTimer = undefined;
				cleanupSocket();
			};
			subscriptions.add(stop);
			return stop;
		},
		dispose(): void {
			if (disposed) return;
			disposed = true;
			for (const stop of [...subscriptions]) stop();
			rpc?.dispose();
		},
	};
}
