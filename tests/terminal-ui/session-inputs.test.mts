/** Config/rewrite integration happens outside paint; exercise real filesystem notifications and instance teardown. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as nextTurn, setTimeout as delay } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { BashRewrites, bindRewriteNotices } from "../../src/terminal-ui/bash/rewrites.ts";
import { watchPreferences } from "../../src/terminal-ui/preferences-watch.ts";

test("settings watch follows late directories and atomic replacements, and never updates after shutdown", { timeout: 15_000 }, async t => {
	const root = await mkdtemp(join(tmpdir(), "pi-ui-config-")); t.after(() => rm(root, { force: true, recursive: true }));
	const project = join(root, ".pi"), settings = join(project, "settings.json");
	let calls = 0, acknowledge: (() => void) | undefined;
	const stop = watchPreferences([settings], () => { calls++; acknowledge?.(); }); t.after(stop);
	async function update(change: () => Promise<unknown>): Promise<void> {
		let timeout: ReturnType<typeof setTimeout> | undefined;
		const observed = new Promise<void>((resolve, reject) => { acknowledge = resolve; timeout = setTimeout(() => reject(new Error("no settings notification")), 3500); });
		try { await Promise.all([observed, change()]); } finally { clearTimeout(timeout); acknowledge = undefined; }
	}
	assert.equal(existsSync(project), false, "registering does not create user settings");
	await update(() => mkdir(project));
	await update(() => writeFile(settings, "{}"));
	const replacement = join(project, "incoming.json"); await writeFile(replacement, '{"bashIntent":"off"}');
	await update(() => rename(replacement, settings));
	const before = calls;
	await writeFile(join(project, "unrelated.json"), "{}"); await delay(110);
	assert.equal(calls, before, "unrelated entries do not refresh a painted chat");
	await writeFile(settings, "{}"); await nextTurn(); stop(); stop();
	const atRelease = calls; await writeFile(settings, "{}"); await delay(110);
	assert.equal(calls, atRelease, "even an already queued debounce cannot refresh a retired session");
});

test("RTK notices correlate with execution ids without leaking across reload or replacing a later wrapper", () => {
	const notes: string[] = [];
	const ui: Pick<ExtensionContext["ui"], "notify"> = { notify(message, type) { notes.push(`${type}: ${message}`); } };
	const native = ui.notify;
	const first = new BashRewrites(), second = new BashRewrites();
	const detachFirst = bindRewriteNotices(ui, first);
	ui.notify("RTK rewrite: git status -> rtk git status", "info");
	first.observe("first", "git status");
	assert.deepEqual(first.get("first"), { original: "git status", rewritten: "rtk git status" });
	const injected = ui.notify, detachSecond = bindRewriteNotices(ui, second);
	assert.equal(ui.notify, injected, "reload reuses the same interception layer");
	detachFirst(); second.observe("second", "git diff --stat");
	ui.notify("RTK rewrite: git diff… -> rtk diff", "info");
	assert.deepEqual(second.get("second"), { original: "git diff…", rewritten: "rtk diff" });
	assert.equal(first.get("second"), undefined); ui.notify("unrelated", "warning");
	const later: typeof ui.notify = (message, type) => injected.call(ui, message, type); ui.notify = later;
	detachSecond(); assert.equal(ui.notify, later);
	ui.notify("RTK rewrite: later -> native", "info");
	assert.deepEqual(notes, ["warning: unrelated", "info: RTK rewrite: later -> native"]);
	second.clear(); assert.equal(second.get("second"), undefined); first.clear();
	const independent = { notify: native }; const detach = bindRewriteNotices(independent, new BashRewrites()); detach();
	assert.equal(independent.notify, native);
});
