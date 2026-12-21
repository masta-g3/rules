# Agent Rules

Minimal skills for AI agents in developer IDEs.

## Philosophy

- **Minimalist:** Only automate what's required
- **Pattern-Driven:** Follow existing codebase conventions
- **Deployment First:** Fix actual blockers, not theoretical issues

## Workflows

### Standalone (Ad-hoc Work)

For quick tasks without multi-session tracking:

`plan-md` → `execute` → `review` → `reflect` → `commit`

### Feature-Driven (Multi-Session Projects)

For projects with backlog tracking via `agent-work/features.yaml`:

`project-init` → `next-feature` → `plan-md` → `execute` → `review` → `reflect` → `commit`

Plan file naming indicates tracked vs standalone work: `auth-001.md` = tracked feature, `DARK_MODE.md` = standalone. Creating a plan keeps tracked work `pending`; `execute` moves it to `in_progress`; `commit` moves it to `done` after `reflect` handles durable documentation updates.

Workflow artifacts live under `agent-work/`: backlog state in `features.yaml`, active plans in `plans/`, archives in `history/`, generated HTML explainers in `decks/`, sparse ticket-local evidence or reproduction assets in `tickets/`, and repo-specific planning or scratchpad areas when needed. Durable documentation remains in `docs/`.

## Skills

| Skill | Purpose |
|---------|---------|
| `skills/project-init` | Initialize project with agent-work/features.yaml |
| `skills/context-md` | Create or refresh root CONTEXT.md |
| `skills/epic-init` | Initialize new epic with features |
| `skills/ticket-init` | Canonical ticket creation for agent-work/features.yaml |
| `skills/next-feature` | Select next ready feature |
| `skills/plan-md` | Create implementation plan |
| `skills/execute` | Implement with baseline verification |
| `skills/explain-html` | Create self-contained HTML technical explainers |
| `skills/frontend-design` | Visual design choices and critique for UI and HTML pages |
| `skills/unslop` | Remove AI writing patterns from a finished draft |
| `skills/review` | Review finished work before reflection and commit |
| `skills/reflect` | Update durable docs and agent guidance after review |
| `skills/commit` | Archive plan, finalize tracked work, commit |
| `skills/write-pr` | Write a concise, visual pull request title and body |
| `pi/skills/workflow-orchestrator` | Pi-only parent-gated automation for one ticket or an epic, in dependency order across worktrees |
| `skills/_lib/worktrees.sh` | Exact external agent-worktree create/register/inspect/state/remove operations; uses `AGENT_WORKTREES_DIR` |
| `skills/test-coverage` | Analyze test coverage |
| `skills/docs-health` | Assess durable documentation health |

## Prompts

