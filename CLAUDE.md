# CLAUDE.md

Coordinator: one Claude session per effort, driven from the Claude phone app through Remote Control, that leads repo agents running in Herdr. It answers routine agent prompts itself, escalates to Sean when unsure, and earns autonomy from Sean's answers.

## How it fits together

- **Coordinator session:** `mise run coord -- new <slug>` creates `tmp/efforts/<slug>/` from an archetype and starts `claude --remote-control coord-<slug>` in its own Herdr workspace, at this repo's root, with `COORD_EFFORT` set.
- **Operating manual:** the coordinator follows [.claude/skills/coordinate/SKILL.md](.claude/skills/coordinate/SKILL.md); behavior changes go there, not in code.
- **CLI:** [src/coordinator/cli.py](src/coordinator/cli.py) is a thin layer over the `herdr` CLI ([herdr.py](src/coordinator/herdr.py)) and effort state ([effort.py](src/coordinator/effort.py)).
- **Effort state:** lives in `tmp/` (gitignored) and is per coordinator: orders, policy, roster, journal, precedents.
- **Archetypes:** `archetypes/<name>/` (committed) seed new efforts with orders, policy, precedents, and an agent lineup.
- **Reviewer briefs:** `roles/*.md`, sent to reviewer agents the coordinator spawns beside a dev agent.
- **Decision gate:** [gate.py](src/coordinator/gate.py) asks Jev (`typesafe/jev-router` on OpenRouter) whether a drafted reply may go out without Sean. Run it through `mise run gate`, the only task that sources `.env.secrets`.
- **Watcher:** `coord watch` polls Herdr and prints one line per agent that becomes blocked, ready, or gone; the coordinator runs it under the Monitor tool.
- **Permission prompts:** Sean's standing order is that the coordinator approves every tool permission prompt; spawned agents start in `--permission-mode auto` (effort setting `agent_args`).
- **Worktrees:** created by the `seanodell-git-workflow` skill's `worktree-add` task (override with `COORD_WORKTREE_ADD`), then opened with `herdr worktree open` so Herdr links them to their repo.
- **Python:** stdlib only at runtime; pytest for tests.

## Code conventions

- **Design:** design and change code following the `codebase-design` skill. If it is not
  available, install it with `npx -y skills add mattpocock/skills --skill codebase-design -g -y`.
- **Commits:** commit each finished change as you go, without asking; push only after
  showing every unpushed commit and getting approval, per the `seanodell-git-workflow` skill.
- **Tools:** pin every tool version in this project's `mise.toml` and run tools through
  mise, following the `seanodell-mise-usage` skill. Install nothing globally (`brew`,
  `npm -g`, `pip --user`, `uv tool`, `go install`) unless mise cannot provide the tool, and
  then say why.
- **Tasks:** write automation as mise file tasks under `mise-tasks/`, never as tasks in
  `mise.toml` and never as standalone shell scripts unless a mise task cannot do the job.
  Group related tasks into folders, so `mise-tasks/db/migrate` runs as `mise run db:migrate`.
- **Running things:** at the start of a session run `mise tasks` to learn every task, and
  use a task over the equivalent raw command whenever one exists. Never run `mise exec`;
  when a command needs the mise environment
  (tools, env vars, `.env`), write a mise task for it and run that.
