# Rollout Plan: bus-repair, piece follow-quiet

A planned `web restart` never reads as down, however `web.down()`'s reads land. Found by the Overwatcher at 07:56: `web follow` printed `web=down` mid-restart.

## What it does to the live system

- **`web.down()`** ([web.py](../src/coordinator/web.py)) reads the `server_restart` mark, then the page port, then the mark again; a closed port counts as down only when the mark is unchanged across it and no restart is under way. Every outage report uses it: `web follow`'s `web=down`, `coord overwatch`'s `server=down`, and the Stop hook.
- **`web.restart`** keeps its mark at the end, as `{pid, started, at, ended}`, instead of writing `None`. `web.planned(mark)` is the one test of "under way" (not ended, its process alive, not overdue); `restarting()` uses it.
- **`bus.Local.coming_up`** ignores an ended mark, so a server op made after a finished restart, with no server up, is refused as the server down at once instead of waiting.
- No new op, tool, or bus file list change. `web.py` and `bus.py` are bus files (`routing.BUS_FILES`), so this Landing records Diagram Debt for the Architect, which the Architect Queue handles by itself.

## Live state migration

None. The live `server_restart` is `null` (or an old mark whose process is gone), which the new code reads as no restart, exactly as the old code did. The first restart after Landing writes the new ended shape.

Mixed versions while Watchers still run old code are safe: old `restarting()` reads an ended mark as under way only while its pid lives and within 75 seconds of `started`; the restart process exits right after it writes `ended`, so an old Watcher sees it as over within moments (the old behavior, the old race included, until the Watcher is restarted in bring-up step 3).

## How it was tested without live state

- `mise run test`: full suite. The new tests are `test_a_planned_restart_is_never_down_however_the_reads_land` and `test_a_real_outage_is_down_however_the_reads_land` in [tests/test_web.py](../tests/test_web.py); the first fails on the old read order (checked by putting the old `down()` back).
- Sandbox reproduction, no live state: a driver in this worker's scratchpad (`exp/driver.py`, `exp/run.sh`) ran real `web.serve` processes and a real `web.restart` with `COORD_BUS_DIR=/tmp/fqsb/bus` (a fresh state file `{"version":1}`), page port 18787, bus port 18788, `COORD_AGENT_TOKEN` and `COORD_AGENT_ID` unset, server jobs, the waker, and status loop turned off, Herdr replaced by a process start, and a 3 second start delay standing in for mise. The old server was started detached so it was reaped like a pane shell's child. A probe called `web.down()` every 50 ms. Old code: down was true after a 4.6 second mark read, 2 of 3 runs. New code: never down in 40 restarts. In 3 of those 40 the new server printed `web=serving` but its bus port reset every connection; that is a separate fault, sent to the Maintainer as a bus note, and not changed by this piece.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-follow-quiet` and effort `maintenance:bus-repair`.
2. **Restart the web server onto the new code (Maintainer).** `mise -C $MAIN run coord -- web restart`. This restart is run by the new code, so it writes the ended mark; the old server it stops does not matter here.
3. **Restart the Overwatcher's Watchers onto the new code (Overwatcher).** Stop its `coord web follow` and `coord overwatch` Monitors (TaskStop) and start them again (`mise run coord -- web follow`, `mise run coord -- overwatch`) under Monitor. The Stop hook runs fresh each time and needs nothing.
4. **Check (Maintainer).** With the Overwatcher's new `web follow` running, run `mise -C $MAIN run coord -- web restart` once more and ask the Overwatcher (`mcp__bus__send`) whether its follow printed `web=down` between `web=stopped` and `web=serving`; it must not. `mise -C $MAIN run coord -- jobs` shows every job `running`.

## Rollback

1. **Revert (Maintainer, in a fresh Maintenance Agent's worktree, landed by the Overwatcher).** `git revert <the piece's commits>` on a branch from main, `mise run test`, then `mcp__bus__land` as in step 1.
2. **State (Maintainer).** Nothing to undo: the old code reads an ended mark as no restart once its pid is gone, and the next old-code restart overwrites it with `null`.
3. **Restart (Maintainer, then Overwatcher)** as in bring-up steps 2 and 3.
