---
name: mise
description: MUST READ before installing mise, or when a `mise` command fails because it is not found or not activated. Installs mise from its official installer (NOT Homebrew) and activates it through a `shell-config` fragment. Setup only. For using mise in a project - mise.toml, tasks, .venv, driving tasks from Claude - read `mise-usage` instead.
---

# mise (setup)

This skill installs and activates the mise binary. That is its whole job.

**Installing mise does not configure any project.** It does not create a `mise.toml`, add
tools, or write tasks. "Install mise" and "set up mise for this repo" are different
requests, and conflating them leaves a stray `mise.toml` in a repo that never asked for one.
For anything project-level, read **`mise-usage`**.

`mise trust` and `mise install` are per-repo bootstrap the engineer runs from inside a repo.
Neither belongs here.

## Setup

1. **`scripts/doctor`** reports `OS`, `MISE`, `VERSION`, `STATE`, `MISE_SHELL`, and
   `FRAGMENT`. Read-only.

   | `STATE` | Action |
   | --- | --- |
   | `OK` | Installed and active. If `FRAGMENT: MISSING`, run `configure` so new shells keep working. |
   | `INACTIVE` | Installed but this shell never activated it. Run `configure`, then open a new shell. |
   | `MISSING` | Run `install`, then `configure`. |

   `MISE_SHELL` empty means the activation hook never ran in this shell, which is the usual
   reason `mise run` reports "command not found" on a machine where mise is clearly
   installed.

2. **`scripts/install`** runs mise's official installer, which drops a prebuilt binary at
   `~/.local/bin/mise`. No admin, no sudo.

   **Not via Homebrew.** In a non-default prefix brew has no bottle for it and builds from
   source, and mise's own installer is a single prebuilt download either way. A
   brew-installed mise that already exists is fine and this skill will use it.

3. **`scripts/configure`** writes the `30-mise` fragment through `shell-config`.

4. **Verify** in a new shell: `mise --version` and a non-empty `MISE_SHELL`.

## Load order and the activation path

`30` is not arbitrary. It loads **after** `10-homebrew` and `20-oh-my-zsh`, so mise's shims
sit **on top** of whatever those put on `PATH` rather than underneath, which is the whole
point of activation.

`configure` writes the **absolute** path to the binary, not a bare `mise`, so activation
still works if an earlier fragment is missing. It keeps `$HOME` symbolic for a home-directory
install so the fragment stays portable and safe to hand to a dotfile manager; a standard
prefix such as `/opt/homebrew/bin/mise` is written as-is.

## Report to the user

Whether mise was newly installed or already present, and the version; that the fragment was
written or already current; that existing terminals need a new shell. Then **stop**, unless
the user explicitly asked to set up a specific project.
