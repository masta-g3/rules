# Unused Plan Field

**Feature:** workflow-002 → Unused Plan Field
**Branch:** `workflow-002`, from and targeting `lens-followups-integration`

## Outcome

The `workflow-runtime` entry no longer carries `plan`. Since card-lens-006, Hub reads position from `lens`, so nothing read the field. Rules keeps the plan in memory for its footer plan line, `/wf-todos` panel and lens.

## Confirmed Decisions

- The published entry has no `plan` field.
- The footer plan line, `/wf-todos` and resume mid-plan keep working.
- Dashboards show the same thing. No Hub change, and no change to the lens, the plan parser or the skills.

## Implemented

- `core.ts`: `withWorkflowDefinition` drops `plan`; the lens is still computed from `state.plan`.
- `index.ts`:
  - `findLatestState` ignores any `plan` an older entry still carries.
  - `publishWorkflow` always appends; its dedupe and `force` flag are gone.
  - `setState`, `refreshPlan` and `selectTicket` take `publish = true`.
  - `refreshPlan` publishes only when the projected entry changes (`canonicalEntry`, which ignores `plan`, `updatedAt` and key order).
- Restore (`startup`, `resume`, `reload`):
  1. Applies the boundary state without publishing.
  2. Hydrates through `selectTicket`. If other input canceled that read and the workflow owns a ticket, it retries `refreshPlan(ctx, false)`. A canceled read is never treated as a missing plan.
  3. Runs the effects, unless a newer Focus run started during the read.
  4. Appends one entry, only if the result differs from the branch's latest entry. That entry is read after hydration.

  The restore is abandoned on any of: a change to `restoreRun` (bumped by clears, shutdown and each restore), a change of workflow ticket, or the branch no longer containing the original leaf. A restored inactive session is not rewritten for an old step definition alone.
- `new`, native `fork` and compact-fork startup are unchanged.
- README: the entry no longer documents `plan`. Resume re-reads the plan file and appends only on a change.

## Verification

- `env -u PI_AGENT_HUB_PRIMARY_CWD -u PI_AGENT_HUB_FORK_COMPACT uv run pytest -q`: 89 passed.
- The extension harness fails any test that publishes a `workflow-runtime` entry carrying `plan`.
- Tests cover:
  - unchanged and changed resumes;
  - an old `plan` versus a changed plan file;
  - a Review whose plan file is gone;
  - input, `agent_end`, shutdown, a Focus restart, a branch move or a step publish during the restore read;
  - a footer-only plan change.

  Each guard's test was checked to fail when that guard is removed.
- Cross-repo check: entries for Execute mid-plan and for Review with criteria were fed through the installed Hub 1.2.0 `parseWorkflowEntry` and `renderSessions`. The output was identical with and without the old `plan`, at widths 160, 80 and 50 and in stage grouping.
- `code-critic`: 8 passes, ending with "no regressions".

## Acceptance Criteria

- [x] Rules' published `workflow-runtime` entry carries no `plan` field in any step.
- [x] Rules' footer plan line, the `/wf-todos` panel and the resume of a session mid-plan still work.
- [x] A Hub of today's `main` shows the same card and list row.

## Discovered Work (pre-existing, logged by the parent)

- `transition("activate-focus")` keeps only `activeStep`, `ticketId` and `orchestration`. Starting Focus drops `plan` until the next refresh, and drops `worktreeRecord`.
- `/wf-ticket B`, when Hub context already names B, does not bump `generation`, so an older ticket selection can still rename the session.
- Input that cancels `selectTicket` before it applies the ticket skips the ticket's title and name protection for that start.

## Reflection

- Proposed, awaiting the user: a `tsc --noEmit` (or equivalent) check over `extensions/`, run with pytest. The tests strip types without checking them, and Review found a type error that the suite passed. No ticket was created.
