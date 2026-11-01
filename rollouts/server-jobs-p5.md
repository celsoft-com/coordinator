# Rollout Plan: server-jobs, piece p5

Gap 5 of DESIGN.md's server-jobs safe order: drop both LaunchAgents from the Install Manifest, so the web server's Throttle and Reaper jobs are the only ones.

## What it does to the live system

- **Install Manifest.** Items `reaper`, `throttle` (both `launchagent`), `reaper-script`, `reaper-config`, and `throttle-code` (all `in-place`) are gone. The first install after Landing reports all five as `removed`, boots out `com.seanodell.claude-reaper` and `com.seanodell.coordinator-throttle` (gui domain first, then user, since from a Herdr Session the gui domain refuses bootout with 125), and deletes both plists from `~/Library/LaunchAgents`.
- **The `launchagent` method is gone** from `install.METHODS`, with `reload`, plist placing, and the `reload` item key. Only `install.uninstall` still knows a recorded `launchagent` entry, so this Landing can boot both out; it tries `gui/<uid>` then `user/<uid>`, stopping at the first that succeeds (`install.domain` is gone). The install result no longer has `reloaded`.
- **The old Reaper is gone.** `harness/jobs/reaper/` (the `claude-reaper` script, its plist template, its config) and `harness/jobs/throttle/` (the Throttle's plist template) are deleted, so nothing can start a second Reaper.
- **The server Reaper's lock guard is gone** (Maintainer approved, with the script's removal). `reaper.exclusive`, `reaper.claim`, `LAUNCHAGENT_LOCK`, and the job's claim are removed; the `reaper` job runs from server start.
- **Kept: the Throttle's own pid lock** (`tmp/throttle/pid`), which still keeps a hand-started recorder (`coord throttle start`) and the server's job from sampling at once.
- **`coord throttle`** no longer calls `launchctl`: `status` drops `launch_agent`, `start` no longer says the LaunchAgent will restart it, `stop` no longer says a new one comes in 30 seconds. The Throttle job's `waiting` text names a hand-started recorder instead of the LaunchAgent.
- **`tmp/keep` role files are gone.** The role hook and `cli.record_session` no longer write them. The grep (`git grep -n -E "tmp/keep|KEEP\b|\"keep\""` over `src .claude tests roles CLAUDE.md GLOSSARY.md`) found only:
  - `.claude/hooks/role`: the writer (`keep()` for overwatch, coordinator, architect).
  - `src/coordinator/cli.py`: the writer for the Maintainer (`KEEP`).
  - `harness/jobs/reaper/config.json` (`protect_dirs`) and `claude-reaper`: the only reader.
  - Tests of those writers (`test_reaped.py`, `test_plans.py`, `test_architect_agent.py`) and of the reader (`test_install.py`, `test_reaper.py`).
  - Nothing else: not the Throttle's Hard Limit order (`limits.py` reads `tmp/hooks/<session>.role` and `.attention.json`), not the Guard, not hook.py. `throttle.KEEP_DAYS` is History retention, unrelated.
- **Every check the old Reaper made, and where it reads now.** The server's Reaper took them over in piece p4 (table in [server-jobs-p4.md](server-jobs-p4.md)); this piece drops only the old one's lock and keep files:

  | Old Reaper's check | Now |
  | --- | --- |
  | Herdr `idle` or `done`, state seq unchanged | the bus's Herdr mirror, checked again on a fresh refresh before acting |
  | Transcript unwritten for `idle_minutes` | the agent's `seen` on the bus, else `lifecycle_at`; `IDLE_SECONDS` is 3600 |
  | Role file in `tmp/keep` | `lifecycle.NEVER_REAPED` by bus role (overwatch, coordinator, maintainer, architect, harness) |
  | `COORD_EFFORT` or `COORD_ROLE` in the process env | the same roles, by bus role |
  | Child processes | the Throttle's newest sample on the bus; no fresh sample reaps nothing |
  | Background tasks or shells in the footer | the same regex on the pane's visible screen |
  | Its pid lock against a second copy | gone: the server's Reaper is the only one |

