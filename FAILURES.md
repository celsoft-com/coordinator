# Failure Record

Every failure the Maintainer causes or finds, newest first. Each entry gets a lasting change to the Maintainer's brief, a skill, or a tool, made through a Maintenance Agent, so the same failure cannot recur the same way.

Entry shape:

```
## <YYYY-MM-DD>: <what broke, in a few words>

- **What broke:** what stopped working or went wrong.
- **Impact:** who and what it affected, and for how long.
- **Root cause:** why it happened, not just what triggered it.
- **Fix:** what put the system back to 100 percent, with its commit.
- **Lasting change:** the brief, skill, or tool change that prevents it, with its commit.
```

## Entries

## 2026-11-01: three lands in a row conflicted on their Failure Record entries

- **What broke:** spawn-pane-loss and checkout-run, then run-list-size, were each refused `[worker]` at land because the worker's FAILURES.md entry, added at the top of Entries, conflicted with the entry landed just before it.
- **Impact:** each refusal cost the worker a rebase, the Maintainer a fresh review, and a new approval, three times in about an hour.
- **Root cause:** every piece adds its entry at the same place, the top of Entries, so any two pieces built at once touch the same lines, and git's text merge cannot tell two added entries from two edits of one.
- **Fix:** Plan bus-repair, piece failures-merge (rollouts/bus-repair-failures-merge.md): `.gitattributes` names the `failure-record` merge driver for FAILURES.md, and Landing's rebase (`system.rebase`) defines it with `recordmerge.GIT_CONFIG`; the driver puts the entries each side added at the top of Entries first, the landing piece's above main's, and merges the rest of the file three ways as git would, so a conflicting edit to an existing entry is still refused.
- **Lasting change:** tests/test_recordmerge.py rebases two pieces that each add an entry in a real repo through `system.rebase` and requires both kept, newest first, with nothing else changed, and requires a rebase with conflicting edits to an existing entry still refused naming FAILURES.md.

## 2026-11-01: a land CLI that died early blocked its worker until a restart

- **What broke:** found in review of landing-record (k45): a land CLI that died after `landing.open` and before the committer's process took the Landing (`landing.start`) left the record unfinished with no pid, and `landing.open` refused every new land of that worker as "already landing".
- **Impact:** none seen live; the worker would have stayed unlandable until a web server restart settled the record.
- **Root cause:** only `restarted`, at server start, settled unfinished Landings; nothing settled one no process ever took.
- **Fix:** `landing.open` settles a Landing with no pid and no phase older than `landings.ORPHAN_SECONDS` (60) as refused `[system]`, main untouched, then opens the new one. Plan bus-repair, piece landing-orphan (rollouts/bus-repair-landing-orphan.md).
- **Lasting change:** tests/test_land.py kills the CLI between open and the committer call and lands the worker again at once.

## 2026-11-01: run_list answered 67 KB, too big to read

- **What broke:** at 12:20 the Overwatcher's `mcp__bus__run_list` answered 67 KB on one line, which a Session cannot read, so it could not tell whether a land was live.
- **Impact:** the Overwatcher could not check for a running land before acting; it reported the bus repair instead.
- **Root cause:** `run.list` returned every kept run (up to `runs.KEPT`, 50, plus any running) whole: each with its result (up to 1,500 characters) and its key, which for a tool not in `runs.KEYS` is every argument, a spawn's whole Task included.
- **Fix:** Plan bus-repair, piece run-list-size (rollouts/bus-repair-run-list-size.md): `run.list` answers a summary by default, newest first, the latest `runs.RECENT` (20), each only id, tool, key, caller, state, step, and age, every field cut to `runs.SUMMARY_CHARS` (160); `live` filters to running or overdue; `id` reads one run's full record.
- **Lasting change:** a test puts 60 runs with long keys and full results on the bus and requires the default answer under 8 KB, newest first, with no result field, while `id` still gives the full record.

## 2026-11-01: tests run during a Landing wrote into live state

- **What broke:** a live land's run showed the step "waiting on the main lock", which came from the branch's own tests: `mise run test` inside the Landing inherited the committer's `COORD_RUN_STEPS`, so every fake land in the suite appended its steps to the live run's step file.
- **Impact:** the live run's progress lines were false while its tests ran; the same inheritance had earlier made land's tests import the main checkout's code, not the branch's.
- **Root cause:** every process a Landing started inherited the committer's environment, and `system.own_code_env` stripped a hand-kept list (`PYTHONPATH`, `VIRTUAL_ENV`) for the test run only, so any other variable the committer set, and every git and mise call, passed through.
- **Fix:** landing-record removed `COORD_RUN_STEPS`; `checkout.run(path, argv)` is now the one way a Landing, a ready_check, or a committer change starts a process in a checkout, its environment built from a clean base plus what the caller names. Plan bus-repair, piece checkout-run (rollouts/bus-repair-checkout-run.md).
- **Lasting change:** tests/test_checkout.py sets `COORD_*` variables, `PYTHONPATH`, `VIRTUAL_ENV`, and PATH entries naming the main checkout in the parent and proves none reaches a worktree's run or a Landing's test run, and fails any Landing, ready_check, or committer module that calls `subprocess` directly.

## 2026-10-31: a first spawn lost its pane, and the Watcher called it reaped

- **What broke:** at 20:10Z (`harness/p3-install`, w2J:p1) and about 21:39Z (`~/.local/share/chezmoi`, w3:p1F) a spawned agent's Launch Check passed, then within about 20 seconds the Watcher printed `status=reaped`, the pane vanished from Herdr (`agent_not_found`), and `tell` timed out resuming it; a second spawn into the same place worked (Follow-Ups coordinator-4 and coordinator-5).
- **Impact:** two agents were lost at start and had to be spawned again by hand; the Watcher's `reaped` line pointed at idling, which hid the real cause.
- **Root cause:** the old LaunchAgent Reaper (`harness/jobs/reaper/claude-reaper`) counted a Session it first met at its prompt with no transcript yet as idle since the epoch, so it reaped a fresh spawn on its next poll and closed its pane. Fixed in a5f4981 at 21:41Z, two minutes after the second report, and that script was dropped for the server's Reaper job (e8ddebd), which counts from `seen` or `lifecycle_at` and leaves the pane at a shell. Herdr itself is cleared: its `worktree.created` hook (`~/.local/bin/herdr-worktree-created`, which rebuilds a workspace's layout and closes what was there) fires only for Herdr's own worktree creation, never for the `worktree open` setup uses, and Herdr's log for this morning's spawns (for example 13:18:16Z, pane 238) shows no plugin event and the pane kept. The `reaped` line came from `cli.reaped`, which recorded `reaped` for any Roster agent whose Claude was gone, whoever ended it, and `tell` then resumed only in the old pane, so a closed pane left the agent lost.
- **Fix:** Plan bus-repair, piece spawn-pane-loss (rollouts/bus-repair-spawn-pane-loss.md): a start watches its pane for `setup.STAY_SECONDS` and starts the agent once more in a new pane in its checkout if Herdr closed it (`setup.stays`, `setup.repane`), failing through `setup.undo` if that pane goes too; `cli.left` (was `cli.reaped`) never records reaped, settling a running agent as exited through `setup.settle_gone`; `tell` and `checkin` resume an agent whose pane is gone in a new pane; the Watcher reports a gone pane as `status=exited pane=gone`, never reaped.
- **Lasting change:** tests spawn into a pane Herdr closes once (started again, enlisted at the new pane, briefed once) and twice (failed, slot free), resume an agent whose pane is gone in a new pane, and show an unrecorded exit and a gone pane as exited, never reaped; only the Reaper records reaped.

## 2026-11-01: architect_save cleared Diagram Debt landed during its run

