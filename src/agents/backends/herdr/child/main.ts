/** Run the installed Pi directly in Core's terminal; no shell or PATH-based Pi lookup. */
import { pathToFileURL } from "node:url";
import { readLaunch, redactDiagnostic, writeArtifact } from "../protocol.ts";
import { readCoreBootstrap } from "../credential-bootstrap.ts";

const metadataPath = process.argv[2];
if (!metadataPath) throw new Error("Missing Core child launch artifact");
const launch = readLaunch(metadataPath);
try {
	process.chdir(launch.cwd);
	if (!launch.bootstrapSocket) throw new Error("Core child requires a caller bootstrap channel");
	const bootstrap = await readCoreBootstrap(launch.bootstrapSocket, launch.id);
	// Keep Core's new terminal binding, but discard agent/session ownership inherited from its service.
	for (const name of Object.keys(process.env)) {
		if (/^(?:HERDR_|PI_CONTEXT_METER_CORE_|PI_SESSION_|PI_SUBAGENT_|PI_DENY_TOOLS$|PI_HERDR_AGENTS_SESSION$|PI_LAUNCH_SESSION_ENV$|PI_ENTRYPOINT$|PI_RUNTIMES$|PI_PROVIDER$|PI_MODEL$|PI_REASONING_LEVEL$)/i.test(name)) delete process.env[name];
	}
	Object.assign(process.env, bootstrap.environment);
	if (bootstrap.runtimeAuth) process.env.PI_CONTEXT_METER_CORE_RUNTIME_AUTH = JSON.stringify(bootstrap.runtimeAuth);
	process.env.PI_CODING_AGENT_DIR = launch.agentDir;
	process.env.PI_CONTEXT_METER_CORE_CHILD = metadataPath;
	const argumentsList = [
		"--session", launch.sessionFile, "--name", launch.name, "--model", launch.model, "--thinking", launch.thinking,
		"--tools", launch.tools.join(","),
		launch.projectTrusted ? "--approve" : "--no-approve",
		"-e", launch.childExtensionPath,
	];
	// Use Pi's native runtime override after bootstrap, not provider config (stored auth wins over config).
	// This is only the in-memory CLI input; neither Core's launch argv nor artifacts contain the key.
	if (bootstrap.runtimeAuth) argumentsList.push("--api-key", bootstrap.runtimeAuth.apiKey);
	if (launch.systemPromptFile) argumentsList.push("--append-system-prompt", launch.systemPromptFile);
	argumentsList.push(`@${launch.taskFile}`);
	process.argv = [process.execPath, launch.cliPath, ...argumentsList];
	await import(pathToFileURL(launch.cliPath).href);
} catch (error) {
	writeArtifact(launch.resultFile, {
		version: 1, id: launch.id, status: "failed",
		summary: redactDiagnostic(error instanceof Error ? error.message : String(error)),
	});
	process.exitCode = 1;
}
