/** Bash purpose-label normalization and explicitly owned local helper service, extracted from pi-claude-code-ui. */
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, release } from "node:os";
import { join } from "node:path";

export type BashIntentMode = "off" | "model" | "local";
export const BASH_INTENT_MODES: readonly BashIntentMode[] = ["off", "model", "local"];

/** true is the old model alias; only false/"off" disables labels. Unknown/unset means model. */
export function normalizeBashIntentMode(value: unknown, defaultMode: BashIntentMode = "model"): BashIntentMode {
	if (value === true || value === "model") return "model";
	if (value === "local") return "local";
	if (value === false || value === "off") return "off";
	return defaultMode;
}

export interface LocalIntentPlatform {
	platform?: string;
	arch?: string;
	release?: string;
	helperPath?: string;
}

/** A platform check only; importing this module does not touch the helper or cache. */
export function localIntentUnsupportedReason(platform: LocalIntentPlatform = {}): string | undefined {
	if (platform.helperPath ?? process.env.PI_CC_UI_INTENT_HELPER) return undefined;
	if ((platform.platform ?? process.platform) !== "darwin" || (platform.arch ?? process.arch) !== "arm64") {
		return "local labels need a Mac with Apple silicon";
	}
	const darwin = Number.parseInt((platform.release ?? release()).split(".")[0] ?? "0", 10);
	return darwin >= 25 ? undefined : "local labels need macOS 26 or newer";
}

/** Keep visible words while removing terminal controls, quotes, newlines, and a final period. */
export function cleanIntentLabel(raw: unknown): string {
	if (typeof raw !== "string") return "";
	let label = raw
		.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][\s\S]*?(?:\x07|\x1b\\)|[()][ -~]|[78=>])/g, "")
		.replace(/\x9b[0-?]*[ -/]*[@-~]|\x9d[\s\S]*?(?:\x07|\x9c)/g, "")
		.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "")
		.replace(/\.$/, "")
		.trim();
	const points = [...label];
	if (points.length > 96) label = `${points.slice(0, 95).join("")}…`;
	return label;
}

const HELPER_SOURCE = String.raw`// Labels shell commands with Apple's on-device model (FoundationModels, macOS 26+ on Apple
// silicon) for pi-cockpit's "bashIntent": "local" mode. The extension compiles this
// file on first use and keeps one helper per pi session; macOS loads the model when a label
// is requested and unloads it on its own after about a minute without requests.
//
// Protocol, one JSON object per line:
//   stdin:  {"id": 1, "command": "npm test"}
//   stdout: {"ready": true} once at start, or {"unavailable": "<reason>"} and exit,
//           then {"id": 1, "summary": "Run the test suite"} or {"id": 1, "error": "<reason>"}.
// The helper exits when stdin closes.

import Foundation
import FoundationModels

struct LabelRequest: Decodable {
	let id: Int
	let command: String
}

func emit(_ object: [String: Any]) {
	guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
	FileHandle.standardOutput.write(data + Data("\n".utf8))
}

let instructions = """
	You label shell commands for a terminal UI. Reply with only what the command does, \
	in at most eight words, starting with an imperative verb such as Run, Show, List, Find or Build. \
	No quotes, no command syntax, no final period.
	"""

@main
struct BashIntentHelper {
	static func main() async {
		let model = SystemLanguageModel.default
		guard case .available = model.availability else {
			emit(["unavailable": String(describing: model.availability)])
			return
		}
		emit(["ready": true])
		let decoder = JSONDecoder()
		while let line = readLine(strippingNewline: true) {
			guard let request = try? decoder.decode(LabelRequest.self, from: Data(line.utf8)) else { continue }
			// A fresh session per command, so earlier labels never leak into the next one.
			let session = LanguageModelSession(model: model, instructions: instructions)
			do {
				let options = GenerationOptions(sampling: .greedy, maximumResponseTokens: 24)
				let response = try await session.respond(to: "Command: \(request.command.prefix(2000))", options: options)
				emit(["id": request.id, "summary": response.content])
			} catch {
				emit(["id": request.id, "error": String(describing: error)])
			}
		}
	}
}
`;
const MAX_CACHE_ENTRIES = 2_000;
const MAX_PENDING = 20;
const MAX_WATCHED = 200;
const MODEL_SETTINGS_HINT = 'Set "bashIntent" to "model" or "off" in settings.json, then /reload.';

