/** Reproducible, isolated oracle capture for pure functions from the pinned ui migration source. */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDiff, type ParsedDiff } from "../src/terminal-ui/diff/model.ts";

export const UPSTREAM_COMMIT = "c3062946d10a36a090be4c9afbd574dd8090a285";
export const UPSTREAM_REPOSITORY = "https://github.com/FammasMaz/pi-cc-tools";
export const UPSTREAM_PATH = "extensions/index.ts";
export const UPSTREAM_FUNCTION = "parseDiff";
export const UPSTREAM_FUNCTION_SHA256 = "4f19fa9cbb792d184c02eb4c88da25301be2f3d9193d71281e6845d5215b4198";
export const FIXTURE_PATH = "tests/fixtures/ui-migration/parse-diff.json";

export interface DiffOracleInput {
	readonly oldContent: string;
	readonly newContent: string;
	readonly ctxLines: number;
}

export interface DiffOracleFixture {
	readonly schemaVersion: 1;
	readonly caseId: "parse-diff-disjoint-hunks";
	readonly upstream: {
		readonly repository: string;
		readonly commit: string;
		readonly path: string;
		readonly function: string;
		readonly sha256: string;
	};
	readonly runtime: { readonly diff: string };
	readonly input: DiffOracleInput;
	readonly output: ParsedDiff;
}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FUNCTION_START = "function parseDiff(oldContent: string, newContent: string, ctxLines = 3): ParsedDiff {";
const FUNCTION_END = "\nfunction getCachedParsedDiff";

function git(checkout: string, ...args: string[]): string {
	const result = spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8", timeout: 20_000 });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${checkout}: ${(result.stderr || "").trim()}`);
	return result.stdout;
}

function diffPackageDirectory(): string {
	const nodeRequire = createRequire(import.meta.url);
	let directory = dirname(nodeRequire.resolve("diff"));
	for (;;) {
		const manifest = join(directory, "package.json");
		if (existsSync(manifest)) {
			const metadata: unknown = JSON.parse(readFileSync(manifest, "utf8"));
			if (typeof metadata === "object" && metadata !== null && "name" in metadata && metadata.name === "diff") return directory;
		}
		const parent = dirname(directory);
		if (parent === directory) throw new Error("Cannot resolve the installed diff runtime package");
		directory = parent;
	}
}

function sourceFunction(checkout: string): { source: string; sha256: string; diffVersion: string } {
	const commit = git(checkout, "rev-parse", "HEAD").trim();
	if (commit !== UPSTREAM_COMMIT) throw new Error(`Expected upstream ${UPSTREAM_COMMIT}, found ${commit} at ${checkout}`);
	const sourcePath = join(checkout, UPSTREAM_PATH);
	const source = readFileSync(sourcePath, "utf8");
	const committedSource = git(checkout, "show", `HEAD:${UPSTREAM_PATH}`);
	if (source !== committedSource) throw new Error(`${UPSTREAM_PATH} has uncommitted changes; oracle must run against the pinned source`);
	const start = source.indexOf(FUNCTION_START);
	const end = source.indexOf(FUNCTION_END, start);
	if (start < 0 || end <= start) throw new Error(`Could not locate pinned ${UPSTREAM_FUNCTION} source in ${sourcePath}`);
	const extracted = source.slice(start, end);
	const sha256 = createHash("sha256").update(extracted).digest("hex");
	if (sha256 !== UPSTREAM_FUNCTION_SHA256) throw new Error(`Pinned ${UPSTREAM_FUNCTION} source hash mismatch: ${sha256}`);
	const lockPath = join(checkout, "package-lock.json");
	const lockSource = readFileSync(lockPath, "utf8");
	if (lockSource !== git(checkout, "show", "HEAD:package-lock.json")) {
		throw new Error("package-lock.json has uncommitted changes; the oracle dependency must be pinned by the upstream commit");
	}
	const lock: unknown = JSON.parse(lockSource);
	if (typeof lock !== "object" || lock === null || !("packages" in lock) || typeof lock.packages !== "object" || lock.packages === null) {
		throw new Error(`No npm package-lock metadata in ${lockPath}`);
	}
	const lockedDiff: unknown = (lock.packages as Record<string, unknown>)["node_modules/diff"];
	if (typeof lockedDiff !== "object" || lockedDiff === null || !("version" in lockedDiff) || typeof lockedDiff.version !== "string") {
		throw new Error(`No exact diff runtime version in ${lockPath}`);
	}
	const runtimeMetadata = JSON.parse(readFileSync(join(diffPackageDirectory(), "package.json"), "utf8")) as { version?: unknown };
	if (runtimeMetadata.version !== lockedDiff.version) {
		throw new Error(`Pinned upstream uses diff ${lockedDiff.version}, installed oracle dependency is ${String(runtimeMetadata.version)}`);
	}
	return { source: extracted, sha256, diffVersion: lockedDiff.version };
}

