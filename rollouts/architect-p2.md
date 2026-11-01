# Rollout Plan: architect p2

Sean opens the Architect by Remote Control as `architect`; it rereads the Design Document (DESIGN.md) at every start, resume, and compaction, and the Guard lets it edit nothing else.

## What it does to the live system

- **Agent Table.** A new row `architect` (opus, Remote Control on, name `architect`); `launch.role_of` maps role `architect` to it.
- **CLI.** `coord architect start` starts the one long design Session in the main checkout (a tab in the Overwatcher's workspace through `setup.space`), enlisted on the Architect page's Roster as `architect`, briefed with `roles/architect.md`, with the bus MCP tools; it says `running` if one is live and resumes the saved Session in its pane when the Reaper or `architect stop` left it at a shell. `coord architect stop` exits it cleanly and keeps it on the Roster. `coord architect save "<what changed>"` commits DESIGN.md alone on main (`docs(design): ...`), pushes main, and logs `design-saved` on the Architect page.
- **Settings and recall.** The Architect's `--settings` file sets `COORD_ROLE=architect`; every Session on the Architect page gets the Design Document (or a line saying there is none yet) at start and resume, and with its brief after compaction (`recall.py`).
- **Role hook.** `COORD_ROLE=architect` writes role `architect` and a keep file and exits before the Overwatcher branch; a bare restore whose Session the bus knows as the Architect's gets the same (`bus owner` now returns `{"role": "architect"}` for it). Other roles are unchanged.
- **Guard.** Role `architect` may edit only `<main checkout>/DESIGN.md`; Bash only `mise run coord -- --architect report|hold|decide|note|resolve|journal`, `architect save`, `doing`, `plan list|check`, `efforts`, `link`, or a single read-only command; Skill only design skills; Artifact as a Planner.
- **Landing.** A dirty live checkout is now refused naming the files; when the only one is DESIGN.md it says the Architect has unsaved edits to save with `coord architect save`. `routing.FILE_RULES` tells the Architect about `roles/architect.md`, CLAUDE.md, GLOSSARY.md, and `harness/skills/*`.
- **Docs.** CLAUDE.md, GLOSSARY.md (Architect Agent, Design Document), and the overwatch skill describe it. DESIGN.md is not created; its first version is piece p3, the Architect's own work.

## Live state migration

None: no stored state changes shape. The bus gains an `architect` agent record and the Architect page a Roster member only when `architect start` runs.

Dry run of the one changed bus op (`owner`) on a copy, run twice:

1. Copied only `tmp/bus/state.json` from the main checkout to `<scratchpad>/dryrun/bus/` (no `server.json`, so no call can reach the live server on 8788).
2. From the worktree: `env -u COORD_AGENT_ID -u COORD_AGENT_TOKEN COORD_BUS_DIR=<scratchpad>/dryrun/bus PYTHONPATH=src .venv/bin/python -c ...`, asserting `bus.DIR` was the copy with no `server.json`, then called `owner` for the current Session of every agent on the copy (13) and hashed the state file before and after.
3. Both runs: no Session resolved to the Architect (none exists yet), every other answer is unchanged by construction (the new branch runs only after the Effort and Plan checks), and the state file was byte for byte unchanged.

## Bring-up after Landing (run from the main checkout)

The Overwatcher runs the land command; the Maintainer runs every other step, and no agent runs a step named for another.

1. **Land (Overwatcher).** `mise run coord -- --maintenance architect land architect-p2`.
2. **Bus server and web server (Maintainer).** The bus's `owner` op and the routing rules run in the web server process: `mise -C <main checkout> run coord -- web stop` then `mise -C <main checkout> run coord -- web start`.
3. **Hooks (nobody).** The role hook, Guard, and settings are read fresh by every Session, so they apply at once; no running agent needs a restart. Landing tells each running agent to re-read CLAUDE.md, GLOSSARY.md, and the Overwatcher its skill.
4. **Start the Architect (Maintainer).** `mise -C <main checkout> run coord -- architect start`. Expect `{"spawned":"architect","pane":"<pane>","cwd":"<main checkout>",...}`.
5. **Check it (Maintainer).**
   - `mise -C <main checkout> run coord -- where` lists `architect` with role `architect`, Effort `architect:`, lead `overwatch`, cwd the main checkout, and `starting` or `running`.
   - `cat <main checkout>/tmp/hooks/<its session>.role` reads `architect` (its Session is on the `where` line), and `tmp/keep/<its session>.role` exists.
   - `mise -C <main checkout> run coord -- --architect link` opens the Architect page, whose chip now shows the `architect` pane's Herdr state.
   - Its launch facts on the bus show model opus and Remote Control `architect` (`mise -C <main checkout> run coord -- status` or its card on the Web Page).
6. **Sean (no step).** Sean opens `architect` from the Claude app under Remote Control; nothing is asked of him to bring it up.

## How it was tested without live state

- `mise run test` (442 passed, after rebasing onto main): every test runs on a private bus with Herdr faked (`tests/conftest.py`).
- `tests/test_architect_agent.py`: the Agent Table row and its flags; the settings file carries `COORD_ROLE=architect`; the start hook gives the Design Document to Architect Sessions (also before it is on the Roster) and not to others, and compaction recall gives it with the brief; `architect start` spawns once, reports `running` after, resumes in the same pane when it is at a shell, and `architect stop` exits it and keeps it on the Roster; the Guard allows only DESIGN.md and the listed commands, skills, and artifact actions; the real role hook, run in a temp project, gives role `architect` by env and by a bare restore the bus knows; `architect save` in a temp repo commits DESIGN.md alone, leaves other staged work staged, and refuses with nothing to save; Landing in a temp main checkout names unsaved DESIGN.md edits and lists other dirty files; landed files reach the Architect by `FILE_RULES`.
- `tests/test_launch.py` covers the new row, and `test_every_role_in_the_agent_table_launches_with_the_bus_mcp_tools` now covers role `architect`.

## Rollback

1. **Stop the Architect (Maintainer).** `mise -C <main checkout> run coord -- architect stop`, then `mise -C <main checkout> run coord -- --architect release architect`.
2. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit $(git log --format=%H --grep 'Plan architect, piece p2' main)` (newest first), then `mise run test`; the Overwatcher lands it with `mise run coord -- --maintenance architect land <worker>`.
3. **Servers (Maintainer).** `mise -C <main checkout> run coord -- web stop` then `mise -C <main checkout> run coord -- web start`.
4. **State (Maintainer).** `rm -f <main checkout>/tmp/architect/agents/architect.settings.json <main checkout>/tmp/hooks/<its session>.role <main checkout>/tmp/keep/<its session>.role`. Its `architect` record left on the bus is `released` and read by nothing once the code is reverted. A DESIGN.md already saved on main stays as a plain file.
