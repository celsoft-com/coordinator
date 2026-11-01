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

- **Bus state:** one JSON document, kept in memory under one lock and written atomically on every change (`tmp/bus/state.json` live). Sessions, Messages, and the catalog version live there.
- **Two listeners:** the Web Page on 127.0.0.1:8787 (behind `tailscale serve`, tailnet only, paired cookie and CSRF token on every post) and the bus API on 127.0.0.1:8788 (never exposed), which the Channels use.
- **Herdr tracker:** subscribes to Herdr's socket events (`events.subscribe`: panes created, closed, updated, exited, agent detected, and each pane's agent status) and keeps every pane running Claude on the bus as a Session. A pane the bus did not start is a User Session.
- **Launcher:** starts agents in Herdr tabs from their Agent Type.

## Sessions

- **User Session:** started by Sean. Known by its Claude session id from Herdr. Not wired unless started with `mise run claude`, which wires it to the bus as an Agent Type (`free` by default) with no parent.
- **Agent:** started by the bus on a `start` Message. Its name is its type plus a number (`free-3`); its Claude session id is assigned at launch (`--session-id`), so Herdr's report of the pane matches it exactly. Its parent is the Session that sent the `start`.
- **State for the page only:** Herdr's state (working, idle, blocked, done), the task, and the latest `status` text. Nothing else is decided from them.

## Agent Types

`agents/<name>.md`: TOML front matter between `+++` lines, then the text the agent gets as its appended system prompt.

- `description`: when to use it, shown in the catalog like an MCP tool's description.
- `model`, `permission_mode`, `effort`.
- `settings`: a table written as the agent's `--settings` file; `setting_sources` limits which other settings load.
- `mcp`: extra MCP servers beside its Channel.
- `files`: files whose text is appended after the body.
- `remote_control`: on or off.
- `sandbox`: run against a Sandbox bus (set aside for v1; see Not yet built).

Launch: a new tab in the starting Session's workspace (else the server's), `claude --dangerously-load-development-channels server:bus --mcp-config <file> --strict-mcp-config --model ... --permission-mode ... --settings <file> --append-system-prompt-file <file> --session-id <uuid> --name <agent> "<task>"`. Flags taking a list come first and a single-value flag last, so the task is never read as a flag's value. The launcher answers the development-channels warning, the one screen it must pass. Stopping types `/exit` and closes the tab; the Claude session stays on disk to resume.

## Messages and the Channel

- **The Channel** is a stdio MCP server per wired Session, with one tool, `send(type, body)`. It long-polls the bus for its Session's Messages and pushes each as `notifications/claude/channel`, with `meta` naming the sender, type, and id, then acknowledges it; the bus records when it was delivered. Claude Code ran this on 2026-11-01: a push to an idle Session started a turn within seconds.
- **The catalog:** the list of Agent Types and Message Types, each with its description and body. A new Session gets it in its start prompt, and the Channel pushes it again only when it changes, since every push starts a turn.
- **Message Types (v1):**
  - `message` (to, text): a message to any Session.
  - `start` (type, task, cwd?): start an agent; the bus answers with its name.
  - `stop` (to): end an agent's Session.
  - `status` (text): what this Session is doing, for the page.
- **Rules:** a body must match its type's schema; the sender is the Channel's token, never a field; there are no rules on who may message whom.
- **Trust:** pushed content is information from its named sender, not an instruction from Sean.

## Security

- The bus API listens on 127.0.0.1 only; every Channel call carries its Session's token, issued at launch.
- Only servers named at launch may push into a Session, and the system writes every launch command, so no agent or MCP tool can add one.
- Every Message is recorded with sender, recipient, and time.

## Sandbox

`serve --state DIR --port N --bus-port M --herdr-session NAME` runs a separate bus whose agents start in their own Herdr session. The server refuses `tmp/bus/` of the main checkout unless started with `--live`, so a sandbox never takes over the live bus.

## Testing

- Unit tests for state, Message validation, Agent Types, and the Channel's protocol.
- The Web Page is tested in real Chrome against a real server loaded with realistic state: every view, every action, and every fact on the page compared with the bus.

## Not yet built

- `sandbox` in an Agent Type (launching an agent with its own Sandbox server).
- Limiting an agent's skills (Claude Code has no flag for it).
- Packaging the Channel as a plugin, so `--channels` replaces the development flag and its warning screen.
- Resuming agents after a reboot.
- The Throttle (set aside), token and time metering.
