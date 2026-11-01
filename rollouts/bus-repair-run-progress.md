# Rollout Plan: bus-repair, piece run-progress

A detached run (`r<N>`, runs.py) such as a land said nothing between its start and its result, so a slow test run looked the same as a hung land (the Overwatcher's ask, 2026-11-01 07:49).

## What it does to the live system

- **Still-running words.** A detached run still going after `runs.STILL_SECONDS` (120) and every `STILL_EVERY` (300) after sends its caller a `run` message: `r<N> land agent=<w>: still running after N minutes: <step> (since <time>)`. The run's bus record gains `doing` and `still`.
- **Steps.** The command reports its step with `runs.step(text)`, appending a line to the file named by `COORD_RUN_STEPS`, which `actions.run` puts in the child's environment (`runs.env()`); files live in `$MAIN/tmp/runs/` and are deleted when the run ends. A land reports: waiting on the main lock, checking the worktree and the live checkout, rebasing, running the tests, fast-forwarding main, running the Install Manifest, pushing main, retiring the worker, telling the agents. A command run outside a run (`coord land` at Sean's terminal) writes nothing.
- **Overdue.** Past `runs.HARD_SECONDS` (1200, 20 minutes; the suite takes about 70 seconds) the run moves to `overdue`, its Effort's Journal logs `<tool>-overdue`, and a `run-overdue` Failure goes to its caller (the Overwatcher for the system's own) naming its last step.
- **Never killed.** `actions.UNTIMED` gives `land` no process timeout (it was killed at `actions.TIMEOUT`, 900 seconds), because stopping a land midway could leave main half landed. An overdue land keeps running: if it finishes, its result comes as usual, adding `(after it was marked overdue as f<N>, which you may now close)`, and the same land stays refused while it runs. A land that never finishes holds its key until the next web restart, which marks it `lost` as before. Other tools keep the 900-second kill.
- **New bus ops.** `run.still` and `run.overdue` (web server only). `run.restarted` and the KEPT trim treat `overdue` like `running`.
- **Files.** `src/coordinator/runs.py`, `actions.py`, `system.py`, `cli.py`, tests, CLAUDE.md (Long tool calls), FAILURES.md. `runs.py` is in `routing.BUS_FILES`, so Landing records Diagram Debt for the Architect.

## Live state migration

None. Existing `runs` records keep their shape; the new fields appear only on runs started after the restart. `tmp/runs/` is created on the first detached run.

## How it was tested without live state

- `mise run test` in this worktree: 732 passed in 70 seconds.
- tests/test_runs.py, with a fake slow land (`actions.execute` held, writing steps through `runs.step` from the env it was given):
  - `test_a_long_land_tells_its_caller_it_is_still_running_and_its_last_step`: two still-running words naming `running the tests in /w`, then the result; the step file is gone.
  - `test_a_land_past_its_hard_limit_is_overdue_and_a_failure_but_is_never_killed`: the `run-overdue` Failure names the step, the run is `overdue`, the Journal logs `land-overdue`, the process got no timeout and is still in flight, a second land is refused, and the late result names the Failure.
  - `test_a_run_that_ends_in_time_is_never_called_still_running`, `test_only_land_runs_untimed`, `test_an_overdue_run_is_lost_on_a_server_restart_too`, `test_a_step_outside_a_run_writes_nothing`.
- No code from this worktree ran against the main checkout's `tmp/` or the live bus.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-run-progress` and effort `maintenance:bus-repair`. This land itself runs on the old server code, so it gets no still-running words.
2. **Wait for no run in flight (Maintainer).** A restart marks any running run `lost`. Read the Overwatcher's Inbox result for step 1 (its `run` message), and check `python3 -c "import json;print([r['id'] for r in json.load(open('$MAIN/tmp/bus/state.json')).get('runs',[]) if r['state']=='running'])"` prints `[]` (a read-only look at the saved state; unchecked from a worker).
3. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web restart`. No MCP tool's name or schema changed, so no Session needs new tools; no agent is started, restarted, or resumed. The land child process (`coord land`) is a fresh process from the main checkout, so its steps are live from the first land after Landing.
4. **Check (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job `running`, `ok: true`. The next land the Overwatcher makes that takes over 2 minutes sends it `still running after 2 minutes: running the tests in ...`; a quick one sends none.
5. **Git check (Maintainer).** `git -C $MAIN log --oneline -4` shows this branch's commits at main's head.

## Rollback

1. **Revert (Maintainer).** `git -C $MAIN revert --no-edit <feat commit> <docs commit>` on a branch from a Maintenance Agent, landed by the Overwatcher like any change.
2. **Restart the web server (Maintainer).** Same as bring-up steps 2 and 3.
3. **State.** Nothing to restore: an `overdue` run left on the bus is marked `lost` by the old code's `run.restarted` only if `running`, so first close its Failure with `mcp__bus__failure_close` naming the revert; `rm -rf $MAIN/tmp/runs` removes any leftover step files.
