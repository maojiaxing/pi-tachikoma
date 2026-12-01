/** Best-effort *display* snapshots, outside rendering. Missing (null) is not unreadable (undefined). */
import { open, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BashFileEdit } from "../bash/file-edit.ts";
import { langForFile } from "../diff/highlight.ts";
import { parseDiff } from "../diff/model.ts";

const MAX_BYTES = 1_000_000;
function expand(path: string): string {
	if (path === "~") return homedir();
	if (/^~\//.test(path) || (process.platform === "win32" && path.startsWith("~\\"))) return join(homedir(), path.slice(2));
	if (process.platform === "win32") return path.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/|$)/i, "$1:/");
	return path;
}
export function toolFilePath(cwd: string, input: string): string {
	const path = input.replace(/^@/, "").replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
	return resolve(cwd, path.startsWith("file://") ? fileURLToPath(path) : expand(path));
}
export async function readPreviewFile(path: string): Promise<string | undefined | null> {
	try {
		const info = await stat(path);
		if (!info.isFile() || info.size > MAX_BYTES) return undefined;
		const file = await open(path, "r");
		try {
			// Bound even a file which grows after stat(). Avoid reading special or binary files into history.
			const buffer = Buffer.alloc(info.size + 1);
			let bytes = 0;
			while (bytes < buffer.length) {
				const { bytesRead } = await file.read(buffer, bytes, buffer.length - bytes);
				if (!bytesRead) break;
				bytes += bytesRead;
			}
			if (bytes !== info.size) return undefined;
			const slice = buffer.subarray(0, bytes);
			return slice.includes(0) ? undefined : slice.toString("utf8");
		} finally { await file.close(); }
	} catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined; }
}
export async function snapshotBashFiles(cwd: string, edit: BashFileEdit) {
	const base = edit.cd ? resolve(cwd, expand(edit.cd)) : cwd;
	// The command still runs if preview is too large. No unbounded fan-out of open handles.
	const paths = [...new Set(edit.paths)];
	if (paths.length > 32) return [];
	const snapshots = [];
	for (const path of paths) {
		const absolute = resolve(base, expand(path));
		snapshots.push({ path, absolute, before: await readPreviewFile(absolute) });
	}
	return snapshots;
}
export async function finishBashSnapshots(snapshots: Awaited<ReturnType<typeof snapshotBashFiles>>) {
	const changes = [];
	for (const { path, absolute, before } of snapshots) {
		if (before === undefined) continue;
		const after = await readPreviewFile(absolute);
		if (typeof after === "string" && before !== after) changes.push({ path, created: before === null, diff: parseDiff(before ?? "", after), language: langForFile(path) });
	}
	return changes;
}