function sandboxEnvironment(root: string): NodeJS.ProcessEnv {
	const home = join(root, "home");
	const agent = join(root, "agent");
	const temporary = join(root, "tmp");
	return {
		PATH: process.env.PATH,
		Path: process.env.Path,
		SystemRoot: process.env.SystemRoot,
		WINDIR: process.env.WINDIR,
		PATHEXT: process.env.PATHEXT,
		COMSPEC: process.env.COMSPEC,
		TEMP: temporary,
		TMP: temporary,
		HOME: home,
		USERPROFILE: home,
		APPDATA: join(home, "AppData", "Roaming"),
		LOCALAPPDATA: join(home, "AppData", "Local"),
		XDG_CONFIG_HOME: join(home, ".config"),
		PI_CODING_AGENT_DIR: agent,
	};
}

/** Execute the exact extracted upstream function in a child process with isolated HOME/agentDir/settings paths. */
export function runUpstreamDiffOracle(input: DiffOracleInput, checkout: string): ParsedDiff {
	const runtime = sourceFunction(checkout);
	const source = runtime.source;
	const sandbox = mkdtempSync(join(tmpdir(), "ui-migration-oracle-"));
	try {
		const agent = join(sandbox, "agent");
		const home = join(sandbox, "home");
		const temporary = join(sandbox, "tmp");
		for (const directory of [agent, home, temporary]) mkdirSync(directory, { recursive: true });
		const nodeModules = join(sandbox, "node_modules");
		mkdirSync(nodeModules, { recursive: true });
		cpSync(diffPackageDirectory(), join(nodeModules, "diff"), { recursive: true });
		const installed = JSON.parse(readFileSync(join(nodeModules, "diff", "package.json"), "utf8")) as { version?: unknown };
		if (installed.version !== runtime.diffVersion) throw new Error(`Isolated oracle runtime changed diff version: ${String(installed.version)}`);
		writeFileSync(join(agent, "settings.json"), "{}\n", { encoding: "utf8", flag: "wx" });
		const probe = join(sandbox, "oracle.mts");
		writeFileSync(probe, [
			'import * as Diff from "diff";',
			source,
			"const input = JSON.parse(process.argv[2] ?? \"{}\");",
			"process.stdout.write(JSON.stringify(parseDiff(input.oldContent, input.newContent, input.ctxLines)));",
		].join("\n"), { encoding: "utf8", flag: "wx" });
		const result = spawnSync(process.execPath, ["--experimental-strip-types", probe, JSON.stringify(input)], {
			cwd: temporary,
			env: sandboxEnvironment(sandbox),
			encoding: "utf8",
			timeout: 30_000,
			maxBuffer: 1_000_000,
		});
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error(`Pinned oracle child failed: ${(result.stderr || result.stdout || "unknown child error").trim()}`);
		return JSON.parse(result.stdout) as ParsedDiff;
	} finally {
		rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	}
}


