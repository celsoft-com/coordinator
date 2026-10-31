---
name: homebrew
description: MUST READ before installing Homebrew on macOS, or when a `brew` command fails (command not found, or the wrong brew resolves). Installs at the standard prefix, never a user-local one, and wires it in through a `shell-config` fragment. Day-to-day `brew` use needs no preflight; just run it. macOS.
---

# Homebrew

This skill owns Homebrew for two jobs, and **only** those two:

1. **First-time setup:** get Homebrew installed at the standard prefix and write the
   shell fragment that activates it.
2. **Repair on failure:** when a `brew` command actually fails, diagnose and fix.

**Day-to-day, just run `brew`.** A new shell sources the fragment, so brew is already on
`PATH`. Do not preflight before every `brew` command.

## The prefix is not negotiable

Install at the **standard prefix** (`/opt/homebrew` on Apple Silicon, `/usr/local` on
Intel). Never a user-local one such as `~/homebrew`. Two reasons, both real:

- **Bottles only work at the standard prefix.** Elsewhere every CLI formula compiles from
  source: slow, and it fails often enough to matter. Homebrew's own phrasing is "Pick
  another prefix at your peril!"
- **A user-local install shadows a standard one and breaks shells.** If `~/homebrew` is on
  `PATH` ahead of `/opt/homebrew`, tools resolve to a half-populated Cellar. This is a
  known, previously-experienced breakage, not a theoretical one.

Creating the standard prefix needs admin. **On a machine without admin, escalate; do not
work around it.** A no-admin user-local install trades a one-time IT request for permanent
source builds and a shadowing hazard. `scripts/install` refuses and says so.

## The prefix is never hardcoded

`scripts/configure` writes the fragment from the **detected** prefix, so an Intel Mac, an
Apple Silicon Mac, and a Linuxbrew box all get the right line and none of them get a
hardcoded path that is wrong somewhere else.

## When a brew command fails

Run this skill's `scripts/doctor`. It is read-only and prints one fact per line: `OS`,
`ADMIN`, `BREW`, `PREFIX`, `STATE`, `CLT`, `FRAGMENT`, plus a `WARN` if a user-local
`~/homebrew` exists. Act on what it reports:

| Report | Meaning and action |
| --- | --- |
| `BREW: active …` | Homebrew is fine. If `FRAGMENT: MISSING`, run `scripts/configure` so new shells keep working. Then retry the original command. |
| `STATE: INACTIVE` | Installed, but this shell never loaded it. Run `scripts/configure`, then `source` the fragment or open a new shell. |
| `STATE: MISSING` | Not installed. Run `scripts/install`, then `scripts/configure`. |
| `CLT: MISSING` | Stop. Read `xcode-clt`, which owns the Command Line Tools, then come back. |
| `WARN: a user-local …` | A shadowing hazard. Tell the user, and offer to remove it once nothing depends on it. Never silently delete it. |

## Setup

1. **`scripts/doctor`** to see the real state. If it already reports an active brew and a
   present fragment, there is nothing to do.
2. **`scripts/install`** if `STATE: MISSING`. It guards on macOS, requires the CLT, checks
   for admin, and runs the official installer non-interactively. It will prompt for sudo.
   On a non-admin account it exits with `ESCALATE` and the message to pass to IT.
3. **`scripts/configure`** to write the fragment. It detects the prefix and installs
   `10-homebrew` through `shell-config`. Optionally pass a prefix to override
   detection.
4. **Report** the prefix, the version, and that existing terminals need a new shell (or a
   `source` of the fragment) to pick it up.

## Shell config goes through the fragment contract

This skill never appends to `~/.zshrc`. It installs the `10-homebrew` fragment via
`shell-config`, which numbers it before `30-mise` so tool activation sees brew on
`PATH`. Read that skill for the contract; the `ADOPT:` line it prints is handled by
`chezmoi`.
