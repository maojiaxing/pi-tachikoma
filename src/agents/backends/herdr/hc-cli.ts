/** The hc command line: one transport for every Core call, and its error classification. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isRecord } from "./protocol.ts";
import type { CoreRuntime } from "./run-state.ts";

const executeFile = promisify(execFile);

export function nativeBinding(): string {
	return JSON.stringify([process.env.HC_TERMINAL_ID, process.env.HC_TERMINAL_SOCKET || process.env.HC_SOCKET, process.env.HC_SESSION]);
}

export async function coreCommand(runtime: CoreRuntime, argumentsList: string[], signal?: AbortSignal): Promise<string> {
	if (!runtime.executable) {
		const environment = { ...runtime.environment, HC_SOCKET: runtime.environment.HC_TERMINAL_SOCKET || runtime.environment.HC_SOCKET };
		for (const candidate of ["hc", "herdr-core"]) {
			try {
				await executeFile(candidate, ["--version"], { env: environment, timeout: 3000, windowsHide: true });
				runtime.executable = candidate;
				break;
			} catch { /* Try the other installed CLI, never a different agent backend. */ }
		}
		if (!runtime.executable) throw new Error("Windows Core requires hc.exe or herdr-core.exe on PATH");
	}
	const environment = { ...runtime.environment, HC_SOCKET: runtime.environment.HC_TERMINAL_SOCKET || runtime.environment.HC_SOCKET };
	const result = await executeFile(runtime.executable, argumentsList, {
		env: environment, encoding: "utf8", timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true, signal,
	});
	return result.stdout;
}

export function missingTerminal(error: unknown): boolean {
	if (!isRecord(error) || typeof error.stderr !== "string") return false;
	try {
		const failure: unknown = JSON.parse(error.stderr);
		return isRecord(failure) && isRecord(failure.error) && failure.error.kind === "not_found";
	} catch { return false; }
}
