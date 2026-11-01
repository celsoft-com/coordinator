# Rollout Plan: server-jobs, piece p3

Gap 3 of DESIGN.md's server-jobs safe order: the Throttle runs as a web server job, from one registry of server jobs, and a stale Throttle level refuses starts.

## What it does to the live system

- **Job registry.** New [jobs.py](../src/coordinator/jobs.py): `jobs.registry()` is the one list of server jobs, and `busserver.start` starts each in its own thread beside the waker, never inside its loop. Each job owns its errors: a failing step is recorded and the job goes on.
- **Last run on the bus.** Each job keeps `jobs.<name>` on the bus through the typed op `job.run`: `state` (`waiting` on its claim, with `why`, or `running`), `since`, `last`, `seconds`, `ok`, `error`. The health box shows one row per job.
- **Throttle job.** `throttle.record` is split into `throttle.claim(by)` (wait for the pid lock, write `<pid> <by>` into `tmp/throttle/pid`) and `throttle.step()` (one sample: History day file, fsynced, 7-day prune, bus `throttle.latest`, then `limits.enforce`). The LaunchAgent still runs `record` (`by` = `recorder`); the server's job claims with `by` = `server`.
- **Overlap.** Both wait on the same flock, so only one Throttle ever samples. While the LaunchAgent's recorder holds the lock, the server's job shows `waiting`; when the recorder stops, the job takes over at once, and the restarted recorder waits in turn. When the server stops, a waiting recorder takes over.
- **`throttle stop`.** Refuses when the web server holds the lock (`"throttle": "runs in the web server"`) instead of killing the server; `throttle status` adds `by`.
- **Stale level refuses starts.** `limits.refusal()` (used by the `agent.start` server op) treats a missing level or one older than 120 seconds as no Throttle sampling: it waits up to 30 seconds for a fresh level (a server that just came up), then refuses the start naming the Throttle job. The Throttle's forced restart of the Overwatcher is unaffected.
- **Not done here.** The LaunchAgent stays (gap 5); the Reaper is untouched (gap 4). The server's Throttle runs at the server's priority: `os.nice(10)` stays only in the LaunchAgent's recorder, since nice would lower the whole server.
- **Docs.** CLAUDE.md (Throttle).

## Live state migration

None needed.

- **Bus.** The new key `jobs` is written by the first job run; old code never reads it.
- **pid file.** New code writes `<pid> server` or `<pid> recorder`; `throttle.holder` reads the old `<pid>` form as `recorder` (test `test_a_pid_file_written_before_holders_were_named_reads_as_the_recorder`). The live file holds `81272`, the LaunchAgent's recorder, which keeps it until it restarts.

I dry-ran the job on a copy, never the live `tmp/`. I copied `$MAIN/tmp/bus` and `$MAIN/tmp/throttle/pid` into my scratchpad (`.../scratchpad/copy`), deleted the copy's `server.json` and `lock`, and ran this worktree's `src` with `COORD_BUS_DIR=<copy>/bus`, an empty `COORD_AGENT_TOKEN`, `throttle.STATE` and `limits.STATE` set to `<copy>/throttle`, `hard.dry_run` forced true, and `limits.exit_agent` replaced by a refusal. Each run did one real `jobs.run` of the registry's Throttle job (real `ps` and `herdr agent list` reads, read-only). I ran it twice; both runs gave the same results:

- Holder before: none (the copy's lock is not held); after: `{"by": "server"}`, and `throttle.stop()` answered `runs in the web server`.
- `jobs.throttle`: `state running`, `ok true`, `seconds 0.14`.
- Level fresh `ok`, `limits.refusal(0)` returned none, one History day file in the copy.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. This lands after server-jobs p2, so the web server runs in its own pane.

1. **Land (Overwatcher).** `mise run coord -- --maintenance server-jobs land server-jobs-p3`.
2. **Restart the web server on the landed code (Maintainer).**
   1. `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`.
   2. While it is down (a few seconds), agent starts are refused and the LaunchAgent's Throttle keeps sampling, as before.
3. **Check the overlap (Maintainer).**
   1. `mise -C $MAIN run coord -- throttle status` shows `"by": "recorder"` and the LaunchAgent's pid, `"launch_agent": true`, and `last_sample_age_s` under 30.
   2. The Web Page's health box shows `Throttle job` `waiting` with why.
4. **Check the takeover (Maintainer).**
   1. `mise -C $MAIN run coord -- throttle stop`: it stops the LaunchAgent's recorder (`"throttle": "stopped"`).
   2. Within a few seconds, `throttle status` shows `"by": "server"` and the web server's pid (the pid `lsof -nP -iTCP:8787 -sTCP:LISTEN -t` prints), and `last_sample_age_s` stays under 30.
   3. Within 30 seconds launchd restarts the recorder: `launchctl print gui/$(id -u)/com.seanodell.coordinator-throttle` shows it running, and `throttle status` still shows `"by": "server"`, so it waits.
   4. `throttle stop` now answers `runs in the web server` and the server stays up.
   5. The health box shows `Throttle job` `running · last HH:MM`.
   6. `tail -4 $MAIN/tmp/throttle/history/$(date +%F).jsonl | cut -c1-40` shows samples about 15 seconds apart, never two in the same few seconds.
5. **Check starts (Maintainer).** `mise -C $MAIN run coord -- throttle limits` shows the level; the next agent start the Maintainer makes (its next Maintenance Agent) succeeds.
6. **Tell the Overwatcher (Maintainer).** Through the bus: the Throttle now runs in the web server; a stale level refuses starts and names the Throttle job.

## How it was tested without live state

- `mise run test`: 461 passed, on a private bus, with `throttle.STATE` now private in `tests/conftest.py` (it was only private in `test_throttle.py`'s fixture) and `limits.FRESH_WAIT` 0.
- **tests/test_jobs.py:** the registry holds the Throttle; a failing step is recorded and the next runs; one job raising `SystemExit` never stops another; a job waiting on its claim says why, then runs; the health box shows each job's state, last run, and error.
- **tests/test_throttle.py:** a real `record` subprocess holds the lock while the registry's Throttle claim waits in a thread (`waiting`, with why); when the subprocess stops, the job takes over, `holder` shows `server`, and `stop` refuses. `throttle.step` writes History, the newest sample, and a fresh level. The old pid format reads as `recorder`.
- **tests/test_start.py:** the `agent.start` server op refuses on a stale level, and waits for a fresh one that arrives within `FRESH_WAIT`.
- **tests/test_limits.py:** a start with no level at all is refused, then allowed once the Throttle has sampled.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/server-jobs-p3, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`. Stopping the server frees the lock, the waiting LaunchAgent recorder takes it and rewrites the pid file as `<pid>`, which the old code reads. Until then old `throttle status` would fail to parse `<pid> server`, so check it only after the restart.
3. **Check (Maintainer).** `mise -C $MAIN run coord -- throttle status` shows `running: true` with the LaunchAgent's pid.
4. **State (nobody).** Old code ignores the bus key `jobs`.
