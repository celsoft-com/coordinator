# CLAUDE.md

Coordinator: a bus and a Web Page for Claude Sessions running in Herdr. Sean works in ordinary Claude Sessions; the bus tracks every one, lets them start and message agents, and the Web Page shows the complete state of everything. [DESIGN.md](DESIGN.md) is the design; this file is the short index.

## Principles

- **Free agents, rigid core.** No built-in roles, hierarchy, or rules about who talks to whom. Agents learn what agent types and message types exist and use them as they see fit. Only the core is fixed: identity, starting and stopping Sessions, message delivery, and the record of what happened.
- **Freedom, with helpful services.** A clean implementation, clear pathways, enablement, and helpful services, but freedom wherever it can be given. A rule in code exists only to prevent corruption, keeping state consistent (one live agent per lane, a holder in its issue's repo, a slug unique in its repo), never to force a way of working.
- **One MCP tool, ever.** The Port has exactly one MCP tool, `send`; every new capability is a new typed Message Type (body and reply as models), never another MCP tool.
- **Everything through the bus.** Starting agents, stopping them, and every message between them go through the bus, which records all of it.
- **The web server is the system.** One process holds the bus, serves the Web Page, talks to Herdr, and runs every background loop. With it down, nothing in the system runs.
- **Agents are fully defined.** Each agent type is one file stating its model, permissions, settings, skills, MCP servers, and files it loads, so an agent runs in exactly that configuration.
- **Agents see only their server's pieces.** A Session the bus starts loads no user-level settings, skills, or plugins (`--setting-sources project,local`): its MCP servers are the Port plus what its Agent Type names, and its skills are the server checkout's `harness/` as a plugin plus the repo's own. Herdr's own Claude hooks are copied into its settings, so Herdr still sees it. Sean's own Sessions keep the user-level skills.
- **Herdr through its API only.** Every Herdr action and event goes through its socket API ([herdr/](src/coordinator/herdr)), never the `herdr` command.
- **No hooks.** This repo has no Claude Code hooks. Sessions Sean starts are ordinary and are seen through Herdr.

## Terms

- **Repo:** a git clone at `<development folder>/repos/<org>/<repo>`, named `org/repo`, the git-workflow skill's layout ([repos.py](src/coordinator/repos.py)). Every agent works in its own worktree of one, `<development folder>/worktrees/<key>/<org>/<repo>` on branch `<key>`, made by Herdr from a workspace open on the repo's default branch (no Claude runs there), and runs in a tab of its own in the worktree's workspace.
- **Parity:** every worktree under `<development folder>/worktrees` is a lane the bus knows with a Herdr space, and every Herdr space on a worktree is one; anything else is adopted (`adopt`) or removed. Claude Code's own worktrees (`<repo>/.claude/worktrees/`, made by subagents and `--worktree`) are outside it and ignored.
- **Lane:** a key, a git branch name such as `web/login`, unique only together with its repo. A **Lane address**, `org/repo@lane`, names one line of work in one repo: its branch, its worktree, and whichever agent is working there now. Messages, issues, and parents name lanes, never Session ids.
- **Session:** one Claude conversation in a Herdr pane, with a unique id (its Claude session UUID). An **Agent** is one the server started, always in a lane; a **User Session** is one Sean started himself in Herdr, which is only watched and never wired, and only while it works in a worktree under `<development folder>/worktrees`; Sean's other Claudes are never recorded. A lane has at most one live agent, and agents come and go in it.
- **Issue:** a piece of work in one repo, `org/repo#slug`, its slug unique in that repo. Anyone opens one in any repo; only a lane of its own repo holds it; a live holder hands it over only when asked and willing; only an explicit close ends it ([issues.py](src/coordinator/system/issues.py)).
- **Agent Type:** a definition in `agents/<name>.md`: TOML front matter between `+++` lines (description, model, permission mode, skills, MCP servers, settings, files) and the text the agent is given at start.
- **Message:** a typed record on the bus, from a lane address (or sean) to a lane address, sean, or the bus itself. Its **Message Type** has a name, a description of when to use it, and a JSON schema for its body.
- **Port:** the stdio MCP server each wired Session runs (`python -m coordinator.port`), with one tool, `send`, through which it does everything on the bus.
- **Wake-Up:** the short `BUS:` line the server types into an idle agent whose lane has unread Messages, through Herdr's `agent.prompt`, which refuses while a Dialog is open; the Session then reads them with `send` type `read`.
- **Sandbox:** a separate bus (own state folder, port, and Herdr session) for work on the bus itself, so tests never touch the live one.

## Layout

Layered by responsibility; each layer uses only the ones below it, and every record is a typed model.

- [herdr/](src/coordinator/herdr): the only code that knows Herdr. `transport.py` (its socket), `api.py` (one typed method per call, typed `Event`s and `Subscription`s), `types.py` (Herdr's own enums), `pane.py`, `service.py` (what the system asks of Herdr: panes, launch, wake, end, watch), `integration.py` (the hooks Herdr installed for Claude).
- [model.py](src/coordinator/model.py) (`Session`, `Message`), [bus.py](src/coordinator/bus.py) (the typed store), [messages.py](src/coordinator/messages.py) (Message Types, each body a pydantic model that is also its schema), [settings.py](src/coordinator/settings.py), [agent_types.py](src/coordinator/agent_types.py), [launch.py](src/coordinator/launch.py) (an agent's files and claude command), [repos.py](src/coordinator/repos.py).
- [system/](src/coordinator/system): the services, one responsibility each: `config`, `catalog`, `launcher`, `lanes` (bringing a known lane back up), `issues`, `messaging` (one handler per Message Type), `waker`, `tracker`; `System` wires them together.
- [web/](src/coordinator/web): `server.py` (the process and its loops), `handlers.py` (the bus API and the Web Page), `view.py`, `page.py`, `auth.py`.
- [port.py](src/coordinator/port.py): the per-Session MCP server, on the `mcp` SDK.
- [agents/](agents): Agent Type definitions. [harness/](harness): Sean's skills (also a plugin, `harness/.claude-plugin`) and Claude config, placed for his own Sessions by the Install Manifest ([install.py](src/coordinator/install.py), [install.toml](install.toml)).
- `tmp/v1/`: live bus state, and `server.log`: every refusal, failed start, and unexpected error, one line each (git-ignored).

## Running

- `mise run serve`: start the live server (run it in its own Herdr pane). Only from the main checkout; a worktree is refused.
- `mise run sandbox`: run this checkout's server on a Sandbox, safe in any worktree beside the live one (see Working in a worktree).
- `mise run claude <org/repo> <lane>`: have the server start an agent for Sean in a lane, as the Web Page's Start agent does.
- `mise run pair`: a one-time code for pairing Sean's phone with the Web Page.
- `mise run install`: apply the Install Manifest.
- `mise run test`: the tests.

mise tasks are for Sean and the system only; agents act on the system only through the Port's `send` tool, except `test` and `sandbox`, which an agent working on this repo runs in its own worktree.

## Permissions

- **The allow list** is `.claude/settings.json` `permissions.allow`; bus-started agents load it too. Sean approves each entry.
- **On it:** `mise run test`.
- **Not on it:** anything else; when auto mode blocks a command needed for the server, stop, say what it was and why, and propose an entry.

## Working in a worktree

- **The live server is not this code.** It runs from the main checkout (`repos/seanodell/coordinator`) on the live bus, its state that checkout's `tmp/v1`. A change made in a worktree reaches it only once it is on `main` and the server restarts; an agent's skills are the server checkout's `harness/` too.
- **Never `mise run serve` here.** `--live` is refused outside the main checkout.
- **To see a change run, `mise run sandbox`.** It serves this worktree's code on a bus of its own and prints JSON: `web` (open it), `pair` (a one-time code to type on that page), `bus`, `development`, and `start_agent` (the command that starts an agent on it). C-c stops it.
  - **State:** this checkout's `tmp/sandbox` (git-ignored); delete it for a fresh bus.
  - **Ports:** any free ones, so sandboxes in several worktrees never collide with each other or the live server (8787, 8788).
  - **Development folder:** pinned to `tmp/sandbox/dev`, made with one scratch repo, `sandbox/demo`, so its agents, worktrees, and cleanup never touch real repos and its tracker never records Sean's Sessions. `--dev DIR` picks another (it must have a `repos` folder); the live bus's own is refused, and the Web Page cannot change it.
  - **Herdr:** its agents open in Sean's Herdr under the scratch repo's workspace; `--herdr-socket` sends them to a separate Herdr session instead.
  - **Starting an agent on it:** the page's Start agent, or the printed `start_agent` command (`mise run claude sandbox/demo <lane> --bus-port <its bus port>`).

## Code conventions

- **Python:** well-known libraries are welcome (pydantic, the `mcp` SDK, `httpx`); pytest and Playwright for tests.
- **Strong types and SOLID:** every record is a typed model and every name an enum; each module has one responsibility; no logic is written twice.
- **Use libraries:** never hand-code what a standard library does better.
- **Design:** follow the `codebase-design` skill: deep modules, small interfaces.
- **Tests as you go:** write a test with each change, and while working run only the tests you just wrote.
- **Tests:** every Web Page behavior is tested in real Google Chrome through Playwright ([tests/test_page.py](tests/test_page.py)) against a real server loaded with realistic bus state, not only by string checks on rendered HTML.
- **Isolation:** tests and sandboxes never touch `tmp/bus/`; the server refuses the live state folder unless started with `--live`.
- **Commits:** commit each finished change as you go, without asking.
- **Tools:** pin tool versions in `mise.toml`; write automation as mise file tasks under `mise-tasks/`. Never run `mise exec`.
- **No auto memory:** lessons go in this file, DESIGN.md, or a skill.
