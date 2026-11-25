/** A disposable Windows Core. Every hc command is pinned to its private endpoint and state. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const executeFile = promisify(execFile);
export async function isolatedCore(directory: string) {
	assert.equal(process.platform, "win32", "Herdr acceptance is implemented only on Windows");
	const session = `picm-acceptance-${randomUUID().slice(0, 8)}`;
	const socket = String.raw`\\.\pipe` + "\\" + session + ".sock";
	const environment: NodeJS.ProcessEnv = { ...process.env };
	delete environment.PI_CONTEXT_METER_CORE_CHILD;
	for (const key of Object.keys(environment)) if (/^(HC_|HERDR_)/.test(key)) delete environment[key];
	Object.assign(environment, { HC_SESSION: session, HC_SOCKET: socket });
	for (const key of ["APPDATA", "LOCALAPPDATA", "XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "HERDR_APP_HOME"]) {
		environment[key] = join(directory, "core", key.toLowerCase());
		mkdirSync(environment[key]!, { recursive: true });
	}
	const rawHc = async (args: string[]) => (await executeFile("hc", args, { env: environment, timeout: 30_000, encoding: "utf8", windowsHide: true })).stdout;
	let ownerPid: number | undefined;
	const hc = async (args: string[]) => {
		if (ownerPid !== undefined) {
			const current = JSON.parse(await rawHc(["server", "status", "--json"]));
			assert.equal(current.pid, ownerPid, "private Core identity changed; refuse command");
		}
		return rawHc(args);
	};
	const json = async (args: string[]) => { const split = args.indexOf("--"); return JSON.parse(await hc(split < 0 ? [...args, "--json"] : [...args.slice(0, split), "--json", ...args.slice(split)])); };
	assert.equal(await json(["server", "status"]).then(() => true, () => false), false, "private endpoint must be unused");
	const started = await json(["server", "start"]);
	const pid: number = started.pid;
	assert.ok(Number.isInteger(pid) && pid > 0, "private Core must return an owned PID");
	ownerPid = pid;
	assert.equal((await json(["server", "status"])).pid, pid, "started Core identity must match");
	writeFileSync(join(directory, "core-ownership.json"), JSON.stringify({ session, socket, pid }, null, 2));
	let disposed = false;
	return {
		environment, session, socket, pid, hc, json,
		async dispose() {
			if (disposed) return;
			assert.equal((await json(["server", "status"])).pid, pid, "private Core identity changed; refuse cleanup");
			const terminals = (await json(["ls", "--all"])).terminals;
			for (const terminal of terminals) {
				const record = await json(["get", terminal.address]);
				if (record.state === "live") await hc(["kill", record.address]);
				await hc(["rm", record.address]);
			}
			await json(["server", "stop"]);
			disposed = true;
			writeFileSync(join(directory, "core-cleanup.json"), JSON.stringify({ pid, stopped: true, terminals: terminals.length }));
		},
	};
}
