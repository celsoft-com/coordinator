# Rollout Plan: architect, piece p5 (Behavior-only Plans)

Sean (Plan architect, q5): Plans are "behavior only (observable outcomes, failure behavior, his constraints, non-goals, open questions); the Architect, not the Planner, decides layers, owners, roles, state, and interfaces."

## What it does to the live system

- **Plan shape** ([plans.py](../src/coordinator/plans.py)): a new Plan holds `problem`, `behavior` (outcomes), `failures`, `constraints`, `non_goals`, `designs`, `pieces`, `questions`, `lessons`. `plan new` no longer writes `approach`, `limitations`, or `details`.
- **Planner saves** (Guard, `plan_refusal` calling `plans.save_refusal`): refused with text in `approach`, `limitations`, or `details`, with any top-level field outside `plans.KEYS`, or with a piece field outside `plans.PIECE_KEYS`, naming what to remove (`plans.design_fields`). Empty legacy fields pass, so an older draft can blank them out. The length cap is unchanged and checked first.
- **Handoff:** `plans.ready` (so `plan handoff` and `plan check`'s `handoff_blockers`) lists `not behavior: <field>` for the same findings, and no longer requires an approach. `plan route` only checks the Architect's acceptance, as before, so executing Plans route as they did.
- **Older Plans:** every live Plan holds `approach`, `limitations`, and `details`; all are handed off, executing, or done, so nothing refuses them. They load unchanged (no new defaults in `plans.upgrade`, so `plangate.digest` of an existing Plan is unchanged) and show those fields on the Web Page and in Orders as `Approach (older Plan)`, `Current limitations (older Plan)`, `Key details (older Plan)`.
- **Web Page and Orders** read one list, `plans.HEADINGS`: Why (problem), How Sean wants it to work, When things go wrong, Sean's constraints, Non-goals, then older Plans' fields. Orders end by naming DESIGN.md as where the design lives.
- **Docs:** roles/planner.md (steps 3, 4, 7), CLAUDE.md (Planning Agents), GLOSSARY.md (Plan). DESIGN.md is the Architect's and untouched. No bus files changed, so no Diagram Debt.

## Live state migration

None: no state is rewritten. Dry run of the new rules over a copy of `$MAIN/tmp/plans` at `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-architect-p5-seanodell-coordinator/66b4b64b-1bee-45e5-99ce-018d1a0b9470/scratchpad/plans-copy/`, by `scripts/check.py` there (sets `plans.PLANS` to the copy), run twice with identical output and the copy's hashes unchanged: all seven Plans load with no `problems`, each lists its three legacy fields under `design_fields`, and every piece's Orders build.

## Bring-up after Landing

1. **Overwatcher:** `mcp__bus__land` with worker `architect-p5` and the approved head.
2. **Maintainer:** nothing to restart. The Guard and hooks run landed code on every call, and Landing's `files` notice tells running Planners to re-read roles/planner.md, CLAUDE.md, and GLOSSARY.md (`routing.FILE_RULES`). The Web Page reads plans.py per request only after a web restart, so run `mcp__bus__run_list` with `live` first, then have the Overwatcher run `coord web restart`.
3. **Maintainer, check:** open a Plan's page (`#b-p-architect`): its sections show with `(older Plan)` on the three legacy ones; `git -C $MAIN log --oneline -1` shows this branch's head.

## How it was tested without live state

- `mise run test`: 750 passed. New tests: the Guard refuses a Planner save with design fields, an unknown field, or an unknown piece field, and allows empty legacy fields; a Plan with design fields is not handed off, but still shows on the page and in Orders. Existing Plan, page, and reporting tests moved to the new fields.
- One unrelated failure in this Session: `tests/test_launch.py::test_the_headers_helper_gives_a_session_its_token`, which reads the start time of the `claude` process above it, so it fails only when run inside an agent pane; Landing's run is not under one.

## Rollback

Overwatcher cannot run git; the Maintainer runs, in the main checkout: `git revert --no-edit <this branch's commits, newest first>`, then `git push`, then the Overwatcher runs `coord web restart`. No state to restore.
