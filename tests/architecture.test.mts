/** Structure rules from docs/agent-suite-implementation-plan.md: file names, dependency direction and frozen names. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(directory: string): string[] {
	return readdirSync(join(packageRoot, directory), { withFileTypes: true, recursive: true })
		.filter((entry) => entry.isFile() && /\.m?ts$/.test(entry.name))
		.map((entry) => relative(packageRoot, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
}

/** Relative imports of a file, as paths from the package root. */
function relativeImports(file: string): string[] {
	const text = readFileSync(join(packageRoot, file), "utf8");
	return [...text.matchAll(/(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g)].map((match) => posix.normalize(posix.join(posix.dirname(file), match[1])));
}

/** Code with comments removed, so prose may still mention a name the code must not use. */
function codeOf(file: string): string {
	return readFileSync(join(packageRoot, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

interface LayerRule { layer: string; matches: RegExp; mayImport: RegExp[]; }

const SHARED = /^src\/shared\//;
const CONTRACTS = /^src\/agents\/contracts\.ts$/;
const SETTINGS = /^src\/agents\/settings\.ts$/;
const CORE = /^src\/agents\/core\//;
const TERMINAL_UI = /^src\/terminal-ui\//;
const ACTIVITY = /^src\/activity\//;
const AGENT_VIEWS = /^src\/agents\/presentation\//;
const WORKTREE_VIEW = /^src\/agents\/presentation\/worktree\//;
const WORKFLOW_SUITE = /^src\/agents\/workflow-suite\.ts$/;
const IN_PROCESS = /^src\/agents\/backends\/in-process\//;
const HERDR = /^src\/agents\/backends\/herdr\//;
const SUITE = /^src\/agents\/(?:suite|child-suite|workflow-suite|session-agent-suite)\.ts$/;
const TOOLS = /^src\/agents\/tools\//;

/** First matching rule wins. A file may import only what its rule lists. */
const LAYER_RULES: LayerRule[] = [
	{ layer: "entry", matches: /^extensions\//, mayImport: [/^src\//] },
	{ layer: "shared", matches: SHARED, mayImport: [SHARED] },
	{ layer: "presentation assembly", matches: /^src\/presentation\.ts$/, mayImport: [TERMINAL_UI] },
	{ layer: "terminal ui", matches: TERMINAL_UI, mayImport: [TERMINAL_UI, SHARED] },
	{ layer: "activity", matches: ACTIVITY, mayImport: [ACTIVITY, SHARED] },
	{ layer: "agent presentation", matches: AGENT_VIEWS, mayImport: [AGENT_VIEWS, CORE, CONTRACTS, WORKFLOW_SUITE, SHARED] },
	{ layer: "hud", matches: /^src\/hud\//, mayImport: [/^src\/hud\//, SHARED] },
	{ layer: "commands", matches: /^src\/commands\//, mayImport: [/^src\/commands\//, SHARED] },
	{ layer: "contracts", matches: CONTRACTS, mayImport: [] },
	{ layer: "settings", matches: SETTINGS, mayImport: [SHARED] },
	{ layer: "suite", matches: SUITE, mayImport: [/^src\//] },
	{ layer: "core", matches: CORE, mayImport: [CORE, CONTRACTS, SETTINGS, SHARED] },
	{ layer: "in-process ui", matches: /^src\/agents\/backends\/in-process\/ui\//, mayImport: [IN_PROCESS, AGENT_VIEWS, CORE, CONTRACTS, SHARED] },
	{ layer: "in-process backend", matches: IN_PROCESS, mayImport: [IN_PROCESS, AGENT_VIEWS, WORKFLOW_SUITE, CORE, CONTRACTS, SETTINGS, SHARED, TOOLS] },
	{ layer: "herdr backend", matches: HERDR, mayImport: [HERDR, CORE, CONTRACTS, SETTINGS, SHARED, TOOLS, SUITE] },
	{ layer: "backend selection", matches: /^src\/agents\/backends\/[^/]+\.ts$/, mayImport: [CONTRACTS, SETTINGS, SHARED] },
	{ layer: "tools", matches: /^src\/agents\/tools\//, mayImport: [TOOLS, WORKTREE_VIEW, CORE, SUITE, CONTRACTS, SHARED] },
	{ layer: "agent commands", matches: /^src\/agents\/commands\//, mayImport: [/^src\/agents\/commands\//, SUITE, CORE, IN_PROCESS, AGENT_VIEWS, CONTRACTS, SHARED] },
	{ layer: "routing", matches: /^src\/agents\/routing\//, mayImport: [/^src\/agents\/routing\//, CORE, CONTRACTS, SETTINGS, SHARED] },
];

/** Edges of code that is scheduled for removal; each entry names the plan step that deletes it. */
const TEMPORARY_EDGES = new Set<string>();

test("source and test files use kebab-case names that say what they hold", () => {
	const banned = /^(?:utils?|helpers?|common|misc|index)\./;
	for (const file of [...sourceFiles("src"), ...sourceFiles("tests"), ...sourceFiles("extensions"), ...sourceFiles("scripts")]) {
		const name = posix.basename(file);
		assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.(?:test|standalone))?\.m?ts$/, `${file} is not kebab-case`);
		assert.doesNotMatch(name, banned, `${file} has a name that does not describe its contents`);
		for (const segment of posix.dirname(file).split("/")) assert.match(segment, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${file} sits in a directory that is not kebab-case`);
	}
});

test("every source file belongs to a layer and imports only what that layer allows", () => {
	for (const file of [...sourceFiles("src"), ...sourceFiles("extensions")]) {
		const rule = LAYER_RULES.find((candidate) => candidate.matches.test(file));
		assert.ok(rule, `${file} is outside every known layer`);
		for (const imported of relativeImports(file)) {
			if (TEMPORARY_EDGES.has(`${file} -> ${imported}`)) continue;
			assert.ok(rule.mayImport.some((allowed) => allowed.test(imported)), `${rule.layer} file ${file} must not import ${imported}`);
		}
	}
});

test("temporary dependency exceptions still exist, so stale ones get deleted", () => {
	for (const edge of TEMPORARY_EDGES) {
		const [file, imported] = edge.split(" -> ");
		assert.ok(relativeImports(file).includes(imported), `${edge} is no longer needed; remove it from TEMPORARY_EDGES`);
	}
});

test("the core layer does not reach for the terminal UI", () => {
	for (const file of sourceFiles("src/agents/core")) {
		assert.doesNotMatch(codeOf(file), /@earendil-works\/pi-tui/, `${file} imports the terminal UI`);
	}
});

test("names frozen by earlier sessions are written only in shared/legacy-names.ts", () => {
	for (const file of sourceFiles("src")) {
		if (file === "src/shared/legacy-names.ts") continue;
		assert.doesNotMatch(codeOf(file), /PI_CONTEXT_METER|pi_context_meter|pi-context-meter|__piContextMeter/, `${file} spells a frozen name instead of importing its constant`);
	}
});

test("Core is not used as an identifier prefix; Herdr Core code is named Herdr*", () => {
	for (const file of sourceFiles("src")) {
		assert.doesNotMatch(codeOf(file), /\bCore[A-Z][A-Za-z]*\b/, `${file} has a Core* identifier`);
	}
});

test("Claude Code's tool parameter spellings stay at the tool boundary", () => {
	for (const file of [...sourceFiles("src/agents/core"), ...sourceFiles("src/agents/backends")]) {
		assert.doesNotMatch(codeOf(file), /\b(?:subagent_type|run_in_background|task_id)\b/, `${file} uses a tool parameter name; convert it in src/agents/tools`);
	}
});
