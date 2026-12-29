/**
 * Secret redaction, async bounded Git snapshot collection, Write-Before-Archive handoff commit,
 * emergency overflow fallback generation, and 4-layer handoff cleanup.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { writeFileAtomic } from "../shared/atomic-file.ts";
import {
	getChainDir,
	hasLiveChainLock,
	listAllChainDirs,
	readChainLock,
	readChainMeta,
	releaseChainLock,
	writeChainMeta,
	type ChainMeta,
} from "./lock.ts";
import { LIFECYCLE_TEXT, renderHandoffMarkdown } from "./messages.ts";
import type { LonewolfConfig, LonewolfState } from "./state.ts";

const HANDOFF_FILE_REGEX = /^handoff-(\d+)\.md$/;
const ARCHIVE_DIR_NAME = "archive";
const GIT_MAX_LINES = 40;
const GIT_MAX_BYTES = 3072;
const DEFAULT_GIT_TIMEOUT_MS = 3000;
const OVERFLOW_GIT_TIMEOUT_MS = 2000;
const OVERFLOW_MAX_MESSAGES = 6;
const OVERFLOW_MAX_ENTRY_CHARS = 500;
const OVERFLOW_MAX_TOTAL_CHARS = 4000;

const PREFIX_SECRET_REGEX =
	/(?<![A-Za-z0-9_-])(?:sk-(?:proj-|ant-)?|ghp_|github_pat_|AIza|xox[baprs]-|AKIA)[A-Za-z0-9_-]{16,}/g;
const BEARER_TOKEN_REGEX = /\bBearer\s+(?!\[REDACTED)(?:[A-Za-z0-9._~+/=-]{12,})/gi;
const KV_SECRET_REGEX =
	/(\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|authorization|private[_-]?key)\b\s*[:=]\s*)(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s,;'"\)\]]+))/gi;
const TRIVIAL_VALUE_REGEX = /^(?:\d{1,6}|true|false|null|undefined|none|empty|n\/a|bearer)$/i;

export function redactSecrets(text: string): string {
	let output = text.replace(PREFIX_SECRET_REGEX, "[REDACTED_KEY]");
	output = output.replace(BEARER_TOKEN_REGEX, "Bearer [REDACTED_TOKEN]");
	output = output.replace(
		KV_SECRET_REGEX,
		(match, prefix: string, doubleQuoted?: string, singleQuoted?: string, bare?: string) => {
			const value = doubleQuoted ?? singleQuoted ?? bare ?? "";
			if (!value || value.startsWith("[REDACTED") || TRIVIAL_VALUE_REGEX.test(value)) {
				return match;
			}
			if (doubleQuoted !== undefined) return `${prefix}"[REDACTED]"`;
			if (singleQuoted !== undefined) return `${prefix}'[REDACTED]'`;
			return `${prefix}[REDACTED]`;
		},
	);
	return output;
}

export function truncateGitSection(text: string, maxLines = GIT_MAX_LINES, maxBytes = GIT_MAX_BYTES): string {
	const trimmed = text.replace(/\r\n/g, "\n").trimEnd();
	if (!trimmed) return "";
	const lines = trimmed.split("\n");
	const kept: string[] = [];
	let byteCount = 0;

	for (const line of lines) {
		if (kept.length >= maxLines) break;
		const sepBytes = kept.length > 0 ? 1 : 0;
		const lineBytes = Buffer.byteLength(line, "utf8");
		if (byteCount + sepBytes + lineBytes > maxBytes) {
			if (kept.length === 0) {
				// Always keep a bounded prefix of the first line rather than returning empty.
				const buf = Buffer.from(line, "utf8");
				let end = maxBytes;
				while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
				kept.push(buf.subarray(0, end).toString("utf8"));
			}
			break;
		}
		kept.push(line);
		byteCount += sepBytes + lineBytes;
	}

	const omitted = lines.length - kept.length;
	if (omitted > 0) {
		return `${kept.join("\n")}\n... (truncated ${omitted} more lines)`;
	}
	return kept.join("\n");
}

async function execGit(
	pi: Pick<ExtensionAPI, "exec">,
	args: string[],
	cwd: string,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<string | undefined> {
	if (signal?.aborted) return undefined;
	try {
		const result = await pi.exec("git", args, { cwd, timeout: timeoutMs, signal });
		if (result.killed || result.code !== 0) return undefined;
		return result.stdout;
	} catch {
		return undefined;
	}
}

export async function collectGitSnapshot(
	pi: Pick<ExtensionAPI, "exec">,
	cwd: string,
	options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<string | undefined> {
	const timeoutMs = options?.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
	const signal = options?.signal;
	if (signal?.aborted) return undefined;

	const inside = await execGit(pi, ["rev-parse", "--is-inside-work-tree"], cwd, timeoutMs, signal);
	if (!inside || inside.trim() !== "true") return undefined;

	const [branchRaw, headRaw, statusRaw, diffStatRaw] = await Promise.all([
		execGit(pi, ["rev-parse", "--abbrev-ref", "HEAD"], cwd, timeoutMs, signal),
		execGit(pi, ["rev-parse", "--short", "HEAD"], cwd, timeoutMs, signal),
		execGit(pi, ["status", "--short"], cwd, timeoutMs, signal),
		execGit(pi, ["diff", "--stat"], cwd, timeoutMs, signal),
	]);

	if (signal?.aborted) return undefined;

	const parts: string[] = [];
	if (branchRaw?.trim()) parts.push(`Branch: ${branchRaw.trim()}`);
	if (headRaw?.trim()) parts.push(`HEAD: ${headRaw.trim()}`);

	const status = statusRaw ? truncateGitSection(statusRaw) : "";
	if (status) {
		parts.push("", "git status --short:", status);
	}
	const diffStat = diffStatRaw ? truncateGitSection(diffStatRaw) : "";
	if (diffStat) {
		parts.push("", "git diff --stat:", diffStat);
	}
	if (parts.length === 0) return undefined;
	return redactSecrets(parts.join("\n"));
}

function nextHandoffFilename(chainDir: string, preferredIndex: number): string {
	let candidate = Math.max(1, preferredIndex);
	const existing = new Set<number>();
	const scanDir = (dir: string): void => {
		if (!existsSync(dir)) return;
		try {
			for (const name of readdirSync(dir)) {
				const match = HANDOFF_FILE_REGEX.exec(name);
				if (match) existing.add(Number(match[1]));
			}
		} catch {
			// Best-effort scan.
		}
	};
	scanDir(chainDir);
	scanDir(join(chainDir, ARCHIVE_DIR_NAME));
	if (existing.has(candidate)) {
		let maxExisting = candidate;
		for (const num of existing) {
			if (num > maxExisting) maxExisting = num;
		}
		candidate = maxExisting + 1;
	}
	return `handoff-${String(candidate).padStart(3, "0")}.md`;
}

export interface CommitHandoffInput {
	readonly handoffRoot: string;
	readonly chainId: string;
	readonly chainIndex: number;
	readonly nextSessionFocus: string;
	readonly markdown: string;
	readonly config: LonewolfConfig;
	readonly isTaskComplete: boolean;
}

export interface CommitHandoffResult {
	readonly handoffPath: string;
	readonly archivedFiles: string[];
	readonly meta: ChainMeta;
}

/**
 * Write-Before-Archive atomic handoff commit:
 * 1. Redact & atomically write new handoff-NNN.md in chain root.
 * 2. Move any older handoff-*.md from chain root into archive/.
 * 3. Atomically update meta.json under chains/.meta-lock (and release active.lock if completed).
 * 4. Rolling cleanup of archive/ keeping keepLast newest files.
 */