/** Minimal line-protocol process boundary. Inject a runner instead of requiring macOS in tests. */
export interface LocalIntentProcess {
	write(data: string): void;
	stop(): void;
}

export interface LocalIntentProcessEvents {
	data(chunk: string): void;
	error(error: Error): void;
	exit(code: number | null, signal: string | null): void;
}

export interface LocalIntentRunner {
	supportedReason(): string | undefined;
	start(events: LocalIntentProcessEvents): Promise<LocalIntentProcess>;
}

export interface LocalIntentOptions {
	runner?: LocalIntentRunner;
	cacheDirectory?: string;
}

export interface LocalIntents {
	configure(enabled: boolean, onProblem?: (message: string) => void): void;
	labelFor(command: string): string | undefined;
	/** Returns a row-specific unsubscribe; disposed rows must not be held by the helper. */
	watch(command: string, redraw: () => void): () => void;
	/** Only execution calls this; labelFor()/watch() never start a helper or request a label. */
	request(command: string): void;
	flushCache(): void;
	/** Stops the helper, clears pending requests/watchers/timers, and flushes completed labels. */
	dispose(): void;
}

function commandKey(command: string): string {
	return createHash("sha256").update(command).digest("hex").slice(0, 24);
}

function defaultCacheDirectory(): string {
	return process.env.PI_CC_UI_CACHE_DIR || join(homedir(), "Library", "Caches", "pi-claude-code-ui");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Session-owned state; no global helper, exit hook, filesystem access, or timer at creation/import. */
export function createLocalIntents(options: LocalIntentOptions = {}): LocalIntents {
	const directory = options.cacheDirectory ?? defaultCacheDirectory();
	const runner = options.runner ?? createMacOsIntentRunner({ cacheDirectory: directory });
	let enabled = false;
	let status: "idle" | "starting" | "ready" | "failed" = "idle";
	let child: LocalIntentProcess | undefined;
	let generation = 0;
	let buffer = "";
	let nextId = 1;
	let queue: string[] = [];
	const inFlight = new Map<number, string>();
	const labels = new Map<string, string>();
	const watchers = new Map<string, Set<() => void>>();
	let cacheLoaded = false;
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let onProblem: ((message: string) => void) | undefined;
	let reportedProblem = false;
	let crashes = 0;

	const stop = (): void => {
		generation++;
		const previous = child;
		child = undefined;
		buffer = "";
		try { previous?.stop(); } catch { /* already gone */ }
	};
	const flushCache = (): void => {
		if (saveTimer) clearTimeout(saveTimer);
		saveTimer = undefined;
		if (!cacheLoaded) return;
		const file = join(directory, "bash-intents.json");
		const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
		try {
			mkdirSync(directory, { recursive: true });
			writeFileSync(temporary, JSON.stringify({ version: 1, labels: Object.fromEntries(labels) }), { flag: "wx", mode: 0o600 });
			renameSync(temporary, file);
		} catch { /* cache is an optimization */ }
		finally { try { unlinkSync(temporary); } catch { /* renamed, or not created */ } }
	};
	const loadCache = (): void => {
		if (cacheLoaded) return;
		cacheLoaded = true;
		try {
			const raw: unknown = JSON.parse(readFileSync(join(directory, "bash-intents.json"), "utf8"));
			if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.labels)) return;
			for (const [key, value] of Object.entries(raw.labels)) {
				const label = cleanIntentLabel(value);
				if (/^[0-9a-f]{24}$/.test(key) && label) labels.set(key, label);
				while (labels.size > MAX_CACHE_ENTRIES) {
					const oldest = labels.keys().next().value;
					if (oldest !== undefined) labels.delete(oldest);
				}
			}
		} catch { /* no valid cache yet */ }
	};
	const fail = (message: string): void => {
		status = "failed";
		stop();
		queue = [];
		inFlight.clear();
		watchers.clear();
		if (reportedProblem) return;
		reportedProblem = true;
		try { onProblem?.(message); } catch { /* UI is gone */ }
	};
	const send = (command: string): void => {
		if (!child) return;
		const id = nextId++;
		inFlight.set(id, command);
		try { child.write(`${JSON.stringify({ id, command })}\n`); }
		catch { inFlight.delete(id); }
	};
	const drainQueue = (): void => {
		if (status !== "ready" || !child) return;
		const queued = queue;
		queue = [];
		for (const command of queued) send(command);
	};
	const deliver = (command: string, label: string): void => {
		const key = commandKey(command);
		labels.delete(key);
		labels.set(key, label);
		while (labels.size > MAX_CACHE_ENTRIES) {
			const oldest = labels.keys().next().value;
			if (oldest === undefined) break;
			labels.delete(oldest);
		}
		if (!saveTimer) {
			saveTimer = setTimeout(flushCache, 1_500);
			saveTimer.unref();
		}
		const callbacks = watchers.get(command);
		watchers.delete(command);
		for (const redraw of callbacks ?? []) {
			try { redraw(); } catch { /* row is gone */ }
		}
	};
	const onLine = (line: string): void => {
		let message: unknown;
		try { message = JSON.parse(line); } catch { return; }
		if (!isRecord(message)) return;
		if (message.ready === true) { status = "ready"; drainQueue(); return; }
		if (typeof message.unavailable === "string") {
			fail(`Local bash labels are off: Apple's on-device model is not available (${message.unavailable}). Turn on Apple Intelligence. ${MODEL_SETTINGS_HINT}`);
			return;
		}
		if (typeof message.id !== "number") return;
		const command = inFlight.get(message.id);
		if (command === undefined) return;
		inFlight.delete(message.id);
		const label = cleanIntentLabel(message.summary);
		if (label) deliver(command, label);
		else watchers.delete(command);
	};
	const start = async (): Promise<void> => {
		const unsupported = runner.supportedReason();
		if (unsupported) { fail(`Local bash labels are off: ${unsupported}. ${MODEL_SETTINGS_HINT}`); return; }
		status = "starting";
		const token = ++generation;
		const current = (): boolean => token === generation && enabled && status !== "failed";
		let started: LocalIntentProcess;
		try {
			started = await runner.start({
				data: (chunk) => {
					if (!current()) return;
					buffer += chunk;
					let newline = buffer.indexOf("\n");
					while (newline !== -1 && current()) {
						const line = buffer.slice(0, newline);
						buffer = buffer.slice(newline + 1);
						if (line.trim()) onLine(line);
						newline = buffer.indexOf("\n");
					}
				},
				error: (error) => {
					if (current()) fail(`Local bash labels are off: the helper failed (${error.message}). ${MODEL_SETTINGS_HINT}`);
				},
				exit: (code, signal) => {
					if (!current()) return;
					stop();
					inFlight.clear();
					if (++crashes >= 2) fail(`Local bash labels are off: the helper stopped (${signal ?? `exit ${code}`}). ${MODEL_SETTINGS_HINT}`);
					else status = "idle";
				},
			});
		} catch (error) {
			if (current()) fail(`Local bash labels are off: ${error instanceof Error ? error.message : String(error)}. ${MODEL_SETTINGS_HINT}`);
			return;
		}
		if (!current()) { try { started.stop(); } catch { /* disposed while compiling */ } return; }
		child = started;
		drainQueue(); // An injected runner may have sent ready before its promise resolved.
	};
	const labelFor = (command: string): string | undefined => {
		if (!command) return undefined;
		return labels.get(commandKey(command));
	};
	return {
		configure: (active, report) => {
			stop();
			flushCache();
			enabled = active;
			// Historical rows may ask for a cached label on their very first paint. Warm it
			// while binding the session, never in labelFor()/watch() on the render path.
			if (active) loadCache();
			status = "idle";
			queue = [];
			inFlight.clear();
			watchers.clear();
			onProblem = report;
			reportedProblem = false;
			crashes = 0;
		},
		labelFor,
		watch: (command, redraw) => {
			if (!enabled || status === "failed" || !command) return () => {};
			let callbacks = watchers.get(command);
			if (!callbacks) {
				if (watchers.size >= MAX_WATCHED) {
					const oldest = watchers.keys().next().value;
					if (oldest !== undefined) watchers.delete(oldest);
				}
				callbacks = new Set();
				watchers.set(command, callbacks);
			}
			callbacks.add(redraw);
			const subscribed = callbacks;
			return () => {
				subscribed.delete(redraw);
				if (subscribed.size === 0 && watchers.get(command) === subscribed) watchers.delete(command);
			};
		},
		request: (command) => {
			if (!enabled || status === "failed" || !command.trim() || labelFor(command) !== undefined) return;
			if ([...inFlight.values()].includes(command) || queue.includes(command)) return;
			if (status === "ready" && child) { send(command); return; }
			queue.push(command);
			if (queue.length > MAX_PENDING) queue.shift();
			if (status === "idle") void start();
		},
		flushCache,
		dispose: () => {
			enabled = false;
			stop();
			flushCache();
			status = "idle";
			queue = [];
			inFlight.clear();
			watchers.clear();
			onProblem = undefined;
		},
	};
}

