# Rollout Plan: architect, piece p4 (Plan gate)

## What it does to the live system

- **New bus ops:** `plan.review` (Architect or the system only) records a verdict with a digest of the Plan; `plan.gate` (read only) says where a Plan stands. Both live in the new bus module `src/coordinator/plangate.py`, registered from `bus.py` and listed in `routing.BUS_FILES`.
- **New MCP tool:** `plan_review` (Architect only), running `coord plan review <slug> accepted|changes <note>`.
- **Gate:** `plan handoff` and `plan route` refuse a Plan unless its latest review accepts it as it stands, or its bus log has a `handed-off` entry naming no review (every Plan handed off before this landing).
- **Plan page:** shows an Architect card (standing and why) and every review, newest first.
- **Briefs:** roles/architect.md, roles/planner.md, the overwatch skill, CLAUDE.md, GLOSSARY.md, and the Guard's Architect message name the tool and the gate.
- **Diagram Debt:** plangate.py is a bus file, so this landing records one debt for the Architect Queue; that is expected.

## State migration

- **None written.** Reviews are a new list under `plans.<slug>.reviews` on the bus, created by the first review.
- **Grandfathering reads existing state:** every live Plan already has a `handed-off` entry in its bus log with no `review` key, so all of them keep routing.
- **Dry run:** copied the live `tmp/bus/state.json` and `tmp/plans/` to the scratchpad, pointed `COORD_BUS_DIR` at the copy, and ran `plangate._gate` (pure, no bus call) with `plangate.digest` of each copied plan.json, twice. Both runs: all seven Plans (architect, architect-meetings, bus-diagram, message-bus, self-contained, throttle, web-page) are `grandfathered`; the copy's state.json was not changed.

## Bring-up after Landing

1. **Overwatcher:** `land` with the approved head (MCP `land`, worker `architect-p4`).
2. **Maintainer:** restart the web server so the new op module loads and every open Session gets `plan_review` by `notifications/tools/list_changed`: `mise run coord -- web restart` from the main checkout.
3. **Maintainer:** check the server is up and the tool is served: `mise run coord -- runs --live` shows nothing lost, and `curl -s -X POST http://127.0.0.1:8788/mcp -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | grep -c plan_review` prints 1 (unchecked from a worker Session).
4. **Maintainer:** check grandfathering on the live bus: `mise run coord -- plan check web-page` shows `"architect": {"state": "grandfathered", ...}` (read only).
5. **Maintainer:** open the Web Page on a Plan (`#b-p-architect`) and see the Architect card reading Handed off before the Plan gate.
6. **Agents:** Landing tells the Architect, the Overwatcher, and running Planners to re-read their changed briefs and CLAUDE.md; nothing else restarts.

## How it was tested without live state

- `mise run test`: 743 passed; new tests in tests/test_plans.py cover unreviewed, changes, changed-after-acceptance, accepted, bookkeeping not counting as an edit, grandfathering, the Architect-only op, the CLI telling a live Planner, and the page; tests/test_actions.py covers the MCP tool's role and argv.
- One failure, `tests/test_launch.py::test_the_headers_helper_gives_a_session_its_token`, is environment only: bus-token refuses a pane token older than its nearest `claude` ancestor's start, which holds inside a worker's Claude Session; the change does not touch identity or bus-token.

## Rollback

1. **Maintainer:** `git -C <main checkout> revert --no-edit <each commit of this piece, newest first>`, then `mise run test`.
2. **Overwatcher:** land the revert as usual (or the Maintainer pushes it under the standing push order).
3. **Maintainer:** `mise run coord -- web restart`, so the old op list and tools are served.
4. **State:** reviews left under `plans.<slug>.reviews` and `reviewed` log entries are ignored by the old code; nothing to remove.
