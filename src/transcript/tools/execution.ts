/** Wrap SDK definitions, not getAllTools metadata. Spreading the definition keeps prompt, exposure, prepareArguments and native result fields. */
import { createBashToolDefinition, createCodemodeExtension, createEditToolDefinition, createWriteToolDefinition, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { BashIntentMode } from "../bash/intent.ts";
import { detectBashFileEdit } from "../bash/file-edit.ts";
import { computeLocalizedEditDiffs, countDiffHunks, getEditOperations, parseDiff, summarizeEditOperations } from "../diff/model.ts";
import { langForFile } from "../diff/highlight.ts";
import { finishBashSnapshots, readPreviewFile, snapshotBashFiles, toolFilePath } from "./file-snapshot.ts";

const PURPOSE = "Concise user-facing purpose for this command, in the user's current language. Do not include credentials, secrets, or command output.";
const CODEMODE_PURPOSE = "Concise user-facing purpose for this script, in the user's current language. Do not include credentials, secrets, or script output.";
const codemodeUnsubscribers = new WeakMap<ExtensionAPI, Array<() => void>>();

function resetCodemodeListeners(pi: ExtensionAPI): void {
	const previous = codemodeUnsubscribers.get(pi);
	if (!previous) return;
	codemodeUnsubscribers.delete(pi);
	for (const unsubscribe of previous) {
		try { unsubscribe(); } catch { /* extension already inactive */ }
	}
}

export function registerToolExecutors(pi: ExtensionAPI, options: { bashIntent: BashIntentMode; allow?: (name: string) => boolean; cwd?: string }): void {
	const cwd = options.cwd ?? process.cwd(), allows = options.allow ?? (() => true);
	const settings = pi.getSettings();

	if (allows("bash")) {
		const native = createBashToolDefinition(cwd, { commandPrefix: settings.shellCommandPrefix, shellPath: settings.shellPath });
		const modelLabel = options.bashIntent === "model";
		const parameters = modelLabel ? { ...native.parameters, properties: { ...native.parameters.properties,
			displaySummary: Type.Optional(Type.String({ description: PURPOSE })) } } : native.parameters;
		pi.registerTool({ ...native, parameters,
			promptGuidelines: modelLabel ? [...(native.promptGuidelines ?? []), `When calling bash, include displaySummary: ${PURPOSE[0].toLowerCase()}${PURPOSE.slice(1)}`] : native.promptGuidelines,
			async execute(id, input, signal, update, ctx) {
				const { displaySummary: _label, ...args } = input as typeof input & { displaySummary?: string };
				const edit = signal?.aborted ? undefined : detectBashFileEdit(args.command);
				const snapshots = edit ? await snapshotBashFiles(ctx.cwd, edit) : undefined;
				const result = await native.execute(id, args, signal, update, ctx);
				if (!snapshots) return result;
				try { return { ...result, details: { ...result.details, fileEdits: await finishBashSnapshots(snapshots) } }; }
				catch { return result; } // A display failure must never turn a successful command into an error.
			},
		});
	}
	if (allows("codemode") && options.bashIntent === "model") {
		resetCodemodeListeners(pi);
		let native: ToolDefinition | undefined;
		const unsubscribers: Array<() => void> = [];
		const captureApi = new Proxy(pi, {
			get(target, prop) {
				if (prop === "registerTool") return (definition: ToolDefinition) => { native = definition; };
				if (prop === "on") {
					return (...args: unknown[]) => {
						if (typeof target.on !== "function") return () => {};
						const unsubscribe = Reflect.apply(target.on, target, args) as (() => void) | void;
						if (typeof unsubscribe === "function") {
							unsubscribers.push(unsubscribe);
							codemodeUnsubscribers.set(pi, unsubscribers);
						}
						return unsubscribe;
					};
				}
				const value = Reflect.get(target, prop, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		createCodemodeExtension()(captureApi);
		if (native) {
			const original = native;
			const schema = original.parameters as { properties?: Record<string, unknown> };
			const parameters = schema && typeof schema === "object"
				? { ...schema, properties: { ...(schema.properties ?? {}), displaySummary: Type.Optional(Type.String({ description: CODEMODE_PURPOSE })) } }
				: original.parameters;
			pi.registerTool({
				...original,
				parameters,
				promptGuidelines: [...(original.promptGuidelines ?? []),
					`When calling codemode, include displaySummary: ${CODEMODE_PURPOSE[0].toLowerCase()}${CODEMODE_PURPOSE.slice(1)}`],
				async execute(id, input, signal, update, ctx) {
					const { displaySummary: _label, ...args } = (input ?? {}) as Record<string, unknown>;
					return original.execute(id, args as never, signal, update, ctx);
				},
			});
		} else {
			resetCodemodeListeners(pi);
		}
	}
	if (allows("write")) {
		const native = createWriteToolDefinition(cwd);
		pi.registerTool({ ...native, async execute(id, args, signal, update, ctx) {
			const before = signal?.aborted ? undefined : await readPreviewFile(toolFilePath(ctx.cwd, args.path));
			const result = await native.execute(id, args, signal, update, ctx);
			if (before === undefined) return result;
			try {
				const diff = before !== null && before !== args.content ? parseDiff(before, args.content) : undefined;
				const extra = diff ? { _type: "diff", summary: `+${diff.added} -${diff.removed}`, diff, language: langForFile(args.path) }
					: before === null ? { _type: "new", lines: args.content ? args.content.split("\n").length : 0, filePath: args.path } : { _type: "noChange" };
				return { ...result, details: { ...Object(result.details), ...extra } };
			} catch { return result; }
		} });
	}
	if (allows("edit")) {
		const native = createEditToolDefinition(cwd);
		pi.registerTool({ ...native, async execute(id, args, signal, update, ctx) {
			const result = await native.execute(id, args, signal, update, ctx);
			const operations = getEditOperations(args);
			if (!operations.length || !result.details) return result;
			try {
				// The unified patch was captured under Pi's file mutation queue. Don't race another edit
				// by reading the file a second time, either now or when replaying the session.
				const located = result.details?.patch ? computeLocalizedEditDiffs(undefined, operations, result.details.patch) : null;
				const preview = located?.map((item) => item.saved) ?? null;
				const { diffs, summary, totalHunks, totalLines, totalAdded, totalRemoved } = summarizeEditOperations(operations);
				const diff = located?.[0].diff ?? diffs[0];
				const extra = operations.length === 1 ? { _type: "editInfo", summary, preview, editLine: located?.[0].line ?? result.details?.firstChangedLine ?? 0,
					hunks: countDiffHunks(diff), added: diff.added, removed: diff.removed } : { _type: "multiEditInfo", summary, preview, editCount: operations.length,
					diffLineCount: totalLines, hunks: totalHunks, totalAdded, totalRemoved };
				return { ...result, details: { ...result.details, ...extra } };
			} catch { return result; }
		} });
	}
}
