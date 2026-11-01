# Rollout Plan: architect-meetings, piece ask

DESIGN.md gap 15, first piece (the Architect's ruling, 2026-11-01 08:59): only a Plan review, open Diagram Debt, or a design question sent with `architect_ask` starts an Architect run; every other message to the Architect is filed and rides as context with the next real run.

## What it does to the live system

- **New bus op `architect.ask`** ([routing.py](../src/coordinator/routing.py)), served as the bus MCP tool `architect_ask` (`text`, optional `expect`): it sends to `architect` with message type `question`, under the same relationship, hold, and expect checks as `send` (both now go through `routing.post`). `send` refuses type `question`, so only the tool starts a run.
- **Filing** ([architect_queue.py](../src/coordinator/architect_queue.py)): `admit` sends a question to one `message` item per sender (as every message did before); a Planner's message still queues its Plan review; a reply from an agent the running Architect asked still joins that run; any other message (plain `send`, `instruct` from the Overwatcher, a terminal `send`) joins its sender's item already waiting or running, else goes to that sender's item in state `filed`. A filed item starts nothing, its messages are never woken for nor returned by `inbox` (`waits`), and `architect.next` makes every filed item ride with the item it takes (`ride`: messages re-pointed to that run, the filed item moves to `rode` with `on`, the run gets `rides`); the run's Task names who they are from. Sean's own messages and the Architect's own `brief`, `decision`, `failure`, `dialog` are delivered as before.
- **`coord architect start` / `architect_start`** queues its Task with `architect.ask`, so it still starts a run.
- **Web Page:** the Architect card adds `Filed (N), read with the next run` with one row per sender (`Filed from <sender>`); `architect.queue` returns `filed`.
- **Docs:** roles/maintainer.md, roles/planner.md, and the overwatch skill name `architect_ask` as the way to ask the Architect; CLAUDE.md (Architect Queue), GLOSSARY.md (Architect Queue), FAILURES.md (the thank-you run). DESIGN.md is the Architect's and untouched; `routing.py` and `architect_queue.py` are bus files, so this Landing records Diagram Debt, which marks gap 15's first piece built.
- **Behavior agents will notice:** a plain `send` to the Architect expecting an answer now gets none until some real run starts; the briefs say to use `architect_ask`. An agent whose Session started before the brief change learns it from the Landing's re-read notice (`routing.FILE_RULES` covers the briefs and skill).

## Live state migration

None: no state is rewritten. Items already `waiting` or `running` keep their state and run as before; `filed` and `rode` are new states only new messages reach.

Dry run on a copy: `$MAIN/tmp/bus/state.json` copied at 10:16 UTC (sha1 `c160c90c...`) to `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-architect-meetings-ask-seanodell-coordinator/e8507434-c380-4079-a18c-338659a13559/scratchpad/bus-copy/` (no `server.json`, so the script took the copy's lock itself), run twice from this worktree with `env -u COORD_AGENT_TOKEN -u COORD_AGENT_ID -u PYTHONPATH COORD_BUS_DIR=<copy> uv run --quiet python -I <scratchpad>/scripts/dry.py`, which reads `architect.queue`, sends a plain message to `architect` as the system, and reads it again:

```
before: {"mode": "off", "waiting": [], "filed": []}
after send: {"waiting": [], "filed": [["w26", "system", "filed"]]}
before: {"mode": "off", "waiting": [], "filed": [{"id": "w26", ..., "state": "filed", "kind": "message", "sender": "system"}]}
after send: {"waiting": [], "filed": [["w26", "system", "filed"]]}
```

The live queue had nothing waiting or running; the second send joined the same filed item, so nothing is started and nothing duplicates.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `architect-meetings-ask`, effort `maintenance:architect-meetings`, and the head the Maintainer approved. It runs the tests, fast-forwards main, installs, pushes, and publishes the landed files (the re-read notices for roles/maintainer.md, roles/planner.md, the overwatch skill, CLAUDE.md, GLOSSARY.md).
2. **Restart the web server so it serves the new op and tool (Maintainer).** First `mcp__bus__run_list` with `live` shows no run going (a restart marks one `lost`), then `mise -C $MAIN run coord -- web restart`. That sends every open Session `notifications/tools/list_changed`; no agent is started, restarted, or resumed.
3. **Check the tool reached open Sessions (Maintainer).** Its own Session's tool list now has `mcp__bus__architect_ask` (ToolSearch `select:mcp__bus__architect_ask` loads it). If it is missing, the notice did not reach it: say so to the Overwatcher, never restart for it.
4. **Check filing live (Maintainer).** `mcp__bus__send` to `architect` with text `rollout check: filed, needs no answer`; the Architect page's card shows `Filed (1), read with the next run` and `Filed from maintainer`, the Architect Queue starts nothing, and no Architect starts (the card stays Off). The filed message rides with the next real run, which is harmless.
5. **Check a question still runs (Maintainer, only when one is needed).** The next real design question goes with `mcp__bus__architect_ask`; the card shows `Reviewing: Messages from maintainer` and the run's Task names the filed message from step 4. No synthetic question is sent just to test it, since every run costs a fresh Session.

## How it was tested without live state

- `mise run test`: 784 passed. In `tests/test_architect_queue.py`: questions queue one item per sender and never reach a meeting; a plain send from an asker joins its waiting question; a plain send, a receipt, and an `instruct` are filed, start nothing, are not returned by `inbox`, and are not woken for; filed messages ride with the next Plan review (re-pointed, `rides`, Task names them) and later ones are filed again; `send` refuses type `question`; `architect.ask` is an MCP tool; the page shows the Filed list; a reply to the running Architect still joins its run while others are filed. `tests/test_architect_agent.py` keeps `architect start` queuing a run.
- Tests run on the private bus `tests/conftest.py` gives them; the dry run used only the copy above.

## Rollback

1. **Revert (Maintainer).** In a new worktree off main: `git revert --no-edit` each commit of this piece, newest first, then `mise run test`, and ask the Overwatcher to land that branch.
2. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web restart`, so the old ops are served and `architect_ask` leaves every open Session's tool list by notice.
3. **State.** Old code never reads `filed` or `rode`: a `filed` item would sit unread. Before the revert lands, drain them so nothing is stranded: while any item is filed, the Maintainer asks the Overwatcher to queue a run with `architect_start` (which rides them under this code). Items in `rode` are finished records and trim with the rest.
