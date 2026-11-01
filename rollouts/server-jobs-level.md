# Rollout Plan: server-jobs, repair "level"

A bus-first repair found in server-jobs p3 bring-up: the LaunchAgent's Throttle recorder put no level on the bus, and a test wrote job entries onto the live bus.

## What it does to the live system

- **Recorder code reloads on Landing.** New Install Manifest item `throttle-code` (`in-place`, source `src/coordinator`, `reload = "throttle"`): any Landing that changes `src/coordinator` reloads the `com.seanodell.coordinator-throttle` LaunchAgent (`launchctl bootout` then `bootstrap`), so the recorder never keeps running code from before a Landing. `in-place` items may now be directories. This Landing installs the item for the first time, so it reloads the recorder once.
- **Why the bus had no level.** pid 81272 started before 18:10 (`8fad935`), whose `limits.track` wrote `tmp/throttle/level.json`, not the bus; nothing ever reloaded it. The current client path (`bus.get()` checks `server.json` on every op and goes `Remote`) was already right; a new test proves it with a real second process and a real bus server.
- **Stale job entries go.** New bus op `job.prune` (`jobs.prune()`) drops every `jobs.<name>` not in `jobs.registry()`. The web server runs it as it starts its jobs; `coord jobs` lists the entries, `coord jobs --prune` prunes by hand.
- **`bus.Local()`** reads `bus.STATE` when made, not at import. No live effect: `STATE` never changes outside tests.
- **Tests cannot reach the live bus.** tests/conftest.py's session fixture points `bus.DIR`, `STATE`, `SERVER`, and `COORD_BUS_DIR` at a private bus for the whole run and fails any `Remote` to port 8788; `test_one_job_failing_never_stops_another` now runs bounded (`jobs.start(..., rounds=5)`) and joins its threads.
- **Docs.** CLAUDE.md (Install Manifest, Throttle, Bus test isolation), FAILURES.md (two entries).

## Live state migration

- **Bus.** `jobs.fine` and `jobs.broken` are removed by `job.prune` when the restarted web server starts its jobs. Idempotent: a second prune drops nothing.
- **Install record.** `tmp/install/record.json` gains `throttle-code` on the Landing's install.
- **`tmp/throttle/level.json`.** Left by the old recorder; nothing reads it. Left in place (harmless); the Maintainer may delete it in step 5.

Dry runs, on copies only, never the live `tmp/`:

- **Prune.** I copied `$MAIN/tmp/bus/state.json` to `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-server-jobs-level-seanodell-coordinator/cabeeacf-b026-4d45-8d5d-5d30d6825d61/scratchpad/copy/bus/` (no `server.json`, so the bus was a `Local` on the copy) and ran this worktree's code with `COORD_BUS_DIR=<copy>/bus COORD_AGENT_TOKEN= PYTHONPATH=src python3 -c "from coordinator import jobs; print(sorted(jobs.runs()), jobs.prune(), sorted(jobs.runs()))"` twice. First run: `['broken', 'fine', 'throttle'] ['broken', 'fine'] ['throttle']`; second: `['throttle'] [] ['throttle']`.
- **Install.** I copied `$MAIN/tmp/install/record.json` beside it and ran `install.run(check=True)` from this worktree with `install.RECORD` on the copy, `{{repo}}` rendered as `$MAIN`, and `launchctl` replaced by a refusal: `throttle-code` is `installed`; `throttle` and `reaper` are `unchanged`. (Symlink items read as changed only because the check ran from the worktree root.)

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance server-jobs land server-jobs-level`. The install's result must list `throttle-code` under `installed` and `throttle` under `reloaded`, with no `errors`.
2. **Check the recorder reloaded (Maintainer).**
   1. `launchctl print gui/$(id -u)/com.seanodell.coordinator-throttle | grep -E 'pid|state'` shows a new pid (not 58358) running.
   2. `mise -C $MAIN run coord -- throttle status` shows `"by": "server"` while the web server runs (the new recorder waits on the lock), and `last_sample_age_s` under 30.
3. **Restart the web server on the landed code (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`.
4. **Check the bus (Maintainer).**
   1. `mise -C $MAIN run coord -- jobs` lists only `throttle`. If `fine` or `broken` remain, `mise -C $MAIN run coord -- jobs --prune` returns `{"pruned": ["broken", "fine"]}`, and a second run returns `{"pruned": []}`.
   2. `mise -C $MAIN run coord -- throttle limits` shows a level; within 30 seconds of the restart `throttle status` shows `last_sample_age_s` under 30 and `"by"` either `server` or `recorder`.
   3. The Web Page's health box shows only the `Throttle job` row.
5. **Takeover check (Maintainer).** `mise -C $MAIN run coord -- web stop`; within 30 seconds `throttle status` shows `"by": "recorder"` with the LaunchAgent's pid, and `mise -C $MAIN run coord -- throttle limits` still shows a fresh level (proof the recorder writes the bus); then `mise -C $MAIN run coord -- web start`. Optional: `rm $MAIN/tmp/throttle/level.json`.
6. **Tell the Overwatcher (Maintainer).** Through the bus: the recorder now reloads on every Landing that changes its code; the stray job entries are gone; tests can no longer reach the live bus.

## How it was tested without live state

- `mise run test`: 468 passed, on private buses only.
- **tests/test_limits.py** `test_a_recorder_outside_the_server_writes_a_level_the_server_reads`: a real bus server on a free port holds a private bus; a separate Python process (as the recorder is) finds it through `server.json`, goes `Remote`, and runs `limits.track`; the server's `limits.current()` reads the fresh level and `limits.refusal` refuses on it.
- **tests/test_install.py** `test_a_landing_that_changes_the_throttles_code_reloads_its_recorder`: changing `src/coordinator/limits.py` changes `throttle-code` and reloads `throttle`; the fixture now copies `src/coordinator`.
- **tests/test_jobs.py:** the bounded multi-job run; `test_starting_the_registry_drops_jobs_it_no_longer_runs` (prune, twice); `test_the_live_bus_is_out_of_every_tests_reach` (the session bus is not the live one, and a `Remote` to 8788 fails the test).

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/server-jobs-level, newest first>`, then `mise run test`. Landing the revert drops `throttle-code` from the manifest, and the install only records its removal (an `in-place` item places nothing); the recorder keeps running.
2. **State (Maintainer).** None to restore: the pruned entries were test output, and `jobs.throttle` is rewritten by the next job run.
3. **Web server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
