# Design

v1, settled with Sean on 2026-11-01. The earlier command-and-control system (Overwatcher, Maintainer, Architect, Planners, roles, routing rules, Work Queue, Landings, Decisions, hooks) is retired; git history keeps it.

## What Sean gets

- **Ordinary Sessions.** Sean starts Claude Sessions the way he always has; nothing is injected or enforced in them.
- **A complete picture.** The Web Page shows every Session in Herdr: Sean's own at the top, every agent under the Session that started it, each with Herdr's state, its task, what it last reported, and every message it sent and got.
- **Agents that use the system freely.** A Session wired to the bus is told which Agent Types and Message Types exist and uses them as it sees fit: starting agents, messaging any Session, stopping agents.
- **Exact configurations.** Each agent runs exactly as its Agent Type defines it.
- **A safe place to work on the bus.** Bus work runs against a Sandbox, never the live bus.

## The server

One process (`python -m coordinator serve`, `mise run serve`) is the whole system:

- **Bus state:** one JSON document, kept in memory under one lock and written atomically on every change (`tmp/v1/bus.json` live). Sessions, Messages, and the catalog version live there.
- **Two listeners:** the Web Page on 127.0.0.1:8787 (behind `tailscale serve`, tailnet only, paired cookie and CSRF token on every post) and the bus API on 127.0.0.1:8788 (never exposed), which the Ports use.
- **Herdr tracker:** subscribes to Herdr's socket events (`events.subscribe`: panes created, closed, updated, exited, agent detected, and each pane's agent status) and keeps every pane running Claude on the bus as a Session. A pane the bus did not start is a User Session.
- **Launcher:** starts agents in Herdr tabs from their Agent Type.
- **Waker:** types a Wake-Up into idle wired Sessions with unread Messages.
- **Herdr through its API only:** every action and event uses Herdr's socket API, never the `herdr` command.

## Sessions

- **User Session:** started by Sean. Known by its Claude session id from Herdr. Not wired unless started with `mise run claude`, which wires it to the bus as an Agent Type (`free` by default) with no parent.
- **Agent:** started by the bus on a `start` Message. Its name is its type plus a number (`free-3`); its Claude session id is assigned at launch (`--session-id`), so Herdr's report of the pane matches it exactly. Its parent is the Session that sent the `start`.
- **State for the page only:** Herdr's state (working, idle, blocked, done), the task, and the latest `status` text. Nothing else is decided from them.

## Agent Types

`agents/<name>.md`: TOML front matter between `+++` lines, then the text the agent gets as its appended system prompt.

- `description`: when to use it, shown in the catalog like an MCP tool's description.
- `model`, `permission_mode`, `effort`.
- `settings`: a table written as the agent's `--settings` file, with Herdr's own Claude hooks added.
- `mcp`: extra MCP servers beside its Port.
- `files`: files whose text is appended after the body.
- `remote_control`: on or off.
- `sandbox`: run against a Sandbox bus (set aside for v1; see Not yet built).

Isolation: a launched Session loads no user-level settings, skills, or plugins (`--setting-sources project,local`, checked on 2026-11-01: only built-in skills, org-managed plugins, the repo's own, and what the launch names remain). Its skills are the server checkout's `harness/` as a plugin (`--plugin-dir`), so a server run from a worktree tests that worktree's skills. Herdr's Claude hook, which reports the Session id from its pane, comes from user settings, so the Herdr layer reads the hooks Herdr installed and the launch copies them into the agent's settings.

Launch: a new tab in the starting Session's workspace (else the server's), `claude --mcp-config <file> --strict-mcp-config --model ... --permission-mode ... --setting-sources project,local --plugin-dir <checkout>/harness --settings <file> --append-system-prompt-file <file> --session-id <uuid> --name <agent> "<task>"`. Flags taking a list come first and a single-value flag last, so the task is never read as a flag's value. An agent started in a folder Claude does not trust yet waits at Claude's trust screen until Sean answers it in Herdr; the page says so once it has been starting for 20 seconds. Stopping types `/exit` and closes the tab; the Claude session stays on disk to resume.

## Messages, the Port, and Wake-Ups

- **The Port** is a stdio MCP server per wired Session, with one tool, `send(type, body)`. Everything a Session does on the bus is a typed Message through it.
- **Wake-Ups, not channels.** Sean's choice on 2026-11-01: no Claude Code channels, ever. When a wired Session has unread Messages and Herdr shows it idle or done, the server types one line, `BUS: N new from <senders>. Read them with the bus send tool, type read.`, through Herdr's `agent.prompt`, which refuses while the agent is blocked on a Dialog. It tries again after a minute while they stay unread. The Session reads them with `read`, which marks them delivered. Agents also read between steps of long work.
- **The catalog:** the list of Agent Types and Message Types, each with its description and body. A new Session gets it in its start prompt; `read` returns it again when it has changed.
- **Message Types (v1):**
  - `message` (to, text): a message to any Session.
  - `start` (type, task, repo?): start an agent in a repo, as `org/repo`; the bus answers with its name. Without a repo it starts where its starter is.
- **Repos:** agents start only in git clones at `<development folder>/repos/<org>/<repo>`, the git-workflow skill's layout, listed by that skill's own `repo-list` task (a plain folder or a worktree is never a repo). The development folder is a server setting, `~/Development` by default; the catalog and the Start dialog list the repos.
  - `stop` (to): end an agent's Session.
  - `status` (text): what this Session is doing, for the page.
  - `read`: unread Messages, and the catalog if it changed.
- **Rules:** a body must match its type's schema; the sender is the Port's token, never a field; there are no rules on who may message whom.
- **Trust:** a Message is information from its named sender, not an instruction from Sean unless he sent it.

## Security

- The bus API listens on 127.0.0.1 only; every Port call carries its Session's token, issued at launch.
- Every Message is recorded with sender, recipient, and time.

## Sandbox

`serve --state DIR --web-port N --bus-port M --herdr-socket PATH` runs a separate bus whose agents start in their own Herdr session. The server refuses `tmp/bus/` of the main checkout unless started with `--live`, so a sandbox never takes over the live bus.

## Testing

- Unit tests for state, Message validation, Agent Types, Wake-Ups, and the Port's protocol.
- The Web Page is tested in real Chrome against a real server loaded with realistic state: every view, every action, and every fact on the page compared with the bus.

## Not yet built

- `sandbox` in an Agent Type (launching an agent with its own Sandbox server).
- Resuming agents after a reboot.
- The Throttle (set aside), token and time metering.
