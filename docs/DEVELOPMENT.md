# Development

For people who change Rules. To install and use it, see the [README](../README.md).

## How setup works

`./sync-prompts.sh` deploys the shared skills and native assets. `--silent` hides the summary. The staging helper uses the same uv-managed PyYAML dependency as the ticket helpers. `CODEX_HOME` overrides the Codex destination.

Ordinary `skills/` content, including `_lib/`, installs once at `~/.agents/skills/`. Pi, current Cursor, and Codex discover it directly. Claude receives individual symlinks under `~/.claude/skills/`. Set `SKILLS_ROOT="$HOME/.agents/skills"` for shared helpers. These are deployed copies, not links into this checkout, so editing the repo does not change installed instructions until sync runs.

Sync records deployed files and links in `.rules-manifest-*` files. Migration removes old manifest-owned skill copies before creating links. Unrelated personal files remain. If a personal file or directory blocks a link, or a same-name skill lacks ownership metadata, preflight stops and names the conflict. Resolve it explicitly rather than deleting whole harness directories. Most untracked files stay in place. Four old Pi paths are removed even without a manifest entry: `skills/long-execute`, `skills/focus`, `extensions/long-execute.ts` and `extensions/workflow-indicator.ts`. Sync also overwrites Pi extension and Claude status line files of the same name without checking who owns them.

This layout targets local use with current clients. Cursor editor 3.21.9 follows skill symlinks and deduplicates their real paths; the January 2026 Cursor CLI does not support this layout and must be upgraded separately. Cursor cloud sync only includes `~/.cursor/skills`, not the shared skill pool. No cloud distribution or non-Pi workflow-runtime integration is provided.

Sync also ensures `npm:pi-tmux-subagents` is configured in Pi. It removes the redundant skill paths previously installed by Rules (`~/.claude/skills` and `~/.pi/agent/skills`); native discovery supplies shared and Pi-only skills. Other configured paths remain. If a configured local package has the name `pi-tmux-subagents` in its `package.json`, sync keeps that install instead of adding the npm entry.

If `~/.claude/settings.json` exists, sync also refreshes the Claude statusline command.

## Pi-only text

Put text that applies only to Pi or pi-agent-hub between these markers, each on its own line:

```markdown
<!-- pi-only -->
### Pi only: skip in other tools
...
<!-- /pi-only -->
```

- **`prompts/AGENTS.md`:** sync removes the blocks for Claude, Cursor and Codex, so they need no heading. Pi gets the whole file.
- **Skills:** all tools read the same installed files, so the blocks stay. Keep one block per file, with the heading, so other tools know to skip it.
- **Agents:** `pi-only: true` in the frontmatter keeps an agent out of the other tools.

Keep instructions that apply everywhere outside the blocks, such as asking the user or running a critic subagent, and do not name a Pi tool there. The tests fail if the name of a workflow-runtime tool, `tmux_subagent`, `ask_user_question` or `intercom` appears outside a block. Sync stops if a marker is malformed or has no partner.

## Prompts

`prompts/AGENTS.md` is the shared instruction template. Sync installs it, without its [Pi-only text](#pi-only-text) outside Pi, as `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, and `~/.pi/agent/AGENTS.md`. Cursor receives `~/.cursor/rules/rules.mdc` with `alwaysApply: true`. Root `AGENTS.md` contains contributor guidance for this repository and is not deployed. The old `~/.cursor/AGENTS.md` is not a supported Cursor instruction entry point; sync leaves that untracked file untouched.

`prompts/answer-style.md` provides a concise, plain-language answer shortcut. Sync installs it as a Claude command and Pi prompt (`/answer-style`), and generates one Codex skill (`$answer-style`) with explicit-only invocation metadata. Cursor gets a link to that generated skill, so its cross-harness discovery sees the same file, not duplicate copies. In Pi, use `/answer-style`, not `/skill:answer-style`.

Generated prompt skills remain under `~/.codex/skills/`, which Codex 0.155.1 still supports but marks deprecated. Keeping this small harness-specific output outside the shared pool prevents Pi from discovering both a prompt and a skill. Ordinary skills install in `~/.agents/skills/`, as described in [How setup works](#how-setup-works).

Add standalone command prompts as direct `prompts/*.md` files with YAML frontmatter containing `description` and `disable-model-invocation: true`. The filename supplies the command name; omit `name` in the source. Do not reuse a shared skill name. `AGENTS.md` is reserved for the global template and excluded from command discovery. Keep procedures and automatically discovered guidance in `skills/`.

## Pi assets

Project-local Pi extensions live in `extensions/` and sync into `~/.pi/agent/extensions/` via `./sync-prompts.sh`. Pi auto-loads synced extensions on startup; use `/reload` in an existing Pi session after syncing.

Specialist sources live in `agents/`. Pi keeps their Markdown, model, and context settings. Sync generates Claude Markdown with native tool names, Cursor Markdown with `readonly` for read-only roles, and Codex TOML with `developer_instructions` and a read-only sandbox for those roles. Non-Pi agents inherit their harness model; `second-opinion` does not guarantee a different model. Sync does not modify Codex's main configuration.

Pi-only skills live in `pi/skills/` and install into `~/.pi/agent/skills/`. Keep their names distinct from shared skills. `workflow-orchestrator` stays here until its non-Pi lifecycle behavior is validated. Shared helpers still use `SKILLS_ROOT=~/.agents/skills`.

`extensions/notify.ts` sends a silent native macOS notification when Pi returns to input. Use `/notify-test` after `/reload` to verify local notification permissions.

## Ticket helpers

Shared backlog operations live in `skills/_lib/features_yaml.py` and are invoked through the canonical entrypoint `skills/_lib/features_yaml.sh`.

- Purpose: keep `agent-work/features.yaml` selection and mutation logic packaged with the repo
- Runtime: `uv` manages the script-local PyYAML dependency
- Contract: `epics`, `next-id`, `register`, `normalize`, `next`, `get`, `create`, `update`, `complete`, and `describe`
- Direct lookup: `skills/_lib/features_yaml.sh get <feature-id> --output json`. IDs match exactly by default. The Pi workflow runtime uses `get --ignore-case`, which rejects ambiguous IDs. Sync the helper and extension together so Pi can read linked tickets and their plan paths.
- Ticket creation: `register --json '{"epic":"auth","title":"Email signup","subtitle":"Validate email before account creation","description":"User can create an account after email validation.","priority":1}'` generates the next ID and appends a minimal canonical record
- Pipeline input: `register --json -`, `create --json -`, and `update <feature-id> --json -` read JSON objects from stdin
- Status: `plan-md` keeps a ticket `pending`, `execute` moves it to `in_progress`, and `commit` moves it to `done`
- Retry behavior: repeated no-op `update` returns `changed:false` and does not rewrite the file

## Other helpers

- [`skills/_lib/worktrees.sh`](../skills/_lib/worktrees.md) manages agent worktrees and their records, under `AGENT_WORKTREES_DIR`
- `skills/_lib/wait_for.sh` waits for a process or condition, with a timeout, instead of polling with `sleep`

## Ticket schema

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

## Testing

Run fixture tests without inherited Hub project-root or fork markers; otherwise ticket reads can target the launching session's repository instead of the fixture.

```bash
env -u PI_AGENT_HUB_PRIMARY_CWD -u PI_AGENT_HUB_FORK_COMPACT uv run pytest -q
```

Pytest is scoped to `tests/` via `pytest.ini`.
