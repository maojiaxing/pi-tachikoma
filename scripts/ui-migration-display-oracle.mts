/** Small, fixed-source observations for representative terminal display and pointer boundaries. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatElapsedSeconds } from "../src/terminal-ui/render/tool-text.ts";
import { applyClickSlop, type ClickSlopState, type RawMouseEvent } from "../src/terminal-ui/interaction/pointer.ts";

export const UPSTREAM_COMMIT = "c3062946d10a36a090be4c9afbd574dd8090a285";
export const UPSTREAM_REPOSITORY = "https://github.com/FammasMaz/pi-cc-tools";
export const UPSTREAM_PATH = "extensions/index.ts";
export const FIXTURE_PATH = "tests/fixtures/ui-migration/display-observations.json";
export const DISPLAY_FUNCTION_SHA256 = "681a3295108214ce402da43a8463c314949d6ed12b33590eee743ea664f7325d";
export const CLICK_SLOP_FUNCTION_SHA256 = "cf7d05fc3b5e175fd2da15951fb71c2480688557011f2adf9be55b798dfaa0f9";
export const CLICK_SLOP_STATE_SHA256 = "d2a0d8e0c8f302d15db1acdc275a9e1fd2f37990f15196fe6f6f76877e92db44";
export const CLICK_SLOP_CONSTANT_SHA256 = "10113f74b7a8da30882960a7a53bcbfbec254837a40d2d9ed95cf78ecb2626ea";

export interface DisplayObservationInput {
	readonly elapsedMs: number;
	readonly pointerEvents: readonly RawMouseEvent[];
}
export interface DisplayObservationOutput {
	readonly elapsedLabel: string;
	/** Null records an intentionally dropped near-press motion event. */
	readonly pointerEvents: readonly (RawMouseEvent | null)[];
}
interface SourceRecord { readonly name: string; readonly sha256: string; }
export interface DisplayObservationFixture {
	readonly schemaVersion: 1;
	readonly scope: "representative-observations-not-full-ui-parity";
	readonly upstream: {
		readonly repository: string;
		readonly commit: string;
		readonly path: string;
		readonly functions: readonly SourceRecord[];
	};
	readonly runtime: { readonly node: string };
	readonly input: DisplayObservationInput;
	readonly output: DisplayObservationOutput;
}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FORMAT_START = "function formatElapsedSeconds(ms: number): string {";
const FORMAT_END = "\nfunction getRepeatedToolSubject";
const SLOP_START = "const CLICK_SLOP_CELLS = 1;";
const SLOP_END = "\nlet mousePress";
const PRESS_START = "let mousePress: { x: number; y: number; dragging: boolean } | undefined;";
const PRESS_END = "\n\n// While the transcript follows its end";
const CLICK_START = "export function applyClickSlop<T extends { button: number; x: number; y: number; release?: boolean }>(raw: T): T | undefined {";
const CLICK_END = "\n\nfunction claimClickHover";
const DEFAULT_INPUT: DisplayObservationInput = {
	elapsedMs: 125_000,
	pointerEvents: [
		{ button: 0, x: 10, y: 5 },
		{ button: 32, x: 11, y: 6 },
		{ button: 0, x: 11, y: 6, release: true },
		{ button: 0, x: 10, y: 5 },
		{ button: 32, x: 12, y: 5 },
		{ button: 32, x: 10, y: 5 },
		{ button: 0, x: 10, y: 5, release: true },
	],
};
const EXPECTED_SOURCES: readonly SourceRecord[] = [
	{ name: "formatElapsedSeconds", sha256: DISPLAY_FUNCTION_SHA256 },
	{ name: "CLICK_SLOP_CELLS", sha256: CLICK_SLOP_CONSTANT_SHA256 },
	{ name: "mousePress", sha256: CLICK_SLOP_STATE_SHA256 },
	{ name: "applyClickSlop", sha256: CLICK_SLOP_FUNCTION_SHA256 },
];

