# Rollout Plan: web-page, piece decision-background

Every Decision carries its background, and Your next step shows it.

## What it does to the live system

- **`decision.add` refuses a Decision with no background** ([reports.py](../src/coordinator/reports.py)): a missing or blank `background` is refused with `a Decision needs its background: ...`. It is the one way a Decision is posted, so every path below must supply one.
- **`Effort.add_pending(background, **item)`** ([effort.py](../src/coordinator/effort.py)) takes it as a required argument.
- **`decide`**: CLI `--background` is required (argparse names it when missing); the MCP `decide` tool has a required `background` parameter (refused as `missing: background`).
- **Every other path supplies one:** the AskUserQuestion PreToolUse auto-Decision (`decisions.chat_background`: the question's header and each option's description), the gate's escalation in `reply` (the request, the draft, and why it came to Sean), `quality post` (`quality.background`: repo, commit, rating, and what each choice does), the harness check (`drift.found_background`), and `architect_call_meeting` (the run it was on and the issue).
- **The Plan gate's reviews** (`plan.review`) post no Decision, so nothing changes there.
- **Display:** Your next step already shows `decisions.background(item)`; it is now the Decision's own field, and a Decision from before this piece still gets the one built from what it carries.
- **Briefs and docs:** roles/coordinator.md (the `decide` line), roles/architect.md, roles/harness.md, roles/maintainer.md, `harness.kickoff`, CLAUDE.md, and the Glossary's Decision entry name the background.
- **Bus file:** reports.py is in `routing.BUS_FILES`, so Landing records Diagram Debt; the op only gains a refusal, so the Architect may clear it with `diagram_clear`.
- **Tool schema change:** the `decide` tool gains a required parameter, so it reaches open Sessions by the web restart's `notifications/tools/list_changed`. A Session that still calls `decide` without `background` is refused naming it, and posts nothing.

## Live state migration

None. Open Decisions on the live bus without `background` stay as they are and render with the built background; nothing rewrites them.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `web-page-decision-background`, effort `maintenance:web-page`, and the approved `head`. Landing tells Coordinators, the Maintainer, the Architect, and Harness Agents to re-read their changed role files.
2. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web restart`, so the server runs the new `decision.add` and serves the new `decide` schema, sending `notifications/tools/list_changed` to every open Session. No agent is started, restarted, or resumed.
3. **Check the op refuses (Maintainer).** `mise -C $MAIN run coord -- --maintenance web-page decide --about "rollout check" --context "c"` exits naming `--background` and posts nothing.
4. **Check an open Session got the tool (Maintainer).** In its own Session, list the `mcp__bus__decide` tool's schema and confirm `background` is a required parameter. Unchecked from a worker, since a worker cannot see another Session's tool list.
5. **Check the page (Maintainer).** The next real Decision posted shows `Background:` with the text given. Needs Sean's cookie to view, so unchecked from a worker.

## How it was tested without live state

- `mise run test` (849 passed after rebasing onto 83d88bf) on conftest's private bus and temp dirs, including tests/test_phone_width.py and the poll_dom.js run in tests/test_web.py.
- New and changed tests: `decision.add` refuses a blank background and keeps the page as it was, and an older Decision still gets the built one (tests/test_decisions.py); the chat auto-Decision's background from header and option descriptions (tests/test_decisions.py); `decide` refused without `--background` at the CLI and with a blank one at the op (tests/test_web.py); the MCP `decide` refused as `missing: background` (tests/test_actions.py); quality post, the harness check, and `architect_call_meeting` each store their background (tests/test_quality.py, tests/test_drift.py, tests/test_architect_meeting.py); Your next step shows the given background (tests/test_web.py).

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN revert --no-edit <landed commits, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to undo; Decisions posted with a `background` keep it, and the old code shows it the same way.
