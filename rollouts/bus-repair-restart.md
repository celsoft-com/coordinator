# Rollout Plan: bus-repair, restart

Every Landing bring-up restarts the web server (`web stop`, then `web start`). This makes that restart clean: no task error in the log, and no Wake-Up lost to the few seconds the bus is down.

## What it does to the live system

- **Clean stop.** `web.serve` now runs `web.serve_until_stopped`: SIGTERM, which `web stop` sends, makes the server print `web=stopped` and return, so `web serve` exits 0. mise then prints no `[coord] ERROR task failed`, so neither the pane nor `tmp/web/events.log` (which `web follow` tails) shows an error beside a stop. A real crash still exits nonzero and still shows mise's error line.
- **Wake-Ups across a restart.** New bus op `wake.restarted`, which `busserver.start` runs once as the bus server starts, before the waker: every Wake-Up still unacknowledged (typed, not acked, not already missed) is dropped (`{"id", "dropped"}` on its wake record), so the waker types a fresh one once its agent is idle at its prompt and never raises the old one as a missed Wake-Up Failure.
- **Why this design.** A Wake-Up typed just before or during a restart is the only thing an agent can lose to the gap: its inbox call gets ECONNREFUSED, the agent goes idle, and its unread messages stay unread on the bus. Typing the Wake-Up again from the new server covers that whatever the gap's length (mise and uv startup is seconds and varies) and whether or not the agent retried. The other options were rejected: the new server binding before the old lets go means two processes holding the bus, two writers, unless the lock is handed over, and still leaves startup time; retrying in the MCP client is Claude Code's, not ours. Other MCP calls in the gap (a `send`, say) still fail visibly to the agent, as an error it can retry, never a silent loss; messages sent by the system's own processes while the server is down go in under the lock as before and wake their agents once the new server is up.
- **Docs.** CLAUDE.md (Wake-up, Web Page); FAILURES.md, two entries.

## Live state migration

None needed. The new wake record shape `{"id", "dropped"}` has no `typed`, which old and new `wake.plan` both read as no pending Wake-Up, so a rollback needs no state change. No dry run on a copy, since nothing on disk changes before the server's first start, and that start only edits wake records through the op the tests cover.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-restart`.
2. **Restart the web server on the landed code (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. This stop is still the old code's, so it may log one last task error.
3. **Check the clean stop (Maintainer).**
   1. `wc -c $MAIN/tmp/web/events.log` and note the size.
   2. `mise -C $MAIN run coord -- web stop`, wait for `lsof -nP -iTCP:8787 -sTCP:LISTEN` to print nothing, then `mise -C $MAIN run coord -- web start`.
   3. `tail -c +<size+1> $MAIN/tmp/web/events.log` shows `web=stopped` then `web=serving`, and `grep -c "ERROR" ` on that tail prints 0.
   4. The `web follow` Watcher (the Overwatcher's Monitor) shows `web=down`, `web=stopped`, `web=up`, and no `ERROR task failed`.
4. **Check the Wake-Ups (Maintainer).** `mise -C $MAIN run coord -- failures` shows no new `missed-wake` Failure raised in the minute after the restart, and any agent that had unread messages before it is woken again (its card's receipts, `/receipts/<agent>`, show a new Wake-Up typed after the restart, then acknowledged).
5. **Tell the Overwatcher (Maintainer).** Through the bus: a web server restart now stops cleanly and re-sends any Wake-Up it interrupted.

No agent needs restarting: only the web server runs this code.

## How it was tested without live state

- `mise run test`: 480 passed, on the private test bus; nothing ran against the main checkout's `tmp/` or the live bus.
- **tests/test_web.py** `test_web_stop_is_a_clean_exit_that_logs_no_error`: a real server on a free port gets a real SIGTERM in its own process; `serve_until_stopped` returns (so the process would exit 0), prints `web=stopped`, and puts the previous SIGTERM handler back.
- **tests/test_wake.py** `test_a_wake_up_left_unacknowledged_by_a_server_restart_is_typed_again_never_raised_as_missed`: a Wake-Up typed, then `wake.restarted`; past `ACK_SECONDS` the agent is woken again with a new id, no Failure is raised, reading acknowledges it, and acknowledged ones are not dropped again. `test_the_bus_server_drops_unacknowledged_wake_ups_as_it_starts`: `busserver.start` runs `wake.restarted` before the waker.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/bus-repair-restart, newest first>`, then `mise run test`.
2. **Land the revert (Overwatcher).** `mise run coord -- --maintenance bus-repair land <revert worker>`.
3. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
4. **State (nobody).** None: dropped wake records read as no pending Wake-Up under the old code.
