---
name: oh-my-zsh
description: MUST READ before installing Oh My Zsh. There is no Homebrew formula for it; the supported install is a git clone, and the official install.sh must NOT be used because it replaces ~/.zshrc. Wires it in through a `shell-config` fragment. Needs zsh and git. Every step is safe to re-run.
---

# Oh My Zsh

Installs [Oh My Zsh](https://github.com/ohmyzsh/ohmyzsh), the zsh configuration
framework, and keeps the install re-runnable.

## Never run the official install.sh

Left to its defaults, `install.sh` **replaces `~/.zshrc`** with its own template (backing
the original up to `~/.zshrc.pre-oh-my-zsh`). Under the `shell-config` contract
`~/.zshrc` contains the **fragment loader**, so a replacement silently unhooks every
fragment on the machine: homebrew, mise, and anything else all stop loading at once, and
the cause is a file that looks fine.

The clone is all `install.sh` actually does. This skill does the clone and writes a
fragment, so nothing else is touched.

## Not a Homebrew formula

There is no `brew install oh-my-zsh`. Homebrew declined to package it because it is
shell configuration, not a binary. Homebrew relates to it in two optional ways: `brew
install zsh` gives a newer zsh than macOS ships, and Oh My Zsh's bundled `brew` plugin
adds brew aliases and completions (enabled in the fragment). This skill does not depend
on Homebrew.

## Setup

1. **`scripts/doctor`** reports `CLT`, `ZSH`, `GIT`, `OMZ`, `STATE`, and `FRAGMENT`.
   Read-only.
   - `CLT: MISSING` means git is unavailable on macOS. Stop and read `xcode-clt`.
     `GIT` then reads `UNKNOWN`, deliberately: `/usr/bin/git` is a stub that exists even
     without the Command Line Tools, and invoking it opens a GUI installer dialog that
     hangs a non-interactive session. `doctor` probes `xcode-select -p` first, which is a
     filesystem check, and never calls the stub.
   - `ZSH: MISSING` is rare (zsh is the macOS default since Catalina). If truly absent,
     `brew install zsh` via `homebrew`.
   - `STATE: BROKEN` means the path exists but is not a git checkout. Confirm with the
     user, remove it, then install.
2. **`scripts/install`** clones into `~/.oh-my-zsh` with the `oh-my-zsh.*` config keys its
   own updater reads, so `omz update` keeps working. A no-op when already present. If the
   clone fails (proxy, offline), report the error verbatim and stop. **Do not fall back to
   `curl | sh`.**
3. **`scripts/configure`** writes the `20-oh-my-zsh` fragment through
   `shell-config`.
4. **Verify** with a fresh interactive shell:
   ```bash
   zsh -ic 'echo "ZSH=$ZSH"; type omz >/dev/null 2>&1 && echo OK || echo FAIL'
   ```

## Load order matters

`20` is not arbitrary. The fragment loads **after** `10-homebrew`, so the bundled `brew`
plugin finds brew on `PATH`, and **before** `30-mise`, so mise's shims sit on top of Oh My
Zsh's `PATH` edits rather than under them. Read `shell-config` for the ranges.

## The fragment is the user's to edit

`ZSH_THEME` and `plugins` are defaults. The user can change them freely: `configure`
compares content and only rewrites when it actually differs, so a re-run reports
`NOCHANGE` rather than reverting their choices. It does not merge, though, so an edited
fragment will be overwritten if the skill's own default content ever changes.

## Report to the user

Where it installed and whether it was newly cloned; that the fragment was written or
already current; that existing terminals need `exec zsh` or a new shell; and that updates
are `omz update`.
