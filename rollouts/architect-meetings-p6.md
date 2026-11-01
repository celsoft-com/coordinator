# Rollout Plan: architect-meetings, piece p6

A review can become a meeting: mid-review, the Architect turns its own Session into a meeting with Sean about an architecture-level issue, in the same Session and Slot.

## What it does to the live system

- **New bus MCP tool `architect_call_meeting`** (`issue`), in `architect.TOOLS`, so it is in `busserver.LOCAL` and runs in the web server outside the bus lock as its caller. `architect.call_meeting` ([architect.py](../src/coordinator/architect.py)):
  1. Refuses anyone but the Architect, and an empty issue.
  2. Calls the new bus op `architect.call_meeting`, which refuses any agent (only the tool, run by the server, calls it), refuses while Sean's pause holds the Architect page, and refuses unless a started review is running and not already a meeting. It marks the running queue item with `meeting: {issue, at}`.
  3. Queues `/remote-control architect` in the Outbox for the Architect's pane only when its launch facts (`launch.remote_control` on its bus record) do not already show Remote Control on. The Agent Table starts every Architect with Remote Control, so in practice nothing is typed.
  4. Posts a working Status Report first only when the Architect page's latest report is done or abandoned, so the Decision is never posted on a done page (gap 11, maint/web-page-done-open).
  5. Posts the issue as a Decision on the Architect page (about `Architecture meeting`, agent `architect`, choices Joining now / Not now), and logs `meeting-called` in its Journal.
  6. Returns `next`, telling the Architect to send Sean a PushNotification naming the Decision and go on with the review.
- **Queue mode** ([architect_queue.py](../src/coordinator/architect_queue.py)): a running item with `meeting` reads as mode `meeting`, so:
  - the `architect` job takes nothing (it already took nothing while an item runs);
  - `architect.meeting` answers `on`, so the Start meeting button is hidden;
  - `architect.reviewing()` is false, so the `quiet-meeting` job applies: if Sean never joins, the Session is ended after 10 quiet minutes as for any meeting, and the item settles as done with the Decision left open.
  - `architect.queue` now returns `running` in mode `meeting` too.
- **Web Page.** In that mode the Architect card says "Asked Sean for a meeting during the review of <item>: <issue>; open architect in the Claude app".
- **Outbox** ([agents.py](../src/coordinator/agents.py)): any queued text starting with `/` (Session control: `/exit`, `/model`, `/remote-control`) is typed only once the agent is idle or done, as `/exit` always was, so it never cuts into a turn.
- **Docs.** CLAUDE.md Meeting button bullet; roles/architect.md rules 7 and 11.
- **Diagram Debt.** `architect_queue.py` is a bus file, so this Landing records a debt and messages the Architect.

## Live state migration

None. `meeting` on a queue item is written only by the new op; old items have none and read as before.

Dry run on a copy, never the live `tmp/` (Maintenance Agent, done):

- **How.** `cp $MAIN/tmp/bus/state.json $SCRATCH/copy/bus/state.json`, then `COORD_BUS_DIR=$SCRATCH/copy/bus COORD_AGENT_TOKEN= $MAIN/.venv/bin/python -I $SCRATCH/scripts/dry.py <this worktree>/src $SCRATCH/copy/bus/state.json`, which loads the copy as a dict and calls this worktree's `architect_queue._queue` and `_call_meeting` on it in memory, saving nothing. `$SCRATCH` is this Session's scratchpad.
- **Run twice, same results.** Mode `off`, nothing waiting, no item with `meeting`, `architect.call_meeting` refused ("only a running review becomes a meeting; the Architect is off"), state unchanged.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` for `architect-meetings-p6` on Maintenance Effort `architect-meetings` (CLI: `mise run coord -- --maintenance architect-meetings land architect-meetings-p6`).
2. **Restart the web server so the new tool and op run (Maintainer; no bus MCP tool restarts the server, so this stays on the CLI).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. The restart sends every open Session `notifications/tools/list_changed`; no agent is started, restarted, or resumed.
3. **Check an open Session got the tool (Maintainer).** In its own Session, ToolSearch `select:mcp__bus__architect_call_meeting` returns the schema with required `issue`. Unchecked from this worker, since its own Session predates the tool.
4. **Check the refusal path live (Maintainer).** `mcp__bus__journal` on the Architect page shows no `meeting-called`; nothing else to try without a review running, since the tool refuses every caller but the Architect.
5. **Check on the next review (Maintainer, when the Architect Queue next runs a review that calls a meeting).** The Architect page card reads "Asked Sean for a meeting during the review of ...", the Decision shows in Your next step, the Journal has `meeting-called`, and no Start meeting button shows. If Sean does not join, within about 10 quiet minutes the Journal logs `ended` with `quiet meeting`, and the Decision stays open.
6. **Tell the Overwatcher (Maintainer, through the bus).** A review can now become a meeting through `architect_call_meeting`; its Decision on the Architect page may outlive the review.

## How it was tested without live state

- `mise run test`: 625 passed on a private bus (conftest), with no real Herdr call or signal.
- **tests/test_architect_meeting.py.**
  - A review becomes a meeting: same item, mode `meeting`, the job starts nothing, the button op answers `on`, the quiet job applies, the Decision carries the issue and the Plan, `meeting-called` is logged, the card shows the issue, a second call is refused, and once the Session leaves the item is done and the Decision is still open.
  - `/remote-control architect` is queued only when the launch facts lack Remote Control.
  - A done Architect page gets a working report before the Decision.
  - Refused to a non-Architect, outside a review, in a meeting, and the op refused to any agent.
  - The tool is in `busserver.LOCAL` with required `issue`.
  - Outbox Session control waits for idle.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/architect-meetings-p6, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`; the tool leaves open Sessions by the same notice.
3. **State (Maintainer).** The old code ignores `meeting` on a queue item, so a review that was a meeting reads as a review again (the quiet job stops applying to it) until its Session ends; nothing needs removing. A Decision it posted stays on the Architect page; the Architect or the Overwatcher closes it (`resolve`, or `force_close`).
