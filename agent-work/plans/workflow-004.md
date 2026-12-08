**Feature:** workflow-004 → Focus State Drop
**Session:** 01a22841-04a7-7405-8743-5a0f9da2c6c8
**Worktree:** /Users/manager/.local/share/agent-worktrees/workflow-004-51a54029aa6f/rules (branch `workflow-004`)
**Start branch:** main
**PR target:** main

Planned by the orchestrator while the user is offline. The user approved "do the important follow-ups cleanly" with draft PRs only: no merge, no install, no live config.

## Outcome

Starting Focus keeps the session's workflow state. Today `transition()` rebuilds state from four fields on `activate-focus`, so it drops `plan`, `worktreeRecord`, `activity`, `activityPasses`, `stepFacts`, `stepItems` and `currentStepComplete`.

Effects today (`extensions/workflow-runtime/core.ts`, the `activate-focus` branch):

```text
before start_focus: { activeStep: execute, ticketId, worktreeRecord, plan, activity, ... }
after start_focus:  { activeStep: execute, ticketId, orchestration?, execution }
                      → the Execute lens loses its step nodes until the next plan read
                      → a bound worktree ticket loses its binding; refreshPlan then reads the source checkout
```

After the fix:

```text
after start_focus:  { ...previous state, activeStep: execute (execute scope), ticketId, execution }
```

## Confirmed Decisions

- Keep the previous state and overlay the Focus fields. Do not list fields to keep: a list would drift again when a field is added.
- Drop `source` and `updatedAt` from the kept state, like `withoutExecution()` does; the caller sets `source` and publishing sets `updatedAt`.
- A `/focus <other-ticket>` input that names a different ticket than the current one must not keep the old ticket's step run. Reuse `setWorkflowTicketState()`, which already clears `plan`, `activity`, `activityPasses`, `stepFacts`, `stepItems`, `currentStepComplete` and `worktreeRecord` when the ticket changes and keeps them when it is the same.
- Standalone scope (no active step) keeps state the same way; it has no `activeStep` to set.
- `unlinkWorkflowTicketState()` (`/wf-ticket clear`) also drops `worktreeRecord`. Today it keeps it; Focus used to drop it by accident, so after this fix a cleared bound session would keep an orphan record and `workspaceRepoPaths()` (`index.ts`) would return no repositories for Commit. Decided for the user (reversible; plan-critic finding).

## Exclusions

- No change to `end-focus`, session boundaries, or the Focus tool texts.
- `workflow-003` (ticket select races) stays separate.

## Reuse

- `setWorkflowTicketState()` in `extensions/workflow-runtime/core.ts`: clears a ticket's step run only when the ticket changes.
- `withoutExecution()` in the same file: the existing pattern for dropping `source` and `updatedAt`.
- Tests: `tests/workflow_runtime.test.mjs` ("activates focus without selecting a workflow step") and the extension harness in `tests/workflow_runtime_extension.test.mjs` (`harness`, `project`, `set_workflow_ticket` with `worktreeRecord`, `start_focus`).

## Design

```ts
if (event.type === "activate-focus") {
	const { source: _source, updatedAt: _updatedAt, ...kept } = setWorkflowTicketState(state, event.ticketId ?? state.ticketId);
	return {
		state: {
			...kept,
			...(event.scope === "execute" ? { activeStep: "execute" as const } : {}),
			execution: { mode: "focus", scope: event.scope, runId: event.runId, turnsCompleted: 0 },
		},
		effects: [],
	};
}
```

If `ticketId` resolves to `undefined`, the result must not carry a `ticketId: undefined` key (the existing standalone test uses `deepEqual`). Strip it if `setWorkflowTicketState` adds it.

## Implementation Phases

### Phase 1: Keep State

- [ ] Add failing unit tests in `tests/workflow_runtime.test.mjs`: `activate-focus` on an Execute state with `worktreeRecord`, `plan`, `activity` and `stepItems` keeps all of them; a different `ticketId` on the event drops them; `source` and `updatedAt` are dropped; the existing standalone and execute expectations still hold.
- [ ] Add a failing extension test in `tests/workflow_runtime_extension.test.mjs`: bind a ticket with `set_workflow_ticket` and a `worktreeRecord`, enter Execute with a plan, call `start_focus`; the latest `workflow-runtime` entry keeps `worktreeRecord` and its `lens.stages` still show the plan's nodes.
- [ ] Extend the existing `/wf-ticket clear` test (around `tests/workflow_runtime_extension.test.mjs:581`) to start from a bound Focus session and assert the cleared entry has no `worktreeRecord`.
- [ ] Extend the existing "focus ticket switches refresh canonical context, name, and plan" test to start bound: `/skill:focus other-001` drops the old `worktreeRecord` and publishes the new ticket's title and source plan.
- [ ] Change the `activate-focus` branch as in Design, and drop `worktreeRecord` in `unlinkWorkflowTicketState()`.
- [ ] Run `env -u PI_AGENT_HUB_PRIMARY_CWD -u PI_AGENT_HUB_FORK_COMPACT uv run pytest -q`; all pass.

## Acceptance Criteria

- [ ] After `start_focus` in a bound Execute session, the published entry keeps `worktreeRecord` and the Execute lens keeps its step nodes (extension test).
- [ ] Focus with the same ticket keeps `plan`, `activity`, `activityPasses`, `stepFacts`, `stepItems` and `currentStepComplete` (unit test).
- [ ] Focus started for a different ticket keeps none of the old ticket's step run or binding, and selects the new ticket from the source checkout (unit test and extension test).
- [ ] `/wf-ticket clear` after a bound Focus leaves no `worktreeRecord` (extension test).
- [ ] The full Rules suite passes.

## Discovered Work

## Reflection Candidates

- None expected; `README.md` describes Focus behavior but not which fields it keeps.
