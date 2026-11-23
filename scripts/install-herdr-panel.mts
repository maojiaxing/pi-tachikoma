/** Opt-in installation of cloned Herdr sidebar/header mods; original shipped resources stay untouched. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32" || !process.argv.includes("--run")) {
	console.log("SKIP: use --run to install the cloned Agents/sidebar panel behavior into the existing Herdr window.");
	process.exit(0);
}
const option = (name: string): string | undefined => {
	const index = process.argv.indexOf(name);
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	assert.ok(value && !value.startsWith("--"), `Missing ${name} value`);
	return value;
};
const appExecutable = option("--app") ?? join(process.env.LOCALAPPDATA ?? "", "Programs", "herdr-app", "herdr-app.exe");
const appHome = option("--home") ?? process.env.HERDR_APP_HOME ?? join(homedir(), ".config", "herdr-app");
assert.ok(isAbsolute(appExecutable) && existsSync(appExecutable), "Supply the trusted installed Herdr App executable with --app");
assert.ok(isAbsolute(appHome) && existsSync(join(appHome, "herdr.d.ts")), "Supply the existing Herdr App home with --home");
const environment = { ...process.env, HERDR_APP_HOME: appHome };
const command = (argumentsList: string[]): string => execFileSync(appExecutable, argumentsList, { env: environment, encoding: "utf8", timeout: 20_000, windowsHide: true });
const status: { layout?: string; errors?: unknown[] } = JSON.parse(command(["status"]));
assert.ok(typeof status.layout === "string" && status.layout);
const requestedLayout = option("--layout");
const layoutName = requestedLayout ?? (status.layout.startsWith("cockpit-") ? status.layout : `cockpit-${status.layout}`);
assert.ok(/^[a-zA-Z0-9_-]+$/.test(layoutName));
const backupBase = join(homedir(), ".pi", "agent", "backups", "pi-cockpit");
mkdirSync(backupBase, { recursive: true });
const backup = mkdtempSync(join(backupBase, "herdr-panel-"));
for (const filename of ["view.json", "shared.json", "layouts", "installed.json"]) {
	const path = join(appHome, filename);
	if (existsSync(path)) cpSync(path, join(backup, filename), { recursive: true });
}
const sourceRoot = fileURLToPath(new URL("../herdr/", import.meta.url));
for (const [source, target] of [["agents", "cockpit-agents"], ["pane", "cockpit-pane"]]) {
	const directory = join(appHome, "mods", target);
	if (existsSync(directory)) {
		assert.ok(existsSync(join(directory, "cockpit-owned.json")), `Refusing to overwrite the unrelated ${target} mod`);
		cpSync(directory, join(backup, "mods", target), { recursive: true });
	} else {
		command(["do", "mod.clone", "--name", source, "--as", target]);
	}
	cpSync(join(sourceRoot, "mods", target), directory, { recursive: true });
	cpSync(join(sourceRoot, "panel.js"), join(directory, "panel.js"));
	writeFileSync(join(directory, "cockpit-owned.json"), JSON.stringify({ package: "pi-cockpit", sourceMod: source, upstreamVersion: "0.1.16" }, null, 2));
	command(["check", directory]);
}
const layoutPath = join(appHome, "layouts", `${layoutName}.json`);
const currentLayoutPath = join(appHome, "layouts", `${status.layout}.json`);
assert.ok(existsSync(currentLayoutPath));
if (!existsSync(layoutPath)) {
	command(["do", "layout.clone", "--name", status.layout, "--as", layoutName]);
} else {
	const layout: { cloned_from?: { name?: string } } = JSON.parse(readFileSync(layoutPath, "utf8"));
	assert.ok(layout.cloned_from && JSON.stringify(layout).includes('"cockpit-agents"') && JSON.stringify(layout).includes('"cockpit-pane"'),
		"Refusing to rewrite an existing layout that is not this integration's cloned sidebar/header layout");
	cpSync(layoutPath, join(backup, `${layoutName}.json`));
}
const layout: Record<string, unknown> = JSON.parse(readFileSync(layoutPath, "utf8"));
let replacements = 0;
const replaceModules = (value: unknown): void => {
	if (Array.isArray(value)) { for (const item of value) replaceModules(item); return; }
	if (!value || typeof value !== "object") return;
	const record = value as Record<string, unknown>;
	if (record.mod === "agents") { record.mod = "cockpit-agents"; replacements++; }
	if (record.mod === "pane") { record.mod = "cockpit-pane"; replacements++; }
	for (const item of Object.values(record)) replaceModules(item);
};
replaceModules(layout);
assert.ok(replacements > 0 || JSON.stringify(layout).includes("cockpit-agents"), "The chosen layout must contain an Agents sidebar");
writeFileSync(layoutPath, JSON.stringify(layout, null, 2) + "\n");
command(["do", "layout.switch", "--name", layoutName]);
const finalStatus: { layout?: string; errors?: unknown[] } = JSON.parse(command(["status"]));
assert.equal(finalStatus.layout, layoutName);
assert.deepEqual(finalStatus.errors, [], "The installed modules and layout must render without errors");
writeFileSync(join(backup, "activation.json"), JSON.stringify({ previousLayout: status.layout, activeLayout: layoutName,
	mods: ["cockpit-agents", "cockpit-pane"], appHome, checked: true }, null, 2));
console.log(`PASS: ${layoutName} uses fullscreen panel selection from the Agents tree; no automatic child panels or new tabs.`);
console.log(`Herdr layout/mod backup: ${backup}`);
console.log(`Restore the previous layout: herdr-app do layout.switch --name ${status.layout}`);