export function commitHandoff(input: CommitHandoffInput): CommitHandoffResult {
	const chainDir = getChainDir(input.handoffRoot, input.chainId);
	mkdirSync(chainDir, { recursive: true });

	const fileName = nextHandoffFilename(chainDir, input.chainIndex);
	const newHandoffPath = join(chainDir, fileName);
	const redactedMarkdown = redactSecrets(input.markdown);
	const redactedFocus = redactSecrets(input.nextSessionFocus.trim());

	// Step 1: Write new handoff atomically before touching any existing active handoff.
	writeFileAtomic(newHandoffPath, redactedMarkdown);

	// Step 2: Archive older handoff-*.md files in chain root.
	const archivedFiles: string[] = [];
	const archiveDir = join(chainDir, ARCHIVE_DIR_NAME);
	for (const name of readdirSync(chainDir)) {
		if (name === fileName || !HANDOFF_FILE_REGEX.test(name)) continue;
		mkdirSync(archiveDir, { recursive: true });
		let targetPath = join(archiveDir, name);
		if (existsSync(targetPath)) {
			const stem = name.replace(/\.md$/, "");
			targetPath = join(archiveDir, `${stem}-${Date.now()}.md`);
		}
		renameSync(join(chainDir, name), targetPath);
		archivedFiles.push(targetPath);
	}

	// Step 3: Atomically update meta.json (and release lock if completed).
	const meta: ChainMeta = {
		status: input.isTaskComplete ? "completed" : "pending",
		activeSessionId: readChainLock(input.handoffRoot, input.chainId)?.sessionId,
		handoffPath: newHandoffPath,
		chainIndex: input.chainIndex,
		nextSessionFocus: redactedFocus,
		config: {
			...input.config,
			blockedSubagentTools: [...input.config.blockedSubagentTools],
		},
		updatedAt: new Date().toISOString(),
	};
	writeChainMeta(input.handoffRoot, input.chainId, meta);
	if (input.isTaskComplete) {
		releaseChainLock(input.handoffRoot, input.chainId);
	}

	// Step 4: Rolling archive cleanup (never touches active handoff or other chains).
	cleanupArchive(input.handoffRoot, input.chainId, input.config.keepLast);

	return {
		handoffPath: newHandoffPath,
		archivedFiles,
		meta,
	};
}

