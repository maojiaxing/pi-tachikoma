/** Fixed upstream observation: the normal test path requires neither Git nor the original checkout. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	FIXTURE_PATH, UPSTREAM_COMMIT, UPSTREAM_FUNCTION_SHA256, verifyDiffOracleFixture,
	type DiffOracleFixture,
} from "../../scripts/ui-migration-oracle.mts";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixture = JSON.parse(readFileSync(resolve(packageRoot, FIXTURE_PATH), "utf8")) as DiffOracleFixture;

test("pinned upstream parseDiff observation matches the migrated implementation without requiring an upstream checkout", () => {
	assert.equal(fixture.upstream.commit, UPSTREAM_COMMIT);
	assert.equal(fixture.upstream.sha256, UPSTREAM_FUNCTION_SHA256);
	assert.equal(fixture.upstream.path, "extensions/index.ts");
	assert.equal(fixture.upstream.function, "parseDiff");
	assert.ok(fixture.output.lines.some((line) => line.type === "sep"), "fixture covers separated hunks");
	assert.deepEqual(fixture.input, {
		oldContent: "alpha\nold first\nbravo\ncharlie\ndelta\necho\nold last\nfoxtrot\ngolf\nhotel\niota",
		newContent: "alpha\nnew first\nbravo\ncharlie\ndelta\necho\nnew last\nfoxtrot\ngolf\nhotel\niota",
		ctxLines: 1,
	});
	const { migrated } = verifyDiffOracleFixture(fixture);
	assert.deepEqual(migrated, fixture.output);
});

test("default CLI verification works without Git or PI_CC_TOOLS_CHECKOUT", () => {
	const script = resolve(packageRoot, "scripts/ui-migration-oracle.mts");
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: "", Path: "" };
	delete env.PI_CC_TOOLS_CHECKOUT;
	const result = spawnSync(process.execPath, ["--experimental-strip-types", script, "--verify"], {
		cwd: packageRoot,
		env,
		encoding: "utf8",
		timeout: 30_000,
	});
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /PASS parse-diff-disjoint-hunks: saved observation and migration match/);
});

test("explicit upstream verification never degrades to fixture-only mode without a checkout", () => {
	const script = resolve(packageRoot, "scripts/ui-migration-oracle.mts");
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: "", Path: "" };
	delete env.PI_CC_TOOLS_CHECKOUT;
	const result = spawnSync(process.execPath, ["--experimental-strip-types", script, "--upstream"], {
		cwd: packageRoot,
		env,
		encoding: "utf8",
		timeout: 30_000,
	});
	assert.equal(result.error, undefined);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /requires a checkout path or PI_CC_TOOLS_CHECKOUT/);
});
