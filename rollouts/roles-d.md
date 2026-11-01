# Rollout Plan: roles, piece D (DESIGN.md gap 12)

**What it does to the live system.** The Web Page gets a Roles view where Sean edits and saves any role file; a save lands on main through the one committer and tells every running agent of that role to reread it.

- **Roles view.** A sidebar item Roles (`#roles`) lists every `roles/*.md`, each naming the roles that reread it (from `routing.FILE_RULES`). Each opens its own editor page, `GET /roles/<name>`, so the polled `/state` never carries the files' text.
- **Save.** `POST /roles/<name>` (cookie, CSRF token, Origin, as every page answer; body up to `web.ROLE_BODY`, 256 KB, only on this path) runs `roles.save`: the committer's new change kind `role-save` (`roles.commit`, under the main lock, waiting 30 seconds for a Landing) writes and commits that file alone on main as `docs(roles): <name>: <what changed>`, then pushes. It is refused, with main untouched, when the file changed on main since Sean opened it (its digest), has uncommitted edits on main, is unchanged, or is empty; the editor then shows again with Sean's text and why.
- **Notice.** After a save the bus `publish`es a `files` change for that file, so `routing.FILE_RULES` tells every running agent of that role, and only them, `Your role was updated.` and `Re-read now: roles/<name>.` A Landing that changes a role file now carries the same line.
- **Events.** `web=role-saved` or `web=role-refused` in `tmp/web/events.log`.
- **Bus files.** `committer.py` and `routing.py` change, so this Landing records Diagram Debt.

**Guards kept.** Every check the committer makes for its other changes applies (one change at a time under `mainlock.hold`, a process of its own, nothing with the server down); posts keep host, Origin, pairing cookie, and CSRF checks; `MAX_BODY` (16 KB) still holds for every other path.

**State migration.** None: no bus state or `tmp/` file changes shape.

**Bring-up.**

1. Overwatcher: `land` with `effort maintenance:roles`, `agent roles-d`, `head <approved head>`.
2. Maintainer: `mcp__bus__run_list` with `live: true`, wait until no run is live, then `mise run coord -- web restart` from the main checkout, so the server serves the Roles view and the new committer kind (no bus MCP tool changes).
3. Maintainer: `mise run coord -- web follow --seconds 20` shows the server back up with no error line.
4. Maintainer: check the page from the main checkout without saving anything: `curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: <tailnet name>' http://127.0.0.1:8787/roles/repo.md` answers 303 (unpaired goes to /pair), proving the route is served (unchecked from a worker Session, which may not touch the live server).
5. Maintainer: ask Sean through the Overwatcher to open Roles on his phone; his first real save is the live check: `git -C <main checkout> log -1 --format=%s` reads `docs(roles): <name>: ...`, `git -C <main checkout> status --porcelain` is clean, and `tmp/web/events.log` has `web=role-saved` naming who was told.
6. Maintainer: `mcp__bus__failures` shows nothing new, and `mcp__bus__diagram_debt` lists the debt for `committer.py` and `routing.py`.

**Tested without live state.** `mise run test` in the worktree. tests/test_role_save.py runs every save against a temp git repo as main (committer in the test's process, test bus): a save commits that file alone with the cleaned message and CRLF turned to LF, tells only the running coordinator; a moved, dirty, unchanged, empty, or unknown file is refused with main and every Inbox untouched; a save waits on the main lock and is refused naming the Landing holding it; the page lists the files without their text, the editor needs a paired cookie, the save refuses a missing CSRF token, cookie, or Origin and an unknown file, a whole 60 KB file saves, and a refused save keeps Sean's text; the editor lays out in Chrome at 390px with no overflow. tests/test_web.py checks the new section order. Nothing ran against the live bus or the main checkout.

**Rollback.** Maintainer, in a worktree off main: `git revert --no-edit <the landed hashes, newest first>`, land it as usual, then `mise run coord -- web restart` as in step 2. Role saves made in between are ordinary commits on main and stay; revert one with `git revert` in a worktree and land it if Sean wants it undone.
