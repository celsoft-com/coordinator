# Rollout Plan: architect-meetings, piece gap14

DESIGN.md gap 14. Sean: "The architect should not be opened to me just to tell me something is done. That's the bus's job." Only a Planner's send queued; Diagram Debt notices and other agents' messages woke whatever Architect ran, a meeting with Sean included.

## What it does to the live system

- **One path in.** `routing.deliver` sends every message to the Architect through `architect_queue.admit`. A Planner's message joins the review of its Plan, as before. Any other agent's `send` or `instruct`, and a terminal `send` with no identity, queues one `message` item per sender. A reply from an agent the running Architect sent to (`asked` on the running item) joins that run.
- **What reaches a meeting.** Only Sean's own messages (web answers, `from: sean`) and the Architect's `brief`, `decision`, `failure`, and `dialog` messages. A landing's re-read notice reaches it only while a queue item (not a meeting) runs; otherwise it is dropped, since every Architect starts fresh.
- **Diagram Debt sends no message.** `publish` records the debt (`diagram.owe`) and the queue builds its item from `diagram_debt` as before. `diagram.notice` is gone.
- **Queue runs have no Remote Control.** `architect_queue.step` calls `architect.start(task, remote_control=False)`. That passes through `cli.spawn`, `cli.start_in_pane`, `launch.claude_args`, and `recall.settings_file` into the Launch Check hook (last argument `remote-control-off`, `launch.OFF`). A queue run therefore starts without `--remote-control`, its Launch Check never types `/remote-control`, and a run started with it on exits. The Task says no one reads its chat.
- **Outbox guard.** `outbox.add` refuses `/remote-control` for the Architect's pane while a queue item runs that is not yet a meeting (`architect_queue.opens`). `architect_call_meeting` marks the item a meeting first, so it still turns Remote Control on.
- **Nothing else opens a meeting.** `cli.revive` (from `tell` and `checkin`) no longer starts an Architect. `restart.bring_back` puts the running queue item back (new bus op `architect.requeue`) and moves the Architect to `exited`; it no longer starts one with the old `RESTARTED` Task, which was a meeting with Remote Control on. Only Sean's Start meeting button (`architect.meet`) and `architect_call_meeting` open an Architect to Sean.
- **`architect start` queues a Task (Maintainer's decision, msg 646).** `coord architect start <task>` and the Overwatcher's `architect_start` tool (new optional `task` list parameter) send the Task to the Architect, so it becomes a `message` item run without Remote Control. With no Task the command refuses and names the Start meeting button. The `debt-open` Failure text now points at `architect_start` and `diagram_clear`. The overwatch skill and CLAUDE.md say the same.
- **The Overwatcher's meeting path (Maintainer, msgs 658 and 661).** The new MCP tool `architect_meet` (Overwatcher only, run in the web server like `architect_end`) and `coord architect meet [--interrupt]` (for Sean at a terminal; it waits for the start) run `architect.meet`, the same code as Sean's Start meeting button, interrupt and requeue included. The ops `architect.meeting` and `architect.met` now also take the Overwatcher's token. The Task-less refusal names `architect_meet`, and `architect.start` refuses an empty Task, so no start is a meeting by accident. The overwatch skill names `architect_meet` as the way to open a meeting when Sean asks.
- **One new MCP tool, one changed.** `architect_meet` is new, and `architect_start` changes its description and gains an optional `task` parameter; that changes the served tool list's hash, so the web server restart sends every open Session `notifications/tools/list_changed`. The new op `architect.requeue` is a system and Overwatcher bus op, not a tool.
- **Files.** `src/coordinator/{architect_queue,routing,diagram,web,architect,launch,recall,cli,restart,outbox}.py`, tests, CLAUDE.md, GLOSSARY.md, roles/architect.md, FAILURES.md. `routing`, `diagram`, `architect_queue`, `outbox`, and `launch` are bus files, so Landing records Diagram Debt.

## Live state migration

None needed; every change is additive. New `message` items and an `asked` list sit in `architect_queue.items` beside the old `plan` and `debt` items. Old items, messages, and debt read as before.

**Dry run on a copy (Maintenance Agent, done).** I copied the main checkout's `tmp/bus/state.json` to `$SCRATCH/bus-copy/state.json`, a scratchpad directory outside the main checkout with no `server.json`, so the bus takes its own lock there and never reaches the live server. Then I ran `env -u COORD_AGENT_TOKEN -u COORD_AGENT_ID COORD_BUS_DIR=$SCRATCH/bus-copy python3 $SCRATCH/dryrun.py <worktree>/src`, which reads `architect.queue`, the Architect's record, and its unread untied messages, then sends one system message and reads `wake.plan`. I ran it twice, on a fresh copy each time, with the same result both times:
- Live Architect `running`, queue mode `meeting`, nothing running or waiting, no unread untied messages.
- The message queued as `w8` (`message` from `system`), and the Architect was not due a Wake-Up.

## How it was tested without live state

- `mise run test` in this worktree, rebased onto main f8b400c: 675 passed.
- New tests in [tests/test_architect_queue.py](../tests/test_architect_queue.py):
  - every agent's message queues, one item per sender, and never reaches a meeting;
  - only Sean, its brief, and its own Decisions reach a meeting;
  - a reply to the running Architect joins its run;
  - queue runs start without Remote Control;
  - a landing notice reaches only a running review;
  - the Outbox refuses `/remote-control` for a queue run until it is a meeting;
  - a restart puts the running item back.
- New test in [tests/test_launch.py](../tests/test_launch.py): a queue run keeps Remote Control off and its Launch Check never types it back.
- New test in [tests/test_architect_agent.py](../tests/test_architect_agent.py): `architect start` queues a Task and never opens a meeting.
- New test in [tests/test_architect_meeting.py](../tests/test_architect_meeting.py): the Overwatcher opens a meeting for Sean with the button's code, and a Task-less start raises.
- Changed tests:
  - [tests/test_diagram.py](../tests/test_diagram.py): debt sends no message and waits in the queue;
  - [tests/test_restart.py](../tests/test_restart.py): a restart never brings the Architect back;
  - [tests/test_architect_agent.py](../tests/test_architect_agent.py): revive starts nothing.
- No code from this worktree ran against the main checkout's `tmp/` or the live bus; the dry run used only a copy.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `architect-meetings-gap14` and effort `maintenance:architect-meetings`. The live server still runs the old code while it publishes this landing, so its Diagram Debt notice reaches the Architect as a message under the old rule, one last time. That is expected.
2. **Restart the web server so the bus, the queue job, and the Outbox job run the new code (Maintainer).** Run `mise -C $MAIN run coord -- web stop`. Once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, run `mise -C $MAIN run coord -- web start`. The new `architect_meet` and changed `architect_start` reach open Sessions by `notifications/tools/list_changed` when the server comes back, so no agent is started, restarted, or resumed. An Architect meeting already running keeps its Session; only the routing changes underneath it.
3. **Check the jobs (Maintainer).** `mise -C $MAIN run coord -- jobs` shows `architect`, `outbox`, and `quiet-meeting` `running` with `ok: true`.
4. **Check the queue (Maintainer).** `mcp__bus__read` with path `["architect_queue"]` shows the items. A landing's debt shows as waiting work on the Architect page. If a meeting runs, a message any agent sends the Architect now appears as a waiting `message` item, not in the meeting's Inbox: `mcp__bus__read` `["inbox", "architect"]` shows it with a `review` id while that item waits.
5. **Check the next queue run has no Remote Control (Maintainer).** When the `architect` job next starts a queue item, `mcp__bus__read` `["agents", "architect", "launch"]` shows `remote_control: null` with `typed: []`. The Architect's pane argv carries no `--remote-control`. This is unchecked from a worker, since it needs a real start in a Herdr pane.
6. **Check the Overwatcher has the changed tool (Maintainer).** In the Overwatcher's next turn its `mcp__bus__architect_start` takes `task` and `mcp__bus__architect_meet` is listed; until then a call without it is refused by the CLI with the Start meeting message, which is safe. Check with `mcp__bus__screen` on the Overwatcher only if it reports the old schema. Unchecked from a worker.
7. **Git check (Maintainer).** `git -C $MAIN log --oneline -6` shows this branch's commits at main's head.

## Rollback

1. **Revert (Maintainer).** On a branch from a Maintenance Agent, run `git -C <worktree> revert --no-edit` on every commit in this branch, newest first. The Overwatcher lands it like any change.
2. **Restart the web server (Maintainer).** Same commands as bring-up step 2.
3. **State (Maintainer), before step 1.** Nothing needs restoring. The old code would take a waiting `message` item and brief it with a diagram-debt Task, so first wait until `mcp__bus__read` `["architect_queue", "items"]` shows no `message` item `waiting` or `running`. The new code drains them on its own.

