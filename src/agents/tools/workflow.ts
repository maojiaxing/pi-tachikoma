/** A Workflow call opts into orchestration under the caller's existing Pi tool policy. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { WorkflowSuite } from "../workflow-suite.ts";
export function registerWorkflowTool(api: ExtensionAPI, workflows: WorkflowSuite): void {
	api.registerTool({ name: "Workflow", label: "Workflow", exposure: "model-only", description: "Run a deterministic JavaScript workflow in the background. Use script, scriptPath or a saved name. First statement: export const meta = {name,description,phases?}. Runtime globals: agent, parallel, pipeline, phase, log, args. No imports, filesystem, shell, random time or user input. Agents use your existing Pi tool/model permissions. Results arrive automatically; do not poll.",
		parameters: Type.Object({ script: Type.Optional(Type.String()), scriptPath: Type.Optional(Type.String({ minLength: 1 })), name: Type.Optional(Type.String({ minLength: 1 })),
			args: Type.Optional(Type.Unknown()), resumeFromRunId: Type.Optional(Type.String()) }, { additionalProperties: false }),
		async execute(_id, input, signal, _update, context) {
			if (signal?.aborted) throw new Error("Workflow launch was cancelled.");
			const run = await workflows.start(input, context);
			const details = { status: "async_launched", taskId: run.taskId, runId: run.id, workflowName: run.meta.name, scriptPath: run.scriptPath, transcriptDir: run.directory };
			// The card shows the phases; the model is told what it was told before.
			return { content: [{ type: "text", text: JSON.stringify(details) }], details: { ...details, description: run.meta.description, phases: run.meta.phases,
				// A durable snapshot draws cleanly even when the originating session's engine is gone.
				record: structuredClone(run) } };
		},
	});
}
