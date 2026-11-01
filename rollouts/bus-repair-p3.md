# Rollout Plan: bus-repair p3

Repair tools on the bus, as MCP tools, and the fixes found while repairing it, so no repair is a procedure someone works out by hand.

## What it does to the live system

- **Repair tools (new MCP tools).** The bus server lists and runs `agents_check`, `adopt`, `retire`, `settle`, `effort_check`, and `worker_diff` ([repair.py](../src/coordinator/repair.py)) outside the bus lock as the caller its token names, plus two ops, `instruct` and `pause.show`. The same tools are `coord repair <tool>`, `coord instruct`, and `coord paused`.
- **Sean only from the Web Page.** A bus request from outside the web server carrying `sean` is now refused (409); the web server sends Sean's answers in its own process, so nothing live changes.
- **Slots.** A released (or exited, stopped) worker still running in its Herdr pane keeps its maintenance place. Live now: follow-ups-p4 and bus-repair-p4 are released but still running (w2V:p1 idle, w31:p1 done), beside architect-p2 running, so after this lands and p3 retires the slot holds three and spawn is refused, leaving no place for the Throttle and Reaper work, until step 5 retires both. The `slots` list in the bus is no longer written or read.
- **Starting agents.** A `starting` agent is never settled as exited; one still starting after five minutes with no agent in its pane is settled as `failed` with a `start` Failure. `coord plan new` and `resume` make the Planner's tab before registering it.
- **Dialogs.** The waker loop reads the screen of each worker without Remote Control (maintainer, maintenance, harness, repo, review, quality) that Herdr shows blocked, or working and quiet for a minute, at most every 30 seconds: a new Dialog goes to its lead as a `dialog` message, a Dialog Herdr reports as working is a `hidden-dialog` Failure, and a message unread behind a Dialog for two minutes is an `undelivered` Failure to its sender. Coordinators, Planners, and the Overwatcher are never read.
- **Silence limits.** 5 minutes for workers (was 20), 10 for the Maintainer (was 40), 15 for the Overwatcher, Coordinators, and Planners (was 60); an agent with a recorded Dialog is never flagged silent.
- **Released workers.** A lead keeps talking to a released worker it started, and the waker still wakes it, until it is retired.
- **Architect page.** `effort_check` and `pause.show` cover `architect:` as they cover `harness:`; the Dialog pass covers the Architect once agents.toml gives its role Remote Control off, like every role.
- **Hooks.** `.claude/settings.json` runs `coordinator.hook` through `.claude/hooks/hook`, which uses the main checkout's `.venv`; live in the main checkout at once, and in a worker worktree once its branch has this commit.
- **Docs.** CLAUDE.md, GLOSSARY.md (Repair Tool), roles/maintainer.md, roles/maintenance.md, and the overwatch skill; FAILURES.md fills the four entries p2 left pending and adds three.

## Live state migration

None needed. New fields appear as the code runs (`dialog` on an agent record, `undelivered` on a message, messages of type `instruction`); the stale `slots` key is ignored.

Dry run on a copy, never the live `tmp/`: After rebasing onto main ef4d7c3, I copied `tmp/bus`, `tmp/efforts`, `tmp/maintenance`, `tmp/overwatch`, `tmp/harness`, and `tmp/architect` (when present) from the main checkout to my scratchpad, deleted the copy's `server.json` and `lock` (so nothing could reach the live server), and ran the new code with `COORD_BUS_DIR=<copy>/bus`, the five Effort folders patched to the copy, `COORD_AGENT_TOKEN` unset, and Herdr calls made to fail; the whole run was done twice. Both runs gave:

- `lifecycle.holding(state, "maintenance", running=<the copy's Herdr mirror>)` gives `follow-ups-p4, bus-repair-p3, bus-repair-p4, architect-p2`.
- `effort_check` on every Effort, the Harness and Architect pages included, then twice with `restore`: no fixes, the same five stale Roster entries each time (Effort harness: harness-coordinator, harness-coordinator-audit; Effort platform-conversion: platform-conversion-platform, platform-conversion-pages; maintenance:web-page: web-page-chip-herdr), each "neither on the bus nor running", which restore never discharges. Restore is idempotent.

## Bring-up after Landing (run from the main checkout)

