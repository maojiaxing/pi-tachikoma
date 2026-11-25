/**
 * A minimal MCP server over stdio for tests and checks: one tool, `echo`, and one resource. It appends what
 * happens to it to the file named in MCP_ECHO_LOG, so a test can see its calls and that its process ended.
 */
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

interface Request { id?: number | string; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: { text?: unknown }; uri?: string } }

const logFile = process.env.MCP_ECHO_LOG;
const log = (line: string): void => { if (logFile) appendFileSync(logFile, `${line}\n`); };
const reply = (id: Request["id"], result: unknown): void => { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`); };
const TOOLS = [{ name: "echo", description: "Returns the text it is given.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }];
const RESOURCE = { uri: "echo://notes", name: "notes", mimeType: "text/plain" };

log(`started ${process.pid}`);
createInterface({ input: process.stdin }).on("line", (line) => {
	let request: Request;
	try { request = JSON.parse(line); }
	catch { return; }
	// A message without an id is a notification and gets no answer.
	if (request.id === undefined) return;
	if (request.method === "initialize") {
		if (process.env.MCP_ECHO_FAIL_INITIALIZE === "1") {
			process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "Fixture initialization refused" } })}\n`);
			return;
		}
		reply(request.id, { protocolVersion: request.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "echo", version: "1.0.0" } });
	} else if (request.method === "tools/list") reply(request.id, { tools: TOOLS });
	else if (request.method === "tools/call") {
		log(`call ${request.params?.name} ${JSON.stringify(request.params?.arguments ?? {})}`);
		reply(request.id, { content: [{ type: "text", text: `ECHO:${String(request.params?.arguments?.text)}` }] });
	} else if (request.method === "resources/list") reply(request.id, { resources: [RESOURCE] });
	else if (request.method === "resources/templates/list") reply(request.id, { resourceTemplates: [] });
	else if (request.method === "resources/read") {
		log(`read ${request.params?.uri}`);
		reply(request.id, { contents: [{ uri: RESOURCE.uri, mimeType: RESOURCE.mimeType, text: "ECHO_NOTES" }] });
	} else if (request.method === "ping") reply(request.id, {});
	else process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } })}\n`);
}).on("close", () => {
	log(`stopped ${process.pid}`);
	process.exit(0);
});
