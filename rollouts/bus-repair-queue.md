# Rollout Plan: bus-repair, piece queue

Two missing tools found on 2026-11-01: the Maintainer's queue lived in a scratchpad a fresh Session could not find, and a lead could not reach a worker that was building the wrong thing until its turn ended.

## What it does to the live system

- **Work Queue on the bus.** New module [workqueue.py](../src/coordinator/workqueue.py), the one owner of new bus state `work` (a list of items `k<N>`) and `work_ids`. Ops: `work.add`, `work.list`, `work.get`, `work.move`, `work.hold`, `work.startable`, `work.running`, `work.note`, `work.landed`. Each lead changes only its own items; the Overwatcher and the system (Sean's terminal, the Web Page) change any.
- **Commands and tools.** `coord work add|list|move|hold|start|note`; bus MCP tools `work_add`, `work_list`, `work_move`, `work_hold`, `work_start`, `work_note` for Coordinators, the Maintainer, and the Overwatcher (rows in `actions.ACTIONS`). `work start` asks `work.startable` first, so a refused start sets nothing up, then spawns with the item's text as the Task in one call and marks the item running.
- **Routing.** `plan route --to maintainer` takes `--priority bus|web|other` (default `other`; the MCP `plan_route` tool gains `priority`), adds the piece word for word to the Maintainer's queue, and names its id in the message to the Maintainer. Routing the same piece again never adds a second item.
- **Landing.** `coord land` marks the landed worker's running item `landed`, with the commits.
- **Maintainer start.** `cli.MAINTAINER_TASK` and the Maintainer's start-up and compaction recall (`recall.QUEUE`) tell it to read the queue first; roles/maintainer.md step 4 says to keep every piece there.
- **Web Page.** Every Effort page (Maintenance pages in practice) shows a Work Queue card of its open items in queue order: position, piece, state (Held with reason, Running with worker), id, priority, lead.
- **Urgent messages.** `send` takes `urgent` (MCP `urgent`, `coord send --urgent`), refused unless the sender is the target's lead, its lead's lead, or the Overwatcher (routing still applies: an agent the Overwatcher does not talk to is reached with `instruct`), or Sean (the Web Page, or his terminal with no identity). The message carries `urgent: true`.
- **Waker.** For an agent with an unread urgent message, the waker types a Wake-Up while Herdr shows it idle, done, or working, never blocked, and never when a Dialog is on screen (`agents.at_prompt`); it skips the `RETRY_SECONDS` wait after a missed Wake-Up; the line reads `BUS w<N>: URGENT from <sender>: stop and read it before anything else. ...`. Normal messages are unchanged.
- **How an urgent Wake-Up is acknowledged, and when it is missed.** Exactly like any Wake-Up: reading the Inbox (`mcp__bus__inbox`) or `ack` acknowledges it. Typed into a working agent, it waits in Claude's input until Claude reads it (at its next tool call, or when its turn ends), so its record is marked `busy` and it is missed only once `wake.URGENT_ACK_SECONDS` (300 seconds, a worker's silence limit) pass unacknowledged; typed into an idle or done agent, it is missed after `ACK_SECONDS` (45) as before. A missed one is raised to the agent's lead as a `missed-wake` Failure naming it urgent and the limit.
- **Files.** `workqueue.py`, `bus.py` (lazy import of the new ops), `routing.py` (`send`, `BUS_FILES`), `wake.py`, `busserver.py` (the `send` schema), `cli.py`, `actions.py`, `web.py`, `recall.py`, roles/maintainer.md, the overwatch skill, CLAUDE.md, GLOSSARY.md, FAILURES.md, tests. `workqueue.py`, `routing.py`, `wake.py`, and `busserver.py` are bus files, so Landing records Diagram Debt for the Architect.
- **Guards kept.** No job moved. Every check `send` made (relationship, hold, Architect Queue) runs before the urgent check; the waker's rule never to type into a Dialog or a blocked agent is unchanged for urgent ones; `spawn`'s checks (Task, Slot, Soft Limit, Maintenance Effort) run unchanged under `work start`.

## Live state migration

None needed: `work` and `work_ids` are created on the first `work.add`, a Wake-Up record without `busy` and a message without `urgent` read as before.

The queue move (bring-up step 6) was dry-run on a copy: `cp $MAIN/tmp/bus/state.json` into an empty scratchpad directory (no `server.json`, so no client could reach the live server), then the worktree's code run with `COORD_BUS_DIR=<that directory> PYTHONPATH=src python3 -c "from coordinator.cli import main; main()" work add ... --lead maintainer` for each item, with `COORD_AGENT_TOKEN`, `COORD_AGENT_ID`, and `HERDR_PANE_ID` unset, then `work list --lead maintainer`. Run twice: both runs listed the same four items `k1` to `k4` in the same order, so the move is idempotent. The live `tmp/bus/` was only read (copied).

