/** One-use local bootstrap: caller environment and runtime credentials never enter artifacts or Core argv. */
import { randomUUID } from "node:crypto";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isRecord } from "./protocol.ts";
import { BOOTSTRAP_PIPE_PREFIX, CHILD_ENV_PREFIX } from "../../../shared/legacy-names.ts";

export interface HerdrRuntimeAuth {
	provider: string;
	apiKey: string;
	headers?: Record<string, string | null>;
}
export interface CredentialBootstrap {
	version: 1;
	id: string;
	environment: Record<string, string>;
	runtimeAuth?: HerdrRuntimeAuth;
}

export async function createCredentialBootstrap(id: string, environment: NodeJS.ProcessEnv, runtimeAuth?: HerdrRuntimeAuth): Promise<{ socket: string; close(): void }> {
	const socket = process.platform === "win32"
		? String.raw`\\.\pipe` + "\\" + `${BOOTSTRAP_PIPE_PREFIX}${randomUUID()}`
		: join(tmpdir(), `picm-${randomUUID()}.sock`);
	const payload: CredentialBootstrap = {
		version: 1, id, runtimeAuth,
		environment: Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] =>
			typeof entry[1] === "string" && !new RegExp(`^(?:HC_|HERDR_|${CHILD_ENV_PREFIX}|PI_SESSION_|PI_SUBAGENT_|PI_DENY_TOOLS$|PI_HERDR_AGENTS_SESSION$|PI_LAUNCH_SESSION_ENV$|PI_ENTRYPOINT$|PI_RUNTIMES$|PI_PROVIDER$|PI_MODEL$|PI_REASONING_LEVEL$|TERM(?:_.*)?$|COLORTERM$)`, "i").test(entry[0]))),
	};
	let timeout: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	const connections = new Set<Socket>();
	const close = (): void => {
		if (closed) return;
		closed = true;
		if (timeout) clearTimeout(timeout);
		if (server.listening) server.close();
		for (const connection of connections) connection.destroy();
	};
	const server = createServer((connection) => {
		connections.add(connection);
		connection.on("close", () => { connections.delete(connection); });
		connection.setTimeout(5000, () => connection.destroy());
		connection.on("error", () => connection.destroy());
		let request = "";
		connection.setEncoding("utf8");
		connection.on("data", (chunk: string) => {
			request += chunk;
			if (request.length > 1024) { connection.destroy(); return; }
			if (!request.includes("\n")) return;
			try {
				const value: unknown = JSON.parse(request.trim());
				if (closed || !isRecord(value) || value.id !== id) { connection.destroy(); return; }
				connections.delete(connection);
				connection.end(JSON.stringify(payload));
				close();
			} catch { connection.destroy(); }
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(socket, () => { server.off("error", reject); resolve(); });
	});
	server.on("error", close);
	server.unref();
	timeout = setTimeout(close, 90_000);
	timeout.unref();
	return { socket, close };
}

export async function readCredentialBootstrap(socket: string, id: string): Promise<CredentialBootstrap> {
	const text = await new Promise<string>((resolve, reject) => {
		const connection = createConnection(socket);
		let response = "";
		connection.setEncoding("utf8");
		connection.setTimeout(15_000, () => connection.destroy(new Error("Core child bootstrap timed out")));
		connection.on("error", reject);
		connection.on("connect", () => connection.write(JSON.stringify({ id }) + "\n"));
		connection.on("data", (chunk: string) => {
			response += chunk;
			if (Buffer.byteLength(response) > 1024 * 1024) connection.destroy(new Error("Core bootstrap exceeded its size limit"));
		});
		connection.on("end", () => resolve(response));
	});
	const value: unknown = JSON.parse(text);
	if (!isRecord(value) || value.version !== 1 || value.id !== id || !isRecord(value.environment)
		|| !Object.values(value.environment).every((entry) => typeof entry === "string")
		|| (value.runtimeAuth !== undefined && (!isRecord(value.runtimeAuth) || typeof value.runtimeAuth.provider !== "string" || typeof value.runtimeAuth.apiKey !== "string"
			|| (value.runtimeAuth.headers !== undefined && (!isRecord(value.runtimeAuth.headers) || !Object.values(value.runtimeAuth.headers).every((header) => header === null || typeof header === "string")))))) {
		throw new Error("Invalid owned Core child bootstrap response");
	}
	return value as unknown as CredentialBootstrap;
}
