/** Workflow settings remain Pi settings; there is no tachikoma permission mode. */
export interface WorkflowSettings { enabled: boolean; concurrency?: number; size: "small" | "medium" | "large" | "unrestricted"; }
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function readWorkflowSettings(settings: unknown, environment = process.env): WorkflowSettings {
	const tachikoma = record(settings) && record(settings.tachikoma) ? settings.tachikoma : {};
	const block = record(tachikoma.workflows) ? tachikoma.workflows : {};
	const concurrency = environment.PI_TACHIKOMA_WORKFLOW_CONCURRENCY ?? block.concurrency;
	const size = environment.PI_TACHIKOMA_WORKFLOW_SIZE ?? block.size;
	return { enabled: environment.PI_TACHIKOMA_DISABLE_WORKFLOWS !== "1" && block.enabled !== false,
		concurrency: concurrency === undefined ? undefined : Number(concurrency),
		size: ["small", "medium", "large", "unrestricted"].includes(String(size)) ? size as WorkflowSettings["size"] : "medium" };
}
