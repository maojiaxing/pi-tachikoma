// Opt-in Windows diagnostic. No provider calls, Pi sessions, GUI changes or user-Core commands.
// node --experimental-strip-types scripts/check-herdr-startup-timing.mjs --run --user-core-pid <PID>
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { createTestHarness } from "../tests/support/harness.mts";
import { TERMINAL_OWNER_LABEL } from "../src/shared/legacy-names.ts";

const run = promisify(execFile);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const emit = (phase, fields) => console.log(JSON.stringify({ phase, ...fields }));
const argument = process.argv.indexOf("--user-core-pid");
const userPid = Number(argument < 0 ? NaN : process.argv[argument + 1]);
if (!process.argv.includes("--run") || !Number.isSafeInteger(userPid) || userPid <= 0 || process.platform !== "win32") {
	console.log("Windows only. Use --run --user-core-pid <existing Core PID>; its identity is checked using process metadata only.");
	process.exit(0);
}
// Reuse installed Pi peers through the test harness; no package installation or repository links.
const harness = createTestHarness();
const { cliFailure } = await import(pathToFileURL(join(harness.directory, "src/agents/backends/herdr/hc-cli.ts")).href);
const { startMonitor } = await import(pathToFileURL(join(harness.directory, "src/agents/backends/herdr/monitor.ts")).href);
const base = mkdtempSync(join(tmpdir(), "picm-startup-timing-"));
const session = `picm-timing-${randomUUID()}`;
const backslash = String.fromCharCode(92);
const socket = backslash.repeat(2) + "." + backslash + "pipe" + backslash + session;
function isolatedEnvironment(directory, selectedSession = session, selectedSocket = socket) {
	const env = { ...process.env };
	for (const key of Object.keys(env)) if (/^(?:HC_|HERDR_)/.test(key)) delete env[key];
	delete env.PI_CONTEXT_METER_CORE_CHILD;
	Object.assign(env, { HC_SESSION: selectedSession, HC_SOCKET: selectedSocket, HC_TERMINAL_SOCKET: selectedSocket });
	for (const key of ["APPDATA", "LOCALAPPDATA", "XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME"]) {
		env[key] = join(directory, key.toLowerCase());
		mkdirSync(env[key], { recursive: true });
	}
	return env;
}
const environment = isolatedEnvironment(base);
// Every hc call receives an explicit isolated endpoint and appdata; no fallback to the user's binding.
async function hc(args, timeout = 10_000, env = environment) {
	assert.ok(env.HC_SOCKET && env.HC_SOCKET === env.HC_TERMINAL_SOCKET && env.HC_SESSION && env.APPDATA.startsWith(base));
	return (await run("hc", args, { env, timeout, encoding: "utf8", windowsHide: true, maxBuffer: 1024 * 1024 })).stdout;
}
async function userIdentity() {
	const command = `$p = Get-Process -Id ${userPid} -ErrorAction Stop; [pscustomobject]@{ pid=$p.Id; name=$p.ProcessName; started=$p.StartTime.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress`;
	const value = JSON.parse((await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { timeout: 10_000, encoding: "utf8", windowsHide: true })).stdout);
	assert.ok(["hc", "herdr-core"].includes(value.name), "the supplied user PID must identify Core");
	return value;
}
async function until(condition, label, budget = 10_000) {
	const deadline = performance.now() + budget;
	while (!condition()) {
		assert.ok(performance.now() < deadline, `timed out waiting for ${label}`);
		await sleep(40);
	}
}
const summary = (samples) => {
	const sorted = samples.filter(Number.isFinite).sort((a, b) => a - b);
	return { count: samples.length, observed: sorted.length, minMs: sorted[0] ?? null, medianMs: sorted[Math.floor(sorted.length / 2)] ?? null, maxMs: sorted.at(-1) ?? null };
};
const fixture = join(base, "controlled-child.mjs");
writeFileSync(fixture, `import { writeFileSync, renameSync } from 'node:fs';
const [file, activity, id, heartbeatDelay, activeDelay] = process.argv.slice(2);
const data = { enteredAt: Date.now() };
const write = (path, value) => { writeFileSync(path + '.tmp', JSON.stringify(value)); renameSync(path + '.tmp', path); };
write(file, data);
setTimeout(() => {
 data.heartbeatAt = Date.now();
 write(activity, { version: 1, id, phase: 'starting', updatedAt: data.heartbeatAt, firstHeartbeatAt: data.heartbeatAt });
 write(file, data);
 setTimeout(() => {
  data.firstActiveAt = Date.now();
  write(activity, { version: 1, id, phase: 'active', updatedAt: data.firstActiveAt, firstHeartbeatAt: data.heartbeatAt, firstActiveAt: data.firstActiveAt });
  write(file, data);
 }, Number(activeDelay));
}, Number(heartbeatDelay));
setTimeout(() => {}, Number(heartbeatDelay) + Number(activeDelay) + 6000);
`);
const records = [];
const readMarker = (path) => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
async function launch(name, { killAfter, heartbeatDelay = 0, activeDelay = 0, monitor = false } = {}) {
	const id = randomUUID();
	const directory = join(base, name);
	mkdirSync(directory);
	const marker = join(directory, "marker.json");
	const activityFile = join(directory, "activity.json");
	// Both origins belong to this invocation; parallel dispatch never shares mutable timing state.
	const startedAt = Date.now();
	const monotonicStart = performance.now();
	const sample = { name, startedAt, killAfterMs: killAfter ?? null, heartbeatDelayMs: heartbeatDelay, activeDelayMs: activeDelay };
	records.push({ name, id });
	try {
		await hc(["run", "--json", "--bg", "--no-parent", "--no-notify", "--name", name,
			"--label", `${TERMINAL_OWNER_LABEL}=${id}`, "--label", `timing_owner=${session}`, "--",
			process.execPath, fixture, marker, activityFile, id, String(heartbeatDelay), String(activeDelay)], killAfter ?? 10_000);
		sample.dispatchOutcome = "acknowledged";
	} catch (error) {
		sample.dispatchOutcome = "unconfirmed";
		sample.failure = cliFailure(error);
	}
	sample.dispatchMs = Math.round(performance.now() - monotonicStart);
	let terminal;
	try {
		terminal = JSON.parse(await hc(["get", name, "--json"]));
		assert.equal(terminal.labels?.[TERMINAL_OWNER_LABEL], id);
		assert.equal(terminal.labels?.timing_owner, session);
		sample.ownedMatchMs = Math.round(performance.now() - monotonicStart);
		sample.terminalState = terminal.state;
	} catch (error) {
		if (cliFailure(error).stderrKind !== "not_found") throw error;
		sample.terminalState = "absent";
	}
	if (monitor && terminal) {
		const startup = { version: 1, id, startedAt, cliCached: true };
		const ownedRun = { launch: { id, taskFile: join(directory, "task.md"), activityFile, resultFile: join(directory, "result.json") },
			resourceName: name, status: "starting", cancelled: false, startup };
		const runtime = { id: session, binding: socket, environment, executable: "hc", deliver: false, runs: new Map([[id, ownedRun]]) };
		startMonitor(runtime, ownedRun);
		try {
			await until(() => startup.ownedMatchAt !== undefined, "owned match");
			assert.equal(ownedRun.status, "starting");
			await until(() => startup.heartbeatAt !== undefined, "delayed heartbeat");
			assert.equal(ownedRun.status, "starting", "heartbeat alone must not imply active");
			await until(() => startup.firstActiveAt !== undefined, "delayed activity");
			assert.equal(ownedRun.status, "active");
			sample.startup = startup;
		} finally {
			ownedRun.monitorGeneration = (ownedRun.monitorGeneration ?? 0) + 1;
			clearTimeout(ownedRun.timer);
			runtime.runs.clear();
		}
	} else if (terminal) await until(() => readMarker(marker)?.firstActiveAt !== undefined, "child activity");
	else {
		// A killed client can be acknowledged later; observe once more without redispatching.
		await sleep(1500);
		try {
			terminal = JSON.parse(await hc(["get", name, "--json"]));
			assert.equal(terminal.labels?.[TERMINAL_OWNER_LABEL], id);
			assert.equal(terminal.labels?.timing_owner, session);
			sample.terminalState = terminal.state;
			sample.ownedMatchMs = Math.round(performance.now() - monotonicStart);
			await until(() => readMarker(marker)?.firstActiveAt !== undefined, "late child activity");
		} catch (error) { if (cliFailure(error).stderrKind !== "not_found") throw error; }
	}
	const times = readMarker(marker);
	for (const [key, field] of [["enteredMs", "enteredAt"], ["heartbeatMs", "heartbeatAt"], ["firstActiveMs", "firstActiveAt"]]) {
		sample[key] = times?.[field] === undefined ? null : times[field] - startedAt;
		if (sample[key] !== null) assert.ok(sample[key] >= 0 && sample[key] < 30_000, "per-launch timestamp must be plausible");
	}
	emit("launch", sample);
	return sample;
}
const userBefore = await userIdentity();
writeFileSync(join(base, "ownership.json"), JSON.stringify({ session, socket, userBefore }));
emit("isolation", { directory: base, userCorePid: userBefore.pid, detectionBudgetMs: 3000, operationBudgetMs: 10_000 });
let coreAttempted = false;
try {
	const first = [];
	// Fresh profile/socket means a fresh diagnostic context, not a flushed Windows executable cache.
	for (let index = 0; index < 3; index++) {
		const env = isolatedEnvironment(join(base, `fresh-${index}`), `${session}-fresh-${index}`, `${socket}-fresh-${index}`);
		const start = performance.now();
		try { await hc(["--version"], 3000, env); first.push({ elapsedMs: Math.round(performance.now() - start) }); }
		catch (error) { first.push({ elapsedMs: Math.round(performance.now() - start), failure: cliFailure(error) }); }
	}
	emit("detection-fresh-profile", { samples: first, osCacheCold: false });
	coreAttempted = true;
	const coreStart = performance.now();
	const core = JSON.parse(await hc(["server", "start", "--json"]));
	assert.notEqual(core.pid, userPid);
	emit("isolated-core-start", { elapsedMs: Math.round(performance.now() - coreStart), pid: core.pid });
	const warm = [];
	for (let index = 0; index < 6; index++) {
		const start = performance.now();
		try { await hc(["--version"], 3000); warm.push({ elapsedMs: Math.round(performance.now() - start) }); }
		catch (error) { warm.push({ elapsedMs: Math.round(performance.now() - start), failure: cliFailure(error) }); }
	}
	emit("detection-warm", { samples: warm });
	const sequential = [];
	for (let index = 0; index < 4; index++) sequential.push(await launch(`seq-${index}`));
	for (const [width, samples] of [[1, sequential], [4, await Promise.all(Array.from({ length: 4 }, (_, index) => launch(`par4-${index}`)))],
		[8, await Promise.all(Array.from({ length: 8 }, (_, index) => launch(`par8-${index}`)))]]) {
		emit("launch-summary", { width, dispatch: summary(samples.map((sample) => sample.dispatchMs)), entered: summary(samples.map((sample) => sample.enteredMs)),
			ownedMatch: summary(samples.map((sample) => sample.ownedMatchMs)), heartbeat: summary(samples.map((sample) => sample.heartbeatMs)), firstActive: summary(samples.map((sample) => sample.firstActiveMs)) });
	}
	await launch("controlled-delay", { heartbeatDelay: 2200, activeDelay: 2200, monitor: true });
	for (const killAfter of [30, 80, 150, 250, 400, 600]) await launch(`cut-${killAfter}`, { killAfter });
} catch (error) {
	process.exitCode = 1;
	emit("diagnostic-failed", { failure: cliFailure(error), assertion: error?.code === "ERR_ASSERTION" });
} finally {
	try {
		if (coreAttempted) {
			try {
				for (const owned of records) {
					try {
						const terminal = JSON.parse(await hc(["get", owned.name, "--json"]));
						assert.equal(terminal.labels?.[TERMINAL_OWNER_LABEL], owned.id);
						assert.equal(terminal.labels?.timing_owner, session);
						if (terminal.state === "live") await hc(["kill", terminal.address]);
					} catch (error) { if (cliFailure(error).stderrKind !== "not_found") throw error; }
				}
			} finally {
				const stopped = JSON.parse(await hc(["server", "stop", "--json"]));
				emit("isolated-core-stop", { stopped: stopped.stopped === true });
			}
		}
	} catch (error) { process.exitCode = 1; emit("cleanup-failed", { failure: cliFailure(error) }); }
	finally {
		try {
			const userAfter = await userIdentity();
			const unchanged = JSON.stringify(userBefore) === JSON.stringify(userAfter);
			emit("user-core-safety", { beforePid: userBefore.pid, afterPid: userAfter.pid, unchanged });
			assert.ok(unchanged, "user Core PID/start-time must remain unchanged");
		} finally { harness.dispose(); }
	}
}
