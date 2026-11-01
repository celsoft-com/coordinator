# Rollout Plan: server-jobs, piece p4

Gap 4 of DESIGN.md's server-jobs safe order: the Reaper runs as a web server job, on the bus; reaping is a Lifecycle move; one shared operation ends every Session.

## What it does to the live system

- **One way to end a Session.** New [ending.py](../src/coordinator/ending.py): `ending.end(pane, agent, to, why, pid=, interrupt=, seconds=)` types `/exit` (Escape first with `interrupt`), waits for Claude to leave the pane, sends SIGTERM to its pid (given, else the pane's `claude` process from Herdr) when it is still there, and only then records the Lifecycle move. A move to `stopped` passes through `stopping`. A Session that outlives SIGTERM raises `AgentError` and records nothing. `agents.end` and `limits.exit_agent`'s old copy are gone.
- **Callers.** `coord stop`, retire (land and the `retire` repair), `coord shutdown`, the `settle` repair's stop, `architect stop`, Rotation, a Quality Review's fresh Session, `restart.bring_back`, and the Throttle's Hard Limit all go through it.
- **Behavior changes from the shared op.**
  - `coord stop`, `architect stop`, and settle used to give up after 60 seconds; they now SIGTERM a Session that ignores `/exit`.
  - `coord stop` of a running Coordinator now records `stopping` then `stopped`; before, the move from `running` straight to `stopped` was refused and silently dropped.
  - The Hard Limit now records `throttled` only once the Session is gone; one that outlives SIGTERM logs a `throttle=exit-failed` event and is tried again at the next sample, since it stays first in the order.
- **Reaper job.** New [reaper.py](../src/coordinator/reaper.py), registered in `jobs.registry()` as `reaper`, every 60 seconds. It checks again against a fresh mirror before acting, then calls `ending.end(pane, id, "reaped", "idle at its prompt for N minutes")`.
- **Every guard of the LaunchAgent's Reaper, and where the server's reads it.**

  | LaunchAgent's guard | Server's Reaper |
  | --- | --- |
  | Herdr shows `idle` or `done` | the bus's Herdr mirror, checked again on a fresh refresh before acting |
  | Idle an hour (state seq tracking, transcript mtime) | the agent's `seen` on the bus (tool calls and transcript changes), else `lifecycle_at` |
  | Role file in `tmp/keep` (Overwatcher, Coordinators, Maintainer) | `lifecycle.NEVER_REAPED` by the bus role: overwatch, coordinator, maintainer, architect, harness |
  | `COORD_EFFORT` or `COORD_ROLE` in the process env (Coordinators, Harness Agent, Architect) | the same roles, by the bus role |
  | Child processes (`pgrep -P`) | the Throttle's newest sample on the bus (`throttle.latest`): a process tree of more than its Claude is kept; no sample fresher than `limits.STALE_SECONDS` reaps nothing |
  | Background tasks, shells, or monitors in Claude's footer | the same regex on the pane's visible screen (`herdr.visible`), the one thing the bus does not hold; an unreadable screen keeps the agent |
  | No `claude` process in the pane | the mirror shows no agent there, so it is not due |
  | Same state seq just before `/exit` | the fresh mirror refresh before acting |

- **What the server's Reaper does differently.**
  - It never touches a Session the bus does not know (Sean's own Sessions elsewhere), and skips an agent whose pane runs another Session or that has an open Dialog.
  - It does not echo a `claude --resume` line; the bus keeps the Session on the agent's record, and `tell`/`checkin` revive it from there.
  - It keeps no state of its own.
- **Harness page default role.** `coord attach` and `coord spawn` default `--role` to `Effort.worker_role`: `harness` on the Harness page, `dev` elsewhere; before, an agent attached to the Harness page was registered as a Repo Agent.
- **Overlap.** The job's claim waits while the LaunchAgent's Reaper holds `~/.local/state/claude-reaper/pid` (flock), checking every 30 seconds, and shows `waiting` with why. Each pass also takes that lock non-blocking for its duration and skips when it cannot, so the two never act at once. The server's Reaper never creates that file or its directory. Until gap 5 drops the LaunchAgent, the server's Reaper stays `waiting`.
- **Not done here.** The LaunchAgent, its script, config, and `tmp/keep` files stay (gap 5); `~/.local/state/claude-reaper` goes with it then.
- **Docs.** CLAUDE.md (Reaper, One way to end a Session, Throttle), GLOSSARY.md (Reaper).

## Live state migration

None needed.

- **Bus.** The new key `jobs.reaper` is written by the first job run; `job.prune` keeps it since it is in the registry. `reaped` is an existing Lifecycle state, reachable only from `running`.
- **Reaper state.** `~/.local/state/claude-reaper` is read only as a lock, never written.

I dry-ran the Reaper's selection on a copy, never the live `tmp/`. I copied `$MAIN/tmp/bus/state.json` into my scratchpad (`.../scratchpad/copy/bus/state.json`) and ran this worktree's `src` with the main checkout's `.venv` python (`python -I`, `sys.path` set to this worktree's `src`), `COORD_BUS_DIR=<copy>/bus`, an empty `COORD_AGENT_TOKEN`, `ending.exit_session` replaced by a refusal, and `reaper.LAUNCHAGENT_LOCK` pointed at a missing path. Each run read the copy's agents and Herdr mirror and called `reaper.due` now and two hours ahead. I ran it twice; both gave the same results:

- Running: architect, bus-repair-gap6, harness-attribution, maintainer, overwatch, three Planners, server-jobs-p4.
- Reapable: bus-repair-gap6, harness-attribution, the three Planners, server-jobs-p4; never the Overwatcher, Maintainer, or Architect.
- Due now: none. Due in two hours: harness-attribution and bus-repair-gap6 (both `done` in their panes); the Planners have no pane in the mirror, and server-jobs-p4 was working.
- `harness-attribution` is a Repo Agent of the plain Effort named `harness` (from before the Harness page), correctly on the bus as `repo`: its process has no `COORD_*` env and `tmp/keep` has no file for its Session, so both Reapers treat it alike. No live record needs correcting.
- With the busy guards, the copy's newest Throttle sample showed one process each for `harness-attribution` (and `architect`, `harness-chezmoi`) and more for the Maintainer and the Overwatcher, so only `harness-attribution` passes the process check; the footer check then reads its pane at reap time.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance server-jobs land server-jobs-p4`.
2. **Restart the web server on the landed code (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. While it is down (a few seconds), agent starts are refused, and the LaunchAgent's Reaper and Throttle keep running as before.
3. **Check the Reaper job waits (Maintainer).**
   1. `mise -C $MAIN run coord -- jobs` lists `reaper` with `state` `waiting` and why `the LaunchAgent's Reaper is running`.
   2. The Web Page's health box shows `Reaper job` `waiting`.
   3. `launchctl print gui/$(id -u)/com.seanodell.claude-reaper | grep state` still shows `running`.
4. **Check the shared end op (Maintainer).** At the next Landing of a Maintenance Agent, `mise -C $MAIN run coord -- where <worker>` shows its Lifecycle `retired`, its pane closed, and no `error` in the land output's `retired`.
5. **Tell the Overwatcher (Maintainer).** Through the bus: every Session now ends through `ending.end`; the server's Reaper waits on the LaunchAgent's and takes over at gap 5; `coord stop` and `architect stop` now SIGTERM a Session that ignores `/exit`.

## How it was tested without live state

- `mise run test`: 492 passed, on a private bus. `tests/conftest.py` now fails any real signal (`ending.signal_pid`) and points `reaper.LAUNCHAGENT_LOCK` into the test's temp dir; the old `limits.exit_agent` guard went with the function.
- **tests/test_reaper_job.py:**
  - `due` picks only reapable agents idle at their prompt an hour, in their own pane with their own Session, never on a Dialog, and nothing when the mirror says Herdr failed.
  - A pass reaps through `ending.end`, records `reaped` with why, and leaves a Coordinator alone.
  - An agent working again by the fresh mirror check is left alone.
  - An agent whose process tree in the Throttle's newest sample has children is kept, and with no fresh sample nothing is due.
  - An agent with background tasks, shells, monitors, or bash in its footer is kept, with why in the pass's `kept`.
  - With the LaunchAgent's lock held, a pass is skipped and the registry's claim shows `waiting` with why, then runs once the lock is free; with no lock file it never creates one.
  - `ending.end` records `stopping` then `stopped`, records nothing when the Session will not exit, and SIGTERMs a Session that ignores `/exit`.
- **tests/test_limits.py:** the Hard Limit's exits go through `ending.exit_session` with `interrupt`, and still record `throttled`, raise the Failure to the lead, and hold the Effort.
- **tests/test_jobs.py:** the registry holds `throttle` and `reaper`.
- **tests/test_panes.py:** an agent attached to the Harness page with no role is `harness` on its Roster and on the bus.
- Tests for stop, retire, land, shutdown, Rotation, Quality, and the Architect now replace `ending.exit_session`, so each also checks the Lifecycle move the shared op records.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/server-jobs-p4, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **Stale job entry (Maintainer).** `mise -C $MAIN run coord -- jobs --prune` drops `jobs.reaper` (the restarted registry's start also drops it).
4. **State (nobody).** An agent the server's Reaper moved to `reaped` stays a valid Reaped Agent that `tell` revives; with the LaunchAgent still acting until gap 5, none should exist.
