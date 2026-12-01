/** Presentation of Herdr agents. The sidebar tree comes from Core's parent links; this side only asks Herdr to show a terminal. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AgentPresenter, ViewTarget } from "../../contracts.ts";
import { suiteStateFor } from "../../core/registry.ts";

const executeFile = promisify(execFile);
const APP_COMMAND_TIMEOUT_MS = 5000;

function appExecutable(environment: NodeJS.ProcessEnv): string | undefined {
	const installed = join(environment.LOCALAPPDATA ?? "", "Programs", "herdr-app", "herdr-app.exe");
	return environment.LOCALAPPDATA && existsSync(installed) ? installed : undefined;
}

function terminalOf(context: ExtensionContext, agentId: string): string | undefined {
	const handle: unknown = suiteStateFor(context.sessionManager.getSessionId()).handles.get(agentId);
	return handle !== null && typeof handle === "object" && "terminalAddress" in handle && typeof handle.terminalAddress === "string" ? handle.terminalAddress : undefined;
}

async function openExternalPanel(terminal: string): Promise<boolean> {
	const executable = appExecutable(process.env);
	if (!executable) return false;
	await executeFile(executable, ["do", `cockpit-agents.panel:${terminal}`], { timeout: APP_COMMAND_TIMEOUT_MS, windowsHide: true });
	return true;
}

export function createHerdrPresenter(openPanel: (terminal: string) => Promise<boolean> = openExternalPanel): AgentPresenter {
	return {
		backend: "herdr",
		// The external desktop plugin owns the sidebar, panes and layout lifecycle.
		update() {},
		async open(target: ViewTarget, _snapshot, _actions, context: ExtensionContext): Promise<boolean> {
			if (!("agent" in target)) return false;
			const terminal = terminalOf(context, target.agent);
			if (!terminal) return false;
			try { return await openPanel(terminal); } catch { return false; }
		},
		dispose() {},
	};
}
