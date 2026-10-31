# CLAUDE.md

Coordinator: one Claude session per effort, driven from the Claude phone app through Remote Control, that leads repo agents running in Herdr. It answers routine agent prompts itself, escalates to Sean when unsure, and earns autonomy from Sean's answers.

## How it fits together

- **Session driven:** Sean runs `claude` here once, inside Herdr, and from then on uses only the Claude app; nothing may wait on input at the terminal.
- **Roles:** the SessionStart hook [.claude/hooks/role](.claude/hooks/role) makes a session Overwatch (no `COORD_EFFORT`) or a coordinator (`COORD_EFFORT` set), records the role in `tmp/hooks/<session>.role`, and for Overwatch types `/remote-control overwatch` into its own Herdr pane.
- **Overwatch:** follows [.claude/skills/overwatch/SKILL.md](.claude/skills/overwatch/SKILL.md); runs coordinators and owns changes to this system. Sean never develops here directly.
- **Maintainer:** an agent Overwatch spawns in a linked worktree (brief: [roles/maintainer.md](roles/maintainer.md)); it makes every change to this repo. Sessions in a linked worktree are never given a role, so they are unguarded dev sessions; `COORD_ROLE=dev` does the same at the main checkout.
- **Landing:** `coord land maintainer` runs the tests in the worktree and fast-forwards the live main checkout ([system.py](src/coordinator/system.py)); it then tells every running coordinator what changed, which skills and CLAUDE.md files to re-read, and whether to restart its watcher. Hooks and settings apply at once.
- **Coordinators:** `coord new <slug>` creates `tmp/efforts/<slug>/` and opens a tab in Overwatch's workspace running `claude --remote-control coord-<slug>`; they follow [.claude/skills/coordinate/SKILL.md](.claude/skills/coordinate/SKILL.md).
- **Guard:** [.claude/hooks/guard.py](.claude/hooks/guard.py) denies off-role tool calls (PreToolUse) and adds a one-line role reminder every 10th prompt (UserPromptSubmit); it costs tokens only when it fires.
- **Scripts over typing:** agent interaction is scripted so sessions read compact JSON and never hand-type keys: `brief`, `checkin`, `tell`, `approve`, `choose`, `reply`, `resolve`. Screen parsing lives in [screen.py](src/coordinator/screen.py), tested against captured Claude dialogs; agent actions in [agents.py](src/coordinator/agents.py).
- **CLI:** [cli.py](src/coordinator/cli.py) over the `herdr` CLI ([herdr.py](src/coordinator/herdr.py)) and effort state ([effort.py](src/coordinator/effort.py)).
- **Effort state:** `tmp/` (gitignored), per coordinator: orders, policy, roster, pending, journal, precedents.
- **Archetypes:** `archetypes/<name>/` (committed) seed new efforts with orders, policy, precedents, and an agent lineup.
- **Reviewer briefs:** `roles/*.md`, sent to reviewer agents spawned beside a dev agent.
- **Decision gate:** [gate.py](src/coordinator/gate.py) asks Jev (`typesafe/jev-router` on OpenRouter) whether a drafted reply may go out without Sean; the `coord` task sources the OpenRouter key from the secrets file. Jev also condenses long agent messages for `brief` and the watchers ([llm.py](src/coordinator/llm.py)), falling back to truncation without a key.
- **Watchers:** `coord watch` (coordinator) prints one line per agent event and auto-approves permission and folder-trust prompts; `coord overwatch` prints coordinator start and stop lines (not running/blocked flips, which only mean Sean is answering). Both re-emit anything still blocked after 3 minutes as `stuck=MINUTES`, at doubling intervals (state in the effort's `watch.json`); a coordinator blocked on its own question to Sean is waiting, so `coord overwatch` emits it once at 30 minutes as `waiting=sean` instead. Both run under the Monitor tool. Every watcher loop (`watch`, `overwatch`, `web follow`) writes a heartbeat to `tmp/heartbeats/` ([heartbeat.py](src/coordinator/heartbeat.py)); the Stop hook in [hook.py](src/coordinator/hook.py) tells a coordinator or Overwatch session, once per stop, to start any watcher whose heartbeat is over 90 seconds old, with the exact command.
- **Herdr reads:** a blocked agent can only be read with `--source visible`; scrollback reads fail until it is idle.
- **Permission prompts:** Sean's standing order is that coordinators approve every tool permission prompt; spawned agents start in `--permission-mode auto` (effort setting `agent_args`).
- **Worktrees:** created by the `seanodell-git-workflow` skill's `worktree-add` task (override with `COORD_WORKTREE_ADD`), then opened with `herdr worktree open` so Herdr links them to their repo.
- **Web page:** `coord web start` ([web.py](src/coordinator/web.py)) runs Sean's phone page as a detached process (pid in `tmp/web/server.json`, lines in `tmp/web/events.log`, which `coord web follow` tails for Monitor, since Monitor kills commands within 30 minutes); it serves on 127.0.0.1:8787 behind `tailscale serve` on 8443, tailnet only. Pairing redeems a one-time code (`coord web pair`) for a 30-day HttpOnly Secure cookie; posts need a CSRF token; Tailscale identity headers are ignored since any local process could forge them. Auth state is hashes in `tmp/web/`. Decisions are pending items (`coord decide`, `note`, `resolve`); Sean's web answers go only to the effort's coordinator, entered into its AskUserQuestion with the `choose` machinery when it shows the same decision (matched by `q<N>` in the question or by its choices, [decisions.py](src/coordinator/decisions.py)), else typed as a WEB>COORD prompt; `delivered=yes` means it reached the coordinator, `queued` or `stuck` that it has not yet. A decision whose last thread entry is Sean's is answered: it leaves Waiting on you. Coordinator hooks, run by [hook.py](src/coordinator/hook.py) with the logic in [decisions.py](src/coordinator/decisions.py): PostToolUse on AskUserQuestion records Sean's chat answer on the decision named by `q<N>` and returns the exact `resolve` to run; Stop blocks ending the turn while any answered decision is not resolved or noted. Decision ids never repeat within an effort. Each effort's card leads with its coordinator's latest status report (`coord report set|show`, kept as history in `tmp/efforts/<slug>/reports.jsonl`): state, results as labeled links and facts, summary, and when it was updated. The page never reloads: it polls `/state` and patches only changed blocks by stable id, skipping any block Sean is typing in or focused on.
- **Model:** coordinators and Claude agents start with `--model opus`, the alias for the latest Opus, unless an effort's saved `agent_args` already pins a model.
- **Quality reviews:** `coord quality review|merged|due|post` ([quality.py](src/coordinator/quality.py)) runs a reviewer with [roles/quality.md](roles/quality.md) through `/improve-codebase-architecture` and the `seanodell-code-quality` skills; it writes `tmp/quality-review.json` in the target repo, and `quality post` turns it into web decisions and the Quality section (copied into `tmp/efforts/<slug>/quality/`). Cadence state is `quality.json` per effort. The architecture HTML is served sandboxed, since an agent wrote it.
- **Rotation:** `coord rotate <agent>` replaces a long-running agent session with a fresh one in the same pane, briefed from a handoff note in `tmp/efforts/<slug>/handoffs/`; `status` and `checkin` show session age and compactions from the agent's transcript. Spawned and rotated Claude agents start with `--settings` from `tmp/efforts/<slug>/agents/<agent>.settings.json`, whose SessionStart `compact` hook runs [recall.py](src/coordinator/recall.py) to re-inject orders, task, and a re-read-AGENTS.md line; target repos are never edited.
- **Follow-ups:** `coord issue log|list|close` ([issues.py](src/coordinator/issues.py)) keeps side findings unrelated to an effort's goal in `tmp/issues/<repo>.jsonl`, outside any effort so they outlive it; open ones show on the web page. Nothing is filed on GitHub.
- **Python:** stdlib only at runtime; pytest for tests.
- **No auto memory:** `autoMemoryEnabled` is off in [.claude/settings.json](.claude/settings.json). Lessons for every session land in this file, a skill, or an archetype through the maintainer; a lesson for one effort goes in that effort's `tmp/efforts/<slug>/CLAUDE.md`, which `coord launch` loads with `--add-dir`.

## Code conventions

- **Planning:** don't use the `seanodell-plan` skill or plan mode here; discuss the design briefly, settle open decisions with AskUserQuestion, then build and commit as you go.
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
