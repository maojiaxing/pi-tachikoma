/** Herdr App stores tab split weights in Core's versioned herdr-app document. A column uses
 * equal flex weights so resizing the window also keeps the teammate panes the same height. */
import { spawn } from "node:child_process";
import { isRecord } from "./protocol.ts";

export type BalanceResult = "pending" | "balanced" | "changed";
type LayoutNode = { type?: string; content?: { terminal?: string }; size?: { weight?: number; px?: number }; children?: LayoutNode[] };

/** Change only the column directly to the right of the lead, once it contains exactly this roster. */
export function equalizeTeamColumn(document: unknown, parent: string, addresses: readonly string[]): BalanceResult {
	if (!isRecord(document) || !Array.isArray(document.spaces)) return "pending";
	const expected = new Set(addresses);
	if (expected.size < 2) return "balanced";
	function visit(node: LayoutNode): BalanceResult {
		const children = node.children ?? [];
		if (node.type === "row") {
			const lead = children.findIndex((child) => child.content?.terminal === parent);
			const column = lead >= 0 ? children[lead + 1] : undefined;
			if (column?.type === "column" && column.children?.length === expected.size && column.children.every((child) => expected.has(child.content?.terminal ?? ""))) {
				const members = column.children;
				const weights = members.map((member) => member.size?.px === undefined ? member.size?.weight ?? 1 : undefined);
				if (weights[0] !== undefined && weights.every((weight) => weight === weights[0])) return "balanced";
				for (const member of members) member.size = { weight: 1 };
				return "changed";
			}
		}
		for (const child of children) {
			const result = visit(child);
			if (result !== "pending") return result;
		}
		return "pending";
	}
	for (const space of document.spaces) {
		for (const tab of space.tabs ?? []) {
			if (!isRecord(tab.root)) continue;
			const result = visit(tab.root);
			if (result !== "pending") return result;
		}
	}
	return "pending";
}

/** One line of JSON-RPC through the same bound Core connection used to launch the teammates. */
export function layoutDocumentRpc(method: "doc.get" | "doc.set", params: Record<string, unknown> = {}): Promise<{ version: number; value?: unknown }> {
	return new Promise((resolve, reject) => {
		const child = spawn("hc", ["connect"], { windowsHide: true, timeout: 4000, stdio: ["pipe", "pipe", "ignore"],
			env: { ...process.env, HC_SOCKET: process.env.HC_TERMINAL_SOCKET || process.env.HC_SOCKET } });
		let data = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => { data += chunk; });
		child.once("error", reject);
		child.stdin.once("error", reject);
		child.once("close", (code) => {
			try {
				if (code !== 0) throw new Error(`hc connect exited with ${code}`);
				const response = JSON.parse(data.trim());
				if (response.id !== 1 || !Number.isSafeInteger(response.result?.version)) throw new Error(response.error?.data?.kind ?? "Invalid layout document response");
				resolve(response.result);
			} catch (error) { reject(error); }
		});
		child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { name: "herdr-app", ...params } }) + "\n");
	});
}

/** Wait for the App to publish its pane placements. Retry a conflict against a fresh document. */
export function createTeamColumnBalancer() {
	let roster: string[] = [];
	let revision = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let working = false;
	const schedule = (delay: number) => {
		if (timer || working || roster.length < 2) return;
		timer = setTimeout(async () => {
			timer = undefined;
			working = true;
			const current = revision;
			let balanced = false;
			try {
				const parent = process.env.HC_TERMINAL_ID;
				if (!parent) return;
				const doc = await layoutDocumentRpc("doc.get");
				if (current !== revision) return;
				const result = equalizeTeamColumn(doc.value, parent, roster);
				if (result === "changed") await layoutDocumentRpc("doc.set", { version: doc.version, value: doc.value });
				balanced = result !== "pending";
			} catch { /* The App may still be publishing its split, or the document version changed. */ }
			finally {
				working = false;
				if (!balanced || current !== revision) schedule(1000);
			}
		}, delay);
		timer.unref();
	};
	return {
		update(addresses: string[]) {
			const next = addresses.sort();
			if (next.join(",") === roster.join(",")) return;
			roster = next;
			revision++;
			schedule(350);
		},
		dispose() { roster = []; revision++; clearTimeout(timer); timer = undefined; },
	};
}
