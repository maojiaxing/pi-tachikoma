/** Strict type check against installed Pi peers and the package runtime dependencies. TypeScript comes from npx. */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePiRoot } from "../tests/support/harness.mts";

const TYPESCRIPT_VERSION = "5.9.3";
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const piRoot = resolvePiRoot();
const piRequire = createRequire(join(piRoot, "package.json"));

function packageDirectory(name: string): string {
	const found = piRequire.resolve.paths(name)?.map((directory) => join(directory, name)).find((directory) => existsSync(join(directory, "package.json")));
	if (!found) throw new Error(`Cannot resolve ${name} from the installed Pi`);
	return found;
}

/** The declaration file a bare import of the package resolves to. */
function typesEntry(name: string): string {
	const directory = name === "@earendil-works/pi-coding-agent" ? piRoot : packageDirectory(name);
	const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
	const root = manifest.exports?.["."] ?? manifest.exports;
	const candidates = [root?.types, root?.import?.types, root?.default?.types, manifest.types, manifest.typings];
	const entry = candidates.find((candidate): candidate is string => typeof candidate === "string");
	if (!entry) throw new Error(`${name} declares no type entry`);
	return join(directory, entry);
}

const peers = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-tui", "@earendil-works/pi-ai", "typebox"];
const directory = mkdtempSync(join(tmpdir(), "pi-tachikoma-typecheck-"));
let status = 1;
try {
	const base = JSON.parse(readFileSync(join(packageRoot, "tsconfig.json"), "utf8"));
	writeFileSync(join(directory, "tsconfig.json"), JSON.stringify({
		extends: join(packageRoot, "tsconfig.json"),
		compilerOptions: {
			paths: Object.fromEntries(peers.map((name) => [name, [typesEntry(name)]])),
			typeRoots: [dirname(packageDirectory("@types/node"))],
		},
		include: (base.include as string[]).map((entry) => join(packageRoot, entry)),
	}, undefined, "\t"));
	const result = spawnSync("npx", ["--yes", "--package", `typescript@${TYPESCRIPT_VERSION}`, "tsc", "--project", join(directory, "tsconfig.json"), "--pretty", "false"],
		{ cwd: packageRoot, stdio: "inherit", shell: true });
	status = result.status ?? 1;
} finally {
	rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
process.exit(status);