- **What broke:** the Architect's save for d44 (stop gate, 6a2e4ea) also cleared the debt for approval-on-the-bus (040c901), which landed while that run worked and was never reviewed.
- **Impact:** the bus showed DESIGN.md current while one landed bus change was missing from it; the Architect caught it and saved that design too (fc549fa), so nothing was lost.
- **Root cause:** `diagram.clear` with no id cleared every open debt, on the assumption that a save covers everything landed so far, but debt recorded mid-run was never in front of that Architect.
- **Fix:** a save clears only `diagram.covered`: a debt run's own debt, else debt recorded before the Architect's run began (its queue item's start, or for a meeting its latest start); later debt stays open and waits on the Architect Queue. Plan bus-repair, piece debt-clear (rollouts/bus-repair-debt-clear.md).
- **Lasting change:** tests land a bus file mid-run and prove its debt survives the save and runs on its own, for a debt run and a meeting; roles/architect.md says what a save clears.

## 2026-11-01: work_start named a worker Herdr refused, and its name argument broke

- **What broke:** at 12:21 `mcp__bus__work_start` for k47 named its worker `bus-repair-restart-waits-for-land`, 33 characters, which Herdr refused (`invalid_agent_name`) only after the worktree and pane were set up, failing the agent; passing work_start's own `name` failed with "run() got multiple values for argument 'name'".
- **Impact:** k47 could not start through the bus at all; `spawn`, `attach`, and `save_archetype` with `name` were broken the same way through MCP.
- **Root cause:** work start built `<slug>-<piece>` by hand, skipping `agent_name`'s fit, and nothing checked Herdr's name rule before setup; `actions.run(name, caller, **arguments)` took a tool argument called `name` as its own first parameter.
- **Fix:** `actions.run` and `repair.run` take their tool name and caller positional only; the default worker name is `effort.fitted_name` (a prefix and four hex digits of its hash when over 32), which `work add` warns of; `effort.check_name` refuses a name breaking Herdr's rule in `setup.space`, `setup.tab`, and `attach`, before anything is set up, naming the limit. Plan bus-repair, piece work-start-name (rollouts/bus-repair-work-start-name.md).
- **Lasting change:** tests: a tool whose own argument is `name` runs; a too-long default is fitted and warned of; `work start --name` overrides it; `setup.space` and `setup.tab` refuse a bad name with nothing on the bus.

## 2026-11-01: a Work Queue note spread one word per character

- **What broke:** at 12:17 the Maintainer found k41's note reading "s e r v e r - s t a t u s ...": `mcp__bus__work_note`'s `text` was declared an array of words (from the CLI's `nargs="+"`), and a plain string sent to it was walked one character at a time into the command's words.
- **Impact:** one garbled note on k41, carried into any worker started from it; `work_close`'s `note`, `work_hold`'s `reason`, `label`'s `text`, `architect_save`'s `message`, and `architect_start`'s `task` had the same shape.
- **Root cause:** the MCP server took a tool's arguments as sent, never checking them against the schema it declared, and free text was declared as a list because the CLI took it as words.
- **Fix:** every free-text argument is one string, and every `tools/call` is checked against its tool's schema before anything runs, refused naming each argument and the type it wants ([toolargs.py](src/coordinator/toolargs.py)); `work_note` gains `replaces` so the k41 note is corrected through the bus. Plan bus-repair, piece mcp-arg-types (rollouts/bus-repair-mcp-arg-types.md).
- **Lasting change:** tests/test_toolargs.py walks every tool in `busserver.TOOLS`, `repair.TOOLS`, `architect.TOOLS`, and `actions.ACTIONS`: an array is allowed only where each item is a separate thing (a fixed list), and a wrong-typed value for every argument is refused by the server naming it, with nothing run.

## 2026-11-01: a web restart cut off a land

- **What broke:** at 12:18 the Maintainer checked `run_list` (no live run), then ran `coord web restart` seconds later; the Overwatcher's land r41 started in between, the restart cut its `main.change` call, and r41 was refused `[unknown]` although its committer child went on to land.
- **Impact:** main landed with none of Landing's bookkeeping (the files notice to running agents, the Journal entry, retiring the worker), all done by hand.
- **Root cause:** whether anything was under way was checked by one process and the restart done by another, seconds apart, with nothing stopping a land from starting between them; a check followed by a restart is a race.
- **Fix:** the web server's stop gate ([stopgate.py](src/coordinator/stopgate.py)): `web restart` and `web stop` close it in the server, refused naming each Landing run or `main.change` under way and its step, under the same lock those take to start, so none starts between the check and the stop; `--wait SECONDS` waits instead. Plan bus-repair, piece restart-guard (rollouts/bus-repair-restart-guard.md).
- **Lasting change:** the gate itself, tests in tests/test_stopgate.py, and roles/maintainer.md and roles/maintenance.md: a Rollout Plan's restart step is just `web restart`, never a `run_list` check first.

## 2026-11-01: naming a Maintenance Effort that did not exist made one

- **What broke:** at 11:33 the Maintainer's `mcp__bus__decide` with effort `no-such-effort-check` posted q1 and made a new Maintenance page in the sidebar instead of refusing.
- **Impact:** a stray page on Sean's Web Page with a Decision on it, abandoned by hand to close q1; any typo in an Effort token from any agent or tool did the same.
- **Root cause:** `Effort.maintenance(slug)` both found and made a Maintenance Effort, and `Effort.current`, which every Effort-scoped command and MCP tool runs through, called it for any `maintenance:` token; nothing checked a token named a real page.
- **Fix:** [pages.py](src/coordinator/pages.py) is the one rule for tokens: `Effort.current`, `actions.check` (op `page.known`), and `work.add` refuse a token naming no page, listing the real ones; `Effort.maintenance` only finds, `Effort.open_maintenance` (called only by `plan route --to maintainer`) makes one. The stray page is removed by the new repair tool `page_remove` after Landing (rollouts/bus-repair-unknown-effort.md). Plan bus-repair, piece unknown-effort.
- **Lasting change:** the `page_remove` repair tool for any page made by mistake, and tests in tests/test_pages.py; lesson: a lookup never creates, and creating is a named op of its own.

## 2026-11-01: a land refused by a run race in its own tests

- **What broke:** land r32 was refused at 11:16 by `tests/test_runs.py` line 294: a run's `r.code` file still existed after its result was given.
- **Impact:** one refused land and a round trip through the Maintainer and the Overwatcher; on the live system a second call of the same tool could start in the moment before the first one's result reached the bus.
- **Root cause:** `runs._end` took a detached run out of `_running` and set `done` before `_finish` gave its result and its `.code`, `.out`, and `.err` files were removed, so `runs.wait` (and the same-call refusal) saw it ended early; a timing race, not a leftover file.
- **Fix:** a detached run stays in `_running` until its result is given and its files are removed; a run that never detached ends as before (c743c36). Plan bus-repair, piece reread-deleted.
- **Lasting change:** c743c36, checked by running that test repeatedly under CPU load (one `yes` per core): main's code failed 4 of 60, the fix 0 of 120; lesson: a run is over only once its result is on the bus.

## 2026-11-01: a landing told the Overwatcher to re-read a file it deleted

- **What broke:** the files message for the roles-c landing (r30) told the Overwatcher to re-read `.claude/skills/overwatch/SKILL.md`, which that same landing deleted; found by the Overwatcher at 11:05.
- **Impact:** one agent sent after a file that no longer existed; any landing that deletes a role file, skill, or CLAUDE.md would do the same to every agent that follows it.
- **Root cause:** `coord land` passed `git diff --name-only` of the landing as its changed files, deleted ones included, and `routing.landing_text` listed every changed `.md` path under Re-read now.
- **Fix:** `system.land` returns the landing's deleted files (`deleted`, `git diff --diff-filter=D`), `coord land` passes them to the `publish` op, and `landing_text` names them under `Deleted, so no longer read:` and never under Re-read now. Plan bus-repair, piece reread-deleted.
- **Lasting change:** tests in `tests/test_land.py` (a landing that deletes a role file and a skill) and `tests/test_routing.py`; lesson: a list of changed files is not a list of files that exist.

## 2026-11-01: a land run was told lost, then refused

- **What broke:** run r28 (a land) sent the Overwatcher two final results: `lost`, marked when the web server restarted during it, and then its real `refused`.
- **Impact:** the Overwatcher was told a land was lost while it was still running, and then got a second answer for the same run; a caller acting on `lost` could have started the land again over a live one.
- **Root cause:** `runs.restarted` marked every run still `running` as lost at server start, judging from the bus alone; since k20 a land runs in its own process that outlives the server, and the stopping server, still draining, gave the run's real result after the new one had marked it lost; `run.end` accepted a result for a run that already had one.
- **Fix:** `runs.process` runs a run's command in a session of its own with its output and exit code in files and its pid on the run (`run.pid`); at server start a run whose process lives or whose result is written is adopted (`runs.adopt`) and its result given when it comes; only a run whose process is gone with no result is lost; `run.end` refuses a second result. Plan bus-repair, piece ready-freeze.
- **Lasting change:** tests in `tests/test_runs.py` restart over a live process, a written result, and a dead process, and check one result each; lesson: a run is lost only by the fact that its process is gone, never by a server start alone.

## 2026-11-01: a worker changed its worktree after reporting ready

- **What broke:** bus-repair-pause-noop reported ready with `ready_check` passing, then started a rebase and a cherry-pick; r28 ran a minute later, found the worktree mid-rebase on a detached head, and refused the land.
- **Impact:** one refused land and a round trip through the Maintainer and the Overwatcher; a worktree changed after review could also have landed commits no one reviewed had the head check not caught it.
- **Root cause:** nothing held a worker to its report: the brief said not to add commits after reporting ready, but any git command or edit still ran, and nothing on the bus recorded that the worker had reported.
- **Fix:** a worker's passing `ready_check` on itself marks it ready on the bus with its head, and its Guard refuses any git command but a read and any edit in its worktree while marked; a refused land clears the mark with why, and its lead or the Overwatcher clears it with the new `ready_clear` repair tool ([readiness.py](src/coordinator/readiness.py)). Plan bus-repair, piece ready-freeze.
- **Lasting change:** roles/maintenance.md says the worktree is frozen from the report until the land and how it is lifted; roles/maintainer.md clears the mark before sending a worker back; tests in `tests/test_readiness.py`.

## 2026-11-01: a pause on a page with no stored settings did nothing

- **What broke:** the bus `pause` op wrote Sean's pause into a fresh dict whenever the page's bus record had no `settings`, so it reported paused while nothing was recorded and no agent was held; found by web-page-pause-button while adding Pause and Unpause to every page.
- **Impact:** none seen live, since every page created through `Effort` gets settings; a page record without them (restored or hand-built) could be paused with no effect.
- **Root cause:** `holds.effort_settings`, a read helper that returns `{}` for a missing record, was also used to find where to write, so a missing record and a missing `settings` key looked alike and the write went into a throwaway dict.
- **Fix:** `holds.page` resolves every page token (an Effort, `maintenance:<slug>`, `harness:`, `architect:`) to its bus record; `pause` refuses a token with no record by name and writes through `setdefault` into the stored settings that `held`, `paused`, and `pause.show` read. Plan bus-repair, piece pause-noop.
- **Lasting change:** tests in `tests/test_holds.py` pause each kind of page with its settings removed and check the bus record, and refuse unknown tokens; lesson: a read helper that defaults to a fresh value is never the place to write.

## 2026-11-01: a thank-you started a full Architect run

- **What broke:** under gap 14 every agent's message to the Architect queued Architect Queue work, so the Maintainer's thank-you (w19), sent after its question was answered and that run had ended, started a fresh Architect Session for nothing.
- **Impact:** a whole Architect run (start, Design Document reread, end) spent on a receipt; any receipt or late reply did the same.
- **Root cause:** the queue had no way to tell a question from any other message, so every message counted as work; leaving it to each agent to remember not to send receipts was judgment where a rule could decide.
- **Fix:** the bus MCP tool `architect_ask` (op `architect.ask`) is the one way to ask the Architect a design question and start a run; every other message is filed (`architect_queue.ride`) and rides as context with the next real run (DESIGN.md gap 15, first piece).
- **Lasting change:** the tool used decides, never the text: `send` refuses the `question` type, and roles/maintainer.md, roles/planner.md, and the overwatch skill name `architect_ask` as the way to ask; tests in `tests/test_architect_queue.py` keep a plain send filed and unwoken.

## 2026-11-01: land's tests imported the main checkout's code, not the branch's

- **What broke:** since k20 moved Landing into the committer's child process, that child ran with `PYTHONPATH=<main>/src` (`committer.in_child`), and `system.landing`'s `mise run test` in the worker's worktree inherited it, so pytest imported `coordinator` from the main checkout; bus-repair-usage-limit's run r21 failed with `ImportError: cannot import name usage`.
- **Impact:** no land was affected: k20 itself ran the old land, and r20 and r21 were refused. Any land after it would have tested main's code against the branch's tests, passing or failing for the wrong reason.
- **Root cause:** an environment variable set to make the committer's own child import main's code leaked into a subprocess meant to run the branch's code, and nothing checked which code the tests imported.
- **Fix:** `mise-tasks/test` unsets `PYTHONPATH` and `VIRTUAL_ENV` before `uv run`, and `system.landing` runs the tests with `system.own_code_env()`, which drops both. Carried as the first commit on branch `maint/bus-repair-usage-limit`, since only a fix on the branch is tested by the land that has the bug.
- **Lasting change:** `tests/test_own_code.py` fails when `coordinator.__file__` is not under the tested checkout's `src`; `tests/test_land.py` checks land's test run has neither variable. Lesson: an environment set for one process must be dropped explicitly before it starts code from another checkout.

## 2026-11-01: a usage limit froze every Session and the bus raised 55 Failures for it

- **What broke:** the account's Claude 5-hour limit froze every Session from about 09:12 to 09:50 UTC (each pane showed "You've hit your 5-hour limit · resets 1:50am (America/Los_Angeles)" and "Usage limit reached · continuing automatically at 1:50am"); the waker kept typing Wake-Ups into the Overwatcher, the Maintainer, the Architect, and bus-repair-committer and raised a missed-wake Failure for each (14, 14, 12, 14), plus reminders every 15 minutes, and liveness raised a false silent Failure on the Overwatcher.
- **Impact:** 55 open Failures (f12 to f66) for one cause, each closed by hand afterwards, burying any real Failure raised in that spell.
- **Root cause:** the waker and liveness read only Herdr's state and the bus, never the screen, so a Session stopped by the account looked like one ignoring its Wake-Ups; and every raise made a new Failure, so a repeating cause made one per repeat.
- **Fix:** Plan bus-repair, piece usage-limit, on branch `maint/bus-repair-usage-limit`: `feat(bus): hold a Session stopped by the usage limit, collapse repeated Failures, close many at once`.
- **Lasting change:** the waker loop reads each live agent's screen for the limit (`usage.py`, `screen.usage_limit`, fixture `tests/screens/usage_limit.txt`) and holds it with one `usage-limit` Failure it closes itself once the screen clears; `holds.unreachable` is the one check that keeps a held agent from Wake-Ups, missed-wake and silent Failures, reminders, Dialog reads, and Rotation; `failures.raise_failure` counts a repeat of the same kind about the same agent on the open Failure (`count`, `last`) rather than raising another; `failure_close` closes many by ids, ranges, or agent and kind. Tests in `tests/test_usage.py`. Lesson: a check that raises a Failure on a timer must ask whether the agent could have acted at all, and a cause that repeats must count, not multiply.

## 2026-11-01: three workers reported ready to land from worktrees land refused

- **What broke:** bus-repair-land and bus-repair-land-named each reported ready to land with uncommitted changes in their worktree, and bus-repair-reset reported ready mid-rebase on a detached head with its docs uncommitted; each land was refused with only "worktree has uncommitted changes; have the Maintainer commit first".
- **Impact:** three lands refused and redone the same day; each time the Maintainer and the Overwatcher had to work out by hand which files, and the mid-rebase case looked like plain uncommitted work.
- **Root cause:** nothing checked a worktree before a worker reported ready, the brief only said to rebase, the Maintainer's review read the diff and not the worktree's state, and land's refusal named neither the files nor a half-done rebase or detached head.
- **Fix:** land's refusal names each reason with its fix (`system.unclean`: mid-rebase or another git operation, a detached head, the uncommitted files). Commit on branch `maint/bus-repair-ready-check`: `feat(repair): ready_check, and land names why a worktree is not ready`.
- **Lasting change:** the repair tool `ready_check` (`mcp__bus__ready_check`, `coord repair ready_check`) refuses unless the worktree is clean, on its branch, not mid-rebase, and on top of local main, and gives the head and commits to paste; roles/maintenance.md has the worker run it and paste its report, and roles/maintainer.md has the Maintainer check `worker_diff`'s `uncommitted` and `branch` before each ready-to-land. Tests in tests/test_repair.py cover each case, mid-rebase in land too.

## 2026-11-01: a restarted web server served its page while its bus port reset every connection

- **What broke:** in about one `web restart` in ten, the new server printed `web=serving` but every connection to its bus port 8788 got ConnectionResetError or Broken pipe until it was killed, and the restart's own last bus write raised `bus.Unanswered`; found by the k10 worker in a sandbox (3 of 40), the same symptom as the 07:38 crash of the Overwatcher's Watcher. A second failure turned up while reproducing it: a restart whose own bus write waited the full 30-second timeout and failed.
- **Impact:** while it lasted, no agent could reach the bus (every MCP tool call failed) and the page still looked up, so nothing reported an outage.
- **Root cause:** the stopping server sent its listening socket to the restart (SCM_RIGHTS) and exited at once; when the restart's holder had not yet accepted that message, the socket's only reference was in flight, and macOS's collector of descriptors in flight over Unix sockets flushed it: it kept its port and showed LISTEN, but its receive side was shut (`netstat -anv` state 0x20, rhiwat 0; SO_RCVBUF 0), so the kernel reset every connection. Reproduced deterministically: a giver that exits before the holder accepts, then any descriptor passed and closed, leaves exactly that listener. The second failure: until the old process exited, its server.json routed the restart's own reads and writes to the port the restart itself held, where only the next server, not yet started, answers.
- **Fix:** each side of the handoff keeps its own reference until the other says it has the socket (`kept`, `took`); `take` refuses a flushed listener and binds the port afresh; a stopping server counts a request from accept, so its drain never lets it exit under one; the bus server checks its own port answers before the page opens, else exits loudly; `restart` waits for the old process to exit and reports restarted only once the new server answers a bus op. Commits on branch `maint/bus-repair-reset`: `fix(bus): a handed-off bus port is never shut by the kernel mid-flight` and `fix(web): restart waits for the old server to exit and checks the new bus answers`.
- **Lasting change:** `tests/test_restart_repeat.py` runs 20 real restarts against a sandbox bus with a caller reading throughout, the holder slow to accept and descriptors passed all the while; main's code failed it on the first restart, the fix passes every time. `tests/test_handoff.py` covers a giver that exits at once and a listener the kernel shut. The repro is kept in `tests/repro/restart_reset/`. CLAUDE.md (Web Page) says why each side waits for the other. Lesson for any descriptor passed over a Unix socket on macOS: the sender keeps its own reference until the receiver says it has one, never send and exit.

## 2026-11-01: a tapped sidebar link froze the sidebar's chips

- **What broke:** the Web Page's poll skipped any block holding the focused element, and a tapped link keeps focus, so after Sean tapped a sidebar link the whole sidebar, every Effort's chip with it, stopped updating.
- **Impact:** Sean saw stale Herdr states in the sidebar until he tapped outside it; found 2026-10-31 and fixed then on branch `maint/web-page-chip-herdr` (806edad), which never landed, so main kept the bug until this piece.
- **Root cause:** "Sean is typing here" was approximated by "anything here has focus", which links and buttons satisfy without any typing.
- **Fix:** web-page piece chip-herdr: `busy` holds a block only for a focused `textarea`, `input`, or `select`, or a field holding typed text.
- **Lasting change:** `tests/poll_dom.js` takes a focused element, and `test_a_closed_decision_leaves_the_live_page_without_a_reload` (tests/test_web.py) proves a focused link never holds a block; CLAUDE.md (Web Page) says so.

## 2026-11-01: bare Sessions started in the repeated DST hour got no bus token

- **What broke:** the headersHelper [.claude/hooks/bus-token](.claude/hooks/bus-token) read its Claude's start from `ps -o lstart` and parsed it with `time.mktime`; on 2026-11-01, when 01:00 to 02:00 local happens twice, a Claude started in that hour was read as standard time, about an hour in the future (+3261 s measured at 08:5x UTC), so `pane_token` wanted a token file written after that and returned none.
- **Impact:** any bare Session (the Overwatcher, a pane Herdr restored) whose Claude started in that hour sent its bus MCP calls with no identity until the hour had passed in real time; `tests/test_launch.py::test_the_headers_helper_gives_a_session_its_token` failed in every worker's own test run that night (Work Queue item k13), since it walked up to the real Claude above the test.
- **Root cause:** a process's start time was taken from local wall-clock text, which does not name one instant in a repeated hour; the test reached past the helper's interface into its caller's process tree.
- **Fix:** the helper reads the start as now less `ps -o etime=` (`claude_started`, `elapsed`), with no local time in it; the headers test fakes the start, so it passes in any pane. Commit `1e8865d`. No other code parses process or file times from local text (searched every lstart, mktime, strptime, etime, and naive `fromisoformat` in `src/`, `.claude/hooks`, `harness/`, `mise-tasks/`; the Reaper, Throttle, liveness, and context read timezone-aware ISO times or file mtimes).
- **Lasting change:** `test_a_claude_started_in_the_repeated_dst_hour_still_gets_its_pane_token` (Los Angeles time, a Claude started at the first 01:41:16) and `test_ps_elapsed_time_reads_every_form` (tests/test_launch.py); CLAUDE.md (Agent identity) says how the start is read. Lesson: an instant is read as an instant (epoch, elapsed, or an ISO time with its offset), never from local wall-clock text.
## 2026-11-01: web follow still reported a planned web restart as down

- **What broke:** at 07:56, during the Maintainer's planned `coord web restart` on main `a72c90f` (the bus port held, 40 of 40 pings answered), the Overwatcher's `coord web follow`, started after the 07:50 follow fix, printed `web=down` before `web=stopped`, `web=serving`, and `web=up`.
- **Impact:** the Overwatcher was told of an outage that was a planned restart, the false alarm the restart mark exists to prevent; the same `web.down()` feeds `coord overwatch`'s `server=down` and the Stop hook, so either could have said the same.
- **Root cause:** `web.down()` read the page port, then the restart mark, as two reads at two moments. With the old server gone and the new one holding the bus lock before publishing its port, the mark read waits (the client's ride-out, a second a try) and is answered only once the new server serves, and the restart clears its mark the moment the page port listens, so the read found no mark beside a port read seconds earlier, while closed. The 07:50 test changed the world only between passes, so each pass's reads all saw one moment and the ordering never arose. Reproduced in a sandbox (private bus dir, spare ports, real `web.restart` and server processes, old server reaped like a pane shell): `down()` was true after a 4.6 second mark read, 2 of 3 runs.
- **Fix:** `down()` reads the mark, then the port, then the mark again, and counts a closed port only when the mark is unchanged across it; `restart` keeps its mark marked `ended` instead of clearing it, so a restart that began or ran its whole course across the port read changes it; `Local.coming_up` ignores an ended mark. Commit `7a2b2cb`. The same sandbox then showed no down in 40 restarts.
- **Lasting change:** `test_a_planned_restart_is_never_down_however_the_reads_land` (tests/test_web.py) lands each of `down()`'s reads on every later phase of a recorded restart (marked, draining, port closed, new server unpublished, port bound, ended) and fails on the 07:56 order; `test_a_real_outage_is_down_however_the_reads_land` keeps a real outage, and one after a restart that ended without a server, down. CLAUDE.md (Web Page) says how `down()` reads. Lesson for any check built from two reads: a read that can wait across a change must be checked against a value that records the change, not compared with a read made before it.
## 2026-11-01: a rebased land could not be matched to the approved commits by hash

- **What broke:** at 08:09 r6 landed bus-repair-land-named with 5 commits whose subjects matched the ready-to-land but whose hashes all differed (head 4bb1602, not the approved 31d0312), since main had moved to 8a8c66c and land rebased the branch; the Overwatcher could not confirm by hash that what landed was what was approved.
- **Impact:** the Overwatcher had to trust subjects alone for that Landing; any rebased land had the same gap.
- **Root cause:** land checked the approved head before rebasing (right), but its result, run message, and Journal entry named only the commits on main after the rebase, never how they map to the approved ones.
- **Fix:** land's result carries `rebase`: the approved head, the rebased head, the main head it went onto, and each approved commit as old and new hash with its subject (`system.rehashed`, paired by patch id, else subject; none for one main already had); with no rebase, `rebased` false and why. The run message and the `landed` Journal entry carry it, since both are the result. Branch maint/bus-repair-land-hashes.
- **Lasting change:** the overwatch skill's Land step says to match `rebase.commits` against the ready-to-land; CLAUDE.md (Landing); tests `test_land_that_rebases_names_each_approved_commit_old_to_new_hash_in_its_result_and_journal`, `test_land_that_needs_no_rebase_says_so`, `test_land_of_a_branch_already_on_main_says_it_needed_no_rebase` (tests/test_land.py).

## 2026-11-01: worker_diff answered in one 86 KB line the Overwatcher could not read

- **What broke:** at 07:55 `mcp__bus__worker_diff` returned a whole branch's diff, 86 KB in one line; the Overwatcher's Guard blocks slicing a tool result, so it could not read the branch head or commit list it was checking.
- **Impact:** the Overwatcher could not review a worker before landing it with the tool built for that.
- **Root cause:** a missing tool mode: worker_diff always carried the full diff (capped at 200 KB), with no summary and no way to ask for one file.
- **Fix:** worker_diff returns the summary by default (head, commits, stat, changed files, uncommitted files), and `file` (`coord repair worker_diff --file`) adds that one file's diff, refusing a file the branch does not change and naming those it does. Commit `b2d99df`.
- **Lasting change:** the overwatch skill's Review step names the summary and `file`; CLAUDE.md (Repair tools); tests `test_worker_diff_shows_the_overwatcher_what_would_land`, `test_coord_repair_worker_diff_takes_the_same_file_option` (tests/test_repair.py). The `file` addition was a `work note` on k9 that never reached its worker, since `work start` sent only the item's text; `work start` now appends every note to the Task (`workqueue.task`, test `test_work_start_carries_the_items_notes_into_its_task_with_their_times`).

## 2026-11-01: a Maintainer command hung on backticks inside double-quoted text

- **What broke:** the Maintainer's own shell command hung for two minutes: backticks inside a double-quoted `--text` ran `head` as a command substitution, which waited on its input.
- **Impact:** the Maintainer lost two minutes, and the text it meant to send was not what was sent.
- **Root cause:** long, quoted text was typed inline into a shell command, where the shell reads backticks and `$(` inside double quotes.
- **Fix:** none needed on the live system; the command was rerun.
- **Lasting change:** roles/maintainer.md rule 31: long or quoted text goes through the MCP tool's parameter or a file option (`--text-file`, `--task-file`), never inline in the shell.

## 2026-11-01: the Maintainer killed the Overwatcher's web follow with a pattern kill

- **What broke:** at 07:50 the Maintainer, checking its own short `coord web follow` run, ran `pkill -f "coord web follow"`, which also killed the Overwatcher's `web follow` under Monitor.
- **Impact:** the Overwatcher had no `web=down` or `web=up` lines until it started its Watcher again.
- **Root cause:** `web follow` had no way to end by itself, so a check of it had to kill it, and a pattern matches every agent's copy of the same Watcher.
- **Fix:** `coord web follow --seconds N` stops by itself after N seconds. Commit `85f6e35`.
- **Lasting change:** roles/maintainer.md rule 30: never `pkill`, `killall`, or any pattern kill of `coord` processes; check a Watcher with a bounded run and stop only a process by the pid you started; CLAUDE.md (Web Page); test `test_web_follow_with_seconds_stops_by_itself` (tests/test_web.py).

## 2026-11-01: a land carried five commits more than the ready-to-land named

- **What broke:** r1, the land of bus-repair-restart-gap at 07:50, carried 7 commits while the Maintainer's ready-to-land named 2 (`f0bc1fd`, `6be40e2`): after reporting, the worker had merged its parked k7 work and a new Watcher commit (`12efe7a`, `e3cef01`) onto the branch.
- **Impact:** two commits landed on main unreviewed; the Maintainer reviewed them after the fact and they were sound.
- **Root cause:** land took whatever the branch head was at the time, and nothing tied it to the head the Maintainer approved.
- **Fix:** land takes the approved head (`--head`, MCP `head`; required unless `--since`) and refuses a branch whose head differs, naming the extra commits, or a head not on the branch; it fast-forwards main to the commit the tests ran on and refuses a branch that moved while they ran. Commit `b2d99df`.
- **Lasting change:** roles/maintainer.md rule 14 (a ready-to-land names the head), roles/maintenance.md and roles/harness.md rule on reports (the head, and never a commit after ready without a new report), the overwatch skill's Land step (pass it); CLAUDE.md (Maintainer, Landing); tests `test_land_takes_only_the_approved_head_and_names_commits_added_after_it`, `test_land_needs_a_head_unless_it_finishes_a_crashed_landing`, `test_land_refuses_a_branch_that_moves_while_its_tests_run` (tests/test_land.py).

## 2026-11-01: a long land said nothing between its start and its result

- **What broke:** a detached run (`r<N>`, runs.py) such as a land reported only its start and its result, so the Overwatcher could not tell a slow test run from a hung land.
- **Impact:** every land the Overwatcher started through the `land` MCP tool left it guessing for minutes, and a land that truly hung would never have been reported at all; `actions.TIMEOUT` would also have killed a land at 15 minutes, possibly midway through its fast-forward or push.
- **Root cause:** land-async moved the result off the 60-second MCP cut but gave the run no progress or deadline: nothing watched a run between `run.detach` and `run.end`, and the land command had no way to say which step it was on.
- **Fix:** each detached run has a watcher thread that sends its caller `still running after N minutes: <step>` at 2 minutes and every 5 after, from the steps the command writes with `runs.step` (through `COORD_RUN_STEPS`); past `runs.HARD_SECONDS` (20 minutes) the run is marked `overdue` and raised as a `run-overdue` Failure naming its last step, never killed (a land's process has no timeout), so its result still comes if it finishes. Commit `c2dbd7d`.
- **Lasting change:** tests/test_runs.py drives a fake slow land through still-running words, its overdue Failure, and its late result; CLAUDE.md (Long tool calls) names the still-running words and the overdue Failure.

## 2026-11-01: a Work Queue item whose worker ended without a land stayed running

- **What broke:** k2 (flaky-state-test) found nothing to fix; the Maintainer retired its worker with `mcp__bus__retire`, and k2 still read `running`, with no tool to close it.
- **Impact:** the Maintainer's queue and its Maintenance page showed work running that had ended.
- **Root cause:** a missing tool: the Work Queue only left `running` by a Landing (`work.landed`) or a Hold, and retire never looked at the queue.
- **Fix:** a `closed` state with why (`work.close`, MCP `work_close`, `coord work close`), for the item's lead or the Overwatcher; `retire` refuses a worker still running an item unless given `why`, and closes the item with it; a `work start` whose spawn fails leaves the item queued with a `start failed:` note. Commit `5908c9f`.
- **Lasting change:** CLAUDE.md (Work Queue, Repair tools), GLOSSARY.md (Work Queue); tests `test_an_item_that_ends_without_a_land_is_closed_with_why`, `test_a_failed_work_start_leaves_the_item_queued_with_why` (tests/test_workqueue.py), `test_retiring_a_worker_still_running_a_work_item_needs_why_and_closes_the_item` (tests/test_repair.py).

## 2026-11-01: a start right after a web restart failed with no reason shown and left its agent stuck starting

- **What broke:** at 07:19 the Maintainer's `coord work start k5`, run just after a planned `web restart`, failed with only `[coord] ERROR task failed` once setup had made the worktree and pane (w44:p1); agent `bus-repair-land-async` stayed `starting` with its pane at a shell, Work Queue item k5 stayed `queued`, and a second start was refused as "already starting".
- **Impact:** k5 needed a manual `retire` before it could start; the Maintainer could not tell why it failed and queued this repair.
- **Root cause:** three gaps. (1) `herdr agent start` needs the pane at its shell prompt, and a fresh worktree's shell first runs mise's `.venv` creation; the pane's prompt appeared at 07:19:14, the second the start failed (its screen showed `mise creating venv` above the prompt), so the start raced the shell, not the restart. (2) A start that failed after setup left the agent in its Lifecycle, holding its Slot. (3) The reason was printed, but the command was piped through `tail -1`, and mise's `task failed` is the last line. A server op asked while a new server held the lock unpublished was also refused at once as the server down instead of waiting like any other op, a gap the restart made possible.
- **Fix:** `setup.ready` waits for the new pane's prompt (naming what runs if it never comes); `setup.undo` moves a start that failed after setup to `failed` with the reason, raises a `start` Failure, and removes an unused worktree and branch (else closes a bare pane), so the Slot is free and a retry works; `spawn` exits with that one line; a server op waits while a server is coming up or a restart is marked (`Local.coming_up`). Commit `39b7770`.
- **Lasting change:** roles/maintainer.md rule 29 (never cut a command's output to its last line; prefer the MCP tool); CLAUDE.md (An agent starts with its Task, Bus); tests `test_a_new_pane_is_ready_only_once_its_shell_is_at_its_prompt`, `test_a_start_that_fails_after_setup_fails_the_agent_frees_its_slot_and_clears_an_unused_worktree`, `test_a_failed_start_keeps_a_worktree_that_holds_work` (tests/test_lifecycle.py), `test_a_spawn_whose_start_fails_says_why_and_a_retry_needs_no_retire` (tests/test_workers.py), `test_a_start_while_the_server_comes_up_waits_rather_than_calling_it_down` (tests/test_start.py).

## 2026-11-01: the Overwatcher's Watcher crashed at start during a web restart

- **What broke:** at 07:38, during a planned `coord web restart`, the Overwatcher's `coord overwatch` exited at start with `bus.Unanswered` (read, ConnectionResetError) from `watch.run_overwatch`.
- **Impact:** the Overwatcher had no Watcher until it noticed and started one again, so Coordinator exits, `server=down`, and stuck lines went unreported meanwhile.
- **Root cause:** the 05:02 fix made each Watcher's loop ride out an unreachable bus, but `watch.run` (`resume`) and `run_overwatch` (`Effort.overwatch`, `seen`, `resume`) read the bus before their loop, outside that ride-out, and no test made those reads fail.
- **Fix:** `watch.ride_out` retries a Watcher's start-up reads on the same errors the loop rides out, printing `error=` and backing off; `web.follow` reads no bus before its loop. Commit `12efe7a`.
- **Lasting change:** `test_watcher_reads_before_their_loop_ride_out_a_restart` (tests/test_hook.py) fails both Watchers' start-up reads with `Busy` and `Unanswered` and checks each keeps going; CLAUDE.md (Watchers) says the reads before the loop ride out a restart too.

## 2026-11-01: an MCP tool call during a planned web restart was refused

- **What broke:** at 07:19 the Overwatcher's `mcp__bus__send`, made during a planned `coord web restart`, failed with ECONNREFUSED instead of riding the restart out.
- **Impact:** every agent's bus MCP tool call failed for the few seconds the bus port 127.0.0.1:8788 was closed between the old server and the new one, so a message, land, or Failure close could be lost to a restart the system made on purpose.
- **Root cause:** the bus port was owned by the server process alone, so it closed when the old server exited and opened only once the new one bound it. Claude Code does not retry a refused tools/call, and `bus.Client`'s retry covers only the system's own processes.
- **Fix:** `web restart` holds the bus server's listening socket from the old server's stop to the new one's start ([handoff.py](src/coordinator/handoff.py)); a connection made in between waits in the kernel's queue and the new server answers it, and a stopping server finishes the requests it already took first. Commit `2629db2`.
- **Lasting change:** `tests/test_handoff.py` drives a real tools/call across a handoff, including from an old listener in another process that has exited, and gets its answer; CLAUDE.md (Web Page) says the restart holds the port. A restart needs nothing new from any agent: `web restart` is already the one way to restart the server.
## 2026-11-01: web follow crashed at start once restart-quiet landed

- **What broke:** from 07:19, every `coord web follow` crashed on its first pass with `TypeError: 'bool' object is not callable` at `up = not down()` in `web.follow`.
- **Impact:** no `web follow` could run, so the Overwatcher had no `web=down` or `web=up` lines and no events.log tail under Monitor, and the Stop hook kept asking for a Watcher that could not start.
- **Root cause:** restart-quiet made `web.follow` call `web.down()` but kept the loop's local flag named `down`, which hid the function; no test ever ran `web.follow` past its first line (the one test that touched it stopped it inside `tail`), so the change landed without follow ever being run.
- **Fix:** the local flag is `reported_down`, so `down()` is web.down() again. Commit `f0bc1fd`.
- **Lasting change:** `test_web_follow_runs_and_reports_only_a_real_outage` (tests/test_web.py) runs `web.follow` through several passes against the test's bus, across a planned restart and a real outage, and fails on the code that crashed.

## 2026-11-01: the Overwatcher could not see a land's result through MCP

- **What broke:** twice on 2026-11-01 (07:13 and 07:17) the Overwatcher's `mcp__bus__land` for bus-repair-pipe returned `The operation timed out.` after 60.1 seconds, while the land ran on and succeeded.
- **Impact:** the Overwatcher could not see whether the land passed and had to read the Journal by CLI, against "agents should always use MCP and nothing else"; a second land could have been started on a branch already landing.
- **Root cause:** Claude Code cuts an HTTP MCP tool call off at 60 seconds by default (a per-server `timeout` in `.mcp.json` overrides `MCP_TOOL_TIMEOUT`; a host-set request budget is capped at 5 minutes), and every bus tool answered only once its work was done, while a land with its test run takes minutes. Nothing recorded that a land was in flight.
- **Fix:** `runs.py`: every tool the web server runs outside the bus lock answers within 40 seconds; `land` answers at once with a run id `r<N>`, and any other call still running at 40 seconds does too. Its result comes to the caller as a `run` message and to the Effort's Journal (`land-started`, `land-done`, `land-refused`); the same land while one runs is refused naming it; a run cut off by a server restart is told as `lost`. Commit `7314aa1`.
- **Lasting change:** `tests/test_runs.py` drives the real bus server over HTTP; CLAUDE.md (Long tool calls), the overwatch skill (Land), and roles/maintainer.md (Land) say land answers with a run id and where its result comes. A new long tool needs nothing: it runs through `runs.call` because it is in `busserver.LOCAL`.

## 2026-11-01: a planned web restart read as an outage, and two starts could race

- **What broke:** twice on 2026-11-01 (Overwatcher message 474) a planned web server restart during a bring-up made the Overwatcher's Stop hook and Watchers report the server down and ask for `web start`, while the restart was already starting it again.
- **Impact:** the Overwatcher was told to start a server another agent was starting, so two agents could run `web start` at once and race to open it.
- **Root cause:** a restart was `web stop` then `web start`, with nothing on the bus saying it was planned, and `web start` held no lock, so nothing told an outage from a restart or kept two starts apart.
- **Fix:** `web restart` stops and starts the server under the start lock (`web.starting`, a flock on `tmp/web/start.lock`) that `web start` also holds, and marks `server_restart` on the bus while its process lives; the Stop hook, `coord overwatch`, and `web follow` report an outage only through `web.down()`, false during a planned restart. Commit `751e760`.
- **Lasting change:** the overwatch skill and CLAUDE.md (Web Page, Watchers) name `web restart` as the one way to restart the server; tests `test_a_planned_restart_is_marked_on_the_bus_so_no_outage_is_reported`, `test_a_restart_mark_lasts_only_while_its_process_lives_and_is_not_overdue`, `test_a_start_during_a_restart_waits_for_it_and_never_opens_a_second_server` (tests/test_web.py), `test_a_planned_web_restart_is_never_reported_as_down` (tests/test_hook.py), and `test_overwatch_prints_server_down_once_per_outage` (tests/test_core.py).

## 2026-11-01: a client hanging up left a traceback in events.log

- **What broke:** right after a web server restart, the bus server printed a BrokenPipeError traceback from `busserver.reply` into `tmp/web/events.log`, for a POST op whose client (likely a Watcher stopped at that moment) hung up before the reply.
- **Impact:** a traceback read as a crash in the log the Overwatcher follows, though nothing was wrong; it also raised the question whether a client that lost its reply could ask again and apply the op twice.
- **Root cause:** neither server's handler treated a gone client as ordinary, so socketserver's `handle_error` printed every one as a traceback. On the client side the rule that only an op that never ran is asked again was true (`Client` retries only `Busy`) but unstated: a lost or late reply surfaced as whatever raw error urllib or the socket raised.
- **Fix:** both servers' handlers derive from `serving.Handler`, which prints one line, `bus=client-gone` or `web=client-gone`, naming the op or tool and its caller, and leaves every other error's traceback alone. `bus.Remote` raises `bus.Unanswered` (an OSError, so Watchers ride it out) whenever the op reached the server but its reply did not come back, and `Client` never asks it again; only `Busy` (a refused connection or a busy lock, before anything ran) is retried. Commits `5fcbfe9` and `3543daf` (the action tool timeout now says it may have partly run).
- **Lasting change:** `tests/test_hangups.py` drives the real servers over HTTP: a client reset mid-op, mid-tool-call, and mid-form is one quiet line with no traceback and the op ran once; a real error still shows its traceback; a reply that times out, a connection cut mid-reply, and a server op past its own timeout each raise `Unanswered` with the op run exactly once. CLAUDE.md (Bus) states which errors are asked again and which never are.

## 2026-11-01: a lead could not interrupt a worker building the wrong thing

- **What broke:** a message to a working agent waited in its Inbox until the waker saw it idle or done, so a lead that saw its worker building the wrong thing could not reach it until the worker's turn ended.
- **Impact:** a worker could spend a whole turn on the wrong work, and its lead could only wait or end its Session.
- **Root cause:** the waker typed a Wake-Up only into an agent at rest, for every message alike, and `send` had no way to say a message could not wait.
- **Fix:** `send` takes `urgent` (MCP `urgent`, `coord send --urgent`), allowed only for the agent's lead, its lead's lead, the Overwatcher, or Sean; the waker types an urgent Wake-Up (`BUS w<N>: URGENT from ...`) into an idle, done, or working agent at once, never into a Dialog, and allows it `wake.URGENT_ACK_SECONDS` to be read when typed into a working agent. Commit `f2232fe`.
- **Lasting change:** roles/maintainer.md (Watch and answer) sends a worker building the wrong thing an urgent message; tests `test_an_urgent_message_wakes_a_working_agent_at_once_but_never_into_a_dialog`, `test_an_urgent_message_skips_the_retry_wait_after_a_missed_wake_up`, and `test_only_a_lead_its_lead_the_overwatcher_or_sean_sends_urgent`.

## 2026-11-01: the Maintainer's queue lived in a scratchpad a fresh Session could not find

- **What broke:** when the Maintainer was replaced at 03:43, its queue of pieces and their texts were in the old Session's scratchpad, and the Overwatcher had to dig them out of Session af6a12b6's files.
- **Impact:** the new Maintainer started without its work, and the Overwatcher spent turns recovering it; the Web Page never showed what was queued.
- **Root cause:** the bus had no place for a lead's queued work, so the Maintainer kept it in its own scratchpad, which belongs to one Session. The Overwatcher: "The queue and piece texts belong on the bus, where a fresh Session and the Web Page see them."
- **Fix:** the Work Queue ([workqueue.py](src/coordinator/workqueue.py)): each item on the bus with its Maintenance Effort, piece, text word for word, priority band (bus, web, other), state, and notes; `coord work add|list|move|hold|start|note` and the matching bus MCP tools; `plan route --to maintainer` queues each piece; `work start` spawns with the item's text as the Task in one call; Landing marks it landed; Maintenance pages show it in order. Commit `f2232fe`.
- **Lasting change:** roles/maintainer.md step 4 keeps every piece in the Work Queue and never in a scratchpad or memory; `cli.MAINTAINER_TASK` and the Maintainer's start-up and compaction recall (`recall.QUEUE`) read it first; tests in [tests/test_workqueue.py](tests/test_workqueue.py) and the routing assert in `test_route_sends_system_pieces_to_the_maintainer_and_repo_pieces_as_orders`.

## 2026-11-01: queue work reached a meeting with Sean

- **What broke:** only a Planner's send went onto the Architect Queue. Diagram Debt notices from Landing and messages from the Maintainer and the Overwatcher went straight to the Architect's Inbox and woke whatever Architect was running. A restart or a `tell` also brought an Architect back with Remote Control on, which made it a meeting no one had asked for (DESIGN.md gap 14).
- **Impact:** a meeting with Sean picked up queue work and reported it to him in chat. Sean: "The architect should not be opened to me just to tell me something is done. That's the bus's job."
- **Root cause:** the queue owned only one way in (`send` from a Planner). Every other route to the Architect went through `deliver` untouched, and launch always built Remote Control from the Agent Table row, which says on.
- **Fix:**
  - Every message to the Architect passes `architect_queue.admit`, called from `routing.deliver`. Agents' messages and Diagram Debt are queue items. Only Sean's input, its brief, and its own Decisions, Failures, and Dialogs reach a meeting.
  - Queue runs start with `remote_control=False` through launch and the Launch Check hook.
  - The Outbox refuses `/remote-control` for a queue run.
  - Restart and revive never bring an Architect back as a meeting.
- **Lasting change:** `d6330de` (fix: every message to the Architect and every Diagram Debt is Architect Queue work) and its tests (`tests/test_architect_queue.py`, `tests/test_launch.py`, `tests/test_diagram.py`, `tests/test_restart.py`). CLAUDE.md (Architect, Architect Queue), GLOSSARY.md (Architect Queue, Diagram Debt), and roles/architect.md state that the queue is the one path in, and that only Sean's button and `architect_call_meeting` open an Architect to Sean.

## 2026-11-01: a fresh Maintenance Agent asked for its piece before its Task arrived (twice)

- **What broke:** twice on 2026-11-01 a freshly spawned Maintenance Agent finished reading its generic brief and asked the Maintainer for its piece, because `spawn` sent the brief and the Task followed as a separate `tell`.
- **Impact:** each worker stalled on a question it should never have had, and the Maintainer spent a turn answering it; the second time was a repeat of the first.
- **Root cause:** the Task was a second message after the start, a race the agent can lose; nothing made a launch carry its Task (DESIGN.md principle "An agent starts with its Task").
- **Fix:** `cli.spawn` refuses a start with no Task before setting anything up, `coord spawn` and the MCP `spawn` tool take `--task`/`task` or `--task-file`/`task_file`, and `harness start`/`audit`, `maintainer`, and `architect.start` pass their Task to `spawn`, so every Roster start delivers brief and Task as one message. Commit `47f1e75`.
- **Lasting change:** roles/maintainer.md step 7 spawns with `task` in the one call, never a follow-up `tell`; the coordinate and overwatch skills and CLAUDE.md state the rule; tests `test_an_agent_starts_with_its_brief_and_task_as_one_message_and_never_without_a_task` and the one-message harness and Architect asserts.

## 2026-11-01: the Guard denied a quoted ; as shell syntax

- **What broke:** the Architect's `--architect resolve q1 --answer "...; ..."` was denied twice, since the Guard's single-command check searched the whole command for `;` and other operators, quotes or not.
- **Impact:** the Architect could not record Sean's answer from a Session without the bus MCP stream until it reworded the answer.
- **Root cause:** a regex over the raw command cannot tell an argument from shell syntax.
- **Fix:** `guard.shell_syntax` scans the quotes: operators count only outside them, a backtick or `$(` counts outside single quotes (the shell still runs those inside double quotes), and an unclosed quote counts; every role's single-command check (`keeps_cli`, the Overwatcher's, the Planner's and Architect's read-only checks) uses it. A scanner was chosen over `shlex`, which would pass `$(...)` inside double quotes as plain text. Commit `363ca15`.
- **Lasting change:** tests `test_the_guard_reads_quoted_arguments_as_text_not_shell_syntax` and `test_an_architect_without_the_stream_may_resolve_with_a_semicolon_in_its_answer`; CLAUDE.md (Guard) states the rule.

## 2026-11-01: the overwatch Watcher errored reading a working agent

- **What broke:** the overwatch Watcher printed `agent_not_idle, cannot read 200 lines while w2K:p1 is working` (Overwatcher message 436).
- **Impact:** a false error line for the Overwatcher to judge; the event it was reading was lost for that pass.
- **Root cause:** `agents.brief` chose a scrollback read from a status taken a moment earlier, and Herdr refuses scrollback for any agent not idle, so an agent that started working in between made the read fail.
- **Fix:** `herdr.read`, the one scrollback read, falls back to the visible screen on `agent_not_idle`, so every Watcher and system read of a working or blocked agent succeeds. Commit `0122e0c`.
- **Lasting change:** tests `test_a_read_of_a_working_agent_shows_its_visible_screen_and_never_errors` and `test_a_read_still_raises_any_other_herdr_error`; CLAUDE.md (Herdr reads).

## 2026-11-01: a lead could not see a working agent's screen (Failure f8)

- **What broke:** `coord read` refused a working agent with Herdr's `agent_not_idle` and offered `--source visible`, which `coord read` does not take.
- **Impact:** the Overwatcher could not see what a working agent was doing.
- **Root cause:** no tool showed the visible screen whatever the agent's state; `read` chose visible only for a blocked agent.
- **Fix:** the bus MCP tool `screen` (`coord screen <agent>`), for the agent's lead or the Overwatcher like `read`, returns the visible screen, side panel removed, and Herdr's state, never typing; `read` itself no longer errors (entry above). Commit `f91155b`.
- **Lasting change:** test `test_the_screen_tool_is_for_leads_and_only_on_agents_they_lead` and `test_coord_screen_shows_the_visible_screen_and_state_whatever_the_state`; the coordinate skill names `screen` for an unparsed Dialog.

## 2026-11-01: a Landing's rebase left __pycache__ of a deleted directory, failing a test that reads the disk

- **What broke:** after `coord land` rebased a worker branch onto a main that had deleted `harness/jobs`, `test_install` (`harness/jobs` must not exist) failed on the ignored `__pycache__` the worker's earlier test runs had left there.
- **Impact:** a Landing refused with a false test failure until the leftover was removed by hand.
- **Root cause:** git removes only tracked files when a rebase deletes a directory, so ignored leftovers keep the directory on disk, and the tests read the disk.
- **Fix:** after its own rebase, land removes ignored leftovers (`git clean -fdX`) of only the directories the rebase deleted outright, never one still holding a tracked file; cleaning in land was chosen over making such tests read git, since any test, the install, or a tool may read the disk and the worktree should match the commit it tests.
- **Lasting change:** `e2199b7` (`system.clear_leftovers`), test `test_land_clears_ignored_leftovers_of_directories_its_rebase_deleted_before_testing`; CLAUDE.md (Landing) states it.

## 2026-11-01: main moved under a Landing, failing its fast-forward

- **What broke:** twice (bus-repair-land at 04:33 UTC, architect-meetings-p6 at 06:27 UTC) `coord land` rebased the worker branch, ran the tests for minutes, then failed its fast-forward, because the Architect's `architect save` committed DESIGN.md on main in between.
- **Impact:** each Landing had to be run again; nothing live broke, but every such race cost a full test run and an Overwatcher round trip.
- **Root cause:** land and architect save both move main and nothing kept them apart; land's rebase only made the window shorter.
- **Fix:** one lock on main (`mainlock.hold`, a flock on the main checkout's `tmp/main.lock`): land holds it from its first check through its push, and architect save waits up to `architect.SAVE_WAIT` (10 minutes) for it, then refuses naming the Landing and leaves DESIGN.md unsaved; a flock was chosen over a bus op because the kernel drops it when its holder dies, so a crashed Landing never leaves main locked, and it works with the web server down.
- **Lasting change:** `e2199b7` (`mainlock.py`), tests `test_an_architect_save_during_a_landings_test_run_waits_so_main_never_moves_under_it` and `test_land_waits_for_a_save_holding_main_then_refuses_naming_it`; CLAUDE.md (Landing, Architect) states it.

## 2026-11-01: queued Session control waited on a Watcher that was not running

- **What broke:** the Outbox (`tmp/outbox.json`) was typed only by Coordinator Watchers (`watch.roster_step` calling `agents.flush_all`), so a Plan Handoff's `/exit`, `coord stop`'s `/exit` behind a Dialog, and `/model` switches sat undelivered whenever no `coord watch` ran; found by architect-meetings-p6 while adding `/remote-control architect`.
- **Impact:** two `/exit`s from 15:33 and 19:05 UTC on 2026-10-31 were never typed; their Planner or Coordinator stayed up past its asked-for exit until something else ended it, and the entries would have been typed into whatever Session later held those panes.
- **Root cause:** the Outbox predates the bus and the server jobs, and its only flusher was a Coordinator's Watcher loop, so its delivery depended on an unrelated process running; entries named only a pane, not the Session they were for.
- **Fix:** the Outbox is bus state with one typist, the `outbox` server job: in order, at the prompt with no Dialog, `/exit` after the turn ends, taken off the bus before typing, each entry bound to the Session in its pane and dropped once it leaves; the stale file moves to `tmp/bus/legacy/` on Landing. Commit `bd04a7f`.
- **Lasting change:** `bd04a7f` (fix: the Outbox is bus state typed by one server job, never left waiting on a Watcher), with `tests/test_outbox.py`; CLAUDE.md (Outbox) and GLOSSARY.md (Outbox) state that the job is the one typist and Watchers never flush it.

## 2026-11-01: an exit met Claude's exit Dialog over running Monitors and waited on it

- **What broke:** twice an agent with running Monitors showed Claude's exit Dialog (Exit and stop tasks / Move to background and exit / Stay) on `/exit`: at 03:43 UTC `coord rotate maintainer` timed out on it and started no new Session (the Overwatcher's request, logged for bus-repair p5); at 06:06 UTC `restart_overwatcher`'s `ending.end` waited 60 seconds and only SIGTERM got the Overwatcher out.
- **Impact:** the Maintainer was left with no Session and no Handoff Note until restarted by hand; the Overwatcher's restart took a minute longer than it should, and its detached process wrote nothing anywhere had it failed.
- **Root cause:** nothing that ends a Session knew the exit Dialog (`screen.dialog` did not parse it), the 03:43 Rotation predates the shared `ending.end` and its SIGTERM fallback, and the detached restart sent its output to DEVNULL.
- **Fix:** `ending.end` answers Exit and stop tasks as soon as the Dialog shows; Rotation writes its Handoff Note before the exit and, when the old Session will not end, stops, logs `rotate-refused`, and leaves it running; the detached restart writes to `tmp/restart/overwatcher.log`; before ending anything, Rotation asks the bus whether its new Session could start (`agent.may_start`, the rule `agent.start` applies: the Throttle level and the web server up) and refuses with why when not, so a refused start never follows an ended Session.
- **Lasting change:** `da5b74c` (fix: every Session end answers Claude's exit Dialog over running background work), with the captured Dialog in `tests/screens/exit_dialog.txt` and tests `test_the_exit_dialog_over_running_monitors_is_parsed_and_stop_tasks_is_one_enter`, `test_an_exit_dialog_over_running_monitors_is_answered_at_once`, `test_rotate_whose_old_session_will_not_end_stops_and_keeps_it`, and `test_rotate_whose_new_session_could_not_start_ends_nothing`; `bd1c4f6` (fix: Rotation refuses before ending anything when its new Session could not start); CLAUDE.md (One way to end a Session, Rotation, Agent actions) states it.

## 2026-11-01: a Guard change could lock an agent with no MCP connection out of every action

- **What broke:** caught in review before landing, twice: bus-repair p4's Guard refused the `coord` CLI to every Coordinator, Planner, and the Architect by role alone, while the Overwatcher's own Session had no bus MCP connection (it started before .mcp.json existed); then, narrowed to Sessions with `mcp` on their record, it would still have refused a Session connected before list_changed landed, which never registered Claude Code's list_changed handler and so keeps its old tool list, without the action tools.
- **Impact:** none live; landed as built, any agent whose Session had no bus tools would have lost every action, and the same rule applied to the Overwatcher would have taken land and restart_overwatcher with it.
- **Root cause:** the Guard decided by role what only the bus record can say: whether this Session actually has the bus tools.
- **Fix:** the Guard refuses the CLI only while the bus shows the Session has the tools for certain (`agent.tools`): its agent's claimed current Session, `mcp` on its record, and the bus MCP stream opened under its newest launch token, which the server records as the stream opens (`agent.streamed`) and only a Session started since list_changed does; otherwise a single `coord` command passes.
- **Lasting change:** `7e3c4e7` and `fea4da3` (fix: the Guard holds to the tools only a Session that opened the bus MCP stream under its launch token); tests `test_a_session_without_a_working_bus_connection_keeps_the_coord_cli` and `test_only_a_session_that_opened_the_bus_stream_under_its_launch_token_is_held_to_the_tools` (tests/test_actions.py); CLAUDE.md (Agent actions) states the rule; the Rollout Plan restarts the Overwatcher through the CLI right after the Landing and web restart, and checks `mcp__bus__whoami`.

## 2026-11-01: a worker's test wrote an Effort folder into the live main checkout

- **What broke:** a bus-repair-p4 test created an Effort without the `dirs` fixture, writing `tmp/efforts/conv/` into the live main checkout.
- **Impact:** one stray folder of archetype files for about a minute; the live bus was untouched (its own `COORD_BUS_DIR` kept it private), and no page showed it.
- **Root cause:** the shared test fixtures isolated Maintenance, Overwatch, and Harness folders but not `effort.EFFORTS`, so isolation depended on each test remembering `dirs`.
- **Fix:** the worker removed the folder at once and told the Maintainer.
- **Lasting change:** `1194394` (feat: every agent action is a bus MCP tool, run as its caller, and the Overwatcher restarts in place): `tests/conftest.py` isolates `effort.EFFORTS` for every test; `789655a` makes any test that would run an action tool's CLI as a process from the main checkout fail, so the CLI runs in process under the test's isolation.

## 2026-11-01: a handed-off Planner stayed running on the bus

- **What broke:** planner-architect still showed `running` on the bus after its Plan Handoff exit, with its pane w2D:pS a bare shell.
- **Impact:** the bus and Web Page showed a Planner running that had ended, and it kept its place in liveness checks.
- **Root cause:** `plan handoff` queued `/exit` but never moved the Planner's Lifecycle, and nothing settled an exit that was asked for.
- **Fix:** the waker loop settled planner-architect as `stopped` once the fix landed through bus-repair gap6 (the bus shows it `stopped`).
- **Lasting change:** `7b26e2e` (fix: a handed-off Planner leaves its Lifecycle as stopped): `plan handoff` moves the Planner to `stopping`, and `lifecycle.step` settles an asked-for exit (`stopping`, or a running Planner whose Plan was handed off) as `stopped` once Herdr shows its pane empty.

## 2026-11-01: nothing could restart the Overwatcher in place

- **What broke:** bus-repair p2 step 7 needed the Overwatcher restarted to load `.mcp.json` and its bus tools, and no tool could do it, so it was done by hand.
- **Impact:** a manual step in a Rollout Plan, and an Overwatcher without bus tools until then.
- **Root cause:** restart paths existed for every agent but the Overwatcher, which is Sean's and was never restarted by the system except fresh at the Hard Limit.
- **Fix:** found during bus-repair p2; done by hand then.
- **Lasting change:** `1194394` (feat: every agent action is a bus MCP tool, run as its caller, and the Overwatcher restarts in place): `restart_overwatcher` (and `coord restart-overwatcher`, for an Overwatcher with no bus tools yet) exits it once its turn ends and resumes its own Session in its own pane; the overwatch skill's start up runs it whenever its bus tools are missing.

## 2026-11-01: agent actions were CLI only, so MCP only could not hold

- **What broke:** Sean's order that agents use MCP and nothing else could not be followed: plan ask, handoff, answer, and tell; report set and show; hold; decide, note, and resolve; doing; spawn, tell, brief, choose, and approve; and land existed only as `coord` commands.
- **Impact:** every role still ran `mise run coord` for its own work, and briefs, skills, and hooks told it to, during bus-repair p2 and before.
- **Root cause:** the bus MCP server offered only its own ops (inbox, send, ack, failures, whoami, where, talks_to), and nothing turned the CLI's actions into tools.
- **Fix:** found during bus-repair p2; agents used the CLI until this landed.
- **Lasting change:** `1194394` (feat: every agent action is a bus MCP tool, run as its caller, and the Overwatcher restarts in place), `cf95e40` (feat: bus tool names follow their commands, and every tool parses with the CLI), `9913ca3` (feat: hooks and messages name the bus MCP tool, and the Guard holds Coordinators and Planners to it), `1f6c01a` (docs: every brief and skill names the bus MCP tool for each action), `789655a` (refactor: action tools join main's LOCAL tool registry, and know the Architect page), and `b34da3c` (feat: the Architect acts only through its bus MCP tools): every action is a tool in `actions.ACTIONS`, served from `busserver.LOCAL`, refused for roles and targets the caller may not act on; a test parses every tool's command with the real CLI; hooks, briefs, and skills name the tools; the Guard refuses a Coordinator's or the Architect's `coord` command other than a Watcher, naming the tool, and limits a Planner's shell to reading.

## 2026-11-01: agents restarted only to hand them new bus tools

- **What broke:** every landing of a bus MCP tool restarted running agents so they would see it: rollouts/bus-diagram-p1.md step 3 restarted the Architect for `diagram_debt` and `diagram_clear`, rollouts/bus-repair-p2.md step 7 restarted the Overwatcher, and tonight the Architect was restarted just to get `architect_end`.
- **Impact:** each restart cost the agent its live context and a resume, and put Sean's Sessions at risk for a change that only added tools.
- **Root cause:** the bus MCP server answered plain JSON, refused the stream (`GET /mcp` was a 405), and did not declare `tools.listChanged`, so Claude Code listed its tools once at connect and never again.
- **Fix:** the server declares `tools.listChanged`, holds a stream per Session, and sends `notifications/tools/list_changed` when its tool list differs from the one a stream was opened or reconnected under (maint/bus-repair-listchanged, DESIGN.md gap 9).
- **Lasting change:** roles/maintainer.md rule 27 and roles/maintenance.md rule 20 (tools by notice, never by restart); tests `test_an_open_session_is_told_when_the_bus_tools_change` and `test_a_session_reconnecting_after_a_restart_with_new_tools_is_told` (tests/test_identity.py).

## 2026-11-01: a fresh Architect start left the last one's pane as an empty tab

- **What broke:** at 05:33 `architect stop` then `architect start` two seconds later opened the new Architect in a new pane (w2D:pY) and left the old one (w2D:pT) at a shell; `close-pane` then refused it as on no Roster, since the start had discharged it.
- **Impact:** an empty tab in the Overwatcher's workspace that no command could close; with the Architect Queue starting Architects many times a night, one more each time.
- **Root cause:** `architect.start` closed the old pane only when `herdr.bare_shell` said so, which is not yet true while a pane settles right after its Claude exits, and it found the old pane only through the Roster, then discharged it either way.
- **Fix:** `architect.start` closes every pane the last Architect had, by its Roster entry or its bus record, once no agent runs there, without waiting for a bare shell (maint/architect-meetings-p4).
- **Lasting change:** test `test_a_start_right_after_a_stop_closes_the_old_pane_so_one_pane_is_left` (tests/test_architect_agent.py), covering a pane not yet a bare shell and a Roster entry already gone.

## 2026-11-01: a Rollout Plan's launchctl commands failed from the Session that ran them

- **What broke:** step 1 of rollouts/server-jobs-p5.md, `launchctl bootout gui/$(id -u)/com.seanodell.claude-reaper`, failed for the Maintainer with "125: Domain does not support specified action"; `user/$(id -u)` worked.
- **Impact:** the pre-land steps stopped until the Maintainer found the working domain; the Landing's own install would have hit the same refusal, since `install.domain` picks `gui` whenever that domain exists, leaving both LaunchAgents loaded with their plists deleted.
- **Root cause:** the Maintenance Agent wrote the commands from install.py's domain rule without checking them from a Herdr Session, the only place they run; it may not run launchctl, and the plan did not say the commands were unchecked.
- **Fix:** install's uninstall boots a recorded LaunchAgent out of `gui`, then `user`, stopping at the first that succeeds, and every launchctl command in the Rollout Plan does the same (maint/server-jobs-p5).
- **Lasting change:** test `test_a_launchagent_the_gui_domain_will_not_boot_out_is_booted_out_of_the_user_domain` (tests/test_install.py); roles/maintenance.md now says a Rollout Plan command the worker could not run from a Session like the one that will run it is marked unchecked, so the Maintainer tries it first.

## 2026-11-01: a worker Landing retired read as reaped in its Watcher

- **What broke:** at 05:07 the server-jobs Watcher printed `agent=server-jobs-p4 status=reaped note="exited for idling..."` while `coord land` was retiring it, then `status=gone`.
- **Impact:** a false status line to the Maintainer, inviting a `coord tell` that would have resumed a worker whose work had just landed.
- **Root cause:** the Watcher guessed `reaped` from the pane alone (open, no Claude, a Session on the Roster), and `ending.end` recorded nothing on the bus until Claude had left, so for those seconds nothing said the exit was on purpose.
- **Fix:** `ending.end` moves a Session ending as `retired` (like `stopped`) through `stopping` first, and the Watcher reads the bus Lifecycle (`watch.left`): reaped only when the Reaper recorded it, exited when nothing did, silent for an end the system is making (e13c74e).
- **Lasting change:** CLAUDE.md (Reaper, One way to end a Session) states the rule; tests `test_watcher_never_shows_a_worker_being_retired_as_reaped` and `test_watcher_shows_an_unrecorded_exit_as_exited_not_reaped` (tests/test_reaped.py).

## 2026-11-01: a Watcher exited during a Landing's web server restart

- **What broke:** at 05:02 the Maintainer's `coord --maintenance server-jobs watch` exited with "the bus is busy: its lock was not free within 10 seconds", then "[coord] ERROR task failed", during a Landing bring-up's `web stop` and `web start`.
- **Impact:** the Maintainer lost its Watcher until it noticed and restarted it; every other client (hooks, CLI commands) caught in the same seconds could fail the same way.
- **Root cause:** a client chose its route once: with no server published it waited on the lock, which the starting server takes and holds for life before it publishes its port, so the client never looked again; and the Watcher loops caught only Herdr and agent errors, so a bus error ended them.
- **Fix:** `bus.Client` routes each attempt afresh and asks again while the lock or a refused connection kept the op from running, up to `RESTART_WAIT`; every Watcher prints a bus error and backs off instead of exiting (999968b).
- **Lasting change:** CLAUDE.md (Bus, Watchers) states both rules; tests `test_a_client_waiting_on_the_lock_finds_the_restarted_server`, `test_a_client_refused_by_a_stopping_server_falls_back_to_the_file`, `test_a_client_gives_up_once_the_bus_stays_busy` (tests/test_bus.py) and `test_watcher_loops_ride_out_an_unreachable_bus` (tests/test_hook.py).

## 2026-11-01: a Maintenance Agent reported a mis-registered Harness Agent that was not one

- **What broke:** server-jobs-p4 told the Maintainer that `harness-attribution` was a Harness Agent registered as `repo`, spared by the LaunchAgent's Reaper only through `COORD_ROLE=harness`; the Maintainer asked for a launch-path fix and a live record correction.
- **Impact:** one review round and a correction op built and then dropped; no live state touched.
- **Root cause:** the finding was inferred from the agent's name and its `effort` field `harness` without checking: it is a Repo Agent of the plain Effort named `harness` (from before the Harness page), its process has no `COORD_*` env, and `tmp/keep` has no file for its Session, so the LaunchAgent's Reaper treats it the same as the server's.
- **Fix:** none needed on the record. The check found one real path to that mistake: `attach` and `spawn` defaulted `--role` to `dev`, so an agent attached to the Harness page would be registered as a Repo Agent; they now default to `Effort.worker_role` (`harness` there) (342b188).
- **Lasting change:** roles/maintenance.md: a finding about live state names the read-only checks that confirm it (bus record, Roster, process env, keep files), never an inference from a name; test `test_an_agent_attached_to_the_harness_page_is_a_harness_agent_on_the_bus` (tests/test_panes.py).

## 2026-11-01: the server's Reaper dropped the LaunchAgent's busy-Session guards

- **What broke:** the first build of server-jobs p4 read only idle state and role from the bus, dropping the LaunchAgent's checks for child processes and for background tasks, shells, or monitors in Claude's footer; caught in the Maintainer's review, before landing.
- **Impact:** none live; once the server's Reaper took over, a worker idle at its prompt while a long background test run or a Monitor worked would have been reaped.
- **Root cause:** "reads the bus, not the machine" was taken as license to drop every check the bus did not hold, instead of moving each one onto the bus where it already is (the Throttle's sample holds each Claude process tree) and keeping the rest.
- **Fix:** `reaper.due` skips an agent whose process tree in the Throttle's newest sample has more than its Claude process, and reaps nothing without a fresh sample; `reaper.background` reads the footer for the rest (5050fe8).
- **Lasting change:** roles/maintenance.md: moving a job keeps every guard the old one had, each listed in the Rollout Plan with where it now reads from; tests `test_an_idle_agent_still_running_child_processes_is_kept` and `test_an_idle_agent_with_background_work_in_its_footer_is_kept` (tests/test_reaper_job.py).
## 2026-11-01: a Wake-Up could be lost to a web server restart

- **What broke:** the Architect's `mcp__bus__inbox` on a Wake-Up got ECONNREFUSED while a Landing bring-up restarted the web server; its own retry worked.
- **Impact:** an agent that does not retry is left idle with unread messages, and the Wake-Up is then raised to its lead as a missed one, a false Failure, and typed again only after `RETRY_SECONDS`.
- **Root cause:** the bus is down for the seconds between `web stop` and the new server binding 127.0.0.1:8788, and the waker counted a Wake-Up typed before that gap as owed an acknowledgement through it.
- **Fix:** the bus op `wake.restarted`, run by `busserver.start` before the waker, drops every Wake-Up still unacknowledged, so each agent is woken again once at its prompt and none is raised as missed.
- **Lasting change:** tests `test_a_wake_up_left_unacknowledged_by_a_server_restart_is_typed_again_never_raised_as_missed` and `test_the_bus_server_drops_unacknowledged_wake_ups_as_it_starts` (tests/test_wake.py); CLAUDE.md (Wake-up) names the rule.

## 2026-11-01: `web follow` printed a task error on every clean web server stop

- **What broke:** `coord web follow` showed `[coord] ERROR task failed` beside `web=down` on each Landing bring-up's `web stop`.
- **Impact:** every restart read as a crash to the Overwatcher's Watcher, so a real crash would have looked like one more routine restart.
- **Root cause:** `web stop` sends SIGTERM, which killed `web serve` by the signal; mise reported the nonzero exit, and the pane's `tee` wrote that line into `tmp/web/events.log`.
- **Fix:** `web.serve_until_stopped` turns SIGTERM into a clean return with `web=stopped`, so `web serve` exits 0; a real crash still exits nonzero and still shows the error.
- **Lasting change:** test `test_web_stop_is_a_clean_exit_that_logs_no_error` (tests/test_web.py); CLAUDE.md (Web Page) says a stop exits 0.

## 2026-11-01: the Architect was raised as silent while it worked, twice

- **What broke:** Failures f8 (04:07, 16 minutes) and f10 (04:47, 5 minutes) said the Architect had made "no bus call or transcript change" while the Overwatcher saw it editing DESIGN.md and running commands.
- **Impact:** two false Failures to the Overwatcher, each a round trip to check by hand; a repeat, so a real hang would have been read as one more false alarm.
- **Root cause:** `liveness.LIMITS` had no `architect` row, so its long design turns fell to the five-minute default; and `status.members` read only Effort Rosters and the Overwatcher's, so a transcript change on the Architect, Harness, or Maintenance pages never counted as a sign of life, leaving only its tool calls through the Guard.
- **Fix:** `architect` gets 900 seconds like Coordinators and Planners, and `status.members` reads every page's Roster (`Effort.every()`).
- **Lasting change:** tests `test_the_architect_gets_the_long_limit_of_a_session_sean_talks_to` and `test_a_transcript_change_on_any_page_is_a_sign_of_life` (tests/test_liveness.py); a new kind of page is covered as soon as `Effort.every()` lists it.

## 2026-11-01: the Maintainer could not reach the Architect

- **What broke:** the Maintainer's `send` to `architect` was refused with "maintainer does not talk to architect", and every Planner was cut off from the Architect until Sean approved its Plan.
- **Impact:** design questions and Plans to judge went through the Overwatcher by hand, and a Plan could not be judged before approval, as the Design Document requires (gap 6).
- **Root cause:** routing knew only lead, led, and open relationships; the Architect leads nobody and is led by the Overwatcher, and `routing.silent` cut an unapproved Planner off from every agent.
- **Fix:** `routing.LINKS` links the Architect, the Maintainer, and every Planner from their start (`linked` in `talks_to`), an unapproved Planner included.
- **Lasting change:** `routing.relation` is the one place a route is decided; tests `test_the_architect_maintainer_and_every_planner_reach_each_other_from_the_start` (tests/test_routing.py); roles/planner.md, roles/maintainer.md, and roles/architect.md name the route (`mcp__bus__send` to `architect`).

## 2026-11-01: the Overwatcher could not tell an unapproved Planner it had opened

- **What broke:** `plan tell` to planner-architect-meetings was refused, since the Planner had no approved Plan.
- **Impact:** the Overwatcher had no way to give a Planner it opened anything on the bus before approval but a brief.
- **Root cause:** `routing.silent` was applied to both ends of every route, so even the Planner's own lead could not reach it.
- **Fix:** a lead reaches the agents it leads before any silence check, so the Overwatcher tells an unapproved Planner; the Planner still may not answer it until approval.
- **Lasting change:** test `test_the_lead_that_opened_a_planner_tells_it_before_approval_but_the_planner_may_not_answer_it_yet` (tests/test_routing.py).

## 2026-11-01: talks_to listed a Planner that had exited

- **What broke:** the Overwatcher's `talks_to` still listed planner-architect after it handed off its Plan and exited.
- **Impact:** a message sent there would wait in an Inbox nobody reads, with no Failure raised.
- **Root cause:** a handed-off Planner's Lifecycle stayed `running` after its asked-for exit, and `talks_to` dropped only released and retired agents.
- **Fix:** `plan handoff` moves the Planner to `stopping`, the waker loop settles it as `stopped` once Herdr shows its pane empty (`lifecycle.step`, from 9cbc451 on maint/bus-repair-p4), and `talks_to` drops stopped agents too, while one that exited unasked stays, since it comes back.
- **Lasting change:** tests `test_an_agent_that_left_on_purpose_drops_out_of_talks_to` (tests/test_routing.py), `test_an_asked_for_exit_settles_as_stopped_but_an_unasked_one_never_does` (tests/test_lifecycle.py), and the handoff test in tests/test_plans.py.

## 2026-11-01: a Landing's test run failed on a job thread an earlier test left running

- **What broke:** `coord land` of bus-repair-land failed its test run twice in a row on `tests/test_web.py::test_state_is_stable_and_changes_only_what_changed` (once `data-version` on the page, once `/state` not stable between two reads); it had failed once before in the worker's own run and passed on retry.
- **Impact:** the bus-repair land-rebase piece could not land until the cause was found.
- **Root cause:** `test_one_job_failing_never_stops_another` started two job threads that never stopped; `jobs.note` goes through `bus.get()`, so they rewrote `jobs.broken` and `jobs.fine` every 10ms in each later test's private bus, and `/state` includes `jobs.runs()`, so its version changed between reads. Nothing checked that a test ended the threads it started.
- **Fix:** `d72b09d` (fix: tests can never reach the live bus, and stale job entries are pruned) runs that test bounded.
- **Lasting change:** `e36f11d` (test: any test that leaves a server job thread running fails): an autouse fixture in tests/conftest.py fails any test that leaves a `job-*` thread alive, so a future test calling `busserver.start` or an unbounded `jobs.start` fails where it starts the job, not in a later test.

## 2026-11-01: web stop errored after killing the server

- **What broke:** after server-jobs p2 landed, `mise run coord -- web stop` killed the old server (pid 33082) and then exited with "[coord] ERROR task failed".
- **Impact:** the Maintainer's bring-up saw a failed stop although the server had stopped, and had to check by hand that it was down.
- **Root cause:** `web.stop` read the server's pane from the bus after its SIGTERM; the server it had just signalled holds the bus, so the read went to a dying server that no longer answered (or waited on a lock it still held) and raised.
- **Fix:** `30c3824` (fix: land rebases a worker branch main moved past, and web stop reads the server record before the kill).
- **Lasting change:** `30c3824`: stop reads the record before the kill, with a test in tests/test_web.py whose kill takes the bus down and still expects `{"web": "stopped", ...}`.

## 2026-11-01: Landing refused branches one Architect commit behind main, four times

- **What broke:** `coord land` refused server-jobs-p1 once and server-jobs-p2 three times with "does not fast-forward main".
- **Impact:** each refusal cost a round trip of Overwatcher, Maintainer, and worker to rebase and ask again, delaying the server-jobs bring-up.
- **Root cause:** the Architect commits DESIGN.md on main at any time (`coord architect save`), so a worker rebased before reporting is often behind again by the time it lands, and land only fast-forwarded.
- **Fix:** `30c3824` (fix: land rebases a worker branch main moved past, and web stop reads the server record before the kill).
- **Lasting change:** `30c3824`: land rebases a clean worker branch onto main itself and runs the tests after, refusing a conflicting rebase by file with the rebase aborted and the worktree left as it was, with tests in tests/test_land.py.

## 2026-11-01: the LaunchAgent's Throttle recorder ran code from before the bus, so the bus had no level

- **What broke:** at 04:29 the live bus had no `throttle.level` while the LaunchAgent's recorder (pid 81272) held the pid lock and sampled every 15 seconds with no errors; with server-jobs p3, `limits.refusal` would have refused every agent start as stale.
- **Impact:** the Throttle's level and events never reached the bus or the Web Page from 18:10 until the Maintainer's `throttle stop` at bring-up let the server's job take over; no start was refused, since p3 landed only minutes before.
- **Root cause:** the recorder was started before the bus landings and kept running that code, which wrote its level to `tmp/throttle/level.json`; Landing reloads a LaunchAgent only when its plist changes, never when the Python code it runs changes.
- **Fix:** the Maintainer's `throttle stop` during server-jobs p3 bring-up; the relaunched recorder (pid 58358) runs current code.
- **Lasting change:** the Install Manifest item `throttle-code` (`in-place`, source `src/coordinator`, `reload = "throttle"`) reloads the recorder on every Landing that changes its code, and `in-place` items may be directories; tests `test_a_landing_that_changes_the_throttles_code_reloads_its_recorder` (tests/test_install.py) and `test_a_recorder_outside_the_server_writes_a_level_the_server_reads` (tests/test_limits.py, a real second process through a real bus server).

## 2026-11-01: a test wrote job entries onto the live bus

- **What broke:** the live bus got `jobs.fine` and `jobs.broken` at 04:29:16Z, written again at 04:36:34Z, shown in the Web Page's health box as server jobs.
- **Impact:** two fake jobs on Sean's health box, one failing, until removed. A read-only audit of the live bus and tmp/ (agents, senders, Rosters, Failures, expected replies, Follow-Ups, heartbeats, slots, and a scan of every key and value for test names) found nothing else a test wrote.
- **Root cause:** `test_one_job_failing_never_stops_another` started job threads that run forever; once the test ended its private bus was undone, so `bus.get()` fell back to the module defaults, read the live `server.json`, and the threads wrote to the live server; `bus.Local()` also bound the live state path at import. More broadly, conftest isolated only some of the paths under tmp/ (the bus, efforts, keep, hooks, outbox, plans, web, and the install record were left live), the same gap that let a test create `tmp/efforts/conv` on 2026-10-31.
- **Fix:** the web server's restart on this change drops job entries not in the registry (`jobs.start` prunes; `coord jobs --prune` by hand), rollouts/server-jobs-level.md.
- **Lasting change:** tests/conftest.py, before coordinator is imported, points `COORD_BUS_DIR` at a sandbox and moves every module path under a live tmp/ into it for the life of the process, never undone, so even a thread left running after its test lands there, and a client of the live port fails; `bus.Local` reads `STATE` at call time and `system.overwatch_pane` reads `HOOKS` at call time; `jobs.start` takes `rounds` and the test runs bounded; test `test_no_path_and_no_bus_a_test_uses_is_live`.

## 2026-11-01: a missed wake-up was raised for a worker retired a second after Landing

- **What broke:** Failure f6: Landing published a files change to bus-repair-p3 at 03:41:25, retired it at 03:41:26, and at 03:42:11 the waker raised missed wake-up w123 for it to the Maintainer; the landed branch maint/bus-repair-p3 was also left behind.
- **Impact:** the Maintainer got a false Failure and spent a repair on it; a stale branch stayed in the main checkout.
- **Root cause:** `wake.plan` collected missed wake-ups before checking the Lifecycle, so an agent that left it still raised them; land published to the very worker it then retired; and retire read the branch from the Roster's `mode`, which re-attaching had changed to `attached`.
- **Fix:** the Maintainer closed f6, and deletes maint/bus-repair-p3 after this lands (rollouts/bus-repair-wake.md).
- **Lasting change:** `8de7558` (fix: a wake-up pending when its agent leaves its Lifecycle is never raised as missed): the waker skips agents it no longer wakes, leaving the Lifecycle drops the pending wake-up and, on retire, unread routed changes, land retires before it publishes, and retire takes the branch from the bus record, with tests in tests/test_wake.py, tests/test_repair.py, and tests/test_land.py.

## 2026-11-01: a lead could not message a worker it had released

- **What broke:** after the Maintainer released bus-repair-p3 from the Roster, it could not send it a review: released agents dropped out of `talks_to`, so the bus refused the send, and the waker never woke a released agent.
- **Impact:** the Maintainer had to re-attach the worker to send one message.
- **Root cause:** routing treated `released` like `retired`, but release leaves the worker running in its pane, with work its lead still reviews.
- **Fix:** the Maintainer re-attached the worker.
- **Lasting change:** `183de57` (fix: a lead keeps talking to, and waking, a released worker it started): until it is retired, a released worker stays in its lead's `talks_to` and is woken for its messages, with tests in tests/test_routing.py and tests/test_wake.py.

## 2026-11-01: a silent worker was raised 34 minutes late

- **What broke:** Failure f4, "bus-repair-p1 silent 34 minutes while Herdr shows it working", came long after the worker had sat in a question Dialog, and after the Maintainer had already answered it.
- **Impact:** the worker's Task waited unseen, and the Failure arrived too late to help.
- **Root cause:** Herdr reported the worker working while its screen showed a Dialog, so only the silence limit could catch it, and that limit was 20 minutes for workers.
- **Fix:** the Maintainer answered the Dialog.
- **Lasting change:** `f1ac883` (feat: a worker's Dialog reaches its lead at once and no message waits on one unnoticed): a worker Herdr reports working but quiet for a minute has its screen read, and a Dialog there is raised to its lead as a `hidden-dialog` Failure at once; silence limits are now 5 minutes for workers, 10 for the Maintainer, and 15 for the Overwatcher, Coordinators, and Planners.

## 2026-11-01: the Maintainer would not act on Sean's words relayed by the Overwatcher

- **What broke:** the Maintainer would not trust a bus message from the Overwatcher passing on Sean's words, so the Overwatcher had to ask Sean to type the line himself.
- **Impact:** Sean was pulled in to repeat an instruction the system already had.
- **Root cause:** nothing let an agent tell a verified instruction from Sean or the Overwatcher apart from any other message text.
- **Fix:** Sean sent the line.
- **Lasting change:** `b6ff6f8` (feat: repair tools on the bus, as MCP tools and coord repair commands) and its docs: the `instruct` bus tool, which only the Overwatcher or Sean's Web Page may use, delivers type `instruction`, marked `verified` from the bus's own record of the sender, and the Maintainer's and workers' briefs say to act on one as theirs.

## 2026-11-01: a Rollout Plan's bring-up was run twice

- **What broke:** after bus-repair-p1 landed, the Overwatcher ran its Rollout Plan's steps 3 to 5, and the Maintainer also restarted the web server and retried step 4, which failed harmlessly on the removed worktree.
- **Impact:** a duplicate web server restart and a failed retry; a less forgiving step could have done damage twice.
- **Root cause:** the Rollout Plan never said which agent runs each step, and both read the bring-up as theirs.
- **Fix:** nothing to put back; the second run changed nothing.
- **Lasting change:** `d602060` (docs: the Maintainer confirms each Task, keeps its Watcher running, and every Rollout Plan step names who runs it): roles/maintainer.md, roles/maintenance.md, and the overwatch skill say every Rollout Plan names one agent for each step (the Overwatcher the land commands, the Maintainer everything after, including git checks), and the Maintainer runs no step assigned to another.

## 2026-11-01: the Maintainer reported workers working without checking their Task

- **What broke:** the Maintainer reported bus-repair-p1 and p2 as working without checking either had its Task, and ran no Watcher.
- **Impact:** both workers sat blocked about 15 minutes unnoticed.
- **Root cause:** roles/maintainer.md never said to confirm a Task arrived, and only asked for `watch` loosely.
- **Fix:** the Maintainer answered both workers' Dialogs and they started.
- **Lasting change:** `d602060` (docs: the Maintainer confirms each Task, keeps its Watcher running, and every Rollout Plan step names who runs it): roles/maintainer.md says the Maintainer confirms with `brief` that a worker is working on its Task, and keeps `watch` running under Monitor while any worker runs.

## 2026-11-01: worker Sessions showed a UserPromptSubmit hook error

- **What broke:** bus-repair-p1 and p2 both showed a UserPromptSubmit hook error: the worktree's `.venv` cannot find `coordinator.hook`.
- **Impact:** a hook error on every prompt in a worker Session, and the hook's work skipped there.
- **Root cause:** `.claude/settings.json` ran `$CLAUDE_PROJECT_DIR/.venv/bin/python -m coordinator.hook`; in a linked worktree that `.venv` is the empty one mise creates on entering the folder, with no `coordinator` package.
- **Fix:** `40b920b` (fix: hooks run the main checkout's landed code, also from a worker worktree): every such hook runs `.claude/hooks/hook`, which finds the main checkout through git and runs its environment and landed code.
- **Lasting change:** `40b920b` (fix: hooks run the main checkout's landed code, also from a worker worktree), with a test in tests/test_hook.py that runs the wrapper from a real linked worktree with an empty `.venv` and fails on any settings hook that calls `coordinator.hook` directly.

## 2026-11-01: a Task held behind a question Dialog left workers blocked

- **What broke:** bus-repair-p1's and p2's Tasks reached their Inboxes only after each had read its Inbox once and opened a question Dialog to the Maintainer; the wake-up was held behind the Dialog.
- **Impact:** both workers sat blocked about 15 minutes, with no Failure raised and no event reaching the Maintainer.
- **Root cause:** the waker skips an agent showing a Dialog without limit, nothing raised a message held that long, and nothing told the lead a worker was waiting on it.
- **Fix:** the Maintainer answered both Dialogs.
- **Lasting change:** `f1ac883` (feat: a worker's Dialog reaches its lead at once and no message waits on one unnoticed): the waker reads a blocked worker's screen and sends its lead a `dialog` message with the question at once, and a message unread behind a Dialog for two minutes is raised to its sender as an `undelivered` Failure, with tests in tests/test_blocked.py.

## 2026-11-01: the bus raised an exit Failure for a Planner still starting

- **What broke:** the bus raised Failure f3, "planner-architect exited without being stopped", while the Planner was still starting up and fine.
- **Impact:** a false Failure reached the Overwatcher and repeated until closed, costing attention and trust in Failures.
- **Root cause:** the unasked-exit check (`setup.settle_gone`) treats an agent in `starting` whose pane shows no agent yet as gone.
- **Fix:** `1b17f1c` (fix: an agent still starting never counts as exited): `start_planner` sets up the Planner's tab before it launches, so the check no longer sees it starting in an empty pane.
- **Lasting change:** `1b17f1c` (fix: an agent still starting never counts as exited): `settle_gone` never counts a `starting` agent as exited, and settles only a start that showed no agent within five minutes, as `failed`; tests in tests/test_lifecycle.py and tests/test_plans.py.

## 2026-11-01: a Planner's wake-up told it to run a command its Guard denies

- **What broke:** planner-architect's `BUS w<N>:` line told it to run `coord inbox`, and the Planner Guard denied that command, so it could not acknowledge the wake-up.
- **Impact:** the Planner's wake-ups went unacknowledged and were raised as missed Failures.
- **Root cause:** the role hook re-registered every Coordinator and Planner with `mcp=False` at start, so the wake line offered the CLI, which a Planner may not run.
- **Fix:** `629487a` (feat: every agent reaches the bus through its MCP tools, including bare-started Sessions): the wake line names only `mcp__bus__inbox`, and the role hook records these Sessions as having the MCP tools.
- **Lasting change:** `629487a` (feat: every agent reaches the bus through its MCP tools, including bare-started Sessions): every role launches with the bus MCP tools, `coord plan new` and `resume` included, with a test for every role in agents.toml.

## 2026-11-01: spawn let more than two Maintenance Agents start

- **What broke:** `spawn` started a third and a fourth Maintenance Agent past the two-worker limit.
- **Impact:** more workers than Sean's order allows ran at once, raising memory use and review load.
- **Root cause:** a Slot counted only agents still in their Lifecycle, and `release` moves a worker out of it while its Claude keeps running in its pane, so released workers (ownership-p1, follow-ups-p4) freed places they still used.
- **Fix:** `acc07af` (fix: a released worker still running in Herdr keeps its maintenance slot).
- **Lasting change:** `acc07af` (fix: a released worker still running in Herdr keeps its maintenance slot): a Slot counts every agent of its slot or role still in its Lifecycle or still running in its pane by Herdr, so spawn is refused while two run; tests/test_workers.py spawns past a released, still-running worker and is refused. Running workers left released are closed with the `retire` tool (`b6ff6f8` (feat: repair tools on the bus, as MCP tools and coord repair commands)).

## 2026-11-01: docs told agents to reach the bus through the CLI or its endpoint

- **What broke:** briefs, skills, CLAUDE.md, GLOSSARY.md, and the wake-up line still named `coord inbox` and other bus CLI commands, and the Maintainer called the bus's HTTP endpoint directly.
- **Impact:** agents used routes that bypass their MCP identity, and a Planner was told a command its Guard refuses.
- **Root cause:** the docs were written before every agent had the bus MCP tools, and nothing said MCP was the only route.
- **Fix:** `f76ae1a` (docs: bus first and MCP only are standing orders for every agent).
- **Lasting change:** `f76ae1a` (docs: bus first and MCP only are standing orders for every agent): every brief, skill, CLAUDE.md, and GLOSSARY.md says agents reach the bus only through its MCP tools, and that anything they cannot do is a missing MCP tool to log and repair.

## 2026-11-01: Sessions started before the bus have no bus identity or tools

- **What broke:** the Overwatcher, which Sean starts with a bare `claude`, and any Session started before the bus landed or restored bare by Herdr had no bus MCP tools, and some had no bus identity.
- **Impact:** those Sessions could not read their Inbox or send through MCP, so they fell back to the CLI or the HTTP endpoint.
- **Root cause:** the bus MCP server reached a Session only through `--mcp-config` on its launch command, which a bare or older Session never had.
- **Fix:** `629487a` (feat: every agent reaches the bus through its MCP tools, including bare-started Sessions): the repo's `.mcp.json` gives every Session in it the bus server, with a headersHelper that finds its pane's token.
- **Lasting change:** `629487a` (feat: every agent reaches the bus through its MCP tools, including bare-started Sessions), and `b6ff6f8` (feat: repair tools on the bus, as MCP tools and coord repair commands): `agents_check` lists every Session still without its identity or tools, and `adopt` restarts one in place, resuming it, with both.

## 2026-11-01: land crashed after its fast-forward

- **What broke:** `coord --maintenance ownership land ownership-p1` fast-forwarded main to c63c2e4, then crashed in `system.land` with `NameError: name 'reload_hints' is not defined`.
- **Impact:** every land since a333532 was broken; ownership-p1 got no install, push, routed files change, piece log, or retirement, and message-bus-build was left open with its branch already on main, until bus-repair p1.
- **Root cause:** a333532 moved change routing to the bus and removed `reload_hints`, but left its call in `land`; every test stubbed `system.land`, so nothing ran its return path and the suite passed.
- **Fix:** e4e4db4 drops the call (the bus already routes the files change) and adds `land --since SHA` to finish a crashed landing; 9bd5370 lets `land` close a worker released from the Roster from its bus record; rollouts/bus-repair-p1.md finishes ownership-p1 and closes message-bus-build.
- **Lasting change:** tests/test_land.py (e4e4db4, 9bd5370) runs `land` end to end on a temp repo, faking only mise and Herdr, so a removed helper on any step fails the suite.
