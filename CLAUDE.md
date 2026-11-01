# CLAUDE.md

Coordinator: a bus and a Web Page for Claude Sessions running in Herdr. Sean works in ordinary Claude Sessions; the bus tracks every one, lets them start and message agents, and the Web Page shows the complete state of everything. [DESIGN.md](DESIGN.md) is the design; this file is the short index.

## Principles

- **Free agents, rigid core.** No built-in roles, hierarchy, or rules about who talks to whom. Agents learn what agent types and message types exist and use them as they see fit. Only the core is fixed: identity, starting and stopping Sessions, message delivery, and the record of what happened.
- **Everything through the bus.** Starting agents, stopping them, and every message between them go through the bus, which records all of it.
- **The web server is the system.** One process holds the bus, serves the Web Page, talks to Herdr, and runs every background loop. With it down, nothing in the system runs.
- **Agents are fully defined.** Each agent type is one file stating its model, permissions, settings, skills, MCP servers, and files it loads, so an agent runs in exactly that configuration.
- **Herdr through its API only.** Every Herdr action and event goes through its socket API ([herdr.py](src/coordinator/herdr.py)), never the `herdr` command.
- **No hooks.** This repo has no Claude Code hooks. Sessions Sean starts are ordinary and are seen through Herdr.

## Terms

- **Repo:** a git clone at `<development folder>/repos/<org>/<repo>`, named `org/repo`, the git-workflow skill's layout; agents start only in one ([repos.py](src/coordinator/repos.py)).
- **Session:** one Claude conversation in a Herdr pane. A **User Session** is one Sean started himself; an **Agent** is one the bus started.
- **Agent Type:** a definition in `agents/<name>.md`: TOML front matter between `+++` lines (description, model, permission mode, skills, MCP servers, settings, files) and the text the agent is given at start.
- **Message:** a typed record on the bus, from one Session to another or to the bus itself. Its **Message Type** has a name, a description of when to use it, and a JSON schema for its body.
- **Port:** the stdio MCP server each wired Session runs (`python -m coordinator.port`), with one tool, `send`, through which it does everything on the bus.
- **Wake-Up:** the short `BUS:` line the server types into an idle wired Session with unread Messages, through Herdr's `agent.prompt`, which refuses while a Dialog is open; the Session then reads them with `send` type `read`.
- **Sandbox:** a separate bus (own state folder, port, and Herdr session) for work on the bus itself, so tests never touch the live one.

## Layout

- [src/coordinator/](src/coordinator): the package. `server.py` (the one process), `bus.py` (state), `herdr.py` (Herdr's socket API and events), `agents.py` (Agent Types and launching), `port.py` (the per-Session MCP server, on the `mcp` SDK), `messages.py` (Message Types), `web.py` (the Web Page).
- [agents/](agents): Agent Type definitions.
- [harness/](harness) and [install.toml](install.toml): Sean's skills and Claude config, placed by the Install Manifest ([install.py](src/coordinator/install.py)).
- `tmp/bus/`: live bus state (git-ignored).

## Running

- `mise run serve`: start the server (run it in its own Herdr pane).
- `mise run claude [type]`: start a Session wired to the bus in the current pane, as Agent Type `type` (default `free`).
- `mise run pair`: a one-time code for pairing Sean's phone with the Web Page.
- `mise run install`: apply the Install Manifest.
- `mise run test`: the tests.

mise tasks are for Sean and the system only; agents act on the system only through the Port's `send` tool.

## Code conventions

- **Python:** well-known libraries are welcome (`jsonschema`, the `mcp` SDK, `httpx`); pytest and Playwright for tests.
- **Use libraries:** never hand-code what a standard library does better.
- **Design:** follow the `codebase-design` skill: deep modules, small interfaces.
- **Tests as you go:** write a test with each change, and while working run only the tests you just wrote.
- **Tests:** every Web Page behavior is tested in real Google Chrome through Playwright ([tests/test_page.py](tests/test_page.py)) against a real server loaded with realistic bus state, not only by string checks on rendered HTML.
- **Isolation:** tests and sandboxes never touch `tmp/bus/`; the server refuses the live state folder unless started with `--live`.
- **Commits:** commit each finished change as you go, without asking.
- **Tools:** pin tool versions in `mise.toml`; write automation as mise file tasks under `mise-tasks/`. Never run `mise exec`.
- **No auto memory:** lessons go in this file, DESIGN.md, or a skill.
