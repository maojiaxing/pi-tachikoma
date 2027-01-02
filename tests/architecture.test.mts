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

function importedModules(file: string): string[] {
	return Array.from(codeOf(file).matchAll(/\b(?:from\s+|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g), match => match[1]);
}

/** Relative imports of a file, as paths from the package root. */
function relativeImports(file: string): string[] {
	return importedModules(file).filter(name => /^\.{1,2}\//.test(name)).map(name => posix.normalize(posix.join(posix.dirname(file), name)));
}

/** Code with comments removed, so prose may still mention a name the code must not use. */
function codeOf(file: string): string {
	return readFileSync(join(packageRoot, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

interface LayerRule { layer: string; matches: RegExp; mayImport: RegExp[]; }

const ACP = /^src\/acp\//;
const ACP_CORE = /^src\/acp\/core\//;
const ACP_V1 = /^src\/acp\/adapters\/v1\//;
const ACP_V2 = /^src\/acp\/adapters\/v2\//;
const ACP_SHARED = /^src\/acp\/adapters\/(?:request|acp)\.ts$/;
const PI_RPC = /^src\/pi-rpc\//;
const SHARED = /^src\/shared\//;
const CONTRACTS = /^src\/agents\/contracts\.ts$/;
const SETTINGS = /^src\/agents\/settings\.ts$/;
const CORE = /^src\/agents\/core\//;
const TRANSCRIPT = /^src\/transcript\//;
const ACTIVITY = /^src\/activity\//;
const LONEWOLF = /^src\/lonewolf\//;
const AGENT_VIEWS = /^src\/agents\/presentation\//;
const WORKTREE_VIEW = /^src\/agents\/presentation\/worktree\//;
const WORKFLOW_SUITE = /^src\/agents\/workflow-suite\.ts$/;
const RUNTIME = /^src\/agents\/runtime\//;
const HERDR_BRIDGE = /^src\/agents\/herdr\//;
const SUITE = /^src\/agents\/(?:suite|child-suite|workflow-suite|session-agent-suite)\.ts$/;
const TOOLS = /^src\/agents\/tools\//;

/** First matching rule wins. A file may import only what its rule lists. */
const LAYER_RULES: LayerRule[] = [
	{ layer: "ACP core", matches: ACP_CORE, mayImport: [ACP_CORE, PI_RPC] },
	{ layer: "ACP v1 adapter", matches: ACP_V1, mayImport: [ACP_V1, ACP_SHARED, ACP_CORE] },
	{ layer: "ACP v2 adapter", matches: ACP_V2, mayImport: [ACP_V2, ACP_SHARED, ACP_CORE] },
	{ layer: "ACP shared adapters", matches: ACP_SHARED, mayImport: [ACP_CORE] },
	{ layer: "Pi MCP bootstrap", matches: /^src\/acp\/mcp-bootstrap\.ts$/, mayImport: [/^src\/shared\/child-session-context\.ts$/] },
	{ layer: "acp", matches: ACP, mayImport: [ACP, PI_RPC] },
	{ layer: "pi rpc", matches: PI_RPC, mayImport: [PI_RPC] },
	{ layer: "entry", matches: /^extensions\//, mayImport: [/^src\//] },
	{ layer: "shared", matches: SHARED, mayImport: [SHARED] },
	{ layer: "presentation assembly", matches: /^src\/presentation\.ts$/, mayImport: [TRANSCRIPT] },
	{ layer: "transcript", matches: TRANSCRIPT, mayImport: [TRANSCRIPT, SHARED] },
	{ layer: "activity", matches: ACTIVITY, mayImport: [ACTIVITY, SHARED] },
	{ layer: "agent presentation", matches: AGENT_VIEWS, mayImport: [AGENT_VIEWS, CORE, CONTRACTS, WORKFLOW_SUITE, TOOLS, SHARED] },
	{ layer: "hud", matches: /^src\/hud\//, mayImport: [/^src\/hud\//, SHARED] },
	{ layer: "lonewolf", matches: LONEWOLF, mayImport: [LONEWOLF, SHARED] },
	{ layer: "commands", matches: /^src\/commands\//, mayImport: [/^src\/commands\//, SHARED] },
	{ layer: "contracts", matches: CONTRACTS, mayImport: [] },
	{ layer: "settings", matches: SETTINGS, mayImport: [SHARED] },
	{ layer: "suite", matches: SUITE, mayImport: [/^src\//] },
	{ layer: "core", matches: CORE, mayImport: [CORE, CONTRACTS, SETTINGS, SHARED] },
	{ layer: "agent runtime", matches: RUNTIME, mayImport: [RUNTIME, CORE, CONTRACTS, SETTINGS, SHARED, TOOLS] },
	{ layer: "herdr bridge", matches: HERDR_BRIDGE, mayImport: [HERDR_BRIDGE, CORE, CONTRACTS, SHARED] },
	{ layer: "tools", matches: /^src\/agents\/tools\//, mayImport: [TOOLS, WORKTREE_VIEW, CORE, SUITE, CONTRACTS, SHARED] },
	{ layer: "agent commands", matches: /^src\/agents\/commands\//, mayImport: [/^src\/agents\/commands\//, SUITE, CORE, AGENT_VIEWS, CONTRACTS, SHARED] },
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

test("the standalone ACP server does not import Pi SDK packages", () => {
	for (const file of [...sourceFiles("src/acp"), ...sourceFiles("src/pi-rpc")]) {
		for (const name of importedModules(file)) assert.doesNotMatch(name, /^@earendil-works\/pi-(?:coding-agent|ai|tui)(?:\/|$)/, `${file} imports ${name}`);
	}
});

test("the ACP core does not import protocol SDK types or runtime code", () => {
	for (const file of sourceFiles("src/acp/core")) {
		assert.doesNotMatch(codeOf(file), /["']@agentclientprotocol\/sdk(?:\/|["'])/, `${file} depends on the ACP SDK`);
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
	for (const file of [...sourceFiles("src/agents/core"), ...sourceFiles("src/agents/runtime")]) {
		assert.doesNotMatch(codeOf(file), /\b(?:subagent_type|run_in_background|task_id)\b/, `${file} uses a tool parameter name; convert it in src/agents/tools`);
	}
});

test("package.json loads extensions/lonewolf.ts after extensions/agents.ts", () => {
	const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { pi?: { extensions?: string[] } };
	const entries = manifest.pi?.extensions ?? [];
	const agentsIndex = entries.indexOf("./extensions/agents.ts");
	const lonewolfIndex = entries.indexOf("./extensions/lonewolf.ts");
	assert.ok(agentsIndex >= 0, "package.json must list ./extensions/agents.ts");
	assert.ok(lonewolfIndex >= 0, "package.json must list ./extensions/lonewolf.ts");
	assert.ok(lonewolfIndex > agentsIndex, "./extensions/lonewolf.ts must load after ./extensions/agents.ts so before_agent_start can remove agent prompt sections");
});
