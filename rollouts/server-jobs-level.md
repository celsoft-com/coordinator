# Rollout Plan: server-jobs, repair "level"

A bus-first repair found in server-jobs p3 bring-up: the LaunchAgent's Throttle recorder put no level on the bus, and a test wrote job entries onto the live bus.

## What it does to the live system

- **Recorder code reloads on Landing.** New Install Manifest item `throttle-code` (`in-place`, source `src/coordinator`, `reload = "throttle"`): any Landing that changes `src/coordinator` reloads the `com.seanodell.coordinator-throttle` LaunchAgent (`launchctl bootout` then `bootstrap`), so the recorder never keeps running code from before a Landing. `in-place` items may now be directories. This Landing installs the item for the first time, so it reloads the recorder once.
- **Why the bus had no level.** pid 81272 started before 18:10 (`8fad935`), whose `limits.track` wrote `tmp/throttle/level.json`, not the bus; nothing ever reloaded it. The current client path (`bus.get()` checks `server.json` on every op and goes `Remote`) was already right; a new test proves it with a real second process and a real bus server.
- **Stale job entries go.** New bus op `job.prune` (`jobs.prune()`) drops every `jobs.<name>` not in `jobs.registry()`. The web server runs it as it starts its jobs; `coord jobs` lists the entries, `coord jobs --prune` prunes by hand.
- **`bus.Local()`** reads `bus.STATE` when made, not at import. No live effect: `STATE` never changes outside tests.
- **Tests cannot reach the live bus or tmp/.** tests/conftest.py, before anything imports coordinator, sets `COORD_BUS_DIR` to a sandbox and moves every module-level path under the checkout's or the main checkout's `tmp/` into it (bus, efforts, maintenance, overwatch, harness, architect, keep, hooks, outbox, plans, throttle, web, install record), for the life of the process and never undone, so a thread a test left running still lands there; a `Remote` to port 8788 fails. `system.overwatch_pane` reads its hooks path at call time. `test_one_job_failing_never_stops_another` now runs bounded (`jobs.start(..., rounds=5)`) and joins its threads. No live effect.
- **Gap 5 must drop `throttle-code`.** When server-jobs gap 5 retires the Throttle LaunchAgent, it must remove the `throttle-code` item from install.toml in the same change, since its `reload = "throttle"` names the LaunchAgent item and the manifest refuses a reload of an unknown item.
- **Docs.** CLAUDE.md (Install Manifest, Throttle, Bus test isolation), FAILURES.md (two entries).

## Live bus and tmp/ audit

Read-only, of `$MAIN/tmp/bus/state.json` and `$MAIN/tmp/` at 04:40Z:

Nothing else was found: `jobs.fine` and `jobs.broken` are the only test writes on the live bus or in live tmp/, so `job.prune` (step 4) is the only removal step.


- **Found, to remove:** `jobs.fine` and `jobs.broken`, last written 04:36:34Z, so a run of main's tests still leaks them: every `mise run test` on code before this change (a Landing's test run included) writes them again. Removal therefore runs after this lands (step 4).
- **Agents and messages:** all 22 agent IDs are real workers, Planners, or leads; every inbox sender is an agent, `sean`, or `bus` (the system's Failures); all 13 expected replies are between real agents.
- **Efforts, Plans, Rosters:** 3 Efforts, 13 Maintenance Efforts, 7 Plans, all real; no test names (`demo`, `conv`, `x`, `sc-`, `dev-1`) on any Roster.
- **Failures, heartbeats, slots, Follow-Ups, status:** f1 to f8 are real; the 6 heartbeats are real Watchers; slots hold `bus-repair-p4` and `architect-p2`; 12 Follow-Ups are real findings; `status` keys are Session ids.
- **Scan:** every key and string value matched against test names (`demo`, `conv`, `dev-1`, `sc-`, `s-<id>`, `w1:p1`, `p-<name>`, `gated`, `fine`, `broken`): only the two job keys; every value hit is real text (Sean's "demo app", "gated at write level", "Saves are fine again").
- **tmp/ files:** efforts, maintenance, plans, keep, hooks, web, install, and outbox hold only real entries; no `pytest-of` or `s-<id>` in hook.log, launch.log, events.log, or the install record. `tmp/efforts/conv` from 2026-10-31 was already removed by bus-repair-p4.

## Live state migration

- **Bus.** `jobs.fine` and `jobs.broken`, the only test writes the audit found, are removed by `job.prune` when the restarted web server starts its jobs. Idempotent: a second prune drops nothing.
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
   2. If a later test run on pre-change code (another worker's branch not yet rebased) writes them again, run `mise -C $MAIN run coord -- jobs --prune` again once it has rebased onto this change.
   3. `mise -C $MAIN run coord -- throttle limits` shows a level; within 30 seconds of the restart `throttle status` shows `last_sample_age_s` under 30 and `"by"` either `server` or `recorder`.
   4. The Web Page's health box shows only the `Throttle job` row.
5. **Takeover check (Maintainer).** `mise -C $MAIN run coord -- web stop`; within 30 seconds `throttle status` shows `"by": "recorder"` with the LaunchAgent's pid, and `mise -C $MAIN run coord -- throttle limits` still shows a fresh level (proof the recorder writes the bus); then `mise -C $MAIN run coord -- web start`. Optional: `rm $MAIN/tmp/throttle/level.json`.
6. **Tell the Overwatcher (Maintainer).** Through the bus: the recorder now reloads on every Landing that changes its code; the stray job entries are gone; tests can no longer reach the live bus.

## How it was tested without live state

- `mise run test`: 468 passed, on private buses only; conftest's sandbox keeps every run, and any thread it leaves, off the live bus and tmp/.
- **tests/test_limits.py** `test_a_recorder_outside_the_server_writes_a_level_the_server_reads`: a real bus server on a free port holds a private bus; a separate Python process (as the recorder is) finds it through `server.json`, goes `Remote`, and runs `limits.track`; the server's `limits.current()` reads the fresh level and `limits.refusal` refuses on it.
- **tests/test_install.py** `test_a_landing_that_changes_the_throttles_code_reloads_its_recorder`: changing `src/coordinator/limits.py` changes `throttle-code` and reloads `throttle`; the fixture now copies `src/coordinator`.
- **tests/test_jobs.py:** the bounded multi-job run; `test_starting_the_registry_drops_jobs_it_no_longer_runs` (prune, twice); `test_no_path_and_no_bus_a_test_uses_is_live` (no coordinator module path points into a live tmp/, neither the default `Local` nor `SERVER` is live, and a `Remote` to 8788 fails).

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/server-jobs-level, newest first>`, then `mise run test`. Landing the revert drops `throttle-code` from the manifest, and the install only records its removal (an `in-place` item places nothing); the recorder keeps running.
2. **State (Maintainer).** None to restore: the pruned entries were test output, and `jobs.throttle` is rewritten by the next job run.
3. **Web server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
