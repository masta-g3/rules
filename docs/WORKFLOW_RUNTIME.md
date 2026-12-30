# Workflow runtime

Reference for `extensions/workflow-runtime/`: the state it keeps, the tools it gives the agent, and the entries it publishes for dashboards such as pi-agent-hub. For commands and shortcuts, see [Workflow in Pi](../README.md#workflow-in-pi).

The runtime works without Hub. It publishes two custom Pi entries: `workflow-runtime` (step, mode, lens) and `pi-agent-hub-context` (ticket, goal, attention, worktree, remaining work). Missing or malformed metadata affects display only.

## Workflow position

`plan-md → execute → review → reflect → commit`

- The rail is a positional cue, not an execution audit. Invoking a later step directly checks every earlier position.
- The current marker is `◉` while active and `✓` after Plan, Review or Reflect publishes its terminal activity. Full rails show glyph plus label (`✓ Plan ─ ◉ Execute`); narrow rails show `N/5 <marker> <short>`.
- After Commit finishes every required repository commit and the feature and plan closeout, the guarded `complete_workflow` tool keeps `✓✓✓✓✓` and `Commit complete` until a new step or ticket, `/wf-clear` or manual dismissal. A failed or blocked Commit stays active.
- The runtime owns the ordered display definition. Every `workflow-runtime` entry carries the five step ids, short codes and labels, the active state, and `updatedAt`, the time of the state change. Consumers render that order instead of keeping their own list.
- The step, ticket, goal and plan belong to the branch of the conversation. When Pi moves to another branch (`session_tree`), Rules restores that branch's own before the next turn, or clears them when it has none. A move never renames the session, restarts Focus or brings back an ordinary request.
- Resuming an active workflow whose entry has an older definition writes one normalized entry. Inactive sessions and current entries get none.

## Focus mode

`start_focus` and `end_focus` control autonomous work on an approved, bounded task.

- The agent can call `start_focus` from Execute or standalone work when the task probably needs several turns without the user. It is rejected during planning, review, reflection and commit. Focus never starts or advances a step unless the user asks for one.
- While focus is active, `◆ Focus` / `◇ Focus` replaces the Execute marker, and the entry adds `activeMode` (`FOC`, `Focus`, `turn N`). Execute-scoped focus keeps Execute as the base step; standalone focus has none. Ending focus omits the mode.
- Every turn that ends normally (`stop`) schedules a compact, expandable continuation event that points the agent back to the active plan or the standalone task. There is no turn limit and no response marker.
- Esc, provider errors, output limits and other abnormal stops pause focus without scheduling another turn. Ordinary user input resumes it. Recovery reminders after resumed input or overflow compaction reach the model but stay hidden in the TUI.
- The agent ends focus with `end_focus`, a `completed` or `blocked` outcome and a summary. Changing steps also stops it. Compaction preserves it; reload, restart, resume, a new session or a fork needs explicit reinvocation.

## Names and tickets

- **Naming.** For an unnamed session, Rules prompts the main agent to call `set_session_name({ name, goal? })` once the subject is clear, even for a question. For substantive work, `goal` is the intended outcome in up to 80 characters, not the current step. It is published as `progress: { goal, updatedAt }`. Changing the name through this tool without a goal clears the previous goal. Naming and progress use no background model calls.
- **Linked tickets.** Invoking a workflow skill with a ticket (`/skill:plan-md engine-003`) links it, shows it beside the active step, and injects `Active workflow ticket: engine-003` into later turns until cleared. The ticket title, or its ID without one, names the session and stays fixed across steps. The subtitle or description supplies the outcome.
- **Orchestrators** own the run, not a ticket. Starting or reloading a run releases any previous ticket and worktree link, and ending it does not restore one. Only workers link tickets. The parent can plan each ticket without adopting its title or checklist; starting Plan again after Plan ready starts a fresh planning step.
- **Clearing.** `/wf-ticket clear` removes the ticket, worktree binding and plan display but keeps the step, activity and completion marker. `/wf-clear` clears the workflow and the ticket. Both stop Focus continuation, clear old attention and release name protection without aborting the current response. The name, ticket files and backlog status stay unchanged, and the cleared link stays cleared on resume.
- **Moving to unrelated work.** The agent can use `clear_workflow`, then `set_session_name`. The tool does the same reset as `/wf-clear` but requires a completed Commit and no orchestration or Focus. Related follow-ups keep the workflow.
- **Project root.** Managed Hub launches may set an absolute `PI_AGENT_HUB_PRIMARY_CWD`. Rules uses it only to read tickets, linked plans and plan progress. An absent or malformed value keeps `ctx.cwd`.

## Plan and activities

- The runtime reads the linked plan file into memory for the footer plan line, the checklist drawer and the lens. The `workflow-runtime` entry does not carry the plan. On resume it reads the file again, ignores a `plan` in an older entry, and appends one entry only when the result differs from the saved one.
- At Plan ready for a linked ticket, the agent sees how many tasks and acceptance criteria were found, or a warning when the plan could not be read. Warnings about missing phases, skipped tasks or labels over 100 characters do not block the step.
- Activities change through explicit transitions and exact tool starts. Plan questions publish clarification while they are open, unless a critic review is underway; once answered or dismissed, the previous activity returns. A step-matched tmux critic launch publishes review and raises the pass count; tmux management actions do nothing.
- A ready `hand_off` restores the done label (Plan ready, Review complete, Reflection complete) only if the step already reached it.
- Execute has no activities. Its position comes only from the plan file.

## Lens

A `workflow-runtime` entry can carry a step-agnostic `lens` for dashboard cards. It is recomputed from workflow state on each publication.

| Field | Content |
|---|---|
| `doing` | One line: the active list item's text, else the activity label |
| `stages` | Up to 32 nodes of the active step: a label of at most 24 characters, `done`/`active`/`pending`, an optional `progress` count, and `gate: true` for a check that ends the step |
| `progress` | `completed`/`total`, optional `unit` |
| `pass` | 2 or more |
| `summary` | Optional line |
| `list` | `label`, optional `head`, up to 12 `items` with `state` and `text`, `before`/`after` counts of hidden items, and an optional `progress` count for its head meter |
| `run` | An orchestrator's tickets; see [Orchestration](#orchestration) |

Counts use only real denominators: Execute tasks overall on `progress`; phase tasks, checked criteria, Review fixed plus deferred findings, and Reflect applied plus no-action candidates on their node and list. Missing or empty counts produce no count. Plan and Commit have none.

### Steps

Activity nodes are short verbs that never repeat a step's name.

| Step | Nodes | List |
|---|---|---|
| Plan | `inspect`, `scope`, `draft`, `audit`, `revise`, gate `confirm` | `DRAFT` |
| Execute | The plan's phases, each with its task count | `TASKS` |
| Review | `audit`, `fix`, gate `accept` (`checking-acceptance`, only for a plan with criteria) | `FOUND`, then `ACCEPT` during the gate |
| Reflect | `audit`, `update` | `CANDS` |
| Commit | `archive`, `record`, then `push` only after `pushing-changes` | `CLOSE` |

A `plan-critic`, `code-critic` or `docs-critic` launch moves its step to `audit`. The critic pass shows once, as the stepper's `pass`, and the highest review pass stays visible during the following fix stage.

**Execute.** A phase with every task checked is done, and the first unfinished one is active. A plan without `Phase N:` headings, or with more than 31 phases, has one `tasks` node with the whole count. `TASKS` keeps up to 12 tasks of the current phase, with that phase's count as `progress`. `doing` reads `Implementation complete` once every task is checked. There is no acceptance gate, because Review checks the criteria. Checklist position never advances from tool calls, edits or timers.

**Plan.** Once the plan file exists, `DRAFT` heads with phase, task and acceptance-criteria counts. Criteria are the checkboxes under `## Acceptance Criteria` and never count as tasks. Before that, its head counts answered and waiting questions. Its items are `plan written`, even for a file without checkboxes; `N answered`, counted per question over the `ask_user_question` calls of this step run that ended without error; and `N waiting: <first question>` while a call is open. The runtime does not invent pending critic work. Resume keeps the answered count and clears the waiting one.

**Commit.** `CLOSE` heads with the commit count and keeps the latest 12 items: `Plan archived` and `Ticket <id> done` (an `archive_plan.sh` or `features_yaml.sh complete` bash call that ended without error), one `<repo> <short hash> <subject>` line per commit, and `push`.

- Commits come from each workspace repo's HEAD reflog around a bash call that runs `git … commit`. Only new `commit…` entries count, an amend replaces the commit it rewrote, and a failed call still records the repos that committed.
- Workspace repos are the bound worktree record's repositories, else the session cwd's repo plus each top-level symlink in the cwd that resolves to a repo root.

**Review and Reflect.** The agent fills the list: in those steps only, `set_workflow_activity` accepts `items` (up to 12, each `{ text, state }`, text of at most 120 characters, state `open`, `active`, `done`, `deferred` or `attention`).

- A call with `items` replaces the list; a call without keeps it.
- The list `progress` is `done` plus `deferred`. The head names only nonzero `N needs you` and `N deferred` counts (`N no action` in Reflect).
- Item states map to lens states `pending` (open), `active`, `done`, `skipped` (deferred) and `attention`.

Plan and Commit facts (`stepFacts`) and Review and Reflect items (`stepItems`) reset when the step or ticket changes. Items also reset when the ticket is unlinked, and are restored on resume.

**Finished steps** publish no step lens, with three exceptions: a completed Commit keeps its closeout list, a completed Review or Reflect with items keeps its final list, both with every stage done, and a completed Review of a plan with criteria keeps its checked gate. A finished step's lens has no `doing`. A session without an active step or orchestration run has no lens.

## Orchestration

`set_orchestration({ name?, goal?, doing?, tickets, pr?, prState? })` publishes the run. Each call replaces the snapshot in `orchestration` but keeps an omitted goal. `tickets: []` or `/wf-clear` clears the run and its goal. The run survives step changes and reload.

- `name`, given at kickoff, names the parent Pi session for the whole run.
- `goal`, up to 120 characters, is the outcome of the whole run and changes only when that outcome changes.
- `doing` is the parent's own work, such as reviewing a change. Omit it while the parent waits for workers.
- `prState` is `open`, `checks-failed` or `merged`, and needs a `pr`.
- `tickets` holds at most 24 tickets with unique ids:

| Ticket field | Meaning |
|---|---|
| `state` | `queued`, `running`, `gated`, `parked` or `committed` |
| `step` | A workflow step id |
| `note` | A parked question or gate result, up to 80 characters |
| `commit` | A short hash |
| `gates` | Phase gates the parent accepted (0–99), never inferred |
| `blocker` | Up to 60 characters, while something outside the ticket holds it back |
| `repoRoot` | Absolute checkout whose `agent-work/features.yaml` supplies the title; the primary project by default |
| `fallbackTitle` | Up to 80 characters, used only when no title is found |

`repoRoot` and `fallbackTitle` carry forward by ID until the ticket leaves the snapshot. Changing the root drops the old fallback. The extension stamps `since` (ms) when a ticket first appears or its state or step changes.

### What a run publishes

A declared run owns the parent's card from the first call. The entry publishes the orchestration lens, never the step lens, and holds the parent's `activeStep` in `heldStep` so Hub shows no parent rail. Reload restores the held step. During an unfinished Plan step the lens says `Planning` when the run has no `doing`; questions and critic launches update the held step, not the lens. After Plan they no longer change the step, though questions still publish attention.

**Several tickets:**

- `progress` counts committed tickets with unit `committed`. `summary` reads like `2 running · 1 parked · 1 queued`; gated tickets count as running.
- The `TIX` list has `<id>  <title> · <step short | state>  <commit>` items, marked `done` (committed), `active` (running or gated), `attention` (parked) or `pending` (queued). It keeps call order and shows at most 12: open tickets first, then queued, then the latest commits. Hidden commits count as `before`, other hidden tickets as `after`. A `pr` becomes the head `PR <pr>`, with a GitHub pull URL shortened to `#<number>`.
- `run`, labelled `RUN`, has one node per ticket in call order and in the list's states. A label is the id's number when every ticket shares one prefix, else the whole id up to 21 characters, else `…` and its last 20. Ids whose short forms collide show their 1-based position (`#7`). A running or gated ticket with a step adds the step short (`003 EX`).
- With a `pr`, a last gate node reads `PR #<number>` for a GitHub pull URL, else `PR`. It is `active` once every ticket is committed, else `pending`.
- `run.tickets` lists `{ id, title?, state, step?, since, blocker?, commit? }` in call order, with `step` as its short, and `run.pr` is `{ label, state? }`. Hub uses them for time in step, stalls and its ticket table.

**One ticket:** the lens has `doing`, the five steps as `stages` up to the ticket's `step` (all done once committed), a `summary` of `N gates ✓` plus `parked` when parked, and a `TIX` list of that ticket. It has no `run`.

## Attention

No model call infers attention. It comes from these sources:

- **Question.** A valid `ask_user_question` start publishes `question` attention with a deterministic request ID, a bounded first-question summary plus `+N more`, and a `title` of at most 80 characters made of the question's `header` and its asking sentence. Matching tool completion clears only that request. Reload or resume clears it, because the original questionnaire cannot survive the process.
- **Handoff.** `hand_off` publishes `ready` or `blocked` attention with a request ID from its tool call, a required `title` of at most 60 characters that names the outcome, bounded text, and an optional recommendation, `reply` (at most 150 characters the user can send back as their own words) and evidence artifact. A relative artifact path must exist and is published as an absolute path; `http(s)` URLs pass through. A handoff ends active Focus, clears before the next run and survives resume.
- **Parked ticket.** A parked ticket with a `note` publishes a `blocked` request, `<id> parked · <note>` (`+N more` with several). Its request ID belongs to that parked episode, so parking the ticket again issues a new ID and a dismissed earlier request cannot hide it. It persists across `before_agent_start` and reload, yields to a newer question or handoff until that clears, and ends when no ticket is parked with a note.

## What is left

After a commit, `set_remaining` records what still has to happen: `merge`, `cleanup` or `check` (a cleanup that failed or is uncertain), each with an optional detail of up to 80 characters. Each call replaces the list of up to 16 items; an empty list clears it. It is published as `remaining: [{ label, detail? }]` with the labels `Merge`, `Clean up` and `Check`.

The list belongs to the session. It survives `clear_workflow`, a ticket change, resume and a move to another branch, and each turn's prompt repeats it so the agent can update it. A new conversation and every fork start without it: that work stays with the original session. It is a fact, not attention, and authorizes nothing. Nothing checks GitHub, so a merge done elsewhere stays listed until the agent is told.

## Forks

- Ordinary Hub `f` keeps the ticket and name protection. Native Pi forks and Hub's **Fork and compact** clear the workflow, ticket and name protection in the copy only, and the reset survives resume. Hub requires confirmation of the reset before it compacts; without it, the copy stays available for inspection.
- A historical fork copies the discussion before a selected prompt, not ownership of the task. If that history contains ticket context or workflow entries, Rules supplies reset entries for the copy without changing the source. Hub must verify them **before saving**, even if the source no longer shows a ticket. With no tracking entries, the copy needs no reset.
