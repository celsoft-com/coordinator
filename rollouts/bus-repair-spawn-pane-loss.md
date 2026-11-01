# Rollout Plan: bus-repair, piece spawn-pane-loss

Follow-Ups coordinator-4 and coordinator-5 (2026-10-31): a first spawn lost its pane about 20 seconds after its Launch Check passed, the Watcher said `reaped`, and `tell` timed out resuming it. Failure Record entry of 2026-10-31.

## The cause

- **The old Reaper.** `harness/jobs/reaper/claude-reaper` (LaunchAgent) took a Session it first met at its prompt with no transcript as idle since the epoch and reaped it on its next poll, closing its pane. Fixed by a5f4981 (21:41Z on 2026-10-31, two minutes after coordinator-5 was logged) and since replaced by the server's Reaper job (e8ddebd), which counts from `seen` or `lifecycle_at` and leaves the pane at a shell.
- **Not Herdr.** Herdr's `worktree.created` hook (`~/.local/bin/herdr-worktree-created`, from the `herdr-popups` plugin in `~/.config/herdr/plugins.json`) rebuilds a workspace and closes its panes, but fires only for Herdr's own worktree creation; setup opens with `herdr worktree open`, which emits `worktree.opened`. `~/.config/herdr/herdr-server.log` (from 04:52Z on 2026-11-01) has no plugin event at all, and this piece's own spawn (13:18:16Z, `worktree.open`, pane 238) kept its pane.
- **The mislabel.** `cli.reaped` recorded `reaped` for any Roster agent whose Claude was gone, whoever ended it, and resumed only in the old pane.

## What it does to the live system

- **A start watches its pane.** `cli.spawn` (so `spawn`, `work start`, `maintainer`, `harness start|audit`, `architect.start`) calls `setup.stays(pane)` after `start_in_pane`: it checks `herdr pane get` every 0.5 seconds for `setup.STAY_SECONDS` (10). Every spawn takes 10 seconds longer; a `work_start` or `spawn` tool call that passes `runs.ANSWER_SECONDS` (40) answers with a run id and its result comes as a `run` message, as before.
- **A lost pane is replaced once.** If Herdr closed the pane, `setup.repane` opens a new pane in the agent's checkout (`setup.open_checkout`: a tab in the checkout's workspace, else the worktree opened again), records it on the bus (`agent.update`), waits for its prompt, and the agent is started again there; the Journal logs `repaned`. A second loss fails the start through `setup.undo` (failed, `start` Failure, slot free, empty worktree removed).
- **Only the Reaper records reaped.** `cli.reaped` is now `cli.left`: it settles a running agent whose Claude is gone as `exited` through `setup.settle_gone` (which raises an `exited` Failure to its lead), never `reaped`. `brief` reports `status` by the Lifecycle (`reaped` or `exited`), and `choose` and `approve` refuse naming it.
- **`tell` and `checkin` resume in a new pane** when Herdr closed the old one (`cli.revive`, `setup.repane`), updating the Roster's `pane_id`.
- **The Watcher** prints `status=exited pane=gone` for a Roster agent whose pane is gone while its Lifecycle is running, exited, or reaped (was `status=gone` with no reason, or `reaped`); Activity shows it as `<agent> exited: Herdr closed its pane`.
- **Docs.** CLAUDE.md (An agent starts with its Task; Reaper), GLOSSARY.md (Reaped Agent's code), FAILURES.md.
- **Diagram Debt.** `herdr.py` is in `routing.BUS_FILES`, so this Landing records a debt for the Architect Queue by itself; no message to any agent.

## Live state migration

None. No bus key is added or rewritten. Agents the old code recorded as `reaped` stay so; `tell` still resumes them.

## Guards kept

No job moved. The Throttle check on every start (`agent.start` in the server) applies to the second start too, since it goes through the same `start_in_pane`.

## Bring-up

Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-spawn-pane-loss` and effort `maintenance:bus-repair`.
2. **Restart the web server (Maintainer, from the main checkout's Bash).** The server imported the old `cli`, `setup`, and `watch` (the Architect Queue job starts Architects through `cli.spawn`): `mise run coord -- web restart`. CLI processes and MCP action tools pick up the code with no restart. No tool's schema changed.
3. **Check (Maintainer).** `mise run coord -- jobs` shows every job `running`, `ok: true`. Start the next queued Work Queue item, if a place is free, with `mcp__bus__work_start`: it returns `spawned` (or a run id whose `run` message says `spawned`), and `mcp__bus__worker_diff` or the Maintenance page shows the worker at its pane about 10 seconds later than before.
4. **Coordinators' Watchers (Maintainer, nothing to run).** `coord watch` runs the landed CLI in its own process; a Watcher started before the Landing keeps the old `status=gone` line until its next restart, which the Landing's `files` change already asks of every Coordinator.
5. **Follow-Ups (Overwatcher).** Close coordinator-4 and coordinator-5 with `mcp__bus__issue_close`, note `cause: the old LaunchAgent Reaper (fixed a5f4981); a lost pane is now replaced at start and on tell, and reads exited (piece spawn-pane-loss)`.

## How it was tested without live state

- `mise run test`: every test passes, with new ones in tests/test_lifecycle.py (`setup.stays` true while the pane is open, false the moment it goes), tests/test_workers.py (a spawn whose first pane Herdr closes is started again in a new pane, enlisted and recorded there, briefed once, `repaned` logged; closed twice it fails with its slot free and nothing briefed), and tests/test_reaped.py (an unrecorded exit is `exited` in `brief`, `choose`, and the bus Lifecycle; `tell` resumes an agent whose pane is gone in a new pane; the Watcher shows a gone pane as `status=exited pane=gone`, for a running agent and for one reaped earlier). tests/test_architect_agent.py now records `reaped` itself before calling revive, since revive no longer does.
- The cause was read, never reproduced live: `git show a5f4981`, the Follow-Ups read with `python3 -I` over a JSON load of the main checkout's `tmp/bus/state.json`, and `~/.config/herdr/herdr-server.log` parsed read-only for every pane whose Claude ended within two minutes of starting (five, each closed by a `worktree.remove` or `pane.close` request, none by a plugin event). Nothing was written.
- Unchecked: `setup.repane` against a real Herdr (`tab create` in the checkout's workspace, or `worktree open` again) was not run from a worker; both calls are the ones `setup.space` and `open_checkout` already make live.

## Rollback

1. **Maintainer:** in a worktree off main, revert this piece's commits, newest first: `git revert --no-edit $(git log --format=%h --grep="piece spawn-pane-loss" main)`, then ask the Overwatcher to land it. `--grep` searches the whole message, and both commits carry `Plan bus-repair, piece spawn-pane-loss` in their body, so it finds them by whatever hash Landing gave them; on this branch it printed `a3a68e9` and `8e93ee8`, the docs and the code commit, newest first.
2. **Overwatcher:** `mcp__bus__land` that worker.
3. **Maintainer:** `mise run coord -- web restart` from the main checkout. No state to restore: agents this code settled as `exited` can start again under the old code, and a Roster `pane_id` it moved to a new pane stays valid.