export interface MacOsIntentRunnerOptions extends LocalIntentPlatform {
	cacheDirectory?: string;
}

/** Swift compilation and spawning happen only after an execution requests its first label. */
export function createMacOsIntentRunner(options: MacOsIntentRunnerOptions = {}): LocalIntentRunner {
	return {
		supportedReason: () => localIntentUnsupportedReason(options),
		start: async (events) => {
			const path = await helperPath(options);
			const child = spawn(path, [], { stdio: ["pipe", "pipe", "pipe"] });
			child.stdout.setEncoding("utf8");
			child.stdout.on("data", events.data);
			for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", events.error);
			child.stderr.resume();
			child.on("error", events.error);
			child.on("exit", events.exit);
			child.unref();
			for (const stream of [child.stdin, child.stdout, child.stderr]) {
				const unref = (stream as unknown as { unref?: () => void }).unref;
				if (typeof unref === "function") unref.call(stream);
			}
			return {
				write: (data) => { child.stdin.write(data); },
				stop: () => {
					child.stdout.off("data", events.data);
					child.off("exit", events.exit);
					// Leave the error listener installed: a late pipe error must not be unhandled.
					try { child.stdin.end(); } catch { /* pipe gone */ }
					try { child.kill(); } catch { /* process gone */ }
				},
			};
		},
	};
}

