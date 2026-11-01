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

## 2026-11-01: a Rollout Plan's bring-up was run twice

- **What broke:** after bus-repair-p1 landed, the Overwatcher ran its Rollout Plan's steps 3 to 5, and the Maintainer also restarted the web server and retried step 4, which failed harmlessly on the removed worktree.
- **Impact:** a duplicate web server restart and a failed retry; a less forgiving step could have done damage twice.
- **Root cause:** the Rollout Plan never said which agent runs each step, and both read the bring-up as theirs.
- **Fix:** nothing to put back; the second run changed nothing.
- **Lasting change:** this piece's commit `docs: the Maintainer confirms each Task, keeps its Watcher running, and every Rollout Plan step names who runs it`: roles/maintainer.md, roles/maintenance.md, and the overwatch skill say every Rollout Plan names one agent for each step (the Overwatcher the land commands, the Maintainer everything after, including git checks), and the Maintainer runs no step assigned to another.

## 2026-11-01: the Maintainer reported workers working without checking their Task

- **What broke:** the Maintainer reported bus-repair-p1 and p2 as working without checking either had its Task, and ran no Watcher.
- **Impact:** both workers sat blocked about 15 minutes unnoticed.
- **Root cause:** roles/maintainer.md never said to confirm a Task arrived, and only asked for `watch` loosely.
- **Fix:** the Maintainer answered both workers' Dialogs and they started.
- **Lasting change:** this piece's commit `docs: the Maintainer confirms each Task, keeps its Watcher running, and every Rollout Plan step names who runs it`: roles/maintainer.md says the Maintainer confirms with `brief` that a worker is working on its Task, and keeps `watch` running under Monitor while any worker runs.

## 2026-11-01: worker Sessions showed a UserPromptSubmit hook error

- **What broke:** bus-repair-p1 and p2 both showed a UserPromptSubmit hook error: the worktree's `.venv` cannot find `coordinator.hook`.
- **Impact:** a hook error on every prompt in a worker Session, and the hook's work skipped there.
- **Root cause:** pending, bus-repair piece p3.
- **Fix:** pending, bus-repair piece p3.
- **Lasting change:** pending, bus-repair piece p3.

## 2026-11-01: a Task held behind a question Dialog left workers blocked

- **What broke:** bus-repair-p1's and p2's Tasks reached their Inboxes only after each had read its Inbox once and opened a question Dialog to the Maintainer; the wake-up was held behind the Dialog.
- **Impact:** both workers sat blocked about 15 minutes, with no Failure raised and no event reaching the Maintainer.
- **Root cause:** pending, bus-repair piece p3: the waker skips an agent showing a Dialog without limit, and nothing raises a wake-up held that long.
- **Fix:** the Maintainer answered both Dialogs.
- **Lasting change:** pending, bus-repair piece p3.

## 2026-11-01: the bus raised an exit Failure for a Planner still starting

- **What broke:** the bus raised Failure f3, "planner-architect exited without being stopped", while the Planner was still starting up and fine.
- **Impact:** a false Failure reached the Overwatcher and repeated until closed, costing attention and trust in Failures.
- **Root cause:** the unasked-exit check (`setup.settle_gone`) treats an agent in `starting` whose pane shows no agent yet as gone.
- **Fix:** pending, bus-repair piece p3.
- **Lasting change:** pending, bus-repair piece p3: the exit check skips agents still starting.

## 2026-11-01: a Planner's wake-up told it to run a command its Guard denies

- **What broke:** planner-architect's `BUS w<N>:` line told it to run `coord inbox`, and the Planner Guard denied that command, so it could not acknowledge the wake-up.
- **Impact:** the Planner's wake-ups went unacknowledged and were raised as missed Failures.
- **Root cause:** the role hook re-registered every Coordinator and Planner with `mcp=False` at start, so the wake line offered the CLI, which a Planner may not run.
- **Fix:** `629487a` (feat: every agent reaches the bus through its MCP tools, including bare-started Sessions): the wake line names only `mcp__bus__inbox`, and the role hook records these Sessions as having the MCP tools.
- **Lasting change:** `629487a` (feat: every agent reaches the bus through its MCP tools, including bare-started Sessions): every role launches with the bus MCP tools, `coord plan new` and `resume` included, with a test for every role in agents.toml.

## 2026-11-01: spawn let more than two Maintenance Agents start

- **What broke:** `spawn` started a third and a fourth Maintenance Agent past the two-worker limit.
- **Impact:** more workers than Sean's order allows ran at once, raising memory use and review load.
- **Root cause:** pending, bus-repair piece p3.
- **Fix:** pending, bus-repair piece p3.
- **Lasting change:** pending, bus-repair piece p3: spawn takes its Slot on the bus and is refused when it is full.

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
- **Lasting change:** `629487a` (feat: every agent reaches the bus through its MCP tools, including bare-started Sessions), and the adopt tool coming in bus-repair piece p3 for Sessions running elsewhere.

## 2026-11-01: land crashed after its fast-forward

- **What broke:** `coord --maintenance ownership land ownership-p1` fast-forwarded main to c63c2e4, then crashed in `system.land` with `NameError: name 'reload_hints' is not defined`.
- **Impact:** every land since a333532 was broken; ownership-p1 got no install, push, routed files change, piece log, or retirement, and message-bus-build was left open with its branch already on main, until bus-repair p1.
- **Root cause:** a333532 moved change routing to the bus and removed `reload_hints`, but left its call in `land`; every test stubbed `system.land`, so nothing ran its return path and the suite passed.
- **Fix:** e4e4db4 drops the call (the bus already routes the files change) and adds `land --since SHA` to finish a crashed landing; 9bd5370 lets `land` close a worker released from the Roster from its bus record; rollouts/bus-repair-p1.md finishes ownership-p1 and closes message-bus-build.
- **Lasting change:** tests/test_land.py (e4e4db4, 9bd5370) runs `land` end to end on a temp repo, faking only mise and Herdr, so a removed helper on any step fails the suite.
