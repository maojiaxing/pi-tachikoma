/** Optional replacement entry for an already installed npm:pi-herdr-agents package. */
import { readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getAgentDir, type ExtensionAPI, type ExtensionFactory } from "@earendil-works/pi-coding-agent";

export default async function herdrCompatibility(extensionApi: ExtensionAPI): Promise<void> {
	if (process.platform === "win32" && process.env.HC_TERMINAL_ID && (process.env.HC_TERMINAL_SOCKET || process.env.HC_SOCKET)) return;
	const packageDirectory = join(getAgentDir(), "npm", "node_modules", "pi-herdr-agents");
	const manifest: unknown = JSON.parse(readFileSync(join(packageDirectory, "package.json"), "utf8"));
	if (!manifest || typeof manifest !== "object" || !("name" in manifest) || manifest.name !== "pi-herdr-agents"
		|| !("pi" in manifest) || !manifest.pi || typeof manifest.pi !== "object" || !("extensions" in manifest.pi)
		|| !Array.isArray(manifest.pi.extensions) || manifest.pi.extensions.length !== 1 || typeof manifest.pi.extensions[0] !== "string") {
		throw new Error("Herdr compatibility requires the installed npm:pi-herdr-agents package with one declared extension entry");
	}
	const entryPath = resolve(packageDirectory, manifest.pi.extensions[0]);
	const relativeEntry = relative(packageDirectory, entryPath);
	if (relativeEntry.startsWith("..") || isAbsolute(relativeEntry)) throw new Error("Herdr extension entry must stay inside its installed package");
	const installedExtension: { default?: ExtensionFactory } = await import(pathToFileURL(entryPath).href);
	if (typeof installedExtension.default !== "function") throw new Error("Installed pi-herdr-agents has no extension factory");
	await installedExtension.default(extensionApi);
}
