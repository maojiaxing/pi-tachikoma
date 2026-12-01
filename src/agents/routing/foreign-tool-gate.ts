/** With the suite's own tools active, the tools of other delegation packages are withdrawn and their calls refused. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { DELEGATION_PACKAGES, delegationPackageForSource, type DelegationPackage } from "../core/tool-provenance.ts";

type ToolInfo = ReturnType<ExtensionAPI["getAllTools"]>[number];

export function registerForeignToolGate(extensionApi: ExtensionAPI): void {
	let warned = false;
	const foreignOwner = (tool: ToolInfo | undefined): DelegationPackage | undefined => {
		const owner = tool ? delegationPackageForSource(tool.sourceInfo) : undefined;
		return owner === "cockpit" ? undefined : owner;
	};
	const withdraw = (activeTools = extensionApi.getActiveTools()): string[] => {
		const tools = new Map(extensionApi.getAllTools().map((tool) => [tool.name, tool]));
		const kept = activeTools.filter((name) => !foreignOwner(tools.get(name)));
		const current = extensionApi.getActiveTools();
		if (kept.length !== current.length || kept.some((name, index) => name !== current[index])) extensionApi.setActiveTools(kept);
		return kept;
	};
	extensionApi.on("session_start", () => { withdraw(); });
	extensionApi.on("turn_start", () => { withdraw(); });
	extensionApi.on("tool_result", () => { withdraw(); });
	extensionApi.on("before_agent_start", (event, context) => {
		event.systemPromptOptions.selectedTools = withdraw(event.systemPromptOptions.selectedTools);
		const owners = new Set(extensionApi.getAllTools().map(foreignOwner).filter((owner): owner is DelegationPackage => owner !== undefined));
		if (warned || !owners.size || !context.hasUI) return;
		warned = true;
		// Two packages registering a tool of the same name leave it to load order which one the model reaches.
		const names = [...owners].map((owner) => DELEGATION_PACKAGES[owner].packageName).join(", ");
		context.ui.notify(`${DELEGATION_PACKAGES.cockpit.packageName} provides its own agent tools, so the same kind of tools from ${names} are disabled. Remove it from "packages" in settings.json to avoid tools of the same name conflicting.`, "warning");
	});
	// Deactivation alone does not revoke deferred or nested calls.
	extensionApi.on("tool_call", (event) => {
		const owner = foreignOwner(extensionApi.getAllTools().find((candidate) => candidate.name === event.toolName));
		if (!owner) return;
		return { block: true, reason: `${event.toolName} belongs to ${DELEGATION_PACKAGES[owner].packageName}, which is not used in this session. Use the Agent tool and its companions instead.` };
	});
}
