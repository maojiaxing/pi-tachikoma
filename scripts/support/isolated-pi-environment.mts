import { mkdirSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

/** Whitelist executable/OS prerequisites, not the environment of the developer's current Pi session. */
export function isolatedPiEnvironment(root: string, agentDir: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const key of ["PATH", "SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "LANG", "LC_ALL", "SHELL", "TERM"]) {
		if (process.env[key]) env[key] = process.env[key];
	}
	env.PATH = [dirname(process.execPath), env.PATH].filter(Boolean).join(delimiter);
	for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "HERDR_APP_HOME"]) {
		const path = join(root, key === "USERPROFILE" ? "home" : key.toLowerCase()); mkdirSync(path, { recursive: true }); env[key] = path;
	}
	return { ...env, PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1", NO_PROXY: "127.0.0.1,localhost" };
}
