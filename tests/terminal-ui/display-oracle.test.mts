/** Fixed observations cover two small upstream behaviors; they are not a full UI parity suite. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { applyClickSlop, type ClickSlopState } from "../../src/terminal-ui/interaction/pointer.ts";
import { formatElapsedSeconds } from "../../src/terminal-ui/render/tool-text.ts";
import {
	CLICK_SLOP_CONSTANT_SHA256, CLICK_SLOP_FUNCTION_SHA256, CLICK_SLOP_STATE_SHA256,
	DISPLAY_FUNCTION_SHA256, FIXTURE_PATH, UPSTREAM_COMMIT, UPSTREAM_PATH,
	type DisplayObservationFixture,
} from "../../scripts/ui-migration-display-oracle.mts";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixture = JSON.parse(readFileSync(resolve(packageRoot, FIXTURE_PATH), "utf8")) as DisplayObservationFixture;

function migratedObservation(): DisplayObservationFixture["output"] {
	const state: ClickSlopState = {};
	return {
		elapsedLabel: formatElapsedSeconds(fixture.input.elapsedMs),
		pointerEvents: fixture.input.pointerEvents.map((event) => applyClickSlop({ ...event }, state) ?? null),
	};
}

test("saved source hashes, concrete display text and coordinate boundary match the migrated functions", () => {
	assert.equal(fixture.schemaVersion, 1);
	assert.equal(fixture.scope, "representative-observations-not-full-ui-parity");
	assert.equal(fixture.upstream.commit, UPSTREAM_COMMIT);
	assert.equal(fixture.upstream.path, UPSTREAM_PATH);
	assert.deepEqual(fixture.upstream.functions, [
		{ name: "formatElapsedSeconds", sha256: DISPLAY_FUNCTION_SHA256 },
		{ name: "CLICK_SLOP_CELLS", sha256: CLICK_SLOP_CONSTANT_SHA256 },
		{ name: "mousePress", sha256: CLICK_SLOP_STATE_SHA256 },
		{ name: "applyClickSlop", sha256: CLICK_SLOP_FUNCTION_SHA256 },
	]);
	assert.equal(fixture.output.elapsedLabel, "2m 5s");
	assert.deepEqual(fixture.output.pointerEvents, [
		{ button: 0, x: 10, y: 5 },
		null, // A move exactly one cell away in each axis is still within the inclusive click slop.
		{ button: 0, x: 10, y: 5, release: true }, // Release snaps back to the press coordinate.
		{ button: 0, x: 10, y: 5 },
		{ button: 32, x: 12, y: 5 }, // Two cells away starts a drag and is passed through.
		{ button: 32, x: 10, y: 5 }, // Once dragging, returning inside the slop remains a drag.
		{ button: 0, x: 10, y: 5, release: true },
	]);
	assert.deepEqual(migratedObservation(), fixture.output);
});

test("default CLI checks only the saved observation and needs no Git or personal checkout", () => {
	const script = resolve(packageRoot, "scripts/ui-migration-display-oracle.mts");
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: "", Path: "" };
	delete env.PI_CC_TOOLS_CHECKOUT;
	const result = spawnSync(process.execPath, ["--experimental-strip-types", script, "--verify"], {
		cwd: packageRoot, env, encoding: "utf8", timeout: 30_000,
	});
	assert.equal(result.error, undefined);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /PASS display-observations: saved observation matches local behavior/);
});

test("upstream replay is opt-in and requires an explicit checkout argument", () => {
	const script = resolve(packageRoot, "scripts/ui-migration-display-oracle.mts");
	const env: NodeJS.ProcessEnv = { ...process.env, PI_CC_TOOLS_CHECKOUT: "C:/must-not-be-used" };
	const result = spawnSync(process.execPath, ["--experimental-strip-types", script, "--upstream"], {
		cwd: packageRoot, env, encoding: "utf8", timeout: 30_000,
	});
	assert.equal(result.error, undefined);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /requires an explicit upstream checkout path/);
});
