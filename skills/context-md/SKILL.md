---
name: context-md
description: Create, revise, or trim root CONTEXT.md. Interviews the user when project purpose or direction is unclear.
argument-hint: "[optional focus]"
---

Create or update only root `CONTEXT.md`. Do not scaffold projects, create tickets, or edit other docs.

If given a focus, investigate and interview only that area.

To trim an existing file without changing its meaning, skip steps 3 and 4. Before removing a fact readers still need, check that its owning doc has it; if none does, ask the user where it belongs. Report what you cut.

### 1. Investigate

Inspect relevant docs and code. Find facts yourself; ask about intent and decisions. Treat inferred purpose, audience, and stage as assumptions.

For new projects without code, use the user's description and session context instead of repo exploration.

### 2. Summarize

Briefly state your understanding, uncertainties, and proposed changes to the existing framing. Label assumptions.

### 3. Confirm understanding

Use the ask-user tool to check your framing:

- **Mostly right**: clarify missing, uncertain, or high-impact details.
- **Partly wrong**: resolve the core misunderstanding first.
- **Mostly wrong**: ask about purpose first, then user, stage, success, and language.

Do not write `CONTEXT.md` until the user confirms the framing.

### 4. Interview

Ask decision questions with a recommendation and brief rationale. Batch independent questions; ask dependent ones in order and wait for each answer.

Ask only unresolved questions. Skip confirmed topics. Stop when context is clear, not when every topic has been covered.

### 5. Write CONTEXT.md

Include only useful sections:

- Purpose
- Target user
- Project type
- Project stage
- Success criteria
- Operating assumptions
- Out of scope
- Lasting decisions: confirmed product choices that outlive one epic and limit future work, one line each
- Language: project terms, their meanings, and wrong synonyms to avoid

Prefer precise edits over rewrites. Keep good content; remove stale context, generic definitions, and text that merely repeats code. Leave content owned by other docs per [doc routing](../_lib/doc-routing.md).

Agents read `CONTEXT.md` every session. Keep it short enough to read in full; cut sections that would not change an agent's decisions.

Write only what should still be true after the next several features ship. Keep project stage to one or two lines, and do not add a section for current state or features: each ticket extends it until it hides everything else.

Exclude feature descriptions, changing counts, rollout status, implementation history, temporary notes, file indexes, and architecture details.

### Output

Report the `CONTEXT.md` path and a `Summary:` line describing what you created or changed.