async function helperPath(options: MacOsIntentRunnerOptions): Promise<string> {
	const override = options.helperPath ?? process.env.PI_CC_UI_INTENT_HELPER;
	if (override) return override;
	const hash = createHash("sha256").update(HELPER_SOURCE).update(options.arch ?? process.arch).digest("hex").slice(0, 12);
	const directory = options.cacheDirectory ?? defaultCacheDirectory();
	const binary = join(directory, `bash-intent-helper-${hash}`);
	if (existsSync(binary)) return binary;
	mkdirSync(directory, { recursive: true });
	const source = join(directory, `bash-intent-helper-${hash}.swift`);
	writeFileSync(source, HELPER_SOURCE);
	const temporary = `${binary}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await new Promise<void>((resolve, reject) => {
			execFile("xcrun", ["swiftc", "-O", "-parse-as-library", "-suppress-warnings", "-target", "arm64-apple-macos26.0", source, "-o", temporary],
				{ timeout: 180_000 }, (error, _stdout, stderr) => {
					if (error) reject(new Error(`building the helper needs the Xcode command line tools (xcode-select --install). ${String(stderr || error.message).trim().split("\n").slice(-3).join(" ")}`));
					else resolve();
				});
		});
		renameSync(temporary, binary);
		return binary;
	} finally {
		try { unlinkSync(temporary); } catch { /* renamed, or not created */ }
	}
}