export function verifyDiffOracleFixture(fixture: DiffOracleFixture, checkout?: string): { upstream?: ParsedDiff; migrated: ParsedDiff } {
	if (fixture.upstream.commit !== UPSTREAM_COMMIT || fixture.upstream.sha256 !== UPSTREAM_FUNCTION_SHA256) {
		throw new Error("Fixture provenance does not match the pinned upstream oracle");
	}
	if (fixture.runtime.diff !== "9.0.0") throw new Error(`Fixture diff runtime changed: ${fixture.runtime.diff}`);
	const migrated = parseDiff(fixture.input.oldContent, fixture.input.newContent, fixture.input.ctxLines);
	if (JSON.stringify(migrated) !== JSON.stringify(fixture.output)) throw new Error("Migrated parseDiff differs from the saved upstream observation");
	if (!checkout) return { migrated };
	const upstream = runUpstreamDiffOracle(fixture.input, checkout);
	if (JSON.stringify(upstream) !== JSON.stringify(fixture.output)) throw new Error("Pinned upstream output differs from the saved oracle fixture");
	if (JSON.stringify(migrated) !== JSON.stringify(upstream)) throw new Error("Migrated parseDiff differs from the pinned upstream oracle");
	return { upstream, migrated };
}

function fixtureFor(input: DiffOracleInput, output: ParsedDiff, diffVersion: string): DiffOracleFixture {
	return {
		schemaVersion: 1,
		caseId: "parse-diff-disjoint-hunks",
		upstream: {
			repository: UPSTREAM_REPOSITORY,
			commit: UPSTREAM_COMMIT,
			path: UPSTREAM_PATH,
			function: UPSTREAM_FUNCTION,
			sha256: UPSTREAM_FUNCTION_SHA256,
		},
		runtime: { diff: diffVersion },
		input,
		output,
	};
}

/** CLI: `--verify` checks the checked-in observation locally; `--upstream` re-executes its pinned source. */
export function runOracleCli(args: readonly string[] = process.argv.slice(2)): number {
	const command = args[0];
	const explicitCheckout = args.slice(1).find((argument) => !argument.startsWith("--") && !argument.endsWith(".json"));
	const checkout = explicitCheckout ?? process.env.PI_CC_TOOLS_CHECKOUT;
	const fixtureArgument = args.slice(1).find((argument) => argument.endsWith(".json"));
	const fixturePath = resolve(packageRoot, fixtureArgument ?? FIXTURE_PATH);
	const runUpstream = command === "--upstream" || args.includes("--upstream") || command === "--capture" || explicitCheckout !== undefined || process.env.PI_CC_TOOLS_CHECKOUT !== undefined;
	try {
		if (command === "--capture") {
			if (!checkout) throw new Error("--capture requires an upstream checkout path or PI_CC_TOOLS_CHECKOUT");
			const input: DiffOracleInput = {
				oldContent: "alpha\nold first\nbravo\ncharlie\ndelta\necho\nold last\nfoxtrot\ngolf\nhotel\niota",
				newContent: "alpha\nnew first\nbravo\ncharlie\ndelta\necho\nnew last\nfoxtrot\ngolf\nhotel\niota",
				ctxLines: 1,
			};
			const output = runUpstreamDiffOracle(input, checkout);
			const { sha256, diffVersion } = sourceFunction(checkout);
			const fixture = fixtureFor(input, output, diffVersion);
			if (fixture.upstream.sha256 !== sha256) throw new Error("Captured source hash changed unexpectedly");
			mkdirSync(dirname(fixturePath), { recursive: true });
			writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`, { encoding: "utf8", flag: "w" });
			process.stdout.write(`Captured ${UPSTREAM_COMMIT}:${UPSTREAM_PATH}#${UPSTREAM_FUNCTION} -> ${fixturePath}\n`);
			process.stdout.write(`${JSON.stringify(output)}\n`);
			return 0;
		}
		if (command === "--verify" || command === "--upstream") {
			if (runUpstream && !checkout) throw new Error("Upstream verification requires a checkout path or PI_CC_TOOLS_CHECKOUT");
			const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as DiffOracleFixture;
			const result = verifyDiffOracleFixture(fixture, runUpstream ? checkout : undefined);
			const source = result.upstream ? "upstream and migration" : "saved observation and migration";
			process.stdout.write(`PASS ${fixture.caseId}: ${source} match (${result.migrated.lines.length} lines, +${result.migrated.added}/-${result.migrated.removed})\n`);
			return 0;
		}
		process.stderr.write("Usage: node --experimental-strip-types scripts/ui-migration-oracle.mts --verify [--upstream] [checkout] [fixture.json] | --capture [checkout] [fixture.json]\n");
		return 2;
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) process.exitCode = runOracleCli();
