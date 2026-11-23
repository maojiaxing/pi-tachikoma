/** The core_* tools of the built-in Windows Core backend, kept until the unified Agent tools replace them. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { discoverDefinitions } from "../../domain/definitions.ts";
import { createHerdrHost } from "./executor.ts";
import { runHc, missingTerminal } from "./hc-cli.ts";
import { THINKING_LEVELS } from "../../domain/policy.ts";
import { readResumableLaunch } from "./resume.ts";
import type { HerdrTerminal } from "./run-state.ts";
import { ownedTerminal, resolveTarget } from "./terminal-ownership.ts";

const THINKING_SCHEMA = Type.Union(THINKING_LEVELS.map((level) => Type.Literal(level)));
const LAUNCH_SCHEMA = Type.Object({
	name: Type.String({ minLength: 1 }), task: Type.String({ minLength: 1 }),
	agent: Type.Optional(Type.String()), cwd: Type.Optional(Type.String()), model: Type.Optional(Type.String()),
	thinking: Type.Optional(THINKING_SCHEMA), tools: Type.Optional(Type.String()),
	systemPrompt: Type.Optional(Type.String()), interactive: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
const TARGET_SCHEMA = Type.Object({ id: Type.Optional(Type.String()), name: Type.Optional(Type.String()) }, { additionalProperties: false });

export function registerLegacyCoreTools(extensionApi: ExtensionAPI): void {
	const { runtimeFor, launch } = createHerdrHost(extensionApi);
	extensionApi.registerTool({
		name: "core_subagent", label: "Core subagent", parameters: LAUNCH_SCHEMA,
		description: "Start an asynchronous Pi child in an owned Windows Herdr Core terminal. Returns acquisition only; the full result arrives automatically. Do not poll, infer results, or retry uncertain launches. Named agents come from trusted project or global .pi agents. Children cannot widen the parent's active tool policy.",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) { return launch(parameters, context); },
	});
	extensionApi.registerTool({
		name: "core_subagent_interrupt", label: "Interrupt Core turn", parameters: TARGET_SCHEMA,
		description: "Send Escape to an owned Core child's current turn. This does not stop or close the child session and does not produce a task result.",
		executionMode: "sequential",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) {
			const runtime = runtimeFor(context);
			const run = resolveTarget(runtime, parameters);
			const terminal = await ownedTerminal(runtime, run);
			if (run.cancelled) throw new Error("The owned Core child's cancellation is already pending");
			if (terminal.state !== "live") throw new Error("The owned Core child already exited");
			await runHc(runtime, ["keys", terminal.address, "esc"]);
			run.interruptedAt = Date.now(); run.status = "interrupted";
			return { content: [{ type: "text", text: "Interrupt requested; the child session remains open." }], details: { id: run.launch.id, status: "requested" } };
		},
	});
	extensionApi.registerTool({
		name: "core_subagent_cancel", label: "Cancel Core child", parameters: TARGET_SCHEMA,
		description: "Terminate only an owned Core child. Cancellation is not confirmed until Core proves exit; it never retries or changes models.",
		executionMode: "sequential",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) {
			const runtime = runtimeFor(context);
			const run = resolveTarget(runtime, parameters);
			if (run.outcome) return { content: [{ type: "text", text: "The owned Core child already has a finalized outcome; it was not cancelled." }], details: { id: run.launch.id, status: "already-terminal" } };
			run.cancelled = true;
			run.status = "cancelling";
			let terminal: HerdrTerminal;
			try { terminal = await ownedTerminal(runtime, run); }
			catch (error) {
				if (!run.terminal && missingTerminal(error)) return { content: [{ type: "text", text: "Cancellation requested; the unconfirmed owned child will be terminated only after its identity is acquired." }], details: { id: run.launch.id, status: "requested" } };
				throw error;
			}
			if (terminal.state === "live") {
				run.cancellationDispatched = true;
				await runHc(runtime, ["kill", terminal.address]);
			}
			const confirmed = (await ownedTerminal(runtime, run)).state === "finished";
			return { content: [{ type: "text", text: confirmed ? "Core child exit confirmed; its cancellation result arrives automatically." : "Cancellation requested; child exit is not yet confirmed." }],
				details: { id: run.launch.id, status: confirmed ? "confirmed" : "requested" } };
		},
	});
	extensionApi.registerTool({
		name: "core_subagent_resume", label: "Resume Core child",
		parameters: Type.Object({ sessionPath: Type.String(), name: Type.Optional(Type.String()), message: Type.String(), interactive: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
		description: "Resume a session created by pi-cockpit's Core backend in a new owned terminal. Stored model and tools stay fixed; the current parent policy must still permit them.",
		async execute(_toolCallId, parameters, _signal, _onUpdate, context) {
			const previous = await readResumableLaunch(runtimeFor(context), context.cwd, parameters.sessionPath);
			return launch({ name: parameters.name ?? previous.name, task: parameters.message, interactive: parameters.interactive }, context, previous);
		},
	});
	extensionApi.registerTool({
		name: "core_subagents_list", label: "List Core agents", parameters: Type.Object({}, { additionalProperties: false }),
		description: "List visible named agents and locally tracked Core children. Use on explicit inspection requests, never as a completion polling tool.",
		async execute(_toolCallId, _parameters, _signal, _onUpdate, context) {
			const runtime = runtimeFor(context);
			const agents = discoverDefinitions(context).filter((definition) => !definition.hidden).map(({ name, description }) => ({ name, description }));
			const runs = [...runtime.runs.values()].map((run) => ({ id: run.launch.id, name: run.launch.name, status: run.status, terminal: run.terminal }));
			return { content: [{ type: "text", text: JSON.stringify({ agents, runs }) }], details: { agents, runs } };
		},
	});
}
