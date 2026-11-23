/** A terminal is controlled only after its launch id and ownership label match the tracked run. */
import { coreCommand } from "./hc-cli.ts";
import { isRecord } from "./protocol.ts";
import type { CoreRun, CoreRuntime, CoreTerminal } from "./run-state.ts";
import { TERMINAL_OWNER_LABEL } from "../../../shared/legacy-names.ts";

export async function ownedTerminal(runtime: CoreRuntime, run: CoreRun): Promise<CoreTerminal> {
	const value: unknown = JSON.parse(await coreCommand(runtime, ["get", run.terminal ?? run.resourceName, "--json"]));
	if (!isRecord(value) || typeof value.address !== "string" || !/^t[0-9a-z]+$/.test(value.address)
		|| (value.state !== "live" && value.state !== "finished")
		|| !isRecord(value.labels) || value.labels[TERMINAL_OWNER_LABEL] !== run.launch.id
		|| (run.terminal !== undefined && value.address !== run.terminal)) {
		throw new Error("Core terminal ownership changed; refusing to control an unrelated terminal");
	}
	run.terminal = value.address;
	return { address: value.address, state: value.state, exitCode: typeof value.exit_code === "number" ? value.exit_code : undefined };
}

export function resolveTarget(runtime: CoreRuntime, parameters: { id?: string; name?: string }): CoreRun {
	if (parameters.id) {
		const run = runtime.runs.get(parameters.id);
		if (!run) throw new Error(`No owned Core child with id ${parameters.id}`);
		return run;
	}
	const matches = [...runtime.runs.values()].filter((run) => run.launch.name === parameters.name);
	if (matches.length !== 1) throw new Error("Provide an owned Core child id or an exact, unambiguous name");
	return matches[0];
}
