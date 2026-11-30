/** Turns the registry into the read-only data every presenter draws. */
import type { AgentRecord, AgentView, SuiteSnapshot } from "../contracts.ts";

function countDescendants(record: AgentRecord, records: AgentRecord[]): number {
	const children = records.filter((candidate) => candidate.parentId === record.id);
	return children.reduce((total, child) => total + 1 + countDescendants(child, records), 0);
}

export function buildSnapshot(records: AgentRecord[]): SuiteSnapshot {
	const agents: AgentView[] = [...records].sort((left, right) => left.startedAt - right.startedAt).map((record) => ({
		id: record.id, name: record.name, backend: record.backend, kind: record.kind, definitionName: record.definitionName,
		description: record.description, color: record.color, model: record.model, parentId: record.parentId, depth: record.depth,
		descendantCount: countDescendants(record, records), state: record.state, idleSince: record.idleSince, activity: record.activity,
		toolCount: record.toolCount, tokenCount: record.tokenCount, startedAt: record.startedAt, endedAt: record.endedAt,
		error: record.error, sessionFile: record.sessionFile,
		...(record.worktree ? { worktree: Object.freeze({ path: record.worktree.path, branch: record.worktree.branch,
			repository: record.worktree.repository, baseRef: record.worktree.baseCommit, recordState: record.worktree.state }) } : {}),
	}));
	return { agents };
}
