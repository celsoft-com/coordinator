# Rollout Plan: roles, piece A (DESIGN.md gap 12)

**What it does to the live system.** Adds six role files (roles/overwatch.md, roles/coordinator.md, roles/repo.md, roles/review.md, roles/review-code-quality.md, roles/review-security.md) and tests/test_roles.py. No code reads them yet: no launch, hook, brief, skill, or bus state changes. The coordinate and overwatch skills, and the old briefs roles/code-quality.md and roles/security.md, stay in use until pieces B and C.

**Routing.** `routing.FILE_RULES` now sends roles/overwatch.md, roles/coordinator.md, and roles/repo.md to their own roles, and roles/review*.md to review, instead of every roles/*.md to review; the old briefs roles/code-quality.md and roles/security.md still go to review. Routing runs inside the web server's `publish` op (`routing.recipients`), so this Landing's own `files` notice still uses the old rules: the new role files go only to running Review Agents, a harmless re-read notice, and the new rules apply from the web restart below. routing.py is a bus file, so this Landing records one Diagram Debt for the Architect Queue.

**State migration.** None; no bus or tmp/ state is touched.

**Bring-up.**

1. Overwatcher: `land` with `effort maintenance:<slug>`, `agent roles-a`, `head <approved head>`.
2. Maintainer: `mcp__bus__run_list` with `live: true`, and wait until no run is live (a restart marks a running run lost); then `mise run coord -- web restart` from the main checkout, so the server routes with the new rules (unchecked from a worker Session, which may not touch the live server). Then check `mcp__bus__failures` shows nothing new and `mcp__bus__diagram_debt` lists the new debt.

**Tested without live state.** `mise run test` in the worktree (775 passed); moving roles/repo.md away makes `test_every_agent_table_row_has_a_role_file` fail naming it; deleting the roles/coordinator.md row makes `test_every_role_file_routes_to_exactly_its_own_role` fail naming it.

**Rollback.** Maintainer, in a worktree off main: `git revert --no-edit 9836264 6e89a4f` (the landed hashes, newest first; use the new ones if Landing rebased), then land it as usual and run `mise run coord -- web restart` as in bring-up step 2. No state to restore.
