/**
 * This package's transcript rows beside an extension that redraws every tool row. Pi draws a tool's row with
 * the renderers registered for the tool. pi-claude-code-ui patches that choice on the row component and draws
 * the row itself, reading an Agent result by the field names of pi-subagents: a background launch of this
 * package then read "Error: unknown". Here a tool either keeps its own card, or is left to that extension
 * with its result put into the names the extension reads.
 */
import { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";

interface ToolRow { toolName?: unknown; toolDefinition?: { renderCall?: unknown; renderResult?: unknown }; }
type RendererChoice = (this: ToolRow) => unknown;
/** A tool result as a result renderer receives it. */
export interface RenderedResult { content: unknown; details?: unknown; }
export interface ToolCardOptions {
	/** Tools whose rows always use the renderers registered for them. */
	own: readonly string[];
	/** Tools the restyling extension draws when it is loaded, each with its result in that extension's names. Without the extension they use their own card. */
	restyled: Readonly<Record<string, (result: RenderedResult) => RenderedResult>>;
}

const CHOICES = [["getCallRenderer", "renderCall"], ["getResultRenderer", "renderResult"]] as const;
/** Marks a choice that already knows this package's tools. From the global symbol registry, as is the table, so a reloaded copy of this module finds both. */
const GUARDED = Symbol.for("pi-cockpit:own-tool-cards");
/** Set on the row component by pi-claude-code-ui once it has replaced the choice of renderers. */
const RESTYLED = Symbol.for("pi-claude-style-tools:patched-tool-execution");
const globalState = globalThis as typeof globalThis & { [GUARDED]?: { own: Set<string>; restyled: Map<string, (result: RenderedResult) => RenderedResult> } };
const cards = globalState[GUARDED] ??= { own: new Set(), restyled: new Map() };

/**
 * Applies the options to every tool row. Call it again once other extensions have loaded: one that patched
 * later is wrapped then, and nothing is added while this package's choice is still the outermost.
 */
export function keepOwnToolCards(options: ToolCardOptions): void {
	for (const name of options.own) cards.own.add(name);
	for (const [name, translate] of Object.entries(options.restyled)) cards.restyled.set(name, translate);
	const prototype = ToolExecutionComponent.prototype as unknown as Record<string | symbol, (RendererChoice & { [GUARDED]?: true }) | undefined>;
	for (const [method, renderer] of CHOICES) {
		const installed = prototype[method];
		if (typeof installed !== "function" || installed[GUARDED]) continue;
		const guarded: RendererChoice & { [GUARDED]?: true } = function (this: ToolRow) {
			const toolName = typeof this.toolName === "string" ? this.toolName : "";
			const own = cards.own.has(toolName) ? this.toolDefinition?.[renderer] : undefined;
			if (own) return own;
			const chosen = installed.call(this);
			const translate = method === "getResultRenderer" && prototype[RESTYLED] ? cards.restyled.get(toolName) : undefined;
			if (!translate || typeof chosen !== "function") return chosen;
			return (result: RenderedResult, ...rest: unknown[]): unknown => chosen(translate(result), ...rest);
		};
		guarded[GUARDED] = true;
		prototype[method] = guarded;
	}
}
