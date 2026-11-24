/** Parse, never evaluate, workflow metadata before any worker or agent starts. */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

export interface WorkflowMeta { name: string; description: string; phases: string[]; }
export interface WorkflowScript { meta: WorkflowMeta; body: string; source: string; }
interface SyntaxNode { type: string; start: number; end: number; [key: string]: unknown; }
function node(value: unknown): SyntaxNode {
	if (!value || typeof value !== "object" || !("type" in value)) throw new Error("Workflow meta must contain only JSON literals.");
	return value as SyntaxNode;
}
function literal(value: unknown): unknown {
	const syntax = node(value);
	if (syntax.type === "Literal" && !syntax.regex && typeof syntax.value !== "bigint") {
		if (typeof syntax.value === "number" && !Number.isFinite(syntax.value)) throw new Error("Workflow meta numbers must be finite.");
		return syntax.value;
	}
	if (syntax.type === "UnaryExpression" && ["+", "-"].includes(String(syntax.operator))) {
		const number = literal(syntax.argument);
		if (typeof number === "number") return syntax.operator === "-" ? -number : number;
	}
	if (syntax.type === "ArrayExpression") return (syntax.elements as unknown[]).map(literal);
	if (syntax.type === "ObjectExpression") {
		const entries = (syntax.properties as unknown[]).map((property) => {
			const item = node(property);
			if (item.type !== "Property" || item.computed || item.shorthand || item.method || item.kind !== "init") throw new Error("Workflow meta cannot use spreads, computed keys, getters or methods.");
			const key = node(item.key);
			const name = key.type === "Identifier" ? String(key.name) : String(literal(key));
			if (["__proto__", "constructor", "prototype"].includes(name)) throw new Error("Workflow meta contains an unsafe property name.");
			return [name, literal(item.value)] as const;
		});
		if (new Set(entries.map(([key]) => key)).size !== entries.length) throw new Error("Workflow meta cannot contain duplicate keys.");
		return Object.fromEntries(entries);
	}
	throw new Error("Workflow meta must contain only JSON literals.");
}
function visit(value: unknown, inspect: (syntax: SyntaxNode) => void): void {
	if (!value || typeof value !== "object") return;
	if (Array.isArray(value)) { for (const item of value) visit(item, inspect); return; }
	if ("type" in value) inspect(value as SyntaxNode);
	for (const item of Object.values(value)) visit(item, inspect);
}

export function parseWorkflowScript(source: string): WorkflowScript {
	if (Buffer.byteLength(source) > 1_048_576) throw new Error("Workflow scripts are limited to 1 MiB.");
	const { parse } = require("acorn") as typeof import("acorn");
	const program = parse(source, { ecmaVersion: "latest", sourceType: "module", allowReturnOutsideFunction: true });
	const first = program.body[0] as unknown as SyntaxNode | undefined;
	if (!first || first.type !== "ExportNamedDeclaration") throw new Error("The first workflow statement must be export const meta = { name, description }.");
	const declaration = node(first.declaration);
	const declarations = declaration.declarations as unknown[];
	if (declaration.type !== "VariableDeclaration" || declaration.kind !== "const" || declarations?.length !== 1) throw new Error("Workflow meta must be one exported const declaration.");
	const binding = node(declarations[0]);
	if (node(binding.id).type !== "Identifier" || node(binding.id).name !== "meta" || node(binding.init).type !== "ObjectExpression") throw new Error("Workflow meta must be a plain object literal.");
	const value = literal(binding.init) as Record<string, unknown>;
	if (typeof value.name !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.name) || value.name.length > 64) throw new Error("Workflow meta.name must be a kebab-case name of at most 64 characters.");
	if (typeof value.description !== "string" || !value.description.trim()) throw new Error("Workflow meta.description must be a nonempty string.");
	if (value.phases !== undefined && (!Array.isArray(value.phases) || value.phases.length > 1000 || value.phases.some((phase) => typeof phase !== "string" || !phase.trim()))) throw new Error("Workflow meta.phases must be an array of at most 1000 nonempty strings.");
	visit(program, (syntax) => {
		if (syntax.type === "ImportExpression" || syntax.type === "ImportDeclaration") throw new Error("Workflow scripts cannot import modules.");
		if (syntax.type.startsWith("Export") && syntax !== first && syntax.start !== first.start) throw new Error("Only workflow meta may be exported.");
	});
	return { meta: { name: value.name, description: value.description, phases: (value.phases as string[] | undefined) ?? [] }, body: source.slice(declaration.start), source };
}
