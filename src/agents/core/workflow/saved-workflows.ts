/** Trusted project and user workflow files, with safe writes and one source resolver. */
import { existsSync, lstatSync, readFileSync, readdirSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { writeFileAtomic } from "../../../shared/atomic-file.ts";
import { parseWorkflowScript, type WorkflowScript } from "./script-meta.ts";

export interface SavedWorkflow { name: string; path: string; source: "user" | "project"; script: WorkflowScript; }
function userDirectory(): string { return join(getAgentDir(), "workflows"); }
/** Reject symlinks inside a trusted root without failing on symlinked OS ancestors like macOS /tmp. */
function refuseSymlinks(path: string, base: string): void {
	const absoluteBase = resolve(base);
	const absoluteTarget = resolve(path);
	const rel = relative(absoluteBase, absoluteTarget);
	if (rel.startsWith("..") || isAbsolute(rel)) {
		try { if (lstatSync(absoluteTarget).isSymbolicLink()) throw new Error("Workflow paths cannot traverse symbolic links: " + absoluteTarget); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
		return;
	}
	let current = absoluteBase;
	for (const segment of rel.split(/[\\/]/).filter(Boolean)) {
		current = join(current, segment);
		try { if (lstatSync(current).isSymbolicLink()) throw new Error("Workflow paths cannot traverse symbolic links: " + current); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
	}
}
export function discoverSavedWorkflows(context: ExtensionContext): SavedWorkflow[] {
	const found = new Map<string, SavedWorkflow>();
	const directories: Array<[string, string, SavedWorkflow["source"]]> = [[getAgentDir(), userDirectory(), "user"]];
	if (context.isProjectTrusted()) directories.push([context.cwd, join(context.cwd, ".pi", "workflows"), "project"]);
	for (const [base, directory, source] of directories) {
		if (!existsSync(directory)) continue;
		for (const filename of readdirSync(directory).filter((file) => file.endsWith(".js"))) {
			const path = join(directory, filename);
			try { refuseSymlinks(path, base); const script = parseWorkflowScript(readFileSync(path, "utf8")); found.set(script.meta.name, { name: script.meta.name, path, source, script }); }
			catch { /* One invalid saved workflow must not prevent Pi startup. */ }
		}
	}
	return [...found.values()];
}
export function resolveWorkflowSource(input: { script?: string; scriptPath?: string; name?: string }, context: ExtensionContext, activeTools: string[]): WorkflowScript {
	if (input.scriptPath) {
		if (!activeTools.some((tool) => tool.toLowerCase() === "read")) throw new Error("Workflow scriptPath requires the current session's read tool.");
		const path = isAbsolute(input.scriptPath) ? input.scriptPath : resolve(context.cwd, input.scriptPath);
		refuseSymlinks(path, context.cwd);
		return parseWorkflowScript(readFileSync(path, "utf8"));
	}
	if (input.script !== undefined) return parseWorkflowScript(input.script);
	if (input.name) {
		const saved = discoverSavedWorkflows(context).find((workflow) => workflow.name === input.name);
		if (!saved) throw new Error('Unknown workflow "' + input.name + '" in the trusted project or user directory.');
		return saved.script;
	}
	throw new Error("Workflow requires script, scriptPath or a saved name.");
}
export function saveWorkflow(script: string, context: ExtensionContext, source: SavedWorkflow["source"]): SavedWorkflow {
	const parsed = parseWorkflowScript(script);
	if (source === "project" && !context.isProjectTrusted()) throw new Error("Pi has not trusted this project; save the workflow at user level instead.");
	const base = source === "project" ? context.cwd : getAgentDir();
	const directory = source === "project" ? join(context.cwd, ".pi", "workflows") : userDirectory();
	const path = join(directory, parsed.meta.name + ".js");
	refuseSymlinks(path, base);
	mkdirSync(dirname(path), { recursive: true });
	refuseSymlinks(path, base);
	writeFileAtomic(path, script);
	return { name: parsed.meta.name, path, source, script: parsed };
}