- **Tests.** `tests/test_reaper.py` (the old script's tests) is deleted and dropped from the Harness Agent's allowed paths (`guard.py`, `harness.py`, `roles/harness.md`, CLAUDE.md).
- **Docs.** CLAUDE.md (Install Manifest, Reaper, Planning Agents, Throttle, Harness Agent), GLOSSARY.md (Reaper, Throttle), the `herdr` skill's Reaper section, the `overwatch` skill's Harness example.

## Live state migration

- **Install record.** The install removes the five entries from `tmp/install/record.json` as it uninstalls them. No other state changes.
- **Leftovers the Maintainer removes by hand** (bring-up step 7): `~/.local/state/claude-reaper` (log, pid, state.json, stderr.log) and `$MAIN/tmp/keep` (10 role files). `~/.config/claude-reaper` is already gone.
- **Kept:** `$MAIN/tmp/throttle/` (History, `pid`, `level.json`, `stderr.log`), all still used.

Dry run on a copy, never the live `tmp/` or home:

- I copied `$MAIN/tmp/install/record.json` and both live plists into `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-server-jobs-p5-seanodell-coordinator/45252cd0-6763-4cad-b55a-686bd44786ad/scratchpad/p5/`.
- `dryrun.py` there runs this worktree's `src` with `$MAIN/.venv/bin/python -I`, sets `install.HOME` to the copy's `home/`, `install.RECORD` to the copied record (with the two plist paths pointed into the copy), and replaces `install.launchctl` with a recorder; then `install.run(root=<this worktree>)`.
- First run: `removed` = reaper, reaper-config, reaper-script, throttle, throttle-code; no errors; with the stub refusing every `gui/` call with 125, as a Herdr Session sees, the launchctl calls were exactly `bootout gui/501/<label>` then `bootout user/501/<label>` for each of the two labels; no plist left. (Its `drift` list is every skill link and settings item, only because the temp home holds none of them.)
- Second run: nothing removed, no errors, no launchctl calls, so it is idempotent.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

### Before the land: the server's jobs run alone

As of 05:16 both LaunchAgents run (`claude-reaper` pid 51457, Throttle recorder pid 52308, `by: recorder`) and both server jobs are `waiting`.

From a Herdr Session, `launchctl bootout gui/$(id -u)/...` fails with "125: Domain does not support specified action" and `user/$(id -u)` works (the Maintainer found this running step 1). Every launchctl command below therefore tries `gui` then `user` and stops at the first that succeeds, as install does. Unchecked: I may not run launchctl, so only the Maintainer's `user` bootout has run from a Herdr Session.

1. **Stop the Reaper LaunchAgent (Maintainer).** `for d in gui user; do launchctl bootout $d/$(id -u)/com.seanodell.claude-reaper && break; done`. Its plist has `KeepAlive`, so a plain kill would only restart it; bootout stops it for good and leaves the plist for the install. Check `pgrep -fl harness/jobs/reaper/claude-reaper` prints nothing.
2. **Check the Reaper job takes over (Maintainer).** Within 30 seconds (`CLAIM_SECONDS`), `mise -C $MAIN run coord -- jobs` shows `reaper` with `state: running`. Run it again over at least 3 minutes: `last` moves each minute, `ok: true`, `error: ""`. The Web Page's health box shows the same.
3. **Stop the Throttle LaunchAgent (Maintainer).** `for d in gui user; do launchctl bootout $d/$(id -u)/com.seanodell.coordinator-throttle && break; done`. Check `pgrep -fl "coordinator.throttle record"` prints nothing.
4. **Check the Throttle job takes over (Maintainer).** `mise -C $MAIN run coord -- throttle status` shows `by: server` and `last_sample_age_s` under 30; `coord jobs` shows `throttle` `running`, `ok: true`, over at least 3 minutes; `tail -1 $MAIN/tmp/throttle/history/$(date +%Y-%m-%d).jsonl` is a fresh sample.
5. **If a pass errors (Maintainer), put the LaunchAgent back and stop.** Reaper: `for d in gui user; do launchctl bootstrap $d/$(id -u) ~/Library/LaunchAgents/com.seanodell.claude-reaper.plist && break; done`. Throttle: `for d in gui user; do launchctl bootstrap $d/$(id -u) ~/Library/LaunchAgents/com.seanodell.coordinator-throttle.plist && break; done`. Each takes its lock again (the server's Reaper then skips its passes; the restarted recorder waits on the Throttle's pid lock until the web server releases it, so restart the server with step 9's commands). Report the job's `error` to the Overwatcher as a Failure Record entry; do not ask to land.
6. **Ask to land (Maintainer)**, only once steps 2 and 4 show clean passes.

### The land

7. **Land (Overwatcher).** `mise run coord -- --maintenance server-jobs land server-jobs-p5`. Its install result must show `removed` with the five items and no `errors`. Both bootouts find nothing loaded in either domain, which install ignores.

### After the land

8. **Check the LaunchAgents are gone (Maintainer).**
   - `for d in gui user; do for l in com.seanodell.claude-reaper com.seanodell.coordinator-throttle; do launchctl print $d/$(id -u)/$l >/dev/null 2>&1 && echo "$d $l still loaded"; done; done` prints nothing.
   - `ls ~/Library/LaunchAgents/com.seanodell.claude-reaper.plist ~/Library/LaunchAgents/com.seanodell.coordinator-throttle.plist` finds neither.
   - `mise -C $MAIN run coord -- install --check` reports no `removed` and no `errors`.
9. **Restart the web server on the landed code (Maintainer).** `mise -C $MAIN run coord -- web stop`; once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`.
10. **Remove the leftovers (Maintainer).** Once `pgrep -fl claude-reaper` prints nothing: `rm -rf ~/.local/state/claude-reaper $MAIN/tmp/keep`.
11. **Check both jobs and History (Maintainer).** Over at least 3 minutes:
    - `mise -C $MAIN run coord -- jobs`: `throttle` and `reaper` both `running`, `ok: true`, `last` moving; neither ever `waiting`.
    - `mise -C $MAIN run coord -- throttle status`: `by: server`, no `launch_agent` key, `last_sample_age_s` under 30.
    - `tail -1 $MAIN/tmp/throttle/history/$(date +%Y-%m-%d).jsonl` is fresh.
    - `ls ~/.local/state/claude-reaper $MAIN/tmp/keep` finds neither (the role hook no longer recreates `tmp/keep` at the next Session start).
12. **Tell the Overwatcher (Maintainer).** Through the bus: both LaunchAgents are gone, the web server's Throttle and Reaper are the only ones, nothing samples while the server is down (Sean's accepted risk), and gap 5 can be closed in DESIGN.md by the Architect.

## How it was tested without live state

- `mise run test`: 494 passed, on a private bus and temp home; conftest still fails any real `launchctl` call.
- **tests/test_install.py:**
  - A record shaped like the live one (both LaunchAgents with plists, and the three in-place items) is uninstalled: all five `removed`, both booted out by label, both plists deleted, no `bootstrap`, no drift or errors.
  - A LaunchAgent the gui domain refuses to boot out (125) is booted out of the user domain.
  - No manifest item is a LaunchAgent, `launchagent` is not a method (a manifest naming it is refused as unknown), and `harness/jobs` is gone.
  - First install places every item and a second does nothing.
- **tests/test_reaper_job.py:** the `reaper` job has no claim and the module has no lock path.
- **tests/test_throttle.py:** the Throttle job still waits on a hand-started recorder's pid lock and takes over when it stops, with no `launch_agent` stub.
- **tests/test_plans.py:** the role hook writes no `tmp/keep`.
- The install dry run on a copy, above.

## Rollback

1. **Before the land (Maintainer).** Step 5's two `launchctl bootstrap` commands.
2. **Code, docs, and manifest (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/server-jobs-p5, newest first>`, then `mise run test`. Landing it runs the install, which places both plists again from the restored templates and reloads both, and records the five items again. The restored `install.reload` uses `install.domain`, which picks `gui` whenever that domain exists, so from a Herdr Session it may fail as bootout did (reported in `errors`, not raised; not checked, since I may not run launchctl); if `errors` names either, run step 5's two bootstrap loops by hand.
3. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`, so the server's jobs wait on the LaunchAgents' locks again.
4. **State (Maintainer).** None to restore: the old Reaper recreates `~/.local/state/claude-reaper` at start, and the role hook writes `tmp/keep` files at each Session's next start. Until every running Overwatcher, Coordinator, and Architect Session has restarted, the old Reaper protects them only by its `COORD_EFFORT`/`COORD_ROLE` env check; the Overwatcher (no env) and the Maintainer would be unprotected, so before step 2's land run `mkdir -p $MAIN/tmp/keep` and, for each, `print overwatch > $MAIN/tmp/keep/<session>.role` and `print maintainer > $MAIN/tmp/keep/<session>.role`, with each Session id from `mise -C $MAIN run coord -- where overwatch` and `... where maintainer`.
