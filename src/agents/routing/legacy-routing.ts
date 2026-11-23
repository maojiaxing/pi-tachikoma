/** Select external backends, or the built-in Windows Core execution host. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerLegacyCoreTools } from "../backends/herdr/legacy-tools.ts";
import { DELEGATION_PACKAGES, delegationPackageForSource, type DelegationPackage } from "../domain/tool-provenance.ts";
import { AGENT_PROMPT_SECTION, CHILD_LAUNCH_ENV } from "../../shared/legacy-names.ts";

type ToolInfo = ReturnType<ExtensionAPI["getAllTools"]>[number];

function detectBackend(environment: NodeJS.ProcessEnv): DelegationPackage {
	// HERDR_ENV also controls the footer, but a visible footer is not evidence
	// that native Core context disappeared. HC_SOCKET is the upstream fallback.
	const nativeCore = Boolean(environment.HC_TERMINAL_ID && (environment.HC_TERMINAL_SOCKET || environment.HC_SOCKET));
	if (nativeCore && process.platform === "win32") return "core";
	return environment.HERDR_ENV === "1" || nativeCore ? "herdr" : "subagents";
}

export function registerAgentRouting(extensionApi: ExtensionAPI): void {
	let backend = detectBackend(process.env);
	const coreChild = Boolean(process.env[CHILD_LAUNCH_ENV]);
	if (backend === "core" && !coreChild) registerLegacyCoreTools(extensionApi);
	let warnedUnavailable = false;
	const sourceBackends = new Map<string, DelegationPackage | undefined>();

	const toolBackend = (tool: ToolInfo): DelegationPackage | undefined => {
		const source = tool.sourceInfo;
		const key = `${source.source}\0${source.baseDir ?? source.path}`;
		if (!sourceBackends.has(key)) sourceBackends.set(key, delegationPackageForSource(source));
		return sourceBackends.get(key);
	};

	const selectTools = (activeTools = extensionApi.getActiveTools()): string[] => {
		const tools = new Map(extensionApi.getAllTools().map((tool) => [tool.name, tool]));
		const selected = activeTools.filter((name) => {
			const tool = tools.get(name);
			const owner = tool ? toolBackend(tool) : undefined;
			return owner === undefined || owner === backend;
		});
		const current = extensionApi.getActiveTools();
		if (selected.length !== current.length || selected.some((name, index) => name !== current[index])) {
			extensionApi.setActiveTools(selected);
		}
		// Never activate a missing, hidden or deliberately inactive tool. This
		// preserves role deny-tools, CLI allowlists and upstream deferred loading.
		return selected;
	};

	const launchAvailable = (): boolean => extensionApi.getAllTools().some((tool) =>
		tool.name === DELEGATION_PACKAGES[backend].launchTool && tool.exposure !== "hidden" && toolBackend(tool) === backend
		&& (tool.exposure === "deferred" || tool.exposure === "codemode" || extensionApi.getActiveTools().includes(tool.name)),
	);

	const warnIfUnavailable = (context: ExtensionContext): void => {
		if (warnedUnavailable || (backend === "core" && coreChild) || launchAvailable() || !context.hasUI) return;
		warnedUnavailable = true;
		context.ui.notify(
			`当前代理后端为 ${DELEGATION_PACKAGES[backend].label}，但启动工具不可用。请检查 ${DELEGATION_PACKAGES[backend].packageName} 的安装、平台支持及工具权限；不会自动切换到另一后端。`,
			"warning",
		);
	};

	extensionApi.on("session_start", () => {
		backend = detectBackend(process.env);
		sourceBackends.clear();
		warnedUnavailable = false;
		selectTools();
		// Other packages may register or refresh tools later in session_start;
		// availability is checked at the first prompt, after every start handler.
	});

	extensionApi.on("before_agent_start", (event, context) => {
		event.systemPromptOptions.selectedTools = selectTools(event.systemPromptOptions.selectedTools);
		const selected = DELEGATION_PACKAGES[backend];
		const alternatives = Object.entries(DELEGATION_PACKAGES).filter(([name]) => name !== backend).map(([, definition]) => `${definition.label} (${definition.packageName})`);
		event.systemPromptOptions.sections[AGENT_PROMPT_SECTION] = [
			`The selected agent backend is ${selected.label} (${selected.packageName}).`,
			backend === "core"
				? coreChild
					? "This is a delegated Windows Core child. Do the task yourself; do not start other agents. Use core_caller_ping for help or core_subagent_done to return a summary."
					: "This is a Windows Herdr Core session. Delegate with core_subagent; use core_subagent_interrupt, core_subagent_cancel, core_subagent_resume and core_subagents_list for its native lifecycle. Results arrive automatically; do not poll or tail child sessions. A requested interrupt does not stop the child. Do not retry uncertain launches. Persistent specialists, managed worktrees and accept checks are not provided by this backend."
				: backend === "herdr"
					? "This is a Herdr session. Delegate with subagent and supervise with its native subagent_* tools. Results arrive automatically; do not poll or tail child sessions. Discover deferred tools with tool_search when available."
					: "This is a non-Herdr Pi session. Delegate with Agent and use get_subagent_result or steer_subagent for its native lifecycle. Use SubagentWorkflow only when the user explicitly requests workflow orchestration.",
			`Do not use ${alternatives.join(" or ")} for delegation in this session. The native parameter formats are not interchangeable.`,
			launchAvailable() || (backend === "core" && coreChild)
				? "Respect existing tool allowlists, denied tools and child spawning limits; do not enable tools to bypass them."
				: `The selected backend's launch tool is unavailable. Explain that ${selected.packageName} must be installed, supported on this platform and permitted by the tool policy. Do not silently fall back to the other backend.`,
		].join("\n");
		warnIfUnavailable(context);
	});

	// Reapply after late registration or tool_search activation, not just once
	// per user prompt. No change means no setActiveTools call or prompt churn.
	extensionApi.on("turn_start", () => { selectTools(); });
	extensionApi.on("tool_result", () => { selectTools(); });

	extensionApi.on("tool_call", (event) => {
		const tool = extensionApi.getAllTools().find((candidate) => candidate.name === event.toolName);
		const owner = tool ? toolBackend(tool) : undefined;
		if (owner === undefined || owner === backend) return;
		// Deactivation alone does not revoke deferred/codemode tools. Pi also
		// emits tool_call for nested calls, so this gate prevents their effects.
		return {
			block: true,
			reason: `Agent backend is ${DELEGATION_PACKAGES[backend].label}; ${event.toolName} belongs to ${DELEGATION_PACKAGES[owner].label}. Use ${DELEGATION_PACKAGES[backend].launchTool} and its native controls instead. No backend fallback was performed.`,
		};
	});

	extensionApi.registerCommand("agent-backend", {
		description: "查看按当前环境选择的代理后端",
		handler: async (_arguments, context) => {
			const selected = DELEGATION_PACKAGES[backend];
			const available = launchAvailable();
			context.ui.notify(
				`当前代理后端：${selected.label}（${selected.packageName}）；启动工具${available ? "已加载" : "不可用"}。`,
				available ? "info" : "warning",
			);
		},
	});

	extensionApi.on("session_shutdown", () => {
		sourceBackends.clear();
		warnedUnavailable = false;
	});
}
