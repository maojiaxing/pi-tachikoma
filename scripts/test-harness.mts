/** Shared test setup: resolve the installed Pi and isolate extension imports. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageName = "@earendil-works/pi-coding-agent";

/** Prefer an explicit override, then Pi's managed installation. */
export function resolvePiRoot(): string {
	const override = process.env.PI_PKG_ROOT;
	if (override) {
		const root = resolve(override);
		if (!existsSync(join(root, "dist", "index.js"))) {
			throw new Error(`PI_PKG_ROOT is not a Pi installation: ${root}`);
		}
		return root;
	}

	const candidates: string[] = [];
	const installRoot = join(homedir(), ".pi", "agent", "install");
	const currentVersion = join(installRoot, "current-version");
	if (existsSync(currentVersion)) {
		const version = readFileSync(currentVersion, "utf8").trim();
		if (/^[\w.-]+$/.test(version)) {
			candidates.push(join(installRoot, "releases", version, "node_modules", packageName));
		}
	}
	try {
		candidates.push(dirname(dirname(createRequire(import.meta.url).resolve(packageName))));
	} catch {
		// A standalone local extension need not have Pi in its own node_modules.
	}
	candidates.push(
		join(dirname(process.execPath), "node_modules", packageName),
		join(process.env.APPDATA || homedir(), "npm", "node_modules", packageName),
		join("/opt/homebrew/lib/node_modules", packageName),
		join("/usr/local/lib/node_modules", packageName),
	);
	const root = candidates.find((candidate) => existsSync(join(candidate, "dist", "index.js")));
	if (!root) throw new Error("Cannot find Pi. Set PI_PKG_ROOT to your pi-coding-agent package directory.");
	return root;
}

/** Use peer resolution so both flat and nested Pi installations work. */
export function createTestHarness() {
	const piRoot = resolvePiRoot();
	const piRequire = createRequire(join(piRoot, "package.json"));
	const tuiRoot = dirname(dirname(piRequire.resolve("@earendil-works/pi-tui")));
	const directory = mkdtempSync(join(tmpdir(), "pi-cockpit-test-"));
	try {
		const modules = join(directory, "node_modules", "@earendil-works");
		mkdirSync(modules, { recursive: true });
		const linkType = process.platform === "win32" ? "junction" : "dir";
		const aiRoot = piRequire.resolve.paths("@earendil-works/pi-ai")?.map((directory) => join(directory, "@earendil-works", "pi-ai"))
			.find((directory) => existsSync(join(directory, "dist", "index.js")));
		if (!aiRoot) throw new Error("Cannot resolve Pi's AI package");
		let typeboxRoot = dirname(piRequire.resolve("typebox"));
		while (!existsSync(join(typeboxRoot, "package.json"))) {
			const parent = dirname(typeboxRoot);
			if (parent === typeboxRoot) throw new Error("Cannot resolve Pi's TypeBox package");
			typeboxRoot = parent;
		}
		symlinkSync(piRoot, join(modules, "pi-coding-agent"), linkType);
		symlinkSync(tuiRoot, join(modules, "pi-tui"), linkType);
		symlinkSync(aiRoot, join(modules, "pi-ai"), linkType);
		symlinkSync(typeboxRoot, join(directory, "node_modules", "typebox"), linkType);
		writeFileSync(join(directory, "package.json"), JSON.stringify({ type: "module" }));
		const peerRoots = new Map([[packageName, piRoot], ["@earendil-works/pi-tui", tuiRoot], ["@earendil-works/pi-ai", aiRoot]]);
		const copyExtension = (name: string, sourceName = "index.ts"): string => {
			const destination = join(directory, name);
			cpSync(join(pluginRoot, "extensions", sourceName), destination);
			if (sourceName === "agents.ts") cpSync(join(pluginRoot, "extensions", "agents"), join(dirname(destination), "agents"), { recursive: true });
			return pathToFileURL(destination).href;
		};
		return {
			directory,
			extensionUrl: copyExtension("index.ts"),
			copyExtension,
			moduleUrl(name: string): string {
				// Pi's package exposes an import-only entry, so require.resolve is insufficient.
				const root = peerRoots.get(name);
				if (!root) throw new Error(`Unsupported test peer: ${name}`);
				return pathToFileURL(join(root, "dist", "index.js")).href;
			},
			dispose: (): void => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
		};
	} catch (error) {
		rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
		throw error;
	}
}

/** Deterministic polling: tests advance timers instead of waiting in real time. */
export function installFakeTimers() {
	const originalSetInterval = globalThis.setInterval;
	const originalClearInterval = globalThis.clearInterval;
	const active = new Map<any, () => void>();
	let nextId = 0;
	globalThis.setInterval = ((callback: () => void) => {
		const id = ++nextId;
		active.set(id, callback);
		return id;
	}) as any;
	globalThis.clearInterval = ((id: any) => { active.delete(id); }) as any;
	return {
		active,
		tick(): void {
			for (const callback of [...active.values()]) callback();
		},
		restore(): void {
			globalThis.setInterval = originalSetInterval;
			globalThis.clearInterval = originalClearInterval;
			active.clear();
		},
	};
}
