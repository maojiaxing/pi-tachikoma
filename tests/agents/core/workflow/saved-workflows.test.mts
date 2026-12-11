import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createTestHarness } from "../../../support/harness.mts";

const script = (description: string) => 'export const meta={name:"audit",description:' + JSON.stringify(description) + '}; await agent("check");';
test("saved workflows honor Pi project trust and project overrides while bad files are ignored", async (t) => {
	const harness = createTestHarness(); harness.copyExtension("agents.ts", "agents.ts"); t.after(()=>harness.dispose());
	const original = process.env.PI_CODING_AGENT_DIR; process.env.PI_CODING_AGENT_DIR=join(harness.directory,"user");
	t.after(()=>{ if(original===undefined)delete process.env.PI_CODING_AGENT_DIR;else process.env.PI_CODING_AGENT_DIR=original; });
	const module: typeof import("../../../../src/agents/core/workflow/saved-workflows.ts") = await import(pathToFileURL(join(harness.directory,"src/agents/core/workflow/saved-workflows.ts")).href);
	const cwd=join(harness.directory,"project"); mkdirSync(cwd,{recursive:true});
	const context=(trusted:boolean)=>({cwd,isProjectTrusted:()=>trusted} as ExtensionContext);
	assert.throws(() => module.resolveWorkflowSource({ name: "deep-research" }, context(true), []), /Unknown workflow "deep-research"/);
	module.saveWorkflow(script("user"),context(false),"user");
	assert.throws(()=>module.saveWorkflow(script("project"),context(false),"project"),/not trusted/);
	module.saveWorkflow(script("project"),context(true),"project");
	writeFileSync(join(cwd,".pi/workflows/broken.js"),"invalid syntax {");
	assert.equal(module.discoverSavedWorkflows(context(false))[0].script.meta.description,"user");
	assert.equal(module.discoverSavedWorkflows(context(true))[0].script.meta.description,"project");
	assert.throws(()=>module.resolveWorkflowSource({scriptPath:".pi/workflows/audit.js"},context(true),[]),/read tool/);
	assert.equal(module.resolveWorkflowSource({scriptPath:".pi/workflows/audit.js",script:"bad"},context(true),["read"]).meta.description,"project");
	assert.equal(readFileSync(join(cwd,".pi/workflows/audit.js"),"utf8"),script("project"));
});

test("workflow saves cannot traverse a symbolic-link directory", async (t) => {
	const harness=createTestHarness();harness.copyExtension("agents.ts","agents.ts");t.after(()=>harness.dispose());
	const module: typeof import("../../../../src/agents/core/workflow/saved-workflows.ts")=await import(pathToFileURL(join(harness.directory,"src/agents/core/workflow/saved-workflows.ts")).href);
	const cwd=join(harness.directory,"linked-project"),target=join(harness.directory,"unrelated");mkdirSync(join(cwd,".pi"),{recursive:true});mkdirSync(target);
	symlinkSync(target,join(cwd,".pi/workflows"),process.platform==="win32"?"junction":"dir");
	assert.throws(()=>module.saveWorkflow(script("unsafe"),{cwd,isProjectTrusted:()=>true} as ExtensionContext,"project"),/symbolic links/);
});

test("saved workflows work when the project root itself sits under a symlinked ancestor", async (t) => {
	const harness = createTestHarness(); harness.copyExtension("agents.ts", "agents.ts"); t.after(() => harness.dispose());
	const module: typeof import("../../../../src/agents/core/workflow/saved-workflows.ts") = await import(pathToFileURL(join(harness.directory, "src/agents/core/workflow/saved-workflows.ts")).href);
	const realParent = join(harness.directory, "real-parent");
	const linkedParent = join(harness.directory, "linked-parent");
	const realCwd = join(realParent, "project");
	mkdirSync(realCwd, { recursive: true });
	symlinkSync(realParent, linkedParent, process.platform === "win32" ? "junction" : "dir");
	const linkedCwd = join(linkedParent, "project");
	const ctx = { cwd: linkedCwd, isProjectTrusted: () => true } as ExtensionContext;
	module.saveWorkflow(script("via-linked-ancestor"), ctx, "project");
	assert.equal(module.discoverSavedWorkflows(ctx).find((w) => w.name === "audit")?.script.meta.description, "via-linked-ancestor");
	assert.equal(module.resolveWorkflowSource({ scriptPath: ".pi/workflows/audit.js" }, ctx, ["read"]).meta.description, "via-linked-ancestor");
});