/** Layer 1 cleanup: rolling archive retention per chain. */
export function cleanupArchive(handoffRoot: string, chainId: string, keepLast: number): number {
	const archiveDir = join(getChainDir(handoffRoot, chainId), ARCHIVE_DIR_NAME);
	if (!existsSync(archiveDir)) return 0;
	const retention = Math.max(0, Math.trunc(keepLast));
	let entries: Array<{ path: string; name: string; mtimeMs: number }>;
	try {
		entries = readdirSync(archiveDir)
			.filter((name) => name.endsWith(".md"))
			.map((name) => {
				const fullPath = join(archiveDir, name);
				let mtimeMs = 0;
				try { mtimeMs = statSync(fullPath).mtimeMs; } catch { /* ignore */ }
				return { path: fullPath, name, mtimeMs };
			});
	} catch {
		return 0;
	}
	entries.sort((a, b) => (b.mtimeMs !== a.mtimeMs ? b.mtimeMs - a.mtimeMs : b.name.localeCompare(a.name)));
	let removed = 0;
	for (const entry of entries.slice(retention)) {
		try {
			rmSync(entry.path, { force: true });
			removed++;
		} catch {
			// Best-effort cleanup.
		}
	}
	return removed;
}

/** Layer 2 cleanup: silent TTL expiration on session_start. */
export function cleanupExpiredChains(
	handoffRoot: string,
	retentionDays: number,
	nowMs = Date.now(),
): { removedArchives: number; removedChains: number } {
	const cutoff = nowMs - Math.max(0, retentionDays) * 86_400_000;
	let removedArchives = 0;
	let removedChains = 0;

	for (const chainId of listAllChainDirs(handoffRoot)) {
		if (hasLiveChainLock(handoffRoot, chainId)) continue;
		const meta = readChainMeta(handoffRoot, chainId);
		if (meta?.status === "pending") continue;

		const chainDir = getChainDir(handoffRoot, chainId);
		const updatedMs = meta?.updatedAt ? Date.parse(meta.updatedAt) : Number.NaN;
		if (meta?.status === "completed" && Number.isFinite(updatedMs) && updatedMs < cutoff) {
			try {
				rmSync(chainDir, { recursive: true, force: true });
				removedChains++;
			} catch {
				// Best-effort cleanup.
			}
			continue;
		}

		const archiveDir = join(chainDir, ARCHIVE_DIR_NAME);
		if (!existsSync(archiveDir)) continue;
		try {
			for (const name of readdirSync(archiveDir)) {
				const filePath = join(archiveDir, name);
				try {
					if (statSync(filePath).mtimeMs < cutoff) {
						rmSync(filePath, { force: true });
						removedArchives++;
					}
				} catch {
					// Ignore individual file errors.
				}
			}
		} catch {
			// Ignore archive scan errors.
		}
	}

	return { removedArchives, removedChains };
}

