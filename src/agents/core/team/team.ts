/** The team lead and its members share a roster and one mailbox per recipient. */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { writeFileAtomic } from "../../../shared/atomic-file.ts";
import { withFileLock } from "../../../shared/file-lock.ts";
import type { AgentMessage, TeamContext, TeamContent } from "../../contracts.ts";
import { appendInbox } from "./mailbox.ts";

export const TEAM_LEAD = "team-lead";
export interface TeamMember { agentId: string; name: string; agentType: string; backend?: string; shutdown?: { id: string; approved?: boolean }; }
interface Roster { name: string; leadSessionId: string; members: TeamMember[]; }

export function sessionTeam(agentDir: string, sessionId: string): TeamContext {
	const name = `session-${sessionId.slice(0, 8)}`;
	if (!/^session-[\w-]+$/.test(name)) throw new Error("Invalid team session id.");
	return { name, sessionId, directory: join(agentDir, "teams", name), tasks: join(agentDir, "tasks", name) };
}

function roster(team: TeamContext): Roster {
	const path = join(team.directory, "config.json");
	const saved: Roster = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {
		name: team.name, leadSessionId: team.sessionId, members: [{ agentId: team.sessionId, name: TEAM_LEAD, agentType: TEAM_LEAD }],
	};
	if (saved.leadSessionId !== team.sessionId) throw new Error(`Team ${team.name} belongs to another session.`);
	return saved;
}

function updateRoster<T>(team: TeamContext, change: (value: Roster) => T): T {
	const path = join(team.directory, "config.json");
	return withFileLock(path, () => {
		const value = roster(team);
		const result = change(value);
		writeFileAtomic(path, JSON.stringify(value));
		return result;
	});
}

export function initializeTeam(team: TeamContext): void { updateRoster(team, () => {}); }

export function addTeammate(team: TeamContext, member: TeamMember): void {
	updateRoster(team, (value) => {
		if (value.members.some((other) => other.name.toLowerCase() === member.name.toLowerCase()) || ["main", "user", "*"].includes(member.name.toLowerCase())) throw new Error(`Team member name already in use or reserved: ${member.name}`);
		value.members.push(member);
	});
}

export function removeTeammate(team: TeamContext, agentId: string): void {
	if (existsSync(join(team.directory, "config.json"))) updateRoster(team, (value) => { value.members = value.members.filter((member) => member.agentId !== agentId); });
}

export function closeTeam(team: TeamContext): void {
	if (!existsSync(join(team.directory, "config.json"))) return;
	roster(team);
	rmSync(team.directory, { recursive: true, force: true });
}

export function teamInbox(team: TeamContext, name: string): string {
	// Keep simple names readable and encode characters reserved by Windows or the host filesystem.
	const file = /^[a-z][a-z0-9_-]{0,62}$/i.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name) ? name : `~${Buffer.from(name).toString("base64url")}`;
	return join(team.directory, "inboxes", `${file}.json`);
}

export function sendTeamMessage(team: TeamContext, sender: string, to: string, body: TeamContent, summary?: string): TeamMember {
	const resolveMember = (value: Roster) => {
		if (!value.members.some((m) => m.name === sender)) throw new Error(`Unknown team sender: ${sender}`);
		const recipient = value.members.find((m) => m.agentId === to || m.name === (to === "main" ? TEAM_LEAD : to));
		if (!recipient) throw new Error(`Unknown team recipient: ${to}`);
		return recipient;
	};
	if (typeof body === "string") {
		const recipient = resolveMember(roster(team));
		appendInbox(teamInbox(team, recipient.name), { from: sender, text: body, summary });
		return recipient;
	}
	return updateRoster(team, (value) => {
		const recipient = resolveMember(value);
		let message: AgentMessage;
		if (body.type === "shutdown_request") {
			if (sender !== TEAM_LEAD || recipient.name === TEAM_LEAD) throw new Error("Only the lead can request a teammate's shutdown.");
			const id = randomUUID();
			recipient.shutdown = { id };
			message = { from: sender, text: `Shutdown requested (${id}). ${body.reason ?? ""}\nSend team-lead a shutdown_response with this requestId, approve and reason.`, summary };
		} else {
			const member = value.members.find((m) => m.name === sender)!;
			if (recipient.name !== TEAM_LEAD || member.shutdown?.id !== body.requestId || member.shutdown.approved !== undefined) throw new Error("No matching pending shutdown request.");
			if (!body.approve && !body.reason?.trim()) throw new Error("A declined shutdown needs a reason.");
			member.shutdown.approved = body.approve;
			message = { from: sender, text: `Shutdown ${body.approve ? "accepted" : "declined"}. ${body.reason ?? ""}`, shutdownResponse: { id: body.requestId, approved: body.approve } };
		}
		appendInbox(teamInbox(team, recipient.name), message);
		return recipient;
	});
}

export function approvedShutdown(team: TeamContext, name: string, id: string): boolean {
	const request = roster(team).members.find((member) => member.name === name)?.shutdown;
	return request?.id === id && request.approved === true;
}
