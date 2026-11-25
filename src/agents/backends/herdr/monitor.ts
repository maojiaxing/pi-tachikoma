/** Polls an owned child until Core confirms its exit, then publishes one outcome and cleans up. */
import { rmSync } from "node:fs";
import { truncateHead } from "@earendil-works/pi-coding-agent";
import { runHc, missingTerminal } from "./hc-cli.ts";
import { isRecord, readJson, readOutcome, redactDiagnostic, writeArtifact, type HerdrActivity } from "./protocol.ts";
import { persistStartup, runtimes, type HerdrRun, type HerdrRuntime, type HerdrTerminal } from "./run-state.ts";
import { ownedTerminal } from "./terminal-ownership.ts";
import { CORE_RESULT_MESSAGE_TYPE } from "../../../shared/legacy-names.ts";

function observeActivity(run: HerdrRun): HerdrActivity | undefined {
	try {
		const activity = readJson(run.launch.activityFile);
		if (!isRecord(activity) || activity.version !== 1 || activity.id !== run.launch.id
			|| typeof activity.phase !== "string" || !["starting", "active", "waiting", "interrupted", "finalizing"].includes(activity.phase)
			|| typeof activity.updatedAt !== "number" || !Number.isFinite(activity.updatedAt)) return;
		if (run.startup) {
			let changed = false;
			if (run.startup.heartbeatAt === undefined) {
				run.startup.heartbeatAt = typeof activity.firstHeartbeatAt === "number" && Number.isFinite(activity.firstHeartbeatAt) ? activity.firstHeartbeatAt : activity.updatedAt;
				run.startup.heartbeatObservedAt = Date.now();
				changed = true;
			}
			const activeAt = typeof activity.firstActiveAt === "number" && Number.isFinite(activity.firstActiveAt) ? activity.firstActiveAt
				: activity.phase === "active" ? activity.updatedAt : undefined;
			if (activeAt !== undefined && run.startup.firstActiveAt === undefined) {
				run.startup.firstActiveAt = activeAt;
				run.startup.firstActiveObservedAt = Date.now();
				changed = true;
			}
			if (changed) persistStartup(run);
		}
		return activity as unknown as HerdrActivity;
	} catch { return; }
}