/** Layer 4a cleanup: /lonewolf clean (archives of non-pending unlocked chains). */
export function cleanupCompletedArchives(
	handoffRoot: string,
): { removedArchives: number; removedChains: number; skippedLocked: number } {
	let removedArchives = 0;
	let skippedLocked = 0;

	for (const chainId of listAllChainDirs(handoffRoot)) {
		if (hasLiveChainLock(handoffRoot, chainId)) {
			skippedLocked++;
			continue;
		}
		const meta = readChainMeta(handoffRoot, chainId);
		if (meta?.status === "pending") continue;
		const archiveDir = join(getChainDir(handoffRoot, chainId), ARCHIVE_DIR_NAME);
		if (!existsSync(archiveDir)) continue;
		try {
			for (const name of readdirSync(archiveDir)) {
				const filePath = join(archiveDir, name);
				try {
					rmSync(filePath, { force: true });
					removedArchives++;
				} catch {
					// Best-effort cleanup.
				}
			}
		} catch {
			// Best-effort cleanup.
		}
	}

	return { removedArchives, removedChains: 0, skippedLocked };
}

/** Layer 4b cleanup: /lonewolf clean --all (all unlocked chain directories; locked live chains preserved). */
export function cleanupAllUnlockedChains(
	handoffRoot: string,
): { removedArchives: number; removedChains: number; skippedLocked: number } {
	let removedChains = 0;
	let skippedLocked = 0;

	for (const chainId of listAllChainDirs(handoffRoot)) {
		if (hasLiveChainLock(handoffRoot, chainId)) {
			skippedLocked++;
			continue;
		}
		try {
			rmSync(getChainDir(handoffRoot, chainId), { recursive: true, force: true });
			removedChains++;
		} catch {
			// Best-effort cleanup.
		}
	}

	return { removedArchives: 0, removedChains, skippedLocked };
}

function summarizeMessageContent(message: unknown): string | undefined {
	if (!message || typeof message !== "object") return undefined;
	const record = message as Record<string, unknown>;
	const role = typeof record.role === "string" ? record.role : "";

	if (role === "toolResult") {
		const toolName = typeof record.toolName === "string" && record.toolName ? record.toolName : "tool";
		if (record.isError === true) {
			const errText = extractPlainTextBlocks(record.content).slice(0, 160);
			return errText ? `[toolResult:${toolName} ERROR] ${errText}` : `[toolResult:${toolName} ERROR]`;
		}
		return `[toolResult:${toolName}] ok`;
	}

	if (role === "user" || role === "assistant") {
		const text = extractPlainTextBlocks(record.content).trim();
		if (!text) return undefined;
		return `[${role}] ${text}`;
	}

	return undefined;
}

