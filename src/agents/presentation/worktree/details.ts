/** Pure workspace labels and detail lines. All disk/Git observations arrive in the view. */
import type { WorktreeView } from "./view.ts";

function safeText(value: string): string {
	return value.replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, "")
		.replace(/(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])[^\x1b\x9c]*(?:\x1b\\|\x9c|$)/g, "")
		.replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b[ -/]*[0-~]/g, "")
		.replace(/[\x00-\x1f\x7f-\x9f]/g, "");
}
function changeLabel(view: WorktreeView): string {
	if (view.availability === "missing") return "workspace missing";
	if (view.availability === "unknown") return "";
	switch (view.changeSummary) {
		case "clean": return "clean";
		case "dirty": return "uncommitted changes";
		case "committed": return "committed changes";
		case "dirty-and-committed": return "commits and uncommitted changes";
		case "unknown": return view.dirtyCount ? "uncommitted changes · commits unknown" : "";
	}
}
export function renderWorktreeBadge(view: WorktreeView | undefined, _requested = false): string {
	if (!view || view.recordState !== "retained") return "";
	const change = changeLabel(view);
	return change ? "[worktree · retained · " + change + "]" : "[worktree · retained]";
}
export function renderWorkspaceDetails(view: WorktreeView | undefined): string[] {
	if (!view) return [];
	const change = changeLabel(view);
	const lines = ["Workspace", "  Repository  " + safeText(view.repository), "  Branch      " + safeText(view.branch),
		"  Path        " + safeText(view.path), "  Base        " + safeText(view.baseRef),
		"  State       " + (change ? view.recordState + " · " + change : view.recordState)];
	if (view.commitCount !== undefined) lines.push("  Commits     " + view.commitCount);
	if (view.dirtyCount !== undefined) lines.push("  Changed     " + view.dirtyCount);
	return lines;
}
export function renderWorktreeCompletionNotice(view: WorktreeView | undefined): string[] {
	if (!view) return [];
	const title = view.recordState === "retained" ? "Worktree retained" : view.recordState === "removed" ? "Worktree removed" : "Worktree active";
	const change = changeLabel(view);
	const lines = [change ? title + " · " + change : title, "Path: " + safeText(view.path), "Branch: " + safeText(view.branch)];
	// Unknown/dirty-only work is not a saved mergeable branch. A mixed workspace still has unsaved files.
	if (view.availability === "available" && (view.changeSummary === "committed" || view.changeSummary === "dirty-and-committed") && (view.commitCount ?? 0) > 0) {
		lines.push("Merge committed changes from " + safeText(view.branch) + " in " + safeText(view.repository) + ".");
		if (view.changeSummary === "dirty-and-committed") lines.push("Uncommitted changes remain in the worktree; merging the branch does not include them.");
	}
	return lines;
}
