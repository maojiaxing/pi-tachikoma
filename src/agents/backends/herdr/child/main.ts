/** Run the installed Pi directly in Core's terminal; no shell or PATH-based Pi lookup. */
import { pathToFileURL } from "node:url";
import { sessionToolAllowlist } from "../../../domain/mcp-access.ts";
import { readLaunch, redactDiagnostic, writeArtifact } from "../protocol.ts";
import { readCredentialBootstrap } from "../credential-bootstrap.ts";
import { CHILD_ENV_PREFIX, CHILD_LAUNCH_ENV, CHILD_RUNTIME_AUTH_ENV } from "../../../../shared/legacy-names.ts";

const metadataPath = process.argv[2];
if (!metadataPath) throw new Error("Missing Core child launch artifact");
const launch = readLaunch(metadataPath);
try {
	process.chdir(launch.cwd);
	if (!launch.bootstrapSocket) throw new Error("Core child requires a caller bootstrap channel");
	const bootstrap = await readCredentialBootstrap(launch.bootstrapSocket, launch.id);
	// Keep Core's new terminal binding, but discard agent/session ownership inherited from its service.
	for (const name of Object.keys(process.env)) {
		if (new RegExp(`^(?:HERDR_|${CHILD_ENV_PREFIX}|PI_SESSION_|PI_SUBAGENT_|PI_DENY_TOOLS$|PI_HERDR_AGENTS_SESSION$|PI_LAUNCH_SESSION_ENV$|PI_ENTRYPOINT$|PI_RUNTIMES$|PI_PROVIDER$|PI_MODEL$|PI_REASONING_LEVEL$)`, "i").test(name)) delete process.env[name];
	}
	Object.assign(process.env, bootstrap.environment);
	if (bootstrap.runtimeAuth) process.env[CHILD_RUNTIME_AUTH_ENV] = JSON.stringify(bootstrap.runtimeAuth);
	process.env.PI_CODING_AGENT_DIR = launch.agentDir;
	process.env[CHILD_LAUNCH_ENV] = metadataPath;
	const argumentsList = [
		"--session", launch.sessionFile, "--name", launch.name, "--model", launch.model, "--thinking", launch.thinking,
		"--tools", sessionToolAllowlist(launch.tools, launch.mcp).join(","),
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