function extractPlainTextBlocks(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const chunks: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const item = block as Record<string, unknown>;
		// Explicitly skip thinking blocks and non-text blocks.
		if (item.type === "text" && typeof item.text === "string") {
			chunks.push(item.text);
		}
	}
	return chunks.join("\n");
}

function truncateChars(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return `${text.slice(0, Math.max(0, maxChars - 3))}...`;
}

export function extractOverflowMessageSummaries(branchEntries: readonly SessionEntry[]): string[] {
	const collected: string[] = [];
	for (let i = branchEntries.length - 1; i >= 0 && collected.length < OVERFLOW_MAX_MESSAGES; i--) {
		const entry = branchEntries[i];
		if (entry.type !== "message") continue;
		const summary = summarizeMessageContent(entry.message);
		if (!summary) continue;
		collected.push(redactSecrets(truncateChars(summary.replace(/\s+/g, " ").trim(), OVERFLOW_MAX_ENTRY_CHARS)));
	}
	collected.reverse();

	// Enforce total 4,000-character budget across all extracted entries.
	const bounded: string[] = [];
	let total = 0;
	for (const item of collected) {
		if (total >= OVERFLOW_MAX_TOTAL_CHARS) break;
		const remaining = OVERFLOW_MAX_TOTAL_CHARS - total;
		const piece = item.length <= remaining ? item : truncateChars(item, remaining);
		bounded.push(piece);
		total += piece.length;
	}
	return bounded;
}

export async function buildEmergencyOverflowHandoff(
	pi: Pick<ExtensionAPI, "exec">,
	ctx: Pick<ExtensionContext, "cwd" | "sessionManager">,
	state: LonewolfState,
	handoffRoot: string,
	branchEntries: readonly SessionEntry[],
	signal?: AbortSignal,
): Promise<CommitHandoffResult> {
	const chainId = state.chainId!;
	// Neither the model's draft nor its automatic user-role echo is verified progress or authorization.
	const stage = state.enhancement;
	const summaries = extractOverflowMessageSummaries(branchEntries.filter(e => e.id !== stage?.a1 && e.id !== stage?.u2));
	const gitSnapshot = await collectGitSnapshot(pi, ctx.cwd, {
		timeoutMs: OVERFLOW_GIT_TIMEOUT_MS,
		signal,
	});
	const sourceSession = ctx.sessionManager.getSessionFile() ?? "(in-memory)";

	const markdown = renderHandoffMarkdown({
		chainId,
		chainIndex: state.chainIndex,
		createdAt: new Date().toISOString(),
		triggerReason: LIFECYCLE_TEXT.overflowEmergencyReason,
		sourceSession,
		nextSessionFocus: "Recover from context overflow, verify current workspace/Git state, and resume the in-progress task.",
		verifiedState:
			summaries.length > 0
				? summaries
				: ["Context overflow occurred before recent text messages could be extracted; inspect workspace files directly."],
		uncertaintiesAndBlockers: [
			"Emergency fallback handoff was auto-generated after a context overflow; verify the latest file edits and test results on disk.",
			...(stage?.u1 ? ["Verify the original user request and restrictions. Prompt enhancement is not progress or additional permission."] : []),
		],
		rejectedAlternatives: ["No structured rejected alternatives were recorded before context overflow."],
		artifactRefs: [sourceSession === "(in-memory)" ? ctx.cwd : sourceSession],
		nextActions: [
			"Run `git status` and `git diff` (or inspect recently edited files) to confirm the current state of work.",
			"Continue the task from the verified state above.",
		],
		suggestedSkills: [],
		gitSnapshot,
		isEmergencyOverflow: true,
	});

	return commitHandoff({
		handoffRoot,
		chainId,
		chainIndex: state.chainIndex,
		nextSessionFocus: "Recover from context overflow and continue the task.",
		markdown,
		config: state.config,
		isTaskComplete: false,
	});
}

export function basenameOf(path: string): string {
	return basename(path);
}
