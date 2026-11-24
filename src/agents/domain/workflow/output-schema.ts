/** Compile schemas before launching an agent, and validate only JSON outputs. */
import { createRequire } from "node:module";
import type { Ajv } from "ajv";
export interface OutputSchema { source: Record<string, unknown>; check(value: unknown): string | undefined; }
const require = createRequire(import.meta.url);
let validator: Ajv | undefined;
function schemaValidator(): Ajv {
	if (!validator) {
		const { Ajv } = require("ajv") as typeof import("ajv");
		validator = new Ajv({ allErrors: true, strict: false, validateSchema: true });
	}
	return validator;
}
function matchesType(value: unknown, type: unknown): boolean {
	if (Array.isArray(type)) return type.some((name) => matchesType(value, name));
	if (type === undefined) return true;
	if (type === "null") return value === null;
	if (type === "array") return Array.isArray(value);
	if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
	if (type === "integer") return typeof value === "number" && Number.isInteger(value);
	return typeof value === type;
}
function contradictions(value: unknown): void {
	if (!value || typeof value !== "object") return;
	if (Array.isArray(value)) { for (const item of value) contradictions(item); return; }
	const schema = value as Record<string, unknown>;
	for (const [minimum, maximum] of [["minimum", "maximum"], ["exclusiveMinimum", "exclusiveMaximum"], ["minLength", "maxLength"], ["minItems", "maxItems"], ["minProperties", "maxProperties"]]) {
		if (typeof schema[minimum] === "number" && typeof schema[maximum] === "number" && schema[minimum] > schema[maximum]) throw new Error("Output schema contradicts itself: " + minimum + " exceeds " + maximum + ".");
	}
	if (schema.items === false && typeof schema.minItems === "number" && schema.minItems > 0) throw new Error("Output schema forbids the items it requires.");
	if (Object.hasOwn(schema, "const") && !matchesType(schema.const, schema.type)) throw new Error("Output schema const contradicts its type.");
	if (Array.isArray(schema.enum) && (schema.enum.length === 0 || !schema.enum.some((item) => matchesType(item, schema.type)))) throw new Error("Output schema enum contradicts its type.");
	if (typeof schema.minimum === "number" && typeof schema.exclusiveMaximum === "number" && schema.minimum >= schema.exclusiveMaximum) throw new Error("Output schema has an empty numeric range.");
	if (typeof schema.exclusiveMinimum === "number" && typeof schema.maximum === "number" && schema.exclusiveMinimum >= schema.maximum) throw new Error("Output schema has an empty numeric range.");
	if (Array.isArray(schema.allOf)) {
		const types = schema.allOf.filter((item) => item && typeof item === "object" && typeof item.type === "string").map((item) => item.type);
		const concrete = new Set(types.map((type) => type === "integer" ? "number" : type));
		if (concrete.size > 1) throw new Error("Output schema allOf requires incompatible types.");
	}
	if (schema.additionalProperties === false && Array.isArray(schema.required) && !schema.patternProperties && !schema.allOf) {
		const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
		if (schema.required.some((key) => typeof key === "string" && !Object.hasOwn(properties, key))) throw new Error("Output schema requires a property that it forbids.");
	}
	for (const key of ["properties", "$defs", "definitions", "patternProperties"]) if (schema[key] && typeof schema[key] === "object") for (const child of Object.values(schema[key])) contradictions(child);
	for (const key of ["items", "additionalProperties", "allOf", "anyOf", "oneOf", "not", "if", "then", "else"]) contradictions(schema[key]);
}
export function compileOutputSchema(source: Record<string, unknown>): OutputSchema {
	if (Buffer.byteLength(JSON.stringify(source)) > 131_072) throw new Error("Output schemas are limited to 128 KiB.");
	contradictions(source);
	const ajv = schemaValidator();
	const validate = ajv.compile(source);
	return { source, check(value) { return validate(value) ? undefined : ajv.errorsText(validate.errors, { separator: "; " }); } };
}
