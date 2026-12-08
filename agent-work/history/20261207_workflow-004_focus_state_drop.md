**Feature:** workflow-004 → Focus State Drop
**Worktree:** /Users/manager/.local/share/agent-worktrees/workflow-004-51a54029aa6f/rules (branch `workflow-004`)
**PR target:** main

## Outcome

Starting Focus keeps the session's workflow state. Before, `transition()` rebuilt state from four fields on `activate-focus`. That dropped `plan`, `worktreeRecord`, `activity`, `activityPasses`, `stepFacts`, `stepItems` and `currentStepComplete`. As a result, the Execute lens lost its step nodes, and a bound worktree ticket lost its binding.

## Decisions

- `activate-focus` keeps the previous state and adds the Focus fields on top. There is no list of fields to keep. It reuses `setWorkflowTicketState()`, so Focus for a different ticket drops the old ticket's step run and binding. It reuses `withoutExecution()` to drop `source` and `updatedAt`.
- A standalone Focus with no ticket carries no `ticketId` key.
- `unlinkWorkflowTicketState()` (`/wf-ticket clear`) also drops `worktreeRecord`.
- Review fix: the clear handler in `extensions/workflow-runtime/index.ts` marks the `pi-agent-hub-context` worktree snapshot cleared for both ticket clear and full clear. Before, a cleared ticket still published the old worktree as active, also after resume.
- Excluded: `end-focus`, session boundaries, Focus tool texts, and the ticket select races (`workflow-003`).

## Verification

- Unit test (`tests/workflow_runtime.test.mjs`): Focus for the same ticket keeps the step run; Focus for a different ticket drops it.
- Extension tests (`tests/workflow_runtime_extension.test.mjs`):
  - A bound Execute session keeps `worktreeRecord` and its lens stages through `start_focus` and `/skill:focus`.
  - A later `/wf-ticket clear` leaves no binding, and the worktree context is cleared, also after resume.
  - A bound `/skill:focus other-001` drops the binding and shows the other ticket's source plan.
- `README.md`: the `/wf-ticket clear` bullet now says the clear also unlinks the worktree binding.
- Full Rules suite: 76 passed.
