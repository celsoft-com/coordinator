# Rollout Plan: roles, piece A (DESIGN.md gap 12)

**What it does to the live system.** Adds six role files (roles/overwatch.md, roles/coordinator.md, roles/repo.md, roles/review.md, roles/review-code-quality.md, roles/review-security.md) and tests/test_roles.py. No code reads them yet: no launch, hook, brief, skill, or bus state changes. The coordinate and overwatch skills, and the old briefs roles/code-quality.md and roles/security.md, stay in use until pieces B and C.

**Routing.** `routing.FILE_RULES` now sends roles/overwatch.md, roles/coordinator.md, and roles/repo.md to their own roles, and roles/review*.md to review, instead of every roles/*.md to review; the old briefs roles/code-quality.md and roles/security.md still go to review. Landing's own `files` notice uses the landed routing, so the Overwatcher and Coordinators are told to re-read their new role file once. routing.py is a bus file, so this Landing records one Diagram Debt for the Architect Queue.

**State migration.** None; no bus or tmp/ state is touched.

**Bring-up.**

1. Overwatcher: `land` with `effort maintenance:<slug>`, `agent roles-a`, `head <approved head>`.
2. Maintainer: no restart; the web server loads routing.py fresh in each land process, and the server's own routing changes take effect at the next `web restart`, which nothing here needs. Check `mcp__bus__failures` shows nothing new and `mcp__bus__diagram_debt` lists the new debt.

**Tested without live state.** `mise run test` in the worktree (775 passed); moving roles/repo.md away makes `test_every_agent_table_row_has_a_role_file` fail naming it; deleting the roles/coordinator.md row makes `test_every_role_file_routes_to_exactly_its_own_role` fail naming it.

**Rollback.** Maintainer, in a worktree off main: `git revert <landed commit>`, then land it as usual. No state to restore.
