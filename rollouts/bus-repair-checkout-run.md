# Rollout Plan: bus-repair, piece checkout-run

One way to start a checkout's own code or tools, `checkout.run(path, argv)`, with its environment built from a clean base, used by every process a Landing, a ready_check, or a committer change starts (Landing design review, finding 4; FAILURES.md, 2026-11-01, tests run during a Landing wrote into live state).

## What it does to the live system

- **[checkout.py](../src/coordinator/checkout.py) (new):** `run(path, argv, input=, extra=, new_session=)` runs argv in path with output captured as text; its environment is only `BASE` (HOME, USER, LOGNAME, SHELL, TERM, TMPDIR, LANG, SSH_AUTH_SOCK), every `LC_*` and `XDG_*`, PATH without any entry inside the main checkout, inside path, or in a virtualenv (a `pyvenv.cfg` beside it), plus `extra`. A path that is no directory returns exit 128, as `git -C` did, so each caller's refusal is unchanged.
- **[system.py](../src/coordinator/system.py):** `git`, `approved`, `rebase`, `commits_of`, `ancestor`, `run_install`, and `push` run through it; `own_code_env` and `NOT_INHERITED` are gone.
- **[landings.py](../src/coordinator/landings.py):** the tested phase's `mise trust` and `mise run test` run through it.
- **[committer.py](../src/coordinator/committer.py):** `in_child` starts its own `python -m coordinator.committer` through it, passing only `COORD_COMMITTER`, `PYTHONPATH` on this code, `COORD_BUS_DIR` when set (a test's sandbox), and every `HERDR_*` (Herdr's connection, for retiring the worker); nothing it passes reaches a process it starts, since those go through `checkout.run` too.
- **[architect.py](../src/coordinator/architect.py), [roles.py](../src/coordinator/roles.py), [repair.py](../src/coordinator/repair.py):** their git calls (architect save, set-aside, role save, retire's branch check, ready_approve's head check) run through it.
- **[mise-tasks/test](../mise-tasks/test):** comment only; its `unset PYTHONPATH VIRTUAL_ENV` stays for runs from a shell.
- **Diagram Debt:** repair.py is a bus file (`routing.BUS_FILES`), so this land records a debt.
- **Docs:** CLAUDE.md (Landing bullet), FAILURES.md.

## Guards kept

Not a moved job. Every refusal the callers made still applies: git's nonzero exits still raise `LandError`, `SaveError`, or the role save's error with the same text; the committer child's parent check (`COORD_COMMITTER` equal to its parent pid) still runs.

## Live state migration

None: no bus or file state changes shape.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Approve (Maintainer, needs `mcp__bus__ready_approve`).** `mcp__bus__ready_approve` with agent `bus-repair-checkout-run` and `head` the head the ready-to-land names.
2. **Land (Overwatcher, needs `mcp__bus__land`).** `mcp__bus__land` with agent `bus-repair-checkout-run` and effort `maintenance:bus-repair`. This land itself runs on the server's old `in_child`; its child imports main's old code.
3. **Restart the web server (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run coord -- web restart`. The server's `in_child` and every server-side git call use `checkout.run` only after this. No MCP tool changes, so no Session needs anything.
4. **Check the clean environment live (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run test -q tests/test_checkout.py` passes (conftest's private bus; nothing live touched).
5. **Check the next land (Maintainer, needs `mcp__bus__run_list`).** On the next Landing after this one, `mcp__bus__run_list` with `live` shows its step as its Landing's phase only, never a fake land's step such as "waiting on the main lock"; and its result has `push.pushed` (git push over SSH from the clean environment).

## How it was tested without live state

- `mise run test` on conftest's private bus: 928 pass.
- tests/test_checkout.py: with `COORD_RUN_STEPS`, `COORD_BUS_DIR`, `COORD_COMMITTER`, `COORD_AGENT_TOKEN`, `PYTHONPATH`, `VIRTUAL_ENV`, `MISE_PROJECT_ROOT`, a sentinel, and PATH entries naming a fake main checkout and a virtualenv set in the parent, a real process run in a worktree sees no `COORD_*` key and no value naming the main checkout; only `extra` crosses; the tested phase's `mise trust` and `mise run test` see none of it; the committer's process gets exactly its own needs; a removed checkout fails with 128; and no Landing, ready_check, or committer module calls `subprocess` directly.
- From this worktree's Session, `checkout.run` on this worktree ran `mise trust -q`, `mise run test -q tests/test_checkout.py tests/test_own_code.py`, and `git ls-remote origin main` (SSH to GitHub), each exit 0, so mise, uv, the tests, and SSH auth work from the clean environment. Unchecked: `git push` itself (a worker never pushes) and a run from inside the web server's Herdr pane; step 5 checks both on the next land.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN log --oneline` to find this piece's commits by subject (`one way to start a checkout's own code or tools`, and the docs commit), `git -C $MAIN revert --no-edit <them, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back.
