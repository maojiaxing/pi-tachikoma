/** Two independent Pi processes share the same JSON board and inbox lock. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TaskBoard } from "../../../src/agents/core/team/task-board.ts";
import { takeInbox } from "../../../src/agents/core/team/mailbox.ts";

test("competing processes never claim one task twice or lose an accepted message", async (t) => {
	const directory = mkdtempSync(join(tmpdir(), "pi-tachikoma-locks-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	new TaskBoard(directory).create({ subject: "Only task", description: "Atomic claim" });
	const script = join(directory, "writer.mts");
	const boardSource = new URL("../../../src/agents/core/team/task-board.ts", import.meta.url).href;
	const mailboxSource = new URL("../../../src/agents/core/team/mailbox.ts", import.meta.url).href;
	writeFileSync(script, 'import { TaskBoard } from ' + JSON.stringify(boardSource) + '; import { appendInbox } from ' + JSON.stringify(mailboxSource) + '; const owner=process.argv[3]; const task=new TaskBoard(process.argv[2]).claimNext(owner); for(let i=0;i<30;i++)appendInbox(process.argv[2]+"/inbox.json",{from:owner,text:String(i)}); console.log(JSON.stringify(task?.id ?? null));');
	const launch = (owner: string) => new Promise<string>((resolve, reject) => {
		const process = spawn(globalThis.process.execPath, ["--experimental-strip-types", script, directory, owner], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
		let output = ""; let error = "";
		process.stdout.on("data", (data) => { output += data; });
		process.stderr.on("data", (data) => { error += data; });
		process.on("error", reject);
		process.on("close", (code) => code === 0 ? resolve(output.trim()) : reject(new Error(error)));
	});
	const claims = await Promise.all([launch("alice"), launch("bob")]);
	assert.equal(claims.filter((claim) => claim === '"1"').length, 1);
	const messages = takeInbox(join(directory, "inbox.json"));
	assert.equal(messages.length, 60);
	assert.equal(new Set(messages.map((m) => m.from + ":" + m.text)).size, 60);
});