function digest(source: string): string { return createHash("sha256").update(source).digest("hex"); }
function sourcePart(source: string, startMarker: string, endMarker: string, name: string): string {
	const start = source.indexOf(startMarker);
	const end = source.indexOf(endMarker, start);
	if (start < 0 || end <= start) throw new Error(`Could not locate pinned ${name} in ${UPSTREAM_PATH}`);
	return source.slice(start, end);
}
function git(checkout: string, ...args: string[]): string {
	const result = spawnSync("git", ["-C", checkout, ...args], { encoding: "utf8", timeout: 20_000 });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed in the supplied checkout: ${(result.stderr || "").trim()}`);
	return result.stdout;
}
function pinnedSource(checkout: string): { parts: readonly string[]; records: readonly SourceRecord[] } {
	const commit = git(checkout, "rev-parse", "HEAD").trim();
	if (commit !== UPSTREAM_COMMIT) throw new Error(`Expected the pinned upstream commit ${UPSTREAM_COMMIT}, found ${commit}`);
	const path = join(checkout, UPSTREAM_PATH);
	const source = readFileSync(path, "utf8");
	if (source !== git(checkout, "show", `HEAD:${UPSTREAM_PATH}`)) throw new Error(`${UPSTREAM_PATH} has local changes; use the clean pinned source`);
	const parts = [
		sourcePart(source, FORMAT_START, FORMAT_END, "formatElapsedSeconds"),
		sourcePart(source, SLOP_START, SLOP_END, "CLICK_SLOP_CELLS"),
		sourcePart(source, PRESS_START, PRESS_END, "mousePress"),
		sourcePart(source, CLICK_START, CLICK_END, "applyClickSlop"),
	];
	const records = parts.map((part, index) => ({ name: EXPECTED_SOURCES[index].name, sha256: digest(part) }));
	for (let index = 0; index < records.length; index++) {
		if (records[index].sha256 !== EXPECTED_SOURCES[index].sha256) throw new Error(`Pinned ${records[index].name} source hash mismatch: ${records[index].sha256}`);
	}
	return { parts, records };
}

function observeMigrated(input: DisplayObservationInput): DisplayObservationOutput {
	const state: ClickSlopState = {};
	return {
		elapsedLabel: formatElapsedSeconds(input.elapsedMs),
		pointerEvents: input.pointerEvents.map((event) => applyClickSlop({ ...event }, state) ?? null),
	};
}
function isolatedEnv(root: string): NodeJS.ProcessEnv {
	const home = join(root, "home"), temp = join(root, "tmp"), agent = join(root, "agent");
	return {
		PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
		PATHEXT: process.env.PATHEXT, COMSPEC: process.env.COMSPEC,
		HOME: home, USERPROFILE: home, TEMP: temp, TMP: temp, APPDATA: join(home, "AppData", "Roaming"),
		LOCALAPPDATA: join(home, "AppData", "Local"), XDG_CONFIG_HOME: join(home, ".config"), PI_CODING_AGENT_DIR: agent,
	};
}
/** Execute only the hashed pure source units, in a child with an isolated HOME and agentDir. */
export function runUpstreamDisplayObservation(input: DisplayObservationInput, checkout: string): DisplayObservationOutput {
	const { parts } = pinnedSource(checkout);
	const sandbox = mkdtempSync(join(tmpdir(), "ui-migration-display-oracle-"));
	try {
		for (const path of ["home", "tmp", "agent"]) mkdirSync(join(sandbox, path), { recursive: true });
		writeFileSync(join(sandbox, "agent", "settings.json"), "{}\n", { encoding: "utf8", flag: "wx" });
		const probe = join(sandbox, "probe.mts");
		const childSource = [
			parts[0], parts[1], parts[2], parts[3],
			"const input = JSON.parse(process.argv[2] ?? '{}');",
			"const pointerEvents = input.pointerEvents.map((event) => applyClickSlop({ ...event }) ?? null);",
			"process.stdout.write(JSON.stringify({ elapsedLabel: formatElapsedSeconds(input.elapsedMs), pointerEvents }));",
		].join("\n");
		writeFileSync(probe, childSource, { encoding: "utf8", flag: "wx" });
		const result = spawnSync(process.execPath, ["--experimental-strip-types", probe, JSON.stringify(input)], {
			cwd: join(sandbox, "tmp"), env: isolatedEnv(sandbox), encoding: "utf8", timeout: 30_000, maxBuffer: 100_000,
		});
		if (result.error) throw result.error;
		if (result.status !== 0) throw new Error(`Pinned upstream child failed: ${(result.stderr || result.stdout || "unknown child error").trim()}`);
		return JSON.parse(result.stdout) as DisplayObservationOutput;
	} finally {
		rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
	}
}

function verifyFixture(fixture: DisplayObservationFixture, checkout?: string): { upstream?: DisplayObservationOutput; migrated: DisplayObservationOutput } {
	if (fixture.upstream.commit !== UPSTREAM_COMMIT || fixture.upstream.path !== UPSTREAM_PATH || fixture.upstream.repository !== UPSTREAM_REPOSITORY) {
		throw new Error("Fixture provenance does not match the pinned upstream repository/commit/path");
	}
	if (JSON.stringify(fixture.upstream.functions) !== JSON.stringify(EXPECTED_SOURCES)) throw new Error("Fixture source hashes do not match the pinned oracle units");
	const migrated = observeMigrated(fixture.input);
	if (JSON.stringify(migrated) !== JSON.stringify(fixture.output)) throw new Error("Local display/pointer output differs from the checked-in observation");
	if (!checkout) return { migrated };
	const upstream = runUpstreamDisplayObservation(fixture.input, checkout);
	if (JSON.stringify(upstream) !== JSON.stringify(fixture.output)) throw new Error("Pinned upstream output differs from the checked-in observation");
	if (JSON.stringify(migrated) !== JSON.stringify(upstream)) throw new Error("Migrated display/pointer output differs from the pinned upstream");
	return { upstream, migrated };
}
function makeFixture(input: DisplayObservationInput, output: DisplayObservationOutput): DisplayObservationFixture {
	return {
		schemaVersion: 1,
		scope: "representative-observations-not-full-ui-parity",
		upstream: { repository: UPSTREAM_REPOSITORY, commit: UPSTREAM_COMMIT, path: UPSTREAM_PATH, functions: EXPECTED_SOURCES },
		runtime: { node: process.version },
		input,
		output,
	};
}

/** Default: --verify uses only the checked-in observation; --capture/--upstream require an explicit checkout. */
export function runDisplayOracleCli(args: readonly string[] = process.argv.slice(2)): number {
	const command = args[0];
	const checkout = args[1];
	const fixturePath = resolve(packageRoot, FIXTURE_PATH);
	try {
		if (command === "--capture") {
			if (!checkout) throw new Error("--capture requires an explicit upstream checkout path");
			const { records } = pinnedSource(checkout);
			if (JSON.stringify(records) !== JSON.stringify(EXPECTED_SOURCES)) throw new Error("Upstream source inventory changed");
			const output = runUpstreamDisplayObservation(DEFAULT_INPUT, checkout);
			const fixture = makeFixture(DEFAULT_INPUT, output);
			mkdirSync(dirname(fixturePath), { recursive: true });
			writeFileSync(fixturePath, `${JSON.stringify(fixture, null, 2)}\n`, { encoding: "utf8", flag: "w" });
			process.stdout.write(`Captured ${UPSTREAM_COMMIT}:${UPSTREAM_PATH} -> ${fixturePath}\n${JSON.stringify(output)}\n`);
			return 0;
		}
		if (command === "--upstream") {
			if (!checkout) throw new Error("--upstream requires an explicit upstream checkout path; fixture-only verification is --verify");
		}
		if (command !== "--verify" && command !== "--upstream") throw new Error("Usage: --verify | --upstream <pinned-checkout> | --capture <pinned-checkout>");
		const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as DisplayObservationFixture;
		const result = verifyFixture(fixture, command === "--upstream" ? checkout : undefined);
		const source = result.upstream ? "upstream and local observations match" : "saved observation matches local behavior";
		process.stdout.write(`PASS display-observations: ${source}\n`);
		return 0;
	} catch (error) {
		process.stderr.write(`FAIL display-observations: ${error instanceof Error ? error.message : String(error)}\n`);
		return 1;
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = runDisplayOracleCli();