export function startMonitor(runtime: HerdrRuntime, run: HerdrRun): void {
	if (run.timer) clearTimeout(run.timer);
	const generation = (run.monitorGeneration ?? 0) + 1;
	run.monitorGeneration = generation;
	const inspect = async (): Promise<void> => {
		if (run.monitorGeneration !== generation || runtime.runs.get(run.launch.id) !== run) return;
		run.timer = undefined;
		try {
			let terminal: HerdrTerminal | undefined;
			if (!run.outcome) {
				try { terminal = await ownedTerminal(runtime, run); }
				catch (error) {
					if (run.terminal && missingTerminal(error)) {
						run.outcome = { version: 1, id: run.launch.id, status: run.cancelled ? "cancelled" : "failed",
							summary: run.cancelled ? "The cancelled owned Core terminal is no longer present." : "The owned Core terminal disappeared without confirmed completion." };
					} else { throw error; }
				}
				const activity = terminal ? observeActivity(run) : undefined;
				if (terminal?.state === "finished") {
					run.finishedAt ??= Date.now();
					run.outcome = readOutcome(run.launch.resultFile, run.launch.id);
					if (run.outcome && (run.outcome.status === "completed" || run.outcome.status === "ping") && terminal.exitCode !== 0) {
						let diagnostic = "";
						try { diagnostic = redactDiagnostic(await runHc(runtime, ["read", terminal.address, "--lines", "12"])); } catch { /* Exit evidence remains authoritative. */ }
						run.outcome = { ...run.outcome, status: "failed", summary: `Child exit code ${terminal.exitCode ?? "unknown"} did not confirm a clean completion.\n\n${run.outcome.summary}\n${diagnostic}` };
					}
					if (!run.outcome && run.cancelled) run.outcome = { version: 1, id: run.launch.id, status: "cancelled", summary: "The owned Core child was cancelled." };
					if (!run.outcome && Date.now() - run.finishedAt >= 5000) {
						let diagnostic = "No completion artifact was published.";
						try { diagnostic += `\n${await runHc(runtime, ["read", terminal.address, "--lines", "12"])}`; } catch { /* Preserve the exit fact. */ }
						run.outcome = { version: 1, id: run.launch.id, status: "failed",
							summary: redactDiagnostic(`Child exited with code ${terminal.exitCode ?? "unknown"}. ${diagnostic}`) };
					}
					if (run.outcome) { run.outcome.exitConfirmed = true; run.outcome.exitCode = terminal.exitCode; }
				} else if (terminal) {
					if (run.cancelled) {
						run.status = "cancelling";
						if (!run.cancellationDispatched) {
							run.cancellationDispatched = true;
							await runHc(runtime, ["kill", terminal.address]);
						}
					} else {
						run.status = activity
							? run.interruptedAt && activity.updatedAt <= run.interruptedAt ? "interrupted" : activity.phase
							: run.interruptedAt ? "interrupted" : "starting";
					}
				}
			}
			if (run.monitorGeneration !== generation) return;
			if (run.outcome) {
				run.status = "finalizing";
				if (!run.rmAttempted) {
					writeArtifact(run.launch.resultFile, run.outcome);
					if (run.reservationFile && run.outcome.exitConfirmed) rmSync(run.reservationFile, { force: true });
					run.rmAttempted = true;
					if (run.terminal) {
						try {
							const current = await ownedTerminal(runtime, run);
							if (current.state !== "finished") throw new Error("Owned Core child is still live");
							await runHc(runtime, ["rm", current.address]);
						} catch (error) {
							if (!missingTerminal(error)) run.cleanupWarning = `\nTerminal cleanup was not confirmed: ${redactDiagnostic(error instanceof Error ? error.message : String(error))}`;
						}
					}
				}
				if (run.monitorGeneration !== generation) return;
				if (!runtime.deliver || runtime.api) {
					if (runtime.deliver && !run.delivered) {
						const truncation = truncateHead(run.outcome.summary, { maxBytes: 16_000, maxLines: 1000 });
						const truncationNotice = truncation.truncated ? `\n[Result truncated; full summary: ${run.launch.resultFile}]` : "";
						if (run.onOutcome) run.onOutcome(run.outcome);
						// A child launched by a version before the unified tools has no receiver; it still reports the way it was started.
						else runtime.api?.sendMessage({
							customType: CORE_RESULT_MESSAGE_TYPE, display: true,
							content: `Core subagent "${run.launch.name}" ${run.outcome.status}.\n\n${truncation.content}${truncationNotice}\n\nSession: ${run.launch.sessionFile}${run.cleanupWarning ?? ""}`,
							details: { id: run.launch.id, name: run.launch.name, status: run.outcome.status, sessionFile: run.launch.sessionFile, terminal: run.terminal, exitConfirmed: run.outcome.exitConfirmed === true, exitCode: run.outcome.exitCode },
						}, { triggerTurn: true, deliverAs: "steer" });
						run.delivered = true;
					}
					run.closeBootstrap?.();
					runtime.runs.delete(run.launch.id);
					if (!runtime.deliver && !runtime.runs.size) runtimes.delete(runtime.id);
					return;
				}
			}
		} catch (error) {
			run.status = missingTerminal(error) ? "launch unconfirmed" : "inspection unavailable";
		}
		if (run.monitorGeneration !== generation || runtime.runs.get(run.launch.id) !== run) return;
		run.timer = setTimeout(() => { void inspect(); }, 1000);
		run.timer.unref();
	};
	run.timer = setTimeout(() => { void inspect(); }, 0);
	run.timer.unref();
}
