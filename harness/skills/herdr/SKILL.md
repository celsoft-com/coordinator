---
name: herdr
description: "Control or configure Herdr, a terminal multiplexer for coding agents: panes, tabs, workspaces, popups, keybindings, and driving another agent. Use when the user mentions Herdr by name, or asks to inspect or control a pane, tab, workspace, or agent. Do not use merely because a task could benefit from a background terminal or parallel work."
---

# Herdr

Herdr is young and moves fast, so **nothing here is a substitute for the installed binary
and the live docs**. This skill exists to point you at both and to record the traps that the
generated guide does not mention. Treat every command name, flag, and config key below as
something to re-verify, never as settled.

## Gate: are you inside Herdr?

```bash
test "${HERDR_ENV:-}" = 1
```

If that fails, say you are not running inside Herdr and stop. Do not inspect or control a
session from outside it. This is a silent-correctness check, not a preflight: a control
command aimed at someone else's session does the wrong thing without erroring.

## Read the generated guide first

The installed binary ships its own full operating guide. Print it and follow it:

```bash
herdr --skill
```

That is the authority for panes, tabs, workspaces, IDs, agent lifecycle states, starting and
prompting agents, reading output, and the safety rules. Do not paraphrase it from memory.

## Online documentation

Herdr's docs are versioned with the binary. Check the running version first, then read the
docs for it:

```bash
herdr status
```

- **<https://herdr.dev/llms.txt>:** the doc index, written for agents. Start here when
  diagnosing a problem; it names the page to read next.
- **<https://herdr.dev/agent-guide.md>:** for helping a human understand or set up Herdr for
  the first time.
- **<https://herdr.dev>:** the human docs. The configuration, CLI reference, and plugins
  pages are the ones worth reading in full.
- The upstream repo carries the same pages as source under
  `docs/next/website/src/content/docs/`, and a machine-readable
  `docs/next/website/src/data/config-reference.json` listing every canonical config key.

## Discovery, in order of authority

1. **The binary.** Print a command group bare to see its syntax: `herdr pane`, `herdr tab`,
   `herdr plugin`. Never run bare `herdr` for discovery, it launches or attaches the TUI, and
   never probe a mutating subcommand by omitting arguments, since commands like
   `herdr workspace create` are valid with defaults and will execute.
2. **The socket API schema.** `herdr api schema --json` is definitive for method names and
   parameter shapes, and it covers methods the CLI does not expose.
3. **`herdr config check`** validates `config.toml` and names unknown keys, which is the
   fastest way to find out whether a config field you are about to write exists at all.

## Traps the generated guide does not cover

Each of these cost real time to find. Re-verify them against the installed version.

- **`herdr pane focus` only takes a direction** (`--direction left|right|up|down`). Focusing a
  specific pane by id is not in the CLI; it is the socket API's `pane.focus`, taking
  `{"pane_id": "..."}`. Reach for the API whenever a CLI verb looks unaccountably limited.
- **The CLI can lag the API.** `herdr plugin pane open --placement` omits `popup` even though
  the API's placement enum is `overlay, popup, split, tab, zoomed`. Check the schema before
  concluding something is impossible.
- **A popup is not a pane.** Upstream: a popup is "a session-modal terminal popup without
  changing the tiled layout" and popups "do not have pane IDs and do not participate in pane
  lifecycle events". It is absent from `pane list`, gets no `HERDR_PANE_ID`, and
  `pane current --current` from inside one reports the *launching* pane. So a popup cannot be
  renamed, and an OSC title escape has nothing to attach to.
- **To name a floating window, use a plugin pane.** A manifest `[[panes]]` entry requires a
  `title` and renders it on the border; `placement = "popup"` keeps the floating look and the
  cell/percentage sizing. `overlay`, the plugin default, is a real pane with an id but renders
  as a temporary zoom over the active pane.
- **A popup is modal, so it restores focus when it closes.** Focusing another pane from inside
  a popup gets undone on exit. Re-assert from a detached process a moment later.
