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
| `skills/_lib/wait_for.sh` | Wait for a background process or condition, with a timeout, instead of polling with `sleep` |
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

`extensions/notify.ts` sends a silent native macOS notification when Pi returns to input. Use `/notify-test` after `/reload` to verify local notification permissions.

### Workflow in Pi

`extensions/workflow-runtime/` shows the current step in a rail (`plan-md → execute → review → reflect → commit`), links the session to a ticket, and publishes that state for dashboards such as pi-agent-hub. The rail shows position; it does not prove that earlier steps ran. [Workflow runtime](docs/WORKFLOW_RUNTIME.md) documents the state, agent tools and published fields.

| Command or key | Action |
|---|---|
| `/skill:plan-md engine-003` | Start a step with a ticket. The session keeps the ticket until you clear it |
| `/wf-ticket <ticket-id>` | Link a ticket and name the session from its title |
| `/wf-ticket clear` | Unlink the ticket but keep the workflow step |
| `/wf-clear` | Clear the workflow and the ticket link. Ticket files and the session name stay unchanged |
| `/session-name-refresh` | Reread the linked ticket's title. For an unlinked session, use `/name` |
| `/wf-todos` or `Ctrl+Alt+T` | Open the linked plan's read-only checklist |
| `Ctrl+Shift+Right` twice | Run the next workflow skill, with the linked ticket. On `commit`, dismiss the rail and keep the ticket linked. Ignored while Pi is busy or the editor holds unsent text |

**Focus** lets the agent continue an approved task across turns, during Execute or outside a workflow. The rail shows a pulsing `◆ Focus`. `Esc` pauses it and your next message resumes it. It ends when the agent reports the work completed or blocked, or when the step changes. Focus does not start or advance steps unless you ask.

**Forks.** Hub's `f` keeps the ticket link. Native Pi forks and Hub's **Fork and compact** clear it in the copy. If Hub cannot confirm that reset, check that the workflow extension is enabled and that Hub and Rules are up to date. For historical forks, use `/reload` in the source Pi session after updating either extension. After updating Hub, also restart the dashboard.

## Shared Helper Tooling

Shared backlog operations live in `skills/_lib/features_yaml.py` and are invoked through the canonical entrypoint `skills/_lib/features_yaml.sh`.

- Purpose: keep `agent-work/features.yaml` selection and mutation logic packaged with the repo
- Runtime: `uv` manages the script-local PyYAML dependency
- Contract: `epics`, `next-id`, `register`, `normalize`, `next`, `get`, `create`, `update`, `complete`, and `describe`
- Direct lookup: `skills/_lib/features_yaml.sh get <feature-id> --output json`. IDs match exactly by default. The Pi workflow runtime uses `get --ignore-case`, which rejects ambiguous IDs. Sync the helper and extension together so Pi can read linked tickets and their plan paths.
- Ticket creation: `register --json '{"epic":"auth","title":"Email signup","subtitle":"Validate email before account creation","description":"User can create an account after email validation.","priority":1}'` generates the next ID and appends a minimal canonical record
- Pipeline input: `register --json -`, `create --json -`, and `update <feature-id> --json -` read JSON objects from stdin
- Retry behavior: repeated no-op `update` returns `changed:false` and does not rewrite the file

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
See `docs/WORKFLOW_RUNTIME.md` for the Pi workflow runtime reference.
