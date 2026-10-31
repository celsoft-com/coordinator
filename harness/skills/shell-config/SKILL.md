---
name: shell-config
description: MUST READ before writing anything to ~/.zshrc or any shell startup file, and before a skill adds a PATH entry, an eval hook, or a tool activation line. Defines the drop-in fragment contract every skill writes through, and ships scripts/zsh-fragment to do it. Also read when shell config is duplicated, loading in the wrong order, or fighting a dotfile manager.
---

# Shell config

## The rule

**Never append to `~/.zshrc`.** A skill that appends to a shared file it does not own
cannot be idempotent: its `grep` guard looks in the wrong place the moment anything else
restructures the file, and it re-appends a duplicate. It also hits the protected-path
approval prompt on every run.

Instead, **each skill owns exactly one fragment file** and rewrites only that file.
`~/.zshrc` gets a single loader block, once, and is never touched again.

```
~/.zshrc                          one loader block, written once
~/.config/zsh/rc.d/NN-topic.zsh   one file per topic, one owner each
~/.local/bin/                      user-facing commands and installed tools
```

This is the **write contract**. Skills write in these three places and nowhere else, which
is what lets a dotfile manager find and adopt their output later.

> **The loader marker is frozen.** `scripts/zsh-fragment` finds its block in `~/.zshrc` by
> matching the literal string `# >>> toolkit shell-config >>>`. That string is already
> written into every machine this has ever run on, and `bootstrap` uses it to decide
> whether a loader is present. **Renaming it appends a second loader block** to every
> existing `~/.zshrc` instead of finding the first. It stays as-is even though the skill is
> no longer distributed as a plugin named `toolkit`.

## Using it

Run this skill's `scripts/zsh-fragment`.

```
zsh-fragment bootstrap                  write the ~/.zshrc loader + 00-path fragment
zsh-fragment install <NN-name> [-f F]   write a fragment from stdin (or file F)
zsh-fragment remove <NN-name>           delete a fragment
zsh-fragment list                       list installed fragments
zsh-fragment path <NN-name>             print a fragment's target path
zsh-fragment doctor                     report loader, fragments, and PATH state
```

Content comes in on **stdin**, so the caller decides it:

```bash
printf 'eval "$(%s/bin/brew shellenv)"\n' "$prefix" | scripts/zsh-fragment install 10-homebrew
```

`install` compares against what is already there and prints `NOCHANGE` when identical, so
re-running a skill is free. It refuses to write an empty fragment.

## Load order

The `NN` prefix is load order, and it matters: a tool activation that shims a package
manager's binaries has to run after that manager is on `PATH`.

| Range | Purpose | Examples |
| --- | --- | --- |
| `00-09` | Foundation | `00-path` (`~/.local/bin` on `PATH`) |
| `10-19` | Package managers | `10-homebrew` |
| `20-29` | Shell frameworks | `20-oh-my-zsh` |
| `30-39` | Tool activation | `30-mise` |
| `50+` | The user's own config | `50-personal` |

`00-path` is written by `bootstrap` because things do land in `~/.local/bin` and are useless
until it is on `PATH`: tools whose installers target it (mise), and the occasional
user-facing command a skill installs. A skill's *internal* scripts do not go there; they run
in place from the skill directory.

## The one protected-path write

`bootstrap` appends the loader block to `~/.zshrc`. That is a **protected path:** it runs
code on every shell start - so it goes through the normal approval prompt. Say what the
block is before running it so the prompt is expected.

It happens **once**. Every later skill writes only to `~/.config/zsh/rc.d/`, which is not
protected, so the rest of setup is prompt-free. If `doctor` reports `LOADER: MISSING`,
fragments exist but nothing sources them.

## Dotfile managers: stay blind, hand off

**Skills must not know or care whether a dotfile manager is in use.** Writing through this
contract is already the friendly thing to do: output lands in predictable, per-topic files
that are safe to adopt, and a user who adopts a manager later finds everything already in
the right shape.

The one obligation is to **announce** it. `install` prints:

```
ADOPT: /Users/you/.config/zsh/rc.d/10-homebrew.zsh
```

An `ADOPT:` line means a file was created or changed at a contract path. If the user has a
dotfile manager, hand those paths to the **`chezmoi`** skill, which owns every
chezmoi decision and offers to bring them under management. If they have no manager, the
line is informational and nothing further happens.

Do not add manager detection to a writer skill. That knowledge lives in exactly one place.

## Why not just edit ~/.zshrc

The failure this prevents, concretely: a stub `~/.zshrc` that sources a fragment file
elsewhere is a common dotfile-manager layout. A skill grepping `~/.zshrc` for
`mise activate zsh` finds nothing (it is in the sourced file), appends its own copy, and
the user gets a duplicate activation ahead of the real one. The guard was not weak, it was
looking at the wrong file, and no amount of better grepping fixes that from outside.
