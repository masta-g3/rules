---
name: plan-md
description: Create and maintain a Markdown implementation plan for a feature or task.
argument-hint: "[request]"
---

Create a Markdown implementation plan for the provided request.

The plan has two parts. The first aligns with the user on what will be built and what it will look like. The second tells the agent how to build it. Agree on the first before writing the second.

Only start planning when authorized by the user. Reading this skill does not authorize work.

<!-- pi-only -->
### Pi only: skip in other tools

When the tools are available:
- Before starting, call `set_workflow_step` with `stepId: "plan-md"`. Changing the indicator does not authorize additional work.
- If this session owns the ticket, call `set_workflow_ticket` with its ID and, for a Rules-owned worktree, the exact `worktreeRecord`. An orchestrator plans in the ticket checkout but leaves the link to the worker.
- The initial activity is `inspecting-code`; `ask_user_question` publishes `clarifying-requirements`. Do not duplicate these signals.
- Call `set_workflow_activity` with `writing-plan` before drafting, `updating-plan` before critic-driven edits, and `plan-ready` before the successful report. When it returns checklist counts, compare them with the plan and correct any missing or clipped tasks.
- Launch `plan-critic` through `tmux_subagent`; Pi publishes `reviewing-plan` and increments the pass count. Only for a non-tmux launch, publish `reviewing-plan` manually before each pass. Never do both.
<!-- /pi-only -->

### Worktree tooling

For agent-managed creation or registration, read [the worktree helper reference](../_lib/worktrees.md). If a host tool supplies a mapping, verify and use it without creating or registering a Rules record.

### Planning

Open the interview by asking whether to isolate this work in a git worktree; the answer shapes where every later step runs. If approved, inspect the current and default branches. Ask which branch should seed the worktree, then which should receive the PR; recommend the default branch for both.

Answer questions from the codebase where possible; do not ask the user to supply those facts. Ask only about choices the user would notice or that are costly to undo: scope, behavior, appearance, architecture, dependencies, or data safety. Use plain language and recommend an answer with a reason. Ask independent questions together; ask dependent ones in order. Do not re-ask settled questions. Ask again when research, drafting, or review uncovers an unresolved decision.

Start the plan file once the initial scope is clear, and revise it in place as decisions settle. Keep confirmed decisions, exact limits, exclusions, and guarantees; remove obsolete draft notes. Never silently change a confirmed decision or implement during this skill.

Once `What You'll Get` and `Acceptance Criteria` are drafted, ask the user to approve them, and wait for the answer before writing part 2. The user may not open the plan or read earlier text, so put the mockup or example, what is added and left out, and the criteria in the question itself, such as in an option preview. Link an HTML mockup. If later work changes what was approved, ask again. Resolve every open material decision before marking the plan ready.

Do not re-ask a worktree, start-branch, or PR-target decision that the user explicitly confirmed in the current request or that a parent orchestrator supplies as confirmed user input.

### Worktree (Only If The User Approved One)

Use one verified worktree location and owner. Keep the plan and ticket updates there, not in both checkouts. If the supplied location or ownership cannot be verified, stop and report the blocker rather than creating a replacement.

Reuse externally managed worktrees without taking ownership. Never commit a nested checkout. Copy only necessary untracked local configuration after inspecting it; never include its contents in plans or logs.

### Plan File Location & Naming

Store plans in `agent-work/plans/`:

- If the request names a feature ID, use it. Otherwise create one with the `ticket-init` skill.
- Write the plan to `agent-work/plans/<feature-id>.md` and update `plan_file`:
  `$SKILLS_ROOT/_lib/features_yaml.sh update "<feature-id>" --json '{"plan_file":"agent-work/plans/<feature-id>.md"}'`
- Before replacing a tracked plan, inspect any nonempty legacy `steps`. Copy useful scope into the reviewed Markdown plan, then remove `steps` from YAML in the same reviewed mutation. Never remove legacy steps merely because a plan is linked.
- If `agent-work/features.yaml` does not exist, use `agent-work/plans/FEATURE_NAME.md`.
- Tracked features keep `status: pending`; `execute` owns the `pending` → `in_progress` transition.

