---
name: chezmoi
description: "MUST READ before any chezmoi operation, and whenever the user says \"sync chezmoi\" / \"update chezmoi\" / \"commit my dotfiles\". Owns every chezmoi decision: the chezmoi-sync entry point, the staged-diff and approval flow, pull/push ordering, worktrees, and adopting files that skills wrote. Also read when a skill reports an ADOPT: path and the user may want it under management."
---

# chezmoi

This skill is the **single place chezmoi knowledge lives**. No other skill detects
chezmoi, reasons about it, or works around it. Skills write to the
`shell-config` contract paths and stay blind; this skill decides what happens
next.

## If chezmoi is not installed

Nothing happens, and that is a correct outcome, not a gap. Skills already wrote their
files to the right places. If the user adopts chezmoi later, everything is in the shape
adoption expects. Do not install chezmoi to satisfy a skill, and do not warn about its
absence.

## The one entry point

**Only ever call `chezmoi-sync`.** Never `chezmoi` or `chezmoi git` directly for anything
that mutates state. Every side effect lives in that one script so it can be gated,
reviewed, and reasoned about in one place.

```
chezmoi-sync --claude status                   fetch, re-add live edits, stage, print the diff
chezmoi-sync --claude pull                     chezmoi update (pull + apply)
chezmoi-sync --claude commit '<msg>'           stage + commit with that message
chezmoi-sync --claude push                     push
chezmoi-sync --claude apply                    chezmoi apply, running pending run_ scripts
chezmoi-sync --claude scan                     list unmanaged files at contract paths
chezmoi-sync --claude adopt <path>...          preview adopting them (no change)
chezmoi-sync --claude adopt --yes <path>...    actually adopt them
```

**Read-only queries are the exception.** `chezmoi source-path`, `chezmoi managed`, and
`chezmoi add --dry-run` inspect without mutating, and this skill uses them. That exception
belongs to this skill alone.

`chezmoi-sync` is installed by this skill's `scripts/install`, which puts it at
`~/.local/bin/chezmoi-sync`.

## The sync flow

1. **`status` first, always.** It fetches, re-adds files edited live on disk, stages, and
   prints the staged diff.
2. **Act on the exit signal:**
   - **Exit 2, `PULL_NEEDED`:** behind the remote. Tell the user, and ask before running
     `pull`. Never commit on top of a stale base.
   - **`PUSH_NEEDED`:** local is ahead. Committed-but-unpushed work is invisible in the
     worktree, so act on this rather than trusting "Nothing to commit."
   - **`APPLY_NEEDED`:** a pending `run_` script or an unapplied source change. Offer
     `apply`.
   - **"Nothing to commit.":** stop, but still handle any signal above.
3. **Write the message from the real diff.** `status` prints a staged diff; the commit
   message must describe what it actually contains. Never a timestamp or a placeholder.
4. **One combined approval, never two.** Ask once with `AskUserQuestion`: "commit only" /
   "commit and push" / "don't commit". Do not commit and then ask separately about pushing.
5. **Run what was approved:** `commit '<message>'`, then `push` if that was chosen.

## Adopting files that skills wrote

`chezmoi-sync --claude status` **re-adds only paths chezmoi already manages.** A brand new
file is invisible to it and to `git status` forever. This is the trap: a skill installs
`~/.local/bin/secret-get`, everything works, and the file is silently outside the dotfiles
repo.

When a skill prints an `ADOPT: <path>` line, that is a new or changed file at a
`shell-config` contract path:

```
~/.config/zsh/rc.d/*.zsh    shell fragments
~/.local/bin/*              installed commands
```

`scan` sweeps both paths and reports everything chezmoi does not manage, so you do not need
to have caught the `ADOPT:` line as it went by:

```bash
chezmoi-sync --claude scan
```

Then **preview before adopting**. The preview is a real dry-run diff showing the source
path chezmoi would create and the exact content:

```bash
chezmoi-sync --claude adopt ~/.config/zsh/rc.d/10-homebrew.zsh
```

Show that to the user, get approval, and only then run the same command with `--yes`.
Afterwards run `status` to stage and review it like any other change.

**The user decides what is managed. Never adopt silently, and never adopt everything `scan`
reports.** Plenty of files at those paths should stay unmanaged: version-pinned symlinks,
binaries installed by another tool, anything embedding a machine-specific absolute path,
and anything the coordinator repo's Install Manifest places (its skills, its keys of
`~/.claude/settings.json`, `~/.claude/CLAUDE.md`, and its LaunchAgents).

Adoption wraps `chezmoi add` on purpose. It derives the source-name attributes
(`dot_`, `executable_`, `symlink_`, `private_`) correctly, and hand-writing those paths gets
them wrong: a symlink hand-written as `executable_<name>` silently becomes a regular file
containing the link text.

## chezmoi must not manage what a skill owns

`~/.local/bin/chezmoi-sync` is **owned by the `chezmoi` skill.** If chezmoi also manages
it, the two fight on every update. `scripts/install` refuses to run in that case and
prints how to release it:

```bash
chezmoi forget ~/.local/bin/chezmoi-sync
# then remove the source file from the dotfiles repo
```

The same applies to any other script a skill installs.

## Setup facts

- **The source lives at chezmoi's default, `~/.local/share/chezmoi`,** and `sourceDir` is
  deliberately unset. That is what keeps the generated config free of machine-specific
  values. Do not reintroduce `sourceDir`; `--source` is not persisted, so a custom path
  forces a per-machine config.
- **chezmoi's own config is managed as a template.** Edit the `.chezmoi.toml.tmpl`, never
  the generated `~/.config/chezmoi/chezmoi.toml`. It has to be a template:
  `chezmoi add ~/.config/chezmoi/chezmoi.toml` is refused outright.
- **A config change lands on `chezmoi init`, not `apply`.** chezmoi reads its config before
  applying, so after pulling a template change each machine needs one `init` re-run.
  `apply` warns until then.
- **`git.autoCommit` and `autoPush` are both off, on purpose.** Nothing commits or pushes
  on its own. Turning `autoCommit` back on produces `Update <path>` commits behind your
  back and defeats the approval gate.
- **Edit the live target, not the source, for managed files.** `status` re-adds edited
  targets first, which copies the live file over a source edit and silently reverts it.
  Edit `~/.claude/CLAUDE.md`, not `home/dot_claude/CLAUDE.md`. Untracked repo files like
  `README.md` are edited directly.

## Worktrees

- **Stay in the worktree for ordinary edits.** That is what it is for, and parallel
  background jobs depend on it.
- **Bare `chezmoi apply` cannot see a worktree.** It always reads
  `~/.local/share/chezmoi`, so editing sources in a worktree and applying normally deploys
  the main checkout instead of your work.
- **To test worktree edits**, run `chezmoi --source <worktree-path> apply`. This is the
  second read-only-rule exception, and it is for testing only; commits still go through
  `chezmoi-sync`.
- **Re-apply from the main source** after merging or abandoning that branch, or the machine
  keeps files from a branch that no longer exists.
- **Applying writes outside the repo**, so a permission denial can land. If it does, say so
  and call `ExitWorktree`. Never hand the command to the user.
