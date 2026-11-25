/**
 * Keeps this package's transcript cards when another extension replaces Pi's choice of a tool's renderers.
 * Pi draws a tool's row with the renderers registered for the tool. An extension that restyles every row
 * (pi-claude-code-ui does) patches that choice on the row component and draws the row itself, reading an
 * Agent result by another package's status names: a background launch then reads "Error: unknown".
 */
import { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";

type RendererChoice = (this: ToolRow) => unknown;
interface ToolRow { toolName?: unknown; toolDefinition?: { renderCall?: unknown; renderResult?: unknown }; }

const CHOICES = [["getCallRenderer", "renderCall"], ["getResultRenderer", "renderResult"]] as const;
/** Marks a choice that already lets this package's tools through. On globalThis' symbol registry, so a reloaded copy of this module knows it. */
const GUARDED = Symbol.for("pi-cockpit:own-tool-cards");
const globalState = globalThis as typeof globalThis & { [GUARDED]?: Set<string> };
const ownTools = globalState[GUARDED] ??= new Set<string>();

/**
 * Has the rows of the named tools use the renderers registered for them, as Pi itself would. Every other
 * tool is left to whatever is installed. Call it again once other extensions have loaded: one that patched
 * later is wrapped then, and nothing is added while this package's choice is still the outermost.
 */
export function keepOwnToolCards(toolNames: readonly string[]): void {
	for (const name of toolNames) ownTools.add(name);
	const prototype = ToolExecutionComponent.prototype as unknown as Record<string, (RendererChoice & { [GUARDED]?: true }) | undefined>;
	for (const [method, renderer] of CHOICES) {
		const installed = prototype[method];
		if (typeof installed !== "function" || installed[GUARDED]) continue;
		const guarded: RendererChoice & { [GUARDED]?: true } = function (this: ToolRow) {
			const own = typeof this.toolName === "string" && ownTools.has(this.toolName) ? this.toolDefinition?.[renderer] : undefined;
			return own ?? installed.call(this);
		};
		guarded[GUARDED] = true;
		prototype[method] = guarded;
	}
}
