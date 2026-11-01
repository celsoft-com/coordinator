# Rollout Plan: bus-repair, restart-quiet

A planned web server restart marks itself on the bus, so the Overwatcher's Stop hook and every Watcher stay quiet through it, and `web start` can no longer race a restart or another start.

## What it does to the live system

- **`web restart`.** New action of `coord web`: under the start lock it marks `server_restart` (`pid`, `started`, `at`) on the bus, stops the server, waits for its port to free and its pane to come back to a bare shell (up to 5 seconds), starts it again in that pane, and clears the mark, also when the start fails.
- **One start at a time.** `web start` and `web restart` both hold `web.starting`, a flock on `tmp/web/start.lock` (`mainlock.held`, the same code as main's lock, which the kernel drops if the holder dies). A start made during a restart waits up to `web.LOCK_WAIT` (75 seconds), then finds the server up and answers `already running`; past the wait it is refused naming the holder.
- **Quiet reports.** `web.down()` is the one outage test: the server's port does not answer and no planned restart is in progress (`web.restarting()`: the mark is there, its process lives, and it is under `RESTART_SECONDS`, 75). The Overwatcher's Stop hook (`hook.server_down`, and whether `web follow` is required), `coord overwatch`'s `server=down`, and `web follow`'s `web=down` all read it. A mark left by a killed restart stops counting the moment its process is gone.
- **Docs.** CLAUDE.md (Web Page, Watchers), the overwatch skill (Restart is `web restart`), FAILURES.md entry.

## Live state migration

None. `server_restart` is a new bus key, written only by `web restart`; absent or `null` reads as no restart, under old and new code alike. The start lock file is created on first use. No dry run on a copy, since nothing on disk changes until the first `web restart`.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-restart-quiet`.
2. **Restart the web server with the new command (Maintainer).** `mise -C $MAIN run coord -- web restart`. It prints `"web": "restarted"`, the old pid as `stopped`, and the same pane as before. The old server is still running old code when the mark is written, which is fine: `write` is a generic bus op it already serves. Unchecked: the wait for the pane to come back to a bare shell was tested only with a fake Herdr; if the output names a new pane, close the old one and say so in the Failure Record.
3. **Check it stayed quiet (Maintainer).**
   1. The Overwatcher's `coord overwatch` and `web follow` Monitors printed no `server=down` and no `web=down` during step 2 (ask the Overwatcher through the bus; `web follow` may still print `web=stopped` and `web=serving` from the server's own lines).
   2. `tail -5 $MAIN/tmp/hooks/hook.log` shows no Overwatcher Stop entry saying `The web server is down` after step 2's time.
   3. `mise -C $MAIN run coord -- web start` answers `already running`, and `lsof -nP -iTCP:8787 -sTCP:LISTEN` shows one process.
4. **Tell the Overwatcher (Maintainer).** Through the bus: restart the web server with `web restart` from now on, never `web stop` then `web start`; the overwatch skill now says so, so re-read it.

No agent needs restarting: hooks run the main checkout's landed code at once, and Watchers pick it up at their next Monitor start (within 30 minutes); a Watcher still on old code only means a restart may print one `server=down`, as before.

## How it was tested without live state

- `mise run test`: 703 passed, after rebasing onto main, on the private test bus; nothing ran against the main checkout's `tmp/` or the live bus.
- **tests/test_web.py** `test_a_planned_restart_is_marked_on_the_bus_so_no_outage_is_reported`: real stub servers on a free port with a fake Herdr; the restart stops the first, starts a second in the same pane, `web.down()` is false and the mark is set while it starts, and the mark is cleared after. `test_a_restart_mark_lasts_only_while_its_process_lives_and_is_not_overdue`: an overdue mark and a dead pid both read as no restart. `test_a_start_during_a_restart_waits_for_it_and_never_opens_a_second_server`: a start while the lock is held waits, is refused naming the restart, and starts nothing; once released it starts.
- **tests/test_hook.py** `test_a_planned_web_restart_is_never_reported_as_down`; **tests/test_core.py** `test_overwatch_prints_server_down_once_per_outage` (no `server=down` while marked).

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/bus-repair-restart-quiet, newest first>`, then `mise run test`.
2. **Land the revert (Overwatcher).** `mise run coord -- --maintenance bus-repair land <revert worker>`.
3. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`.
4. **State (Maintainer).** None needed: old code never reads `server_restart`, and `tmp/web/start.lock` is an empty file it ignores. To tidy, `rm $MAIN/tmp/web/start.lock`.