## How it was tested without live state

- `mise run test` in this worktree after rebasing onto main: 690 passed.
- [tests/test_workqueue.py](../tests/test_workqueue.py): priority bands and duplicates, moves inside a band and priority changes, lead-only changes, hold, start, note, land, `coord work start` spawning the text as its Task with the Maintainer's defaults (and refusing a second start), and the Maintenance page's card in order.
- [tests/test_plans.py](../tests/test_plans.py): `plan route --to maintainer` queues the piece word for word, names `k1` and `work_start` in the message, and a second route adds nothing.
- [tests/test_wake.py](../tests/test_wake.py): an urgent message wakes a working agent but not a blocked one, is missed only after `URGENT_ACK_SECONDS`, skips the retry wait, and only a lead, its lead's lead, the Overwatcher, or Sean sends one.
- [tests/test_actions.py](../tests/test_actions.py) and [tests/test_diagram.py](../tests/test_diagram.py): every new tool parses with the real CLI parser, and `workqueue.py` is on `BUS_FILES`.
- No code from this worktree ran against the main checkout's `tmp/`, the live bus, or Herdr.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-queue` and effort `maintenance:bus-repair`.
2. **Briefs and skills (nobody).** Landing's `files` change tells the Maintainer to re-read roles/maintainer.md, the Overwatcher the overwatch skill, every agent CLAUDE.md and GLOSSARY.md, and records Diagram Debt for the Architect.
3. **Restart the web server so it runs the new ops and serves the new tools (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Open Sessions holding the MCP stream get `notifications/tools/list_changed`; no agent is started, restarted, or resumed for it.
4. **Check the tools are served (Maintainer).** `curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' http://127.0.0.1:8788/mcp | grep -o '"work_start"\|"urgent"' | sort -u` prints both names.
5. **Check an open Session got them (Maintainer).** Call `mcp__bus__work_list` in its own Session; it returns `[]`. Unchecked: a Session whose stream gave up keeps its old list until its next start; `coord work list` still works for Sean.
6. **Move the live queue onto the bus (Maintainer).** Items 1 (architect-meetings gap14, landed in `f5416d5` and the commits before it) and 2 (this piece, landed in step 1) are done and are not added. For each remaining item, in this order, call `mcp__bus__work_add` with `priority other` and `text` the piece's text word for word from the Maintainer's own queue (the brief's wording is below for reference):
   - `effort bus-repair`, `piece restart-quiet`: "planned web restart marks itself on the bus so the Overwatcher's Stop hook and Watchers stay quiet, and web start is safe against a restart in progress (low)."
   - `effort bus-repair`, `piece flaky-state-test`: "flaky tests/test_web.py::test_state_is_stable_and_changes_only_what_changed, if still flaky."
   - `effort architect`, `piece p4`: "Plan architect p4 (Plan gate: routing or handoff refused until the Architect accepts)."
   - `effort architect`, `piece p5`: "Plan architect p5 (behavior-only Plans)."
   Adding the same piece twice returns the existing item, so a repeated step changes nothing.
7. **Check the queue (Maintainer).** `mcp__bus__work_list` lists `k1` to `k4` in that order, all `queued`; the Web Page's bus-repair Maintenance page shows Work Queue (2) with restart-quiet and flaky-state-test, and the architect Maintenance page (under Maintenance, not the Architect page) Work Queue (2) with p4 and p5. Hold any item waiting on higher-priority work with `mcp__bus__work_hold`.
8. **Check urgent delivery (Maintainer).** At its next running worker, `mcp__bus__send` with `urgent: true` and a short check-in request while `mcp__bus__screen` shows it working; within a minute its screen shows the `BUS w<N>: URGENT from maintainer` line queued or read, and `mcp__bus__failures` shows nothing new. Unchecked against a live working Claude: how soon Claude takes typed input mid-turn; the 300-second limit allows for a whole turn.
9. **Diagram (Architect, through its queue).** The Diagram Debt from step 2 runs as Architect Queue work; nothing to do by hand.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/bus-repair-queue, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`, so the work tools and `urgent` leave every open Session's tool list by notice.
3. **State (nobody).** The old code never reads `work`, `work_ids`, a message's `urgent`, or a Wake-Up's `busy`, so they stay inert on the bus; the Maintainer keeps its queue by hand again until the change lands anew.
