/** Workflow settings remain Pi settings; there is no cockpit permission mode. */
export interface WorkflowSettings { enabled: boolean; concurrency?: number; size: "small" | "medium" | "large" | "unrestricted"; }
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function readWorkflowSettings(settings: unknown, environment = process.env): WorkflowSettings {
	const cockpit = record(settings) && record(settings.cockpit) ? settings.cockpit : {};
	const block = record(cockpit.workflows) ? cockpit.workflows : {};
	const concurrency = environment.PI_COCKPIT_WORKFLOW_CONCURRENCY ?? block.concurrency;
	const size = environment.PI_COCKPIT_WORKFLOW_SIZE ?? block.size;
	return { enabled: environment.PI_COCKPIT_DISABLE_WORKFLOWS !== "1" && block.enabled !== false,
		concurrency: concurrency === undefined ? undefined : Number(concurrency),
		size: ["small", "medium", "large", "unrestricted"].includes(String(size)) ? size as WorkflowSettings["size"] : "medium" };
}
