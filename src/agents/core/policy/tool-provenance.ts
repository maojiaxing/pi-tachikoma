/** Which delegation package a tool comes from. Ownership follows the package, never a tool's name. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { FORMER_COMPAT_PACKAGE_NAMES, FORMER_PACKAGE_NAMES } from "../../../shared/legacy-names.ts";

export type DelegationPackage = "herdr" | "subagents" | "tachikoma";
type ToolInfo = ReturnType<ExtensionAPI["getAllTools"]>[number];

/** This package, and the other packages that register delegation tools. */
export const DELEGATION_PACKAGES = {
	tachikoma: { packageName: "pi-tachikoma" },
	herdr: { packageName: "pi-herdr-agents" },
	subagents: { packageName: "@tintinweb/pi-subagents" },
} as const;

const NON_DELEGATION_OWN_ENTRY = /(?:^|[\\/])extensions[\\/]transcript\.[cm]?[jt]s$/i;

function delegationPackageForName(packageName: unknown, sourcePath?: string): DelegationPackage | undefined {
	// Existing sessions and saved resource metadata can still carry the former package names.
	if (typeof packageName !== "string") return undefined;
	if (packageName === DELEGATION_PACKAGES.tachikoma.packageName || FORMER_PACKAGE_NAMES.includes(packageName)) {
		return sourcePath && NON_DELEGATION_OWN_ENTRY.test(sourcePath) ? undefined : "tachikoma";
	}
	if (packageName === DELEGATION_PACKAGES.herdr.packageName || FORMER_COMPAT_PACKAGE_NAMES.includes(packageName)) return "herdr";
	if (packageName === DELEGATION_PACKAGES.subagents.packageName) return "subagents";
	return undefined;
}

export function delegationPackageForSource(source: ToolInfo["sourceInfo"]): DelegationPackage | undefined {
	if (source.source.startsWith("npm:")) {
		const specification = source.source.slice(4);
		const versionIndex = specification.lastIndexOf("@");
		return delegationPackageForName(versionIndex > 0 ? specification.slice(0, versionIndex) : specification, source.path);
	}
	if (source.source === "builtin" || source.source === "sdk" || source.path.startsWith("<")) return undefined;
	// Git and local installs use the nearest manifest. Stop even if it names
	// an unrelated package; its parent's name cannot confer ownership.
	let directory = source.baseDir ?? dirname(source.path);
	for (;;) {
		try {
			const manifest: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
			return manifest !== null && typeof manifest === "object" && "name" in manifest ? delegationPackageForName(manifest.name, source.path) : undefined;
		} catch (error) {
			if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") return undefined;
		}
		const parent = dirname(directory);
		if (parent === directory) return undefined;
		directory = parent;
	}
}
