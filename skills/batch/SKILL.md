---
name: batch
description: Split one large change into independent units and run each in its own Git worktree agent.
disable-model-invocation: true
---

# Batch

Carry out the user's instruction as a batch: independent **units**, each done by one agent in its own Git worktree. The instruction follows this skill. With no instruction, ask for one and stop.

A skill grants nothing. A batch runs on the `Agent` tool with `isolation: "worktree"` inside a Git repository; if either is missing, say which and stop.

## 1. Research

Find every place the instruction touches, using your own tools. Done when you can name each affected file or module and the command that verifies a change there.

Worktrees start from the repository's default branch (`origin/HEAD`, else `main` or `master`, else the current commit), so a unit sees neither uncommitted changes nor commits that exist only on the current branch. Compare `git status` and the current branch against that. If the batch depends on such work, tell the user it must reach the default branch first, and stop.

## 2. Decompose

Split the work into 5 to 30 units. A unit is **independent**: it touches files no other unit touches, and it passes its verification without any other unit's changes. Work every unit depends on, such as a shared type or a configuration change, is a prerequisite rather than a unit: tell the user it must reach the default branch before the batch.

Fewer than 5 independent units means the change is too small or too entangled for a batch. Say so and offer to do it directly.

Done when every affected file from step 1 belongs to exactly one unit.

## 3. Planner and wait

Present the plan: a numbered list of units, each with its files and its verification command, then the conventions every unit follows. End your turn there. Launching waits for the user's approval; apply the changes they ask for and present the plan again.

## 4. Launch

Launch one agent per unit with `Agent`, `isolation: "worktree"` and a `name` per unit, several per response. An agent starts with no knowledge of this conversation, so each prompt carries:

- the user's instruction and the conventions, word for word and identical across units;
- this unit's files, and that every other file belongs to another unit;
- the verification command, to run until it passes;
- to commit the result on the worktree's branch, and to push or open a pull request only when the user's instruction asks for it;
- to end with a report: what changed, the verification output, and what is left undone.

When `Agent` reports the concurrent limit, the remaining units wait for results to arrive before they launch.

## 5. Report

Results arrive as messages. A changed worktree is retained and its result names the path and branch; an unchanged one is removed. A unit that failed or left work undone continues in the same agent: send it one `SendMessage` naming the specific fix.

Done when every unit has a final result. Report one row per unit: status, branch, worktree path, verification result and what is left. Name the units that did not finish. Merging the branches is the user's decision.
