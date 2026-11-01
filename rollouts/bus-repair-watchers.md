# Rollout Plan: bus-repair, piece watchers

Bus first: every Watcher rides out a web server restart, and a worker being retired never reads as reaped.

## What it does to the live system

- **Bus client rides out a restart.** [bus.py](../src/coordinator/bus.py): `bus.get()` in every process but the server now returns a `Client`, which routes each attempt afresh (the server while `server.json` names a live pid, else the file under its lock) and asks again while the op could not run, up to `RESTART_WAIT` (30 seconds):
  - the lock not free within `LOCK_STEP` (1 second), raised as the new `bus.Busy` (a `Refused`, so every existing `except bus.Refused` still catches it);
  - the server refusing the connection (nothing listening), also `Busy`.
  - A request cut off mid-flight is never asked again, since it may have run; it still raises as before.
  - Server ops (`agent.start`) are unchanged: still `ServerDown` at once with no server.
- **Watchers never exit on a bus error.** [watch.py](../src/coordinator/watch.py) `run` and `run_overwatch`, and [web.py](../src/coordinator/web.py) `follow`, catch `bus.Busy` and `OSError` (which covers a cut-off request) the way they already caught Herdr errors: print `error=...`, back off, and keep going. The Heartbeat write moved inside that guard, so a Heartbeat goes stale only while the bus is really unreachable, which is honest. `web follow` now also tails events.log while the server is down and prints `web=down` and `web=up` as before.
- **Retire reads as retired, not reaped.** [ending.py](../src/coordinator/ending.py): a Session ending as `retired` (like `stopped`) is moved to `stopping` before `/exit`, so the bus says the end is on purpose while Claude leaves. Never `reaped` or `throttled`: the waker settles a `stopping` agent with an empty pane as `stopped`, from which neither move is allowed. The Watcher's `watch.left` reads the bus Lifecycle for a Roster agent whose Claude left a still-open pane: `reaped` only when the Reaper recorded it; `exited` (printed, with how to resume) when the bus still says it is running; the Lifecycle itself, printed as nothing, for `stopping`, `retired`, `stopped`, and the rest. A worker Landing retires now shows only `status=gone` when it leaves the Roster.
  - **Behavior change:** an agent the old LaunchAgent Reaper ends records no bus move, so until gap 5 drops it, its Watcher line reads `status=exited` instead of `status=reaped`; `coord tell` resumes it the same way.
- **Why the fix sits in both places.** The client is the one seam every process crosses (hooks, CLI commands, Watchers), and the failure was the client choosing its route once and waiting on a lock the new server holds for life, so fixing it there fixes every caller at once. The Watcher loops are long-lived and must never die on a transient error whatever its cause (a restart longer than 30 seconds, a request cut off mid-flight), so they also back off; neither alone covers both.
- **Cost.** A hook or command caught in a restart now waits up to 30 seconds instead of failing at 10; with a server up or no server, nothing changes.
- **Docs.** CLAUDE.md (Bus, Watchers, Reaper, One way to end a Session), FAILURES.md (two entries).

## Live state migration

None needed. No state shape changes: `Busy` is an exception, and `stopping` before `retired` is an existing Lifecycle move (`running`, `starting` to `stopping`, then `stopping` to `retired`, both in `MOVES`). A move a released or setting-up worker cannot make (to `stopping`) is skipped as before by `setup.end`, and its retire still records `retired`. Nothing was run against the live `tmp/` or a copy, since nothing reads or writes state differently.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-watchers`. Landing retires this worker through the new path, so its own Watcher line should be `status=gone` only.
   Since `bus.py` is a bus file (`routing.BUS_FILES`), Landing also records Diagram Debt and tells the Architect, who settles it (the client's restart routing, if the Design Document's diagram shows client routing; otherwise no change needed).
2. **Restart the web server on the landed code (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. The server runs `ending.end` (Reaper job) and the waker; the bus it holds is unchanged. Watchers still on the old code may exit during this restart; steps 3 and 4 restart them.
3. **Restart the Maintainer's Watchers (Maintainer).** For each Maintenance Effort it watches, stop its Monitor task with TaskStop and start it again under Monitor with the same command, `mise -C $MAIN run coord -- --maintenance <slug> watch`. Landing does not tell the Maintainer to (the `src/*` rule names only the Overwatcher and Coordinators).
4. **Restart the Overwatcher's Watchers (Overwatcher).** Landing's `files` change tells it which; stop its `coord overwatch` and `coord web follow` Monitor tasks with TaskStop and start each again under Monitor (`mise run coord -- overwatch`, `mise run coord -- web follow`). Each Coordinator restarts its own `coord watch` on the same `files` message.
5. **Check (Maintainer).**
   1. `mise -C $MAIN run coord -- web start` printed the server up, and the Web Page's health box shows every Watcher's Heartbeat fresh.
   2. At the next Landing's bring-up, the Maintainer's and Overwatcher's Watchers print at most `error=` lines during the restart and keep running (their Monitor tasks stay alive, Heartbeats fresh within 90 seconds after).
   3. At the next Landing of a Maintenance Agent, its Watcher prints `status=gone` and no `status=reaped`, and `mise -C $MAIN run coord -- where <worker>` shows `retired` with `stopping` just before it in its history.
6. **Tell the Overwatcher (Maintainer).** Through the bus: Watchers now ride out server restarts; a retired worker shows only `gone`; `status=exited` means Claude left with nothing recorded, and replaces `reaped` for the LaunchAgent Reaper's exits until gap 5.

## How it was tested without live state

- `mise run test`: 507 passed, on a private bus; no test reaches the live server's port or the live `tmp/` (conftest).
- **tests/test_bus.py**, on a bus and server record in the test's temp dir, with a real `busserver` on an ephemeral port:
  - `test_a_client_waiting_on_the_lock_finds_the_restarted_server`: the new server holds the lock and publishes its port 1.5 seconds later; the client's read waits, then succeeds through the server.
  - `test_a_client_refused_by_a_stopping_server_falls_back_to_the_file`: the record names a live pid with nothing listening, then goes; the client falls back to the file.
  - `test_a_client_gives_up_once_the_bus_stays_busy`: a lock held throughout raises `Busy` after the client's wait.
- **tests/test_hook.py** `test_watcher_loops_ride_out_an_unreachable_bus`: `watch`, `overwatch`, and `web follow` each print two errors (`Busy`, a cut-off request) and keep looping.
- **tests/test_reaped.py**: a worker retired through `ending.end` reads `stopping`, then `retired`, prints nothing, then `status=gone` alone; an agent the Reaper recorded reads `reaped`; Claude gone with nothing recorded reads `exited`.
- **tests/test_reaper_job.py**: a retire whose Session will not leave stays `stopping`, recording no end.
- **tests/test_limits.py**: a recorder outside the server still reaches the server's bus (now through `Client.route`).

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <the docs commit> e13c74e 999968b` (their rebased hashes on main, newest first), then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **Watchers.** Steps 3 and 4 of the bring-up, by the same agents.
4. **State (nobody).** A worker left `stopping` by a retire whose Session would not exit is settled as `stopped` by the waker once its pane is empty, or `retired` by the retire itself; nothing to undo.
