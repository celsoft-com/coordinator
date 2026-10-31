# Saved from dotfiles

Every file removed from the dotfiles repo when it stopped owning Claude Code and Herdr config,
copied unchanged from dotfiles commit `188b1a2`. Paths are relative to the dotfiles repo root,
and `home/` is the chezmoi source root, so names still carry chezmoi's `dot_`, `executable_`,
`private_` and `run_onchange_` prefixes. None of it is applied from here.

## Claude Code

- `home/dot_claude/CLAUDE.md`: became `~/.claude/CLAUDE.md`, the global Claude instructions; moved to `harness/claude/CLAUDE.md`.
- `home/dot_claude/STYLE.md`: became `~/.claude/STYLE.md`, the communication style rules; moved to `harness/claude/STYLE.md`.
- `home/dot_claude/hooks/executable_deny-secret-reads.sh`: PreToolUse hook refusing Bash commands that read secret files or print credentials; moved to `harness/claude/hooks/deny-secret-reads.sh`.
- `home/dot_claude/hooks/executable_style-reminder.sh`: SessionStart and every-10th-prompt hook that re-injects STYLE.md; moved to `harness/claude/hooks/style-reminder.sh`.
- `home/run_onchange_after_55-claude-secret-hook.sh.tmpl`: merged the secret-read hook and `permissions.deny` rules into `~/.claude/settings.json`.
- `home/run_onchange_after_60-claude-style-hooks.sh.tmpl`: merged the style-reminder hooks into `~/.claude/settings.json`.
- `home/run_onchange_after_40-rtk-init.sh.tmpl`: ran `rtk init -g --auto-patch`, which wires rtk's hook and RTK.md into `~/.claude`.
- `home/dot_config/nvim/CLAUDE.md`: Claude notes for the nvim config dir (what to track in chezmoi, herdr clipboard).

## Herdr

- `home/dot_config/herdr/config.toml`: the Herdr config, including keybindings that open the popups.
- `home/dot_config/herdr/popups/herdr-plugin.toml`: plugin manifest for the popups and the `worktree.created` event hook.
- `home/dot_config/herdr/cheatsheet.tsv`: key cheatsheet shown by the quick-help popup.
- `home/run_onchange_after_45-herdr.sh.tmpl`: installed the herdr claude integration, linked the popups plugin, reloaded server config.
- `home/dot_config/zsh/rc.d/55-herdr.zsh`: relabels the Herdr space and tab from the git remote on `cd`, and defines the `hr` remote-attach wrapper.
- `home/dot_local/bin/executable_herdr-api`: calls the Herdr socket API directly for methods the CLI lacks.
- `home/dot_local/bin/executable_herdr-popup`: opens a popup plugin pane, relinking the plugin and retrying on failure.
- `home/dot_local/bin/herdr-popup-path`: sourced by popup scripts to restore Homebrew and `~/.local/bin` on PATH.
- `home/dot_local/bin/executable_herdr-popup-env`: runs a popup tool with the project's `.env` and mise environment.
- `home/dot_local/bin/executable_herdr-popup-focus`: plugin action that re-focuses a pane after a popup closes.
- `home/dot_local/bin/executable_herdr-cheatsheet`: renders `cheatsheet.tsv` through fzf for the quick-help popup.
- `home/dot_local/bin/executable_herdr-gh-dash`: opens gh-dash on the PRs or Issues view for the gh-dash popups.
- `home/dot_local/bin/executable_herdr-mise-tasks`: popup that picks a mise task and runs it in a pane.
- `home/dot_local/bin/executable_herdr-space`: the space popup that rebuilds a workspace to the standard tab layout.
- `home/dot_local/bin/executable_herdr-worktree-created`: event hook that lays out a new worktree workspace via `herdr-space`.
- `home/dot_local/bin/executable_open`: shadows `/usr/bin/open` to send URLs to the attached client's clipboard via OSC 52 under `herdr --remote`.
- `home/dot_local/bin/executable_pbcopy`: shadows `/usr/bin/pbcopy` to also emit OSC 52 inside a Herdr pane.

## LaunchAgents

- `home/dot_config/claude-reaper/config.json.tmpl`: Reaper config (idle minutes, poll interval, protected dirs).
- `home/private_Library/LaunchAgents/com.seanodell.claude-reaper.plist.tmpl`: LaunchAgent for the Reaper, which exits idle Claude sessions in Herdr panes.
- `home/run_onchange_after_65-claude-reaper.sh.tmpl`: loaded the Reaper LaunchAgent.
- `home/private_Library/LaunchAgents/com.seanodell.coordinator-throttle.plist.tmpl`: LaunchAgent for the coordinator Throttle.
- `home/run_onchange_after_70-coordinator-throttle.sh.tmpl`: loaded the Throttle LaunchAgent.

## Docs

- `CLAUDE.md`: the dotfiles repo's CLAUDE.md before removal, with its Herdr, Popups, Space layout, Worktrees, Quick help and Claude style reminder sections.
- `README.dotfiles.md`: the dotfiles README before removal, with the Herdr, Claude, popup and shim documentation (renamed so it does not collide with this file).
