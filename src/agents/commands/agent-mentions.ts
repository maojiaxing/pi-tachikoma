/** `@name` agent mentions: autocomplete agent types after `@` and ask the model to invoke the named type. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem, AutocompleteProvider } from "@earendil-works/pi-tui";
import { findDefinition, type AgentDefinition } from "../core/policy/definitions.ts";
import type { AgentSuite } from "../suite.ts";

export interface AgentMention {
	token: string;
	definitionName: string;
}

const MENTION_PATTERN = /(^|[^A-Za-z0-9_@./\\-])@([A-Za-z0-9_-]+)(?![A-Za-z0-9_./\\-])/g;
const AT_PREFIX = /(?:^|[^A-Za-z0-9_@./\\-])@([A-Za-z0-9_-]*)$/;

/** Agent definitions named by `@name` (or Claude Code's `@agent-name`), ignoring hidden types and file paths. */
export function findAgentMentions(text: string, definitions: readonly AgentDefinition[]): AgentMention[] {
	const visible = definitions.filter((definition) => !definition.hidden);
	const mentions: AgentMention[] = [];
	for (const match of text.matchAll(MENTION_PATTERN)) {
		const tokenName = match[2] ?? "";
		let definition = findDefinition(visible, tokenName);
		if (!definition && /^agent-/i.test(tokenName)) definition = findDefinition(visible, tokenName.slice("agent-".length));
		if (!definition) continue;
		mentions.push({ token: match[0].slice(match[0].lastIndexOf("@")), definitionName: definition.name });
	}
	return mentions;
}

/** Claude Code's instruction for an @-mentioned agent, one line per distinct named type. */
export function agentMentionInstruction(mentions: readonly AgentMention[]): string {
	return [...new Set(mentions.map((mention) => mention.definitionName))]
		.map((name) => `The user has expressed a desire to invoke the agent "${name}". Please invoke the agent appropriately, passing in the required context to it.`)
		.join("\n");
}

export function transformAgentMentions(text: string, definitions: readonly AgentDefinition[]): string | undefined {
	const mentions = findAgentMentions(text, definitions);
	return mentions.length ? `${text}\n\n${agentMentionInstruction(mentions)}` : undefined;
}

function agentSuggestions(definitions: readonly AgentDefinition[], query: string): AutocompleteItem[] {
	const claudeSyntax = /^agent-/i.test(query);
	const needle = (claudeSyntax ? query.slice("agent-".length) : query).toLowerCase();
	return definitions
		.filter((definition) => !definition.hidden && definition.name.toLowerCase().includes(needle))
		.sort((left, right) => Number(!left.name.toLowerCase().startsWith(needle)) - Number(!right.name.toLowerCase().startsWith(needle)))
		.map((definition) => {
			const value = `${claudeSyntax ? "@agent-" : "@"}${definition.name}`;
			return { value, label: value, description: `agent type · ${definition.description || definition.source}` };
		});
}

/** Layers agent completion on top of Pi's file completion while delegating everything else unchanged. */
export function wrapAgentMentionProvider(current: AutocompleteProvider, definitions: () => readonly AgentDefinition[]): AutocompleteProvider {
	return {
		get triggerCharacters() { return current.triggerCharacters; },
		async getSuggestions(lines, cursorLine, cursorCol, options) {
			const before = (lines[cursorLine] ?? "").slice(0, cursorCol);
			const match = AT_PREFIX.exec(before);
			if (!match) return current.getSuggestions(lines, cursorLine, cursorCol, options);
			const query = match[1] ?? "";
			const items = agentSuggestions(definitions(), query);
			if (!items.length) return current.getSuggestions(lines, cursorLine, cursorCol, options);
			const prefix = `@${query}`;
			const files = await current.getSuggestions(lines, cursorLine, cursorCol, options);
			const fileItems = files?.prefix === prefix ? files.items : [];
			const seen = new Set(items.map((item) => item.value));
			return { prefix, items: [...items, ...fileItems.filter((item) => !seen.has(item.value))] };
		},
		applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
			return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
		},
		shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
			return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
		},
	};
}

export function registerAgentMentions(extensionApi: ExtensionAPI, suite: AgentSuite): void {
	let activeContext: ExtensionContext | undefined;
	const agentToolActive = (): boolean => extensionApi.getActiveTools().includes("Agent");

	extensionApi.on("session_start", (_event, context) => {
		activeContext = context;
		// Pi clears every wrapper on reload and session switches before emitting session_start again.
		if (context.mode !== "tui" || typeof context.ui.addAutocompleteProvider !== "function") return;
		context.ui.addAutocompleteProvider((current) => wrapAgentMentionProvider(current, () =>
			activeContext && agentToolActive() ? suite.definitions(activeContext) : []));
	});
	extensionApi.on("session_shutdown", () => {
		activeContext = undefined;
	});
	extensionApi.on("input", (event, context) => {
		if (event.source !== "interactive" || context.mode !== "tui" || event.text.trimStart().startsWith("/") || !agentToolActive()) {
			return { action: "continue" };
		}
		const text = transformAgentMentions(event.text, suite.definitions(context));
		return text === undefined ? { action: "continue" } : { action: "transform", text, images: event.images };
	});
}
