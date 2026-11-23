/** Shared agent package provenance; generic tool names never grant backend ownership. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { FORMER_COMPAT_PACKAGE_NAME, FORMER_PACKAGE_NAME } from "../../shared/legacy-names.ts";

export type AgentBackend = "herdr" | "subagents" | "core";
type ToolInfo = ReturnType<ExtensionAPI["getAllTools"]>[number];

export const BACKENDS = {
	core: { packageName: "pi-cockpit", label: "内置 Windows Core", launchTool: "core_subagent" },
	herdr: { packageName: "pi-herdr-agents", label: "Pi Herdr Agents", launchTool: "subagent" },
	subagents: { packageName: "@tintinweb/pi-subagents", label: "pi-subagents", launchTool: "Agent" },
} as const;

function backendForPackage(packageName: unknown): AgentBackend | undefined {
	// Existing sessions and saved resource metadata can still carry the former package names.
	if (packageName === BACKENDS.core.packageName || packageName === FORMER_PACKAGE_NAME) return "core";
	if (packageName === BACKENDS.herdr.packageName || packageName === "pi-cockpit-herdr-compat" || packageName === FORMER_COMPAT_PACKAGE_NAME) return "herdr";
	if (packageName === BACKENDS.subagents.packageName) return "subagents";
	return undefined;
}

export function backendForSource(source: ToolInfo["sourceInfo"]): AgentBackend | undefined {
	if (source.source.startsWith("npm:")) {
		const specification = source.source.slice(4);
		const versionIndex = specification.lastIndexOf("@");
		return backendForPackage(versionIndex > 0 ? specification.slice(0, versionIndex) : specification);
	}
	if (source.source === "builtin" || source.source === "sdk" || source.path.startsWith("<")) return undefined;
	// Git and local installs use the nearest manifest. Stop even if it names
	// an unrelated package; its parent's name cannot confer ownership.
	let directory = source.baseDir ?? dirname(source.path);
	for (;;) {
		try {
			const manifest: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
			return manifest !== null && typeof manifest === "object" && "name" in manifest ? backendForPackage(manifest.name) : undefined;
		} catch (error) {
			if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") return undefined;
		}
		const parent = dirname(directory);
		if (parent === directory) return undefined;
		directory = parent;
	}
}