- **Popup and `type = "shell"` commands get `HERDR_ACTIVE_*`, not `HERDR_*`**:
  `HERDR_ACTIVE_WORKSPACE_ID`, `HERDR_ACTIVE_TAB_ID`, `HERDR_ACTIVE_PANE_ID`, and
  `HERDR_ACTIVE_PANE_CWD`, describing the pane focused when the command fired. The plain
  `HERDR_PANE_ID` form is only set inside managed panes.
- **Test whether a pane is free before typing into it.** `herdr pane process-info` reports
  `shell_pid` and `foreground_process_group_id`. Equal means the shell is at its prompt;
  unequal means nvim, a server, or a test run owns the terminal. Combine that with skipping
  panes that have an `agent` field.
- **`pane send-text` types without running**; `pane run` sends the text and Enter together.
  Use `send-text` plus a focus call when the user should confirm the command themselves.
- **`herdr plugin link` needs a running server.** Anything that links a plugin from a
  provisioning script will fail if it runs before Herdr starts, so make the consumer relink
  on failure rather than trusting the one-shot.
- **A `--remote` attach uses the client's keybindings by default.** `--remote-keybindings`
  defaults to `local`, so editing the server host's `config.toml` changes nothing for keys and
  `herdr server reload-config` will not help. The binding has to exist in the client's config,
  or the attach must pass `--remote-keybindings server`.
- **Diagnosing a dead binding:** `herdr config check` first, then
  `ps -eo command | grep herdr`. If that shows only `remote-client-bridge` and `server`, every
  keypress is being decided on another machine.
- **Opening a workspace at a path that is a linked `git worktree` needs `herdr worktree
  open`, not `herdr workspace create --cwd`.** Only `worktree open`/`worktree create` record
  the link back to the source repo (`open_workspace_id` in `herdr worktree list`, and the
  `worktree` field in `herdr workspace list`), which is what the space view uses to nest a
  worktree under its main checkout instead of showing it as an unrelated top-level entry. A
  plain `workspace create --cwd <worktree-path>` opens a perfectly working pane at that path
  but leaves the link unset: same git worktree on disk, wrong tree in the UI. Use
  `herdr worktree open --cwd <source-repo-path> --path <worktree-path> [--label TEXT]
  [--focus|--no-focus]`; `--cwd` names the *source* checkout, `--path` the worktree. Fixing an
  already-open mismatched workspace means closing it and reopening it this way: there is no
  in-place retag.

## Idle Claude reaper

The Reaper lives in the coordinator repo at `harness/jobs/reaper/claude-reaper`: it exits Claude
sessions in Herdr panes that have sat at the prompt for an hour, so idle sessions stop holding
memory. The coordinator's Install Manifest runs it as one long-lived process at background
priority (the `com.seanodell.claude-reaper` LaunchAgent), never under an agent's Monitor; a pid lock in
`~/.local/state/claude-reaper/pid` makes a second copy exit.

- **Idle** means Herdr reports `idle` or `done`, the agent's `state_change_seq` has not moved,
  and the session transcript under `~/.claude/projects/` has not been written for
  `idle_minutes`, so a reaper restart does not reset the clock.
- **Never reaped:** working or blocked sessions; a Claude process with child processes; a
  footer showing background tasks or shells; a process whose environment has `COORD_EFFORT`
  or `COORD_ROLE`; a session with a `<session-id>.role` file in any of `protect_dirs`.
- **Reaping** sends `/exit`, waits for the shell prompt, and makes sure the
  `claude --resume <id>` line is on screen.
- **Config** in `harness/jobs/reaper/config.json` in the coordinator repo (`CLAUDE_REAPER_CONFIG`): `idle_minutes`, `poll_seconds`,
  `protect_dirs`. Every action is logged to `~/.local/state/claude-reaper/log`.
- **Check it** by running `harness/jobs/reaper/claude-reaper --once --dry-run` from the
  coordinator repo's main checkout, which logs what it would keep
  and reap without touching anything.
