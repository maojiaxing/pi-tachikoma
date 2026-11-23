/** Optional Herdr entry skips only Windows Core and delegates all other contexts. */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createTestHarness } from "../../support/harness.mts";

for (const nativeCore of [false, true]) {
	test(`compatibility entry preserves installed factory outside Windows Core: native=${nativeCore}`, async (testContext) => {
		const harness = createTestHarness();
		const keys = ["PI_CODING_AGENT_DIR", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SOCKET", "HERDR_ENV"] as const;
		const previous = keys.map((name) => [name, process.env[name]] as const);
		testContext.after(() => {
			for (const [name, value] of previous) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
			harness.dispose();
		});
		const agentDirectory = join(harness.directory, "agent");
		process.env.PI_CODING_AGENT_DIR = agentDirectory;
		process.env.HERDR_ENV = "1";
		delete process.env.HC_SOCKET;
		if (nativeCore) {
			process.env.HC_TERMINAL_ID = "t1";
			process.env.HC_TERMINAL_SOCKET = String.raw`\\.\pipe\compat-fixture`;
		} else {
			delete process.env.HC_TERMINAL_ID;
			delete process.env.HC_TERMINAL_SOCKET;
		}
		const packageDirectory = join(agentDirectory, "npm", "node_modules", "pi-herdr-agents");
		mkdirSync(packageDirectory, { recursive: true });
		const effect = join(harness.directory, "installed-factory-ran.txt");
		writeFileSync(join(packageDirectory, "package.json"), JSON.stringify({ name: "pi-herdr-agents", type: "module", pi: { extensions: ["./original.ts"] } }));
		writeFileSync(join(packageDirectory, "original.ts"), `import { writeFileSync } from "node:fs";
export default function (api) {
 writeFileSync(${JSON.stringify(effect)}, "original factory");
 api.registerCommand("installed-herdr-fixture", { description: "fixture", handler: async () => {} });
}`);
		const compatibilityDirectory = join(harness.directory, "compatibility");
		cpSync(fileURLToPath(new URL("../../../compat/herdr", import.meta.url)), compatibilityDirectory, { recursive: true });
		const sdk: typeof import("@earendil-works/pi-coding-agent") = await import(harness.moduleUrl("@earendil-works/pi-coding-agent"));
		const loader = new sdk.DefaultResourceLoader({
			cwd: harness.directory, agentDir: agentDirectory, settingsManager: sdk.SettingsManager.inMemory(),
			additionalExtensionPaths: [compatibilityDirectory], noExtensions: true,
			noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		});
		await loader.reload();
		assert.deepEqual(loader.getExtensions().errors, []);
		const shouldDelegate = !(process.platform === "win32" && nativeCore);
		assert.equal(existsSync(effect), shouldDelegate, "the upstream factory must run exactly in the supported environments");
		assert.equal(loader.getExtensions().extensions.some((extension) => extension.commands.has("installed-herdr-fixture")), shouldDelegate);
	});
}