### Create Plan

Scale the plan to the work: a small change needs a few lines per section.

Start the document with:
- `**Feature:** {id} → {canonical title}` — repeated for readability; `features.yaml.title` remains authoritative
- `**Session:** {harness session ID}`
- `**Worktree:** {path(s) and branch, or `none`}` — later steps run wherever this points
- `**Start branch:** {branch per repository, or `n/a`}`
- `**PR target:** {branch per repository, or `n/a`}`

#### Part 1: what the user approves

Before drafting, inventory what already exists: the code that owns this behavior, plus the architecture, libraries, utilities, and conventions the codebase already uses for this class of problem. Default to composing existing pieces, then consider alternatives and pick the fundamental approach with the smallest surface area. Design only for demonstrated needs. Identify code, checks, and references the change makes unnecessary.

1. `## What You'll Get`, in plain language without file paths or code internals:
   - **Changes**: what will be different for the user.
   - **Looks like**: every visible change, before and after. Use an ASCII mockup for small or terminal changes, and an HTML mockup when layout or visual style matters. Include empty, error, and narrow-screen states when they differ in a way that matters. For a command, API, file format, or configuration change, show a realistic example of the input and output. Put inline mockups and examples in fenced code blocks. If nothing visible changes, say so in one line. The approved look is part of the agreed behavior.
   - **Adds**: new dependencies, abstractions, settings, stored state, or patterns, or `nothing new`. For each, name the closest existing piece and why extending it is worse.
   - **Removes**: what this replaces or makes unnecessary.
   - **Simpler option**: only if a real one was rejected, and why.
   - **Not included**: nearby work the user might expect.

2. `## Acceptance Criteria`: a `- [ ]` checklist of outcomes, not tasks, that must be true for the work to be complete, derived only from user-confirmed requirements and constraints. For migrations, releases, or stateful workflows, define the complete expected final state: exact or derived counts, identity continuity, date coverage, exclusions, preserved state, and allowed exceptions.

#### Part 2: how it will be built

3. `## Reuse`: the existing components, patterns, and dependencies the plan builds on, with file paths, and the files it changes. Justify anything new in one line, as in **Adds**.

4. `## Approach`: how the pieces fit, the main risks, and technical decisions the code will not make obvious. Include code only when its exact form is a decision, such as a schema or an interface. Leave routine implementation choices to `execute`. For UI work, name the existing theme tokens and components to use; follow the `frontend-design` skill if the design direction is open.

5. `## Implementation Phases`: divide work into incremental test-first phases. Plan removals before additions where safe. Use `### Phase <number>: <short title>` headings with one or two words for the title. Under each phase write `- [ ]` followed by one short, verifiable action (100 characters at most), including a separate final check. Put commands, examples and details on indented lines below the checkbox. The `execute` skill marks completed actions with `[x]`. Move deferred work to `Discovered Work` or rewrite it as a plain note; do not leave it as an unchecked actionable item.
   - Map each acceptance criterion to a test or executable check in the relevant phase. Test through the highest existing seam, such as a public API, command, or UI flow, with realistic inputs and edge cases, and use as few seams as possible. Code inspection may inform verification, but must not change the agreed outcome.
   - Check affected workflows end-to-end for side effects. For migrations, releases, or stateful workflows, include post-apply read-back checks.

6. Note likely doc impacts as `Reflection Candidates` for `/reflect`.

### Plan Review (Non-Trivial Plans Only)

For plans involving architectural decisions, multi-file changes, or complex logic, invoke **plan-critic** using the available subagent mechanism. Act on feedback per the AGENTS.md critic rule; rerun after material changes. If a finding would change what the user approved, ask before applying it.

### Output

For successful planning, report the plan path, a `Summary:` line describing the approach, the approved mockup or example (link an HTML mockup) or `No visible changes`, what the change adds and removes, then a short **Complete when:** checklist summarizing all acceptance criteria in plain language. Preserve the agreed scope; introduce no new requirements. End with `READY FOR EXECUTE`. If planning is blocked, report `BLOCKED — <reason>`.