`prompts/AGENTS.md` is the shared instruction template. Sync installs it as `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, and `~/.pi/agent/AGENTS.md`. Cursor receives `~/.cursor/rules/rules.mdc` with `alwaysApply: true`. Root `AGENTS.md` contains contributor guidance for this repository and is not deployed. The old `~/.cursor/AGENTS.md` is not a supported Cursor instruction entry point; sync leaves that untracked file untouched.

`prompts/answer-style.md` provides a concise, plain-language answer shortcut. Sync installs it as a Claude command and Pi prompt (`/answer-style`), and generates one Codex skill (`$answer-style`) with explicit-only invocation metadata. Cursor gets a link to that generated skill, so its cross-harness discovery sees the same file, not duplicate copies. In Pi, use `/answer-style`, not `/skill:answer-style`.

Generated prompt skills remain under `~/.codex/skills/`, which Codex 0.155.1 still supports but marks deprecated. Keeping this small harness-specific output outside the shared pool prevents Pi from discovering both a prompt and a skill. Ordinary skills use the current shared location below.

Add standalone command prompts as direct `prompts/*.md` files with YAML frontmatter containing `description` and `disable-model-invocation: true`. The filename supplies the command name; omit `name` in the source. Do not reuse a shared skill name. `AGENTS.md` is reserved for the global template and excluded from command discovery. Keep procedures and automatically discovered guidance in `skills/`.

## Pi Runtime Assets

Project-local Pi extensions live in `extensions/` and sync into `~/.pi/agent/extensions/` via `./sync-prompts.sh`. Pi auto-loads synced extensions on startup; use `/reload` in an existing Pi session after syncing.

Specialist sources live in `agents/`. Pi keeps their Markdown, model, and context settings. Sync generates Claude Markdown with native tool names (Pi-only workflow tools such as `set_workflow_step` stay only in the Pi copy), Cursor Markdown with `readonly` for read-only roles, and Codex TOML with `developer_instructions` and a read-only sandbox for those roles. Non-Pi agents inherit their harness model; `second-opinion` does not guarantee a different model. Sync does not modify Codex's main configuration.

Pi-only skills live in `pi/skills/` and install into `~/.pi/agent/skills/`. Keep their names distinct from shared skills. `workflow-orchestrator` stays here until its non-Pi lifecycle behavior is validated. Shared helpers still use `SKILLS_ROOT=~/.agents/skills`.

The `start_focus` and `end_focus` tools control autonomous work on an approved, bounded task. Focus uses Execute scope when Execute is already active and standalone scope when no workflow step is active; it is rejected during planning, review, reflection, and commit. The agent can call `start_focus` from Execute or standalone work when the task is likely to require multiple turns without immediate user input. Focus does not start or advance workflow steps unless the user explicitly requests one. `extensions/workflow-runtime/` owns the pulsing `◆ Focus` / `◇ Focus` indicator and guarded continuation delivery. Every turn ending normally (`stop`) produces a compact, expandable continuation event that directs the agent back to Execute and the active plan or to the standalone user task; there is no turn limit or response marker. Esc/abort, provider errors, output limits, and other non-normal stops leave focus active but paused without scheduling another turn. Ordinary user input resumes it; recovery reminders after resumed input or overflow compaction are model-facing but hidden in the TUI. The agent ends the loop by calling `end_focus` with a `completed` or `blocked` outcome and summary. Changing workflow steps stops focus, compaction preserves it, and reload, restart/resume, new session, or fork requires explicit reinvocation.

`extensions/notify.ts` sends a silent native macOS notification when Pi returns to input. Use `/notify-test` after `/reload` to verify local notification permissions.

Current Pi-specific extension work also includes a minimalist workflow rail that highlights the active tracked-work skill step inside Pi:

`plan-md → execute → review → reflect → commit`

This is a positional cue, not an execution audit. Invoking a later step directly checks every earlier position. The current marker is `◉` while active and `✓` after Plan, Review, or Reflect publishes its terminal activity. Full rails show glyph plus stage label (`✓ Plan ─ ◉ Execute`); narrow rails show `N/5 <marker> <short>`. Focus mode replaces the active Execute marker and display with pulsing `◆ Focus` / `◇ Focus`. After `/commit` finishes all required repository commits and feature/plan closeout, the guarded `complete_workflow` tool retains `✓✓✓✓✓` and `Commit complete`. A new step or ticket, `/wf-clear`, or manual dismissal replaces it. Failed or blocked Commit turns remain active.

The runtime also owns the workflow's ordered display definition. Every persisted `workflow-runtime` custom entry includes the five step ids, short codes, and friendly labels alongside the active state and producer `updatedAt` state-change timestamp. While focus is active, the same entry adds a generic `activeMode` display (`FOC`, `Focus`, and `turn N`). Execute-scoped focus keeps Execute as the base step; standalone focus has no base workflow step. Ending focus omits the mode. Consumers such as dashboards can render the producer's order and optional mode without mirroring vocabulary or reading private execution state, while missing or malformed metadata affects display only. Reloading or resuming an active historical workflow writes one normalized entry with the current definition; definition-current entries and inactive sessions do not incur that normalization write.

Ticket context and shortcuts:

- Invoking a workflow skill with an explicit ticket (`/skill:plan-md engine-003`) makes the rail remember that ticket, show it beside the active step, and inject `Active workflow ticket: engine-003` into later turns until cleared.
- `/wf-ticket <ticket-id>` sets or overrides the active ticket manually, publishes generic `pi-agent-hub-context`, and names Pi from the ticket title (the ID if untitled, without a naming call). That title stays fixed across workflow stages; manual and agent renames cannot replace it while the ticket is linked.
- An orchestrator owns the run, not an individual ticket. Starting or reloading a run releases any previous ticket and worktree link without changing the Pi name. Use `/name` or `set_session_name` to name the run. Only workers link tickets. The parent can plan each ticket without adopting its title or checklist; starting Plan again after Plan ready starts a fresh planning step. Ending the run does not restore an old link.
- `/wf-ticket clear` unlinks the ticket and its worktree binding and removes its plan display while retaining the workflow step, activity, and completion marker. `/wf-clear` clears both the workflow and ticket link. Both stop Focus continuation, clear old task attention, and release name protection without aborting the current response. The current name, ticket files, and backlog status stay unchanged; the cleared link stays cleared on resume. On a clear switch to an unrelated task, the agent can use `clear_workflow` followed by `set_session_name`. The tool uses the same reset as `/wf-clear` but requires completed Commit and no orchestration or Focus. Related follow-ups keep the workflow.
- `/session-name-refresh` applies a linked ticket's authored title, regenerates a title-less ticket's name from its context, or generates a name for an unlinked session. It reports the resulting title. `/session-metadata-disable` stops optional naming and progress model calls for the current session; `/session-metadata-enable` starts them again. `/session-metadata-status` reports whether metadata is disabled or the latest operation, model, latency, parsed result, attempts, failures, skipped models, and bounded rejected output with retry guidance for parse failures. Each naming or progress-note failure also appends a `workflow-runtime-metadata-failure` entry (`operation`, `kind`, `message?`, `received?` for parse failures, `models`) to the conversation file, so failures stay scannable after the session ends. `/wf-todos` or `Ctrl+Alt+T` opens a fresh read-only plan checklist drawer.
- Fixed activities use explicit semantic transitions plus exact tool-start automation: Plan questions publish clarification unless critic review is underway, and step-matched tmux critic launches publish review and increment pass counts. Tmux management actions do nothing. A ready `hand_off` restores the done label (Plan ready, Review complete, Reflection complete) only if the current step already reached it. Execute has no activities: its position comes only from the plan file. The runtime reads the plan file into memory for the footer plan line, the checklist drawer and the lens; the `workflow-runtime` entry does not carry the plan. On resume the runtime reads the plan file again and ignores a `plan` that an older entry still carries. It then appends one entry only when the result differs from the saved one.
- A `workflow-runtime` entry can carry a step-agnostic `lens` for dashboard cards: `doing` (one line), `stages` (the nodes of the active step, up to 32, each a label of at most 24 characters with state `done`/`active`/`pending`, an optional `progress` count of its own, and `gate: true` for a check that ends the step), `progress` (`completed`/`total`, optional `unit`), `pass` (2 or more), optional `summary`, and `list` (`label`, optional `head`, up to 12 `items` with `state` and `text`, `before`/`after` counts of hidden items, and an optional `progress` count for its head meter). Step lenses are recomputed from workflow state on publication. Every step uses the active list item's text as `doing`, else its activity label. Execute's nodes are the plan's phases, each with its task count: a phase with every task checked is done, the first unfinished one is active. A plan without `Phase N:` headings, or with more than 31 phases, has one `tasks` node with the whole count. Execute ends at its last task: it has no acceptance gate, because Review checks the criteria. Its `TASKS` list keeps up to 12 tasks of the current phase, with that phase's count as `progress`, and `doing` reads `Implementation complete` once every task is checked. Checklist position never advances from tool calls, edits or timers. Counts use only real denominators: Execute tasks overall on `progress`; phase tasks, checked criteria, Review fixed plus deferred findings and Reflect applied plus no-action candidates on their node and their list. Missing or empty counts produce no count; Plan and Commit have none. The highest review pass stays visible during the following fix stage. Activity nodes are short verbs that never repeat a step's name, and every step a critic checks reads `audit` then an action: `inspect`, `scope`, `draft`, `audit`, `revise`, then the `confirm` gate for Plan; `audit`, `fix`, then the `accept` gate (`checking-acceptance`, only for a plan with criteria) for Review; `audit`, `update` for Reflect; and `archive`, `record`, then `push` only after `pushing-changes` for Commit. A critic launch (`plan-critic`, `code-critic`, `docs-critic`) moves its step to `audit`, and the critic pass shows once, as the stepper's `pass`. A finished step publishes no step lens, except a completed Commit, which keeps its closeout list with every stage done, a completed Review or Reflect with items, which keeps its final list with every stage done, and a completed Review of a plan with criteria, which keeps its checked gate. A finished step's lens has no `doing`, so the card falls back to the agent's progress note.
- Plan and Commit fill the lens list from facts the runtime sees, kept in `stepFacts` and reset when the step or ticket changes. Plan's `DRAFT` list heads with phase, task and acceptance-criteria counts once the plan file exists (criteria are the checkboxes under `## Acceptance Criteria`; they never count as tasks); its items are `plan written` even for a file without checkboxes, `N answered` (`ask_user_question` calls of this step run that ended without error, counted per question), and `N waiting: <first question>` while a call is open. Before a plan exists, its head counts answered and waiting questions. The runtime does not invent pending critic work. Resume keeps the answered count and clears the waiting one. Commit's `CLOSE` list heads with the commit count; its items are `Plan archived` and `Ticket <id> done` (an `archive_plan.sh` or `features_yaml.sh complete` bash call that ended without error), one `<repo> <short hash> <subject>` line per recorded commit, and `push`, keeping the latest 12. Commits come from each workspace repo's HEAD reflog around a bash call that runs `git … commit`: only new `commit…` entries count, an amend replaces the commit it rewrote, and a failed call still records the repos that committed. Workspace repos are the bound worktree record's repositories, else the session cwd's repo plus each top-level symlink in the cwd that resolves to a repo root.
- Review and Reflect fill the lens list from the agent: `set_workflow_activity` accepts optional `items` (up to 12, each `{ text, state }` with text of at most 120 characters and state `open`, `active`, `done`, `deferred` or `attention`) in those steps only and rejects them elsewhere. A call with `items` replaces the list in `stepItems`; a call without keeps it. The list resets when the step or ticket changes or the ticket is unlinked, and is restored on resume. Review publishes it as `FOUND` and Reflect as `CANDS`, each with the settled count (`done` plus `deferred`) as the list `progress` and a head that names only nonzero `N needs you` and `N deferred` (Reflect: `N no action`) counts. While Review runs `checking-acceptance` its list is `ACCEPT`, the plan's criteria. Item states map to lens states `done`, `active`, `pending` (open), `skipped` (deferred) and `attention`. `doing` is the active item's text when one exists, else the activity label.
- `set_orchestration({ goal?, doing?, tickets, pr?, prState? })` lets the workflow orchestrator publish its run. The agent supplies the whole run’s `goal` (up to 120 characters) at kickoff and changes it only when the intended outcome changes. `doing` describes current activity. Each ticket is `{ id, state, repoRoot?, fallbackTitle?, step?, note?, commit?, gates?, blocker? }`: state `queued`, `running`, `gated`, `parked` or `committed`; `step` a workflow step id; `note` up to 80 characters (a parked question or gate result); `commit` a short hash; `gates` the phase gates the parent accepted (0–99, never inferred); `blocker` up to 60 characters while something outside the ticket holds it back. The extension stamps each ticket's `since` (ms) when the ticket first appears or its state or step changes, and keeps it otherwise. `prState` is `open`, `checks-failed` or `merged` and needs a `pr`. At most 24 tickets; ids are unique. Each call replaces the snapshot in `orchestration` but retains an omitted goal. `tickets: []` or `/wf-clear` clears the run and its goal. It survives step changes and reload. Unless the parent is in an incomplete Plan step, the entry publishes the orchestration lens instead of the step lens, moves `activeStep` to `heldStep` so Hub shows no parent rail, and restores it on reload. While the orchestration lens shows, `ask_user_question` still publishes question attention but does not reopen Plan, and critic launches do not change the activity. An incomplete Plan step keeps its own lens and rail; later parent steps are held, because children own execute onward. With several tickets the lens has `doing`, `progress` of committed tickets with unit `committed`, a `summary` such as `2 running · 1 parked · 1 queued` (gated tickets count as running), and a `TIX` list of `<id>  <title> · <step short | state>  <commit>` items (each call reads `agent-work/features.yaml` under the ticket's absolute `repoRoot` or the primary project, using `fallbackTitle` of up to 80 characters only if no title is found; both inputs carry forward by ID until the ticket leaves the snapshot, and changing roots drops the old fallback) (`done` committed, `active` running or gated, `attention` parked, `pending` queued). The list keeps call order and shows at most 12 tickets: open ones first, then queued, then the latest commits; hidden commits count as `before`, other hidden tickets as `after`. A `pr` becomes the list head `PR <pr>`, with a GitHub pull URL shortened to `#<number>`. The lens also has a `run` labelled `RUN` with one node per ticket in call order, in the list's states, which Hub draws as a stepper. A node label is the id's number when every ticket shares one prefix, else the whole id up to 21 characters, else `…` and its last 20 characters; ids whose short forms collide show their 1-based position (`#7`). A running or gated ticket with a step adds the step short (`003 EX`). With a `pr`, a last gate node reads `PR #<number>` for a GitHub pull URL, else `PR`, `active` once every ticket is committed, else `pending`. The run also carries `tickets` (each `{ id, title?, state, step?, since, blocker?, commit? }` in call order, `step` as its short) and, with a `pr`, `pr: { label, state? }` where the label is `#<number>` for a GitHub pull URL; Hub uses them for time in step, stalls and its ticket table. With one ticket the lens has `doing`, the five steps as `stages` up to the ticket's `step` (all done once committed), and a `summary` of `N gates ✓` plus `parked` when parked.
- A parked ticket with a `note` raises a `blocked` attention request `<id> parked · <note>` (`+N more` with several), with a request ID stored on the ticket for its parked episode; parking it again later issues a new ID, so a dismissed earlier request cannot hide it. This attention persists across `before_agent_start` and reload, yields to a newer question or handoff until that clears, and ends only when no ticket is parked with a note.
- Active orchestrators skip automatic naming and progress calls. Other sessions outside tmux subagents use one background metadata call after a finished, non-aborted turn to write an optional `progress` note into `pi-agent-hub-context`. A regular session requests `goal` (the intended outcome in at most 80 characters), `done` (one sentence the prompt asks to keep within 60 characters, since a one-line list row shows it) and `next` (one sentence), each bounded at 120 characters, plus `updatedAt`. Keep the goal stable unless the intended outcome changes. Linked tickets request and accept only `done` and `next`; their subtitle or description supplies the outcome. The call runs in the background, keeps one request in flight, drops invalidated results, survives later publishes and resume, and clears when the ticket is cleared or switched. `next` predicts the following turn, so it is dropped when a turn starts, and a note that lands after the next turn started keeps only `goal` and `done`. Consumers ignore a malformed note without rejecting the rest of the entry.
- A session with no active step or orchestration run publishes no lens; its card shows the progress note. When such a session starts from a saved conversation whose latest entry still carries a lens (a retired observed-tool track), the runtime publishes one entry without it.
- A valid `ask_user_question` tool start immediately publishes explicit `question` attention with a deterministic request ID and a bounded first-question summary plus `+N more`, and a `title` of at most 80 characters made of the question's `header` and its asking sentence; matching tool completion clears only that request. Reload/resume clears request-backed questions because the original questionnaire cannot survive the process boundary.
- The agent calls `hand_off` to publish explicit `ready` or `blocked` attention with a request ID from its tool call, a required `title` of at most 60 characters that names the outcome on one line, bounded text, an optional recommendation, and an optional evidence artifact. A relative artifact path must exist and is published as an absolute path; `http(s)` URLs pass through. A handoff ends active Focus, clears before the next run, and survives resume. No model call infers attention.
- Session naming and progress notes use `openai-codex/gpt-6.1-terra` with low reasoning first, then `claude-code/claude-haiku-5-5` with medium reasoning. Calls allow five seconds per model and stop trying a model for the rest of the session after the API reports it unsupported.
- The workflow rail shows `◇– meta` when metadata is disabled, `◇ meta` when it is ready or succeeded, `◆ meta` while a request runs, `◇! meta` after a timeout, unsupported-model, provider, response, or parse failure, and `◇× meta` after an authentication failure. With no active workflow, the badge remains in the same widget by itself. The extension remains active in failure states; only authentication failures direct the user to `/login openai-codex` or `/login claude-code`.
- Double-press `ctrl+shift+right` to run the next workflow skill (with the active ticket when set); on `commit`, the same double-press clears only the indicator and keeps the ticket linked. Ignored while Pi is busy or the editor contains unsent text.
- Native Pi forks and Hub's **Fork and compact** clear inherited workflow and ticket context, releasing the child's name without changing the original session. The task reset survives resume. Use matching updated Hub and installed Rules extensions; Hub requires reset confirmation before compaction and reports an error if Rules cannot provide it. Updating files does not reload an already-running Hub dashboard or Pi extension. Ordinary Hub `f` retains the ticket link and its name protection.
- Managed Hub launches may set an absolute `PI_AGENT_HUB_PRIMARY_CWD`. Rules uses it only for ticket, linked-plan, and plan-progress reads; absent or malformed values preserve `ctx.cwd` behavior.

## Shared Helper Tooling

Shared backlog operations live in `skills/_lib/features_yaml.py` and are invoked through the canonical entrypoint `skills/_lib/features_yaml.sh`.

- Purpose: keep `agent-work/features.yaml` selection and mutation logic packaged with the repo
- Runtime: `uv` manages the script-local PyYAML dependency
- Contract: `epics`, `next-id`, `register`, `normalize`, `next`, `get`, `create`, `update`, `complete`, and `describe`
- Direct lookup: `skills/_lib/features_yaml.sh get <feature-id> --output json`
- Ticket creation: `register --json '{"epic":"auth","title":"Email signup","subtitle":"Validate email before account creation","description":"User can create an account after email validation.","priority":1}'` generates the next ID and appends a minimal canonical record
- Pipeline input: `register --json -`, `create --json -`, and `update <feature-id> --json -` read JSON objects from stdin
- Retry behavior: repeated no-op `update` returns `changed:false` and does not rewrite the file

## CLI Tools

### pv - Portfolio & Feature Viewer

Terminal TUI for visualizing and editing `agent-work/features.yaml` across projects. `pv`/`fv` are human tools; agents and scripts should use `skills/_lib/features_yaml.sh` for deterministic JSON/id output.

**Install:**
```bash
./bin/install.sh
```

**Usage:**
```bash
pv                    # Portfolio view (scan ~/Code)
pv /path/to/dir       # Portfolio view (scan specific directory)
pv agent-work/features.yaml  # Project view (specific file)
fv                          # Project view (./agent-work/features.yaml in current dir)
```

When stdin is not a TTY, `pv`/`fv` render one read-only snapshot and exit 0. Treat that as inspection output, not a machine-readable API.

**Navigation:**
- `j/k` or `↑/↓` - Move selection
- `Enter` - Drill down (Portfolio → Project → Epic → Feature)
- `Esc/b` - Go back
- `h/?` - Help
- `q` - Quit

**Portfolio controls:**
- `s` - Cycle sort mode (open/modified/total/completion)
- `f` - Cycle filter mode (open/all/active/stalled/archived)
- `A` - Toggle archive state of selected project
- `t` - Switch to tree view

**Tree view:**
- `h/l` or `←/→` - Collapse/expand node
- `o` - Toggle expand, `O` - Expand all, `M` - Collapse all
- `/` - Search, `n/N` - Next/prev match
- `z` - Zoom to node, `t` - Back to table view

**Feature editing:**
- `e` - Enter edit mode
- `Tab` - Next field, `j/k` - Cycle status options
- `Esc` - Exit edit mode
- `w` - Write changes to agent-work/features.yaml
- `D` - Delete feature (with confirmation)

**Epic view:**
- `n` - Create new feature in epic

## Testing

Run fixture tests without inherited Hub project-root or fork markers; otherwise ticket reads can target the launching session's repository instead of the fixture.

```bash
env -u PI_AGENT_HUB_PRIMARY_CWD -u PI_AGENT_HUB_FORK_COMPACT uv run pytest -q
```

Pytest is scoped to `tests/` via `pytest.ini`.

## agent-work/features.yaml Schema

```yaml
- id: auth-001
  status: pending
  title: Email signup
  subtitle: Validate email before account creation
  description: User can create an account after email validation.
  priority: 1
  created_at: 2024-01-15
  depends_on:
    - auth-000
  plan_file: agent-work/plans/auth-001.md
```

**Required for new tickets:** `id`, `status`, `title`, `subtitle`, `description`, `priority`, and `created_at`.

`title` is 1–3 concrete words and at most 32 normalized characters. `subtitle` is 4–6 words and at most 64. `description` is one outcome sentence and at most 240. Registration trims and collapses whitespace before checking bounds.

Persist optional `depends_on`, `plan_file`, `discovered_from`, `references`, and terminal completion fields only when meaningful. `epic` is register input for ID allocation and is not persisted. Never write `steps`; the Markdown plan owns detailed scope and checklists. Legacy readers remain tolerant, and `normalize` only removes persisted `epic` and empty/null fields while preserving unknown nonempty history and nonempty legacy steps.

**Status values:** `pending` → `in_progress` → `done` (or `abandoned`, `superseded`)

## Setup

```bash
./sync-prompts.sh            # deploy shared skills and native assets to Claude, Cursor, Codex, and Pi
./sync-prompts.sh --silent   # suppresses the sync summary
```

Requires Bash 4.3+, `rsync`, `jq`, and `uv`. The staging helper uses the same uv-managed PyYAML dependency as the ticket helpers. `CODEX_HOME` overrides the Codex destination.

Ordinary `skills/` content, including `_lib/`, installs once at `~/.agents/skills/`. Pi, current Cursor, and Codex discover it directly. Claude receives individual symlinks under `~/.claude/skills/`. Set `SKILLS_ROOT="$HOME/.agents/skills"` for shared helpers. These are deployed copies, not links into this checkout, so editing the repo does not change installed instructions until sync runs.

Sync records deployed files and links in `.rules-manifest-*` files. Migration removes old manifest-owned skill copies before creating links. Unrelated personal files remain. If a personal file or directory blocks a link, or a same-name skill lacks ownership metadata, preflight stops and names the conflict. Resolve it explicitly rather than deleting whole harness directories. Untracked legacy assets are not automatically adopted or removed.

This layout targets local use with current clients. Cursor editor 3.21.9 follows skill symlinks and deduplicates their real paths; the January 2026 Cursor CLI does not support this layout and must be upgraded separately. Cursor cloud sync only includes `~/.cursor/skills`, not the shared skill pool. No cloud distribution or non-Pi workflow-runtime integration is provided.

Sync also ensures `npm:pi-tmux-subagents` is configured in Pi. It removes the redundant skill paths previously installed by Rules (`~/.claude/skills` and `~/.pi/agent/skills`); native discovery supplies shared and Pi-only skills. Other configured paths remain. If a configured local package has the name `pi-tmux-subagents` in its `package.json`, sync keeps that install instead of adding the npm entry.

If `~/.claude/settings.json` exists, sync also refreshes the Claude statusline command.

See `prompts/AGENTS.md` for shared coding style and behavioral guidelines, and root `AGENTS.md` for Rules contributor guidance.
See `PRINCIPLES.md` for distilled principles on working with coding agents.
See `docs/STRUCTURE.md` for project architecture.