Each step names the one agent that runs it; no agent runs a step named for another.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-p3`. Landing retires bus-repair-p3.
2. **Bus server and waker (Maintainer).** The new tools, ops, Dialog pass, slots, and limits run in the web server process: `mise run coord -- web stop`, then `mise run coord -- web start`.
3. **Hooks (Maintainer).** After its next prompt, `tail -3 tmp/hooks/hook.log` shows fresh lines from the Overwatcher's Session, so the wrapper runs.
4. **The Maintainer's tool list (Overwatcher).** Claude Code reads an MCP server's tool list when a Session starts, so the Maintainer sees the new tools only in a new Session: once Herdr shows it idle, `mise run coord -- rotate maintainer`.
5. **Free the slot: follow-ups-p4 and bus-repair-p4 (Maintainer).** Both are released, unlanded, and still running, and both worktrees are clean today (follow-ups-p4 one commit ahead of main, bus-repair-p4 seven). For each, first `mcp__bus__worker_diff` with `{"agent": "<id>"}` to see its commits and confirm `uncommitted` is empty, then `mcp__bus__retire` with `{"agent": "<id>"}`: its Claude exits, its pane closes, its worktree is removed (refused outright if any file is uncommitted), and its branch is kept, since it has commits not on main (bus-repair-p4's record names `maint/bus-repair-p4`, and the reply says `kept`; follow-ups-p4's record names no branch, so `maint/follow-ups-p4` is never touched). Check: `git -C /Users/seanodell/Development/repos/seanodell/coordinator branch --list maint/follow-ups-p4 maint/bus-repair-p4` prints both, and `mcp__bus__where` shows both `retired`, so the slot holds only architect-p2.
   **Resuming such a branch later (Maintainer).** Spawn a worker on the same branch: `mise run coord -- --maintenance <slug> spawn /Users/seanodell/Development/repos/seanodell/coordinator --worktree maint/<slug>-<piece> --role maintenance --brief roles/maintenance.md --name <slug>-<piece>`; `worktree-add` checks out the existing branch with all its commits, and a retired ID may start again. Brief it that its branch already holds work and to rebase onto main first.
6. **Agents needing repair (Overwatcher).** `mise run coord -- repair agents_check` (the Overwatcher has no bus MCP tools until Sean restarts it, per bus-repair p2 step 7). Expected: harness-attribution (Effort `harness`), launched without the bus MCP tools and led by `coord-harness`, a Coordinator the bus does not know. Either bring its lead back with `mise run coord -- launch harness`, or give it the Overwatcher as lead with `mise run coord -- repair settle harness-attribution`; then, once Herdr shows it idle, `mise run coord -- repair adopt harness-attribution`, which resumes its Session with its flags in its own pane. Apply any other entry's named fix the same way, adopting only an idle agent.
7. **Effort state (Overwatcher).** `mise run coord -- repair effort_check <token>` for each Effort with a problem in the dry run (`harness`, `platform-conversion`, `maintenance:web-page`): the five stale Roster entries are reported only; release each one its Effort no longer needs with `mise run coord -- --effort <slug> release <agent>` (`--maintenance web-page` for web-page-chip-herdr), or leave it.
8. **Docs (nobody).** Landing already tells each running agent which changed briefs, skills, CLAUDE.md, and GLOSSARY.md to re-read.
9. **Check (Maintainer).** `mcp__bus__pause_show` answers with `system` null; `mcp__bus__failures` shows nothing new beyond real problems; the Web Page loads and shows bus-repair with its one worker; and the next time a worker asks the Maintainer a question, a `dialog` message reaches the Maintainer's Inbox within 30 seconds.

## How it was tested without live state

- `mise run test`: 432 passed. Every test runs on a private bus (`tests/conftest.py`) and fails on any real Herdr call.
- **tests/test_repair.py:** each repair tool on the test bus, with real git for retire and worker_diff on a temp main checkout and worktree (reusing tests/test_land.py's fixture): refusals by caller, landed and released retire (an unlanded branch kept, then checked out again by a new worktree with its commits), uncommitted work refused for a landed and a released worker, the Architect page, settle by lead or stop, effort_check finding and restoring (and importing state from `tmp/bus/legacy`), instruct verified and refused, pause.show, and the tools listed and called over a real bus MCP server on a free port.
- **tests/test_blocked.py:** a blocked worker's question reaches its lead once, a Dialog Herdr reports as working is raised after a minute (Failure f4), a held message is raised to its sender (the p1 and p2 Tasks), and a Coordinator's Dialog is left to Sean.
- **tests/test_workers.py:** spawn is refused past a released worker still running in Herdr, and allowed once its pane is gone.
- **tests/test_lifecycle.py, tests/test_plans.py:** a starting agent is never exited, a stale start fails, and `plan new` raises no Failure (f3).
- **tests/test_routing.py, tests/test_wake.py:** a lead talks to and wakes a released worker it started, and stops once it is retired.
- **tests/test_hook.py:** the wrapper, run from a real linked worktree with an empty `.venv`, runs the main checkout's python with `-m coordinator.hook`.
- **Live reads only:** I read the live `tmp/bus/state.json` and `git worktree list` (no code run against them) to find the agents named above; the dry run above used a copy.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** From the main checkout, `git revert --no-edit $(git log --format=%h --grep 'Plan bus-repair, piece p3')` (git log lists them newest first, the order revert needs), then `mise run test` and `git push`.
2. **Server (Maintainer).** `mise run coord -- web stop`, then `mise run coord -- web start`.
3. **Slots state (Maintainer).** The old code counts only agents in the `slots` list, which this piece stopped writing, so rebuild it from the bus from the main checkout: `.venv/bin/python -c "from coordinator import bus; bus.write(['slots', 'maintenance'], [i for i, a in bus.read(['agents']).items() if a.get('slot') == 'maintenance' and a.get('lifecycle') not in ('stopped', 'exited', 'failed', 'released', 'retired', 'throttled')])"`.
4. **Other state (nobody).** `dialog` on agent records, `undelivered` on messages, and `instruction` messages are ignored by the old code; nothing to remove.
5. **Hooks (nobody).** The reverted `.claude/settings.json` applies at once; `.claude/hooks/hook` is removed by the revert.
