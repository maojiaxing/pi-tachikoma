/** The hc command line: one transport for every Core call, and its error classification. */
import { execFile } from "node:child_process";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { isRecord, type HerdrCliDetection, type HerdrCliFailure } from "./protocol.ts";
import type { HerdrRuntime } from "./run-state.ts";

const executeFile = promisify(execFile);

export function nativeBinding(): string {
	return JSON.stringify([process.env.HC_TERMINAL_ID, process.env.HC_TERMINAL_SOCKET || process.env.HC_SOCKET, process.env.HC_SESSION]);
}

/** Do not retain execFile.message, argv or raw stderr: they can contain the task or credentials. */
export function cliFailure(error: unknown): HerdrCliFailure {
	if (error instanceof HcCommandError) return error.diagnostic;
	const value = isRecord(error) ? error : {};
	const code = typeof value.code === "number" && Number.isFinite(value.code) ? value.code
		: typeof value.code === "string" && /^(?:E[A-Z0-9_]{1,30}|ABORT_ERR)$/.test(value.code) ? value.code : undefined;
	const signal = typeof value.signal === "string" && ["SIGTERM", "SIGKILL", "SIGINT", "SIGABRT"].includes(value.signal) ? value.signal : undefined;
	let stderrKind: HerdrCliFailure["stderrKind"];
	if (typeof value.stderr === "string") {
		try {
			const parsed: unknown = JSON.parse(value.stderr);
			if (isRecord(parsed) && isRecord(parsed.error) && parsed.error.kind === "not_found") stderrKind = "not_found";
		} catch { /* Only recognized structured fields are safe to retain. */ }
	}
	const kind = code === "ABORT_ERR" ? "aborted" : code === "ENOENT" ? "not_found"
		: code === "ETIMEDOUT" || (value.killed === true && (signal === "SIGTERM" || signal === "SIGKILL")) ? "timeout" : "other";
	return { kind, code, signal, stderrKind, stderrPresent: typeof value.stderr === "string" && value.stderr.length > 0 };
}

class HcCommandError extends Error {
	readonly diagnostic: HerdrCliFailure;
	constructor(operation: string, diagnostic: HerdrCliFailure) {
		super(`Core CLI ${operation} failed (${diagnostic.kind}${diagnostic.code !== undefined ? `, ${diagnostic.code}` : ""})`);
		this.diagnostic = diagnostic;
	}
}

export async function runHc(runtime: HerdrRuntime, argumentsList: string[], signal?: AbortSignal): Promise<string> {
	const environment = { ...runtime.environment, HC_SOCKET: runtime.environment.HC_TERMINAL_SOCKET || runtime.environment.HC_SOCKET };
	if (!runtime.executable) {
		const started = performance.now();
		const detection: HerdrCliDetection = { startedAt: Date.now(), elapsedMs: 0, attempts: [] };
		for (const candidate of ["hc", "herdr-core"] as const) {
			const attemptStarted = performance.now();
			try {
				await executeFile(candidate, ["--version"], { env: environment, timeout: 3000, windowsHide: true });
				detection.attempts.push({ candidate, elapsedMs: Math.round(performance.now() - attemptStarted) });
				runtime.executable = candidate;
				break;
			} catch (error) {
				detection.attempts.push({ candidate, elapsedMs: Math.round(performance.now() - attemptStarted), failure: cliFailure(error) });
			}
		}
		detection.elapsedMs = Math.round(performance.now() - started);
		runtime.cliDetection = detection;
		if (!runtime.executable) {
			if (detection.attempts.every((attempt) => attempt.failure?.kind === "not_found")) throw new Error("Core CLI not found on PATH (hc.exe, herdr-core.exe)");
			throw new Error(`Core CLI detection failed: ${detection.attempts.map((attempt) => `${attempt.candidate} ${attempt.failure?.kind}${attempt.failure?.code !== undefined ? ` (${attempt.failure.code})` : ""} after ${attempt.elapsedMs} ms`).join("; ")}`);
		}
	}
	try {
		const result = await executeFile(runtime.executable, argumentsList, {
			env: environment, encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true, signal,
		});
		return result.stdout;
	} catch (error) {
		// All callers receive a bounded diagnostic; the error's command line is never exposed.
		const operation = ["ls", "get", "run", "kill", "rm", "read", "keys"].includes(argumentsList[0]) ? argumentsList[0] : "operation";
		throw new HcCommandError(operation, cliFailure(error));
	}
}

export function missingTerminal(error: unknown): boolean {
	return cliFailure(error).stderrKind === "not_found";
}
