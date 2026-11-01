# Rollout Plan: bus-repair, piece exitdialog

Every Session end answers Claude's exit Dialog over running background work at once; Rotation never leaves an agent without a Session; the Overwatcher's detached restart leaves a log.

## What it does to the live system

- **Exit Dialog.** `screen.dialog` parses Claude's "Background work is running" Dialog as kind `exit` (options Exit and stop tasks, Move to background and exit, Stay; `detail` lists the tasks). `ending.exit_session` reads the pane's visible screen on each half-second poll after `/exit` and, the first time it shows that Dialog, presses the keys to Exit and stop tasks. Every caller of `ending.end` gets it: `coord stop`, retire, shutdown, settle, Rotation, `architect stop` and `architect_end`, the quiet-meeting job, the Reaper, the Hard Limit, and `restart_overwatcher`.
- **Other readers of `screen.dialog`.** An agent showing the exit Dialog now reads as a Dialog of kind `exit` (`brief` gives `need: exit` with the task list; the waker's `blocked` check reports it to its lead as a `dialog` message, once). `approve` and `choose` still refuse it, since they accept only their own kinds.
- **Rotation.** The Handoff Note was already written before the exit. Now, when `ending.end` raises (the old Session outlived `/exit` and SIGTERM), `coord rotate` logs `rotate-refused` in the Effort's Journal and exits naming the Handoff Note; it starts nothing, and the old Session keeps running.
- **Rotation pre-check.** Before the Handoff Note and the exit, `coord rotate` calls `herdr.start_refusal()`, which runs the new server op `agent.may_start` (the Throttle level check that `agent.start` now also goes through); with the web server down it gets the same `the web server is down` refusal as a start. A refusal exits naming why, having prompted, ended, and started nothing.
- **Detached restart.** `restart.overwatcher_later` appends a header line and the detached process's stdout and stderr to `tmp/restart/overwatcher.log` (created on first use) in the main checkout, and returns its path as `log`.
- **Docs.** CLAUDE.md (One way to end a Session, Rotation, Agent actions) and a FAILURES.md entry.
- **No new or changed bus MCP tool or bus key;** one new server op, `agent.may_start`, run only by the web server like `agent.start`.

## Live state migration

None. The only new file is `tmp/restart/overwatcher.log`, created by the first `restart_overwatcher` after Landing; nothing reads it but people.

## How it was tested without live state

- `mise run test` in this worktree: 619 passed.
- The fixture `tests/screens/exit_dialog.txt` is the Dialog as captured from the Overwatcher's pane at 06:06 UTC (read from its transcript, a tool result of `herdr agent read --source visible`), with the scrollback line above it from the same capture shape seen on 2026-10-31.
- New tests: the Dialog parses with the cursor on Exit and stop tasks (one `enter`) and from Stay (`up`, `up`, `enter`), and is not parsed without its `Enter to confirm` line; `ending.exit_session` answers it once and the Session leaves with no SIGTERM; a Rotation whose `ending.end` raises starts nothing, keeps the old Session, and logs `rotate-refused` with the Handoff Note's path; a Rotation at the Soft Limit, or with the server down, prompts, ends, and starts nothing and names why; `overwatcher_later` points the detached process's stdout and stderr at the log.
- Nothing ran from this worktree against the main checkout's `tmp/` or the live bus.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-exitdialog`.
2. **Check the landed head (Maintainer).** `git -C $MAIN log --oneline -3` shows this branch's commits at the top.
3. **Restart the web server on the landed code (Maintainer),** so it serves `agent.may_start` (until then `coord rotate` fails with `the bus has no op agent.may_start`, before ending anything) and its jobs (Reaper, Hard Limit, quiet-meeting, Architect Queue) and the `LOCAL` tools that end Sessions in its process load the new `ending.py`: `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. CLI commands (`stop`, `rotate`, `land`) run in fresh processes and need nothing.
4. **Check the server (Maintainer).** `mcp__bus__agents_check` answers, and the Web Page's health box lists the jobs `running` or `waiting` as before.
5. **Check the parser on the live code (Maintainer).** From `$MAIN`, read-only: `.venv/bin/python -I -c "import sys; sys.path.insert(0, 'src'); from coordinator import screen; print(screen.dialog(open('tests/screens/exit_dialog.txt').read())['kind'])"` prints `exit`.
6. **Watch the next real end (Maintainer).** At the next Landing's retire, `coord stop`, or Rotation of an agent with a Monitor running, its Journal or Lifecycle shows the end within seconds, not after 60; the first `restart_overwatcher` leaves `$MAIN/tmp/restart/overwatcher.log` with its header line.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/bus-repair-exitdialog, newest first>`, then `mise run test`; the Overwatcher lands it with `mise run coord -- --maintenance bus-repair land <worker>`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`.
3. **State (Maintainer).** `rm -f $MAIN/tmp/restart/overwatcher.log && rmdir $MAIN/tmp/restart 2>/dev/null`; no bus state changed.
