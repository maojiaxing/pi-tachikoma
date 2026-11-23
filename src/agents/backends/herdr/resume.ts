/** A stored child session may be reopened only by its owner, after its last process is known to have exited. */
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { missingTerminal } from "./hc-cli.ts";
import { readLaunch, readOutcome, type HerdrLaunch } from "./protocol.ts";
import { runtimes, type HerdrRun, type HerdrRuntime } from "./run-state.ts";
import { ownedTerminal } from "./terminal-ownership.ts";

export async function readResumableLaunch(runtime: HerdrRuntime, cwd: string, requestedSessionPath: string): Promise<HerdrLaunch> {
	const sessionPath = realpathSync(resolve(cwd, requestedSessionPath.replace(/^@/, "")));
	const previous = readLaunch(`${sessionPath}.core.json`);
	if (realpathSync(previous.sessionFile) !== sessionPath || previous.ownerSessionId !== runtime.id || previous.binding !== runtime.binding || !previous.resourceName) {
		throw new Error("Session is not owned by this Pi parent and Core binding");
	}
	if (existsSync(`${sessionPath}.core.lock`) || [...runtimes.values()].some((owner) => [...owner.runs.values()].some((run) => run.launch.sessionFile === sessionPath && !run.outcome))) {
		throw new Error("Cannot resume a Core child until its previous process exit is confirmed");
	}
	const previousRun: HerdrRun = { launch: previous, resourceName: previous.resourceName, status: "checking", cancelled: false };
	try {
		if ((await ownedTerminal(runtime, previousRun)).state !== "finished") throw new Error("Cannot resume a Core child while its previous terminal is live");
	} catch (error) { if (!missingTerminal(error)) throw error; }
	if (!readOutcome(previous.resultFile, previous.id)?.exitConfirmed) throw new Error("Stored Core child has no confirmed terminal outcome");
	return previous;
}
