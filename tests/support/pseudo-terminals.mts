/**
 * The real Pi CLI in pseudo-terminals of a disposable Herdr Core, for checks that need a terminal UI.
 * The Core has its own session, socket and state directories; the user's Core is only asked for its PID.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const executeFile = promisify(execFile);
/** Names Core gives a terminal's program. Pi must not see them, or it would take itself for a Herdr parent. */
const CORE_VARIABLES = ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET", "HC_SESSION", "HERDR_ENV"];

export interface PseudoTerminals {
	/** Starts the Pi CLI with these arguments in a new terminal of that name. */
	start(name: string, argumentsList: string[]): Promise<void>;
	/** Screen plus history (300 lines by default); pass 0 to assert on the visible frame only. */
	screen(name: string, historyLines?: number): Promise<string>;
	/** Pastes the text and presses Enter. */
	send(name: string, text: string): Promise<void>;
	/** Presses keys by name: `down`, `enter`, `esc`, `ctrl+c`, `x`. */
	keys(name: string, ...keys: string[]): Promise<void>;
	/** Ends the owned terminals and the disposable Core, and checks that the user's Core is the one it was. */
	dispose(): Promise<void>;
	/** PID of the user's own Core, when one runs. */
	originalCorePid: number | undefined;
}

export interface PseudoTerminalOptions {
	/** An existing directory for the Core's state and the launcher. */
	directory: string;
	cliPath: string;
	cwd: string;
	/** Optional environment for the owned Core and its descendants. The original Core is only queried for its PID. */
	coreEnvironment?: NodeJS.ProcessEnv;
	/** Set for Pi inside each terminal, whatever environment Core passes on. */
	environment: Record<string, string>;
}

/** Undefined where no pseudo-terminal can be had: off Windows, or without the `hc` command. */
export async function createPseudoTerminals(options: PseudoTerminalOptions): Promise<PseudoTerminals | undefined> {
	const sessionName = `picm-term-${randomUUID().slice(0, 8)}`;
	const userEnvironment = { ...process.env };
	const environment: NodeJS.ProcessEnv = { ...(options.coreEnvironment ?? process.env), HC_SESSION: sessionName, HC_SOCKET: String.raw`\\.\pipe` + "\\" + sessionName + ".sock" };
	for (const name of ["HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SCOPE", "HC_RUNTIME"]) delete environment[name];
	const hc = async (argumentsList: string[], selected = environment): Promise<string> =>
		(await executeFile("hc", argumentsList, { env: selected, timeout: 15_000, encoding: "utf8", windowsHide: true })).stdout;
	if (process.platform !== "win32" || !(await hc(["--version"], userEnvironment).then(() => true, () => false))) return undefined;
	for (const name of ["APPDATA", "LOCALAPPDATA", "XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"]) {
		environment[name] = join(options.directory, "core", name.toLowerCase());
		mkdirSync(environment[name]!, { recursive: true });
	}
	const corePid = (selected: NodeJS.ProcessEnv): Promise<number | undefined> => hc(["server", "status", "--json"], selected).then((status) => JSON.parse(status).pid, () => undefined);
	const originalCorePid = await corePid(userEnvironment);
	assert.equal(await corePid(environment), undefined, "the disposable Core's endpoint must not exist yet");
	const isolatedPid: number = JSON.parse(await hc(["server", "start", "--json"])).pid;
	assert.notEqual(isolatedPid, originalCorePid);
	const launcher = join(options.directory, "terminal-pi.mjs");
	writeFileSync(launcher, [
		`Object.assign(process.env, ${JSON.stringify(options.environment)});`,
		`for (const name of ${JSON.stringify(CORE_VARIABLES)}) delete process.env[name];`,
		`process.argv = [process.argv[0], ${JSON.stringify(options.cliPath)}, ...process.argv.slice(2)];`,
		`await import(${JSON.stringify(pathToFileURL(options.cliPath).href)});`,
	].join("\n"));
	return {
		originalCorePid,
		async start(name, argumentsList) {
			await hc(["run", "--json", "--bg", "--no-parent", "--no-notify", "--name", name, "--cwd", options.cwd, "--label", `picm_check_owner=${sessionName}`,
				"--", process.execPath, launcher, ...argumentsList]);
		},
		screen: (name, historyLines = 300) => hc(["read", name, "--lines", String(historyLines)]),
		async send(name, text) { await hc(["send", name, text]); },
		async keys(name, ...keys) { await hc(["keys", name, ...keys]); },
		async dispose() {
			assert.equal(await corePid(environment), isolatedPid, "refuse cleanup when the disposable Core's identity changed");
			for (const item of JSON.parse(await hc(["ls", "--all", "--json"])).terminals) {
				const record = JSON.parse(await hc(["get", item.address, "--json"]));
				assert.equal(record.labels.picm_check_owner, sessionName, "refuse an unrelated terminal");
				if (record.state === "live") await hc(["kill", record.address]);
				await hc(["rm", record.address]);
			}
			await hc(["server", "stop", "--json"]);
			assert.equal(await corePid(userEnvironment), originalCorePid, "the user's Core must not change");
		},
	};
}

/** Waits until the condition holds. On a timeout the error carries what `describe` returns, such as a screen. */
export async function waitUntil(condition: () => boolean | Promise<boolean>, description: string, timeoutMs = 30_000, describe?: () => Promise<string>): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}${describe ? `\n${await describe()}` : ""}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}
