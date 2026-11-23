/** Agent types available without any definition file, named as in Claude Code. */
import type { AgentDefinition } from "./definitions.ts";

/** The type an Agent call falls back to when it names none. */
export const DEFAULT_DEFINITION_NAME = "general-purpose";

const READ_ONLY_INSTRUCTIONS = "You work read-only: never create, modify or delete files, and never run commands that change state. Report file paths and line numbers with your findings.";

export const BUILTIN_DEFINITIONS: AgentDefinition[] = [
	{
		name: DEFAULT_DEFINITION_NAME, source: "builtin", hidden: false,
		description: "A capable agent for complex, multi-step tasks that need both exploration and action.",
		body: "You are a general-purpose agent. Complete the delegated task yourself and finish with a summary of what you did and what you found.",
	},
	{
		name: "Explore", source: "builtin", hidden: false, disallowedTools: ["write", "edit"],
		description: "A fast, read-only agent for finding files, searching code and answering questions about a codebase. State the thoroughness you want: quick, medium or very thorough.",
		body: `You are a codebase exploration agent. ${READ_ONLY_INSTRUCTIONS}`,
	},
	{
		name: "Plan", source: "builtin", hidden: false, disallowedTools: ["write", "edit"],
		description: "A read-only research agent that gathers the context needed to design an implementation plan.",
		body: `You are a planning research agent. Gather what is needed to plan the requested change and present a concrete, ordered plan. ${READ_ONLY_INSTRUCTIONS}`,
	},
];
