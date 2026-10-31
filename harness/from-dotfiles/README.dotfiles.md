# dotfiles

Personal macOS dotfiles, managed by [chezmoi](https://www.chezmoi.io).

Shell config follows the `toolkit:shell-config` fragment contract — see
[Shell files](#shell-files). `~/.zshrc` stays **machine-owned**, as it always has;
chezmoi only makes sure it carries the loader block. Everything else is a drop-in
file under `~/.config/zsh/rc.d/`.

## New machine

Run [`bootstrap.sh`](bootstrap.sh). It is a plain bash script with no
dependencies beyond what macOS ships, and it is safe to re-run at any point.

**This repo is private, so the script cannot be fetched from it on a cold
machine.** Paste it into a terminal, or copy it off another machine.

```sh
bash bootstrap.sh
```

It does the minimum to hand control to chezmoi, in order:

| Step | What, and why it can't wait for chezmoi |
|---|---|
| Xcode CLT | Root dependency. Probes `xcode-select -p`, never `git` - `/usr/bin/git` is a stub that opens a GUI dialog when the tools are absent. |
| Homebrew | Standard prefix only. Prompts for sudo. |
| `gh`, `chezmoi` | Just these two; the rest of the Brewfile comes with the first apply. |
| GitHub login | `gh auth login --git-protocol https`, with `read:org` and `admin:public_key` so the SSH-key skill needs no scope refresh later. |
| `chezmoi init --apply` | Over HTTPS, via the credential helper. Runs every `run_onchange_` script, including the oh-my-zsh clone. |
| `10-homebrew`, `30-mise` | The two fragments chezmoi deliberately does not track. Written after apply, since mise arrives with the Brewfile. |

**HTTPS, not SSH, and that is deliberate.** The gh credential helper clones a
private repo cold with no key at all, and the per-org SSH keys are owned by the
`toolkit:setup-org-key` skill - a bash reimplementation here would be a second
copy that drifts from it. When you run that skill afterwards, its
`https://github.com/seanodell/` rewrite matches the remote the bootstrap set, so
fetches silently start using the org key. No remote edit, no re-init.

Three things the script deliberately leaves undone, because Claude Code owns
them: installing Claude Code and its skills (which is what puts `chezmoi-sync`
in `~/.local/bin`), `toolkit:setup-org-key`, and `toolkit:github`'s per-repo git
identity setup. The script prints all three when it finishes.

## Existing machine

```sh
cp ~/.zshrc ~/.zshrc.bak
chezmoi init git@github.com:seanodell/dotfiles.git   # no --apply
chezmoi diff                                         # read every line
chezmoi apply
```

`chezmoi init` without `--apply` never writes to `$HOME`. Read the diff first —
`.chezmoiremove` deletes the retired `~/.zshrc-chezmoi` and `~/.zshenv-chezmoi`.
Nothing in `~/.zshrc` is at risk; it isn't managed, only appended to once.

## Source location

The checkout lives at chezmoi's default, `~/.local/share/chezmoi`, and `sourceDir`
is deliberately **not** set anywhere. That is what lets the generated config be
identical on every machine — it holds nothing machine-specific, so it can be
managed by `home/.chezmoi.toml.tmpl` and travel.

A custom location would have to come back through `sourceDir`, and `--source` is
not persisted (a later invocation falls back to the default), so the config would
need a per-machine value and could no longer be shared as-is.

## Layout

`.chezmoiroot` points at `home/`, so everything under `home/` mirrors `$HOME`
one-to-one and repo-level files (this README) are never treated as targets.

| Source | Target |
|---|---|
| `home/dot_config/zsh/rc.d/*.zsh` | `~/.config/zsh/rc.d/*.zsh` (see [Shell files](#shell-files)) |
| `home/dot_Brewfile` | `~/.Brewfile` |
| `home/dot_claude/CLAUDE.md` | `~/.claude/CLAUDE.md` |
| `home/dot_claude/STYLE.md` | `~/.claude/STYLE.md` |
| `home/dot_claude/hooks/*` | `~/.claude/hooks/*` |
| `home/dot_config/mise/config.toml` | `~/.config/mise/config.toml` |
| `home/dot_config/herdr/config.toml` | `~/.config/herdr/config.toml` |
| `home/dot_config/ghostty/config` | `~/.config/ghostty/config` |
| `home/dot_config/gh-dash/config.yml` | `~/.config/gh-dash/config.yml` |
| `home/dot_config/git/ignore` | `~/.config/git/ignore` |
| `home/dot_config/fresh/` | `~/.config/fresh/` (`config.json` and `themes/` only) |
| `home/dot_config/helix/` | `~/.config/helix/` |
| `home/dot_config/nvim/` | `~/.config/nvim/` (selected files, see below) |
| `home/dot_local/bin/executable_*` | `~/.local/bin/*` (mode 0755) |

Scripts, run by `chezmoi apply` in numeric order. Every one of them opens with
`{{ template "sh-prelude" . }}`, which is `home/.chezmoitemplates/sh-prelude`:
it activates Homebrew from whichever standard prefix exists and prepends
`~/.local/bin`. chezmoi runs these under `sh` with no shell fragment loaded, so
without it a script that guards on `command -v <tool>` finds nothing and skips
silently, which reads as success. Editing the prelude re-renders every script
and therefore re-runs all of them:

| Script | When |
|---|---|
| `run_onchange_after_15-oh-my-zsh.sh.tmpl` | when the script itself changes — clones oh-my-zsh if absent |
| `run_onchange_after_20-brew-bundle.sh.tmpl` | when `dot_Brewfile` changes |
| `run_onchange_after_25-gh-extensions.sh.tmpl` | when the script itself changes — installs `gh-dash` |
| `run_onchange_after_30-mise.sh.tmpl` | when the mise global config changes |
| `run_onchange_after_35-python-lsp.sh.tmpl` | when the script itself changes, `uv tool install`s `ruff` and `jedi-language-server` for Helix |
| `run_onchange_after_45-herdr.sh.tmpl` | when the `herdr` version, `herdr/config.toml`, or the popups manifest changes |
| `run_onchange_after_50-zshrc-loader.sh.tmpl` | when the script itself changes — adds the loader block to `~/.zshrc` if missing |
| `run_onchange_after_55-claude-secret-hook.sh.tmpl` | when the secret-read hook changes — merges the gate into `~/.claude/settings.json` |
| `run_onchange_after_60-claude-style-hooks.sh.tmpl` | when the style-reminder hook changes — merges the two style hooks into `~/.claude/settings.json` |
| `run_onchange_after_65-claude-reaper.sh.tmpl` | when the reaper plist changes — loads the `claude-reaper` LaunchAgent (macOS), which exits Claude sessions idle an hour in Herdr; config in `~/.config/claude-reaper/config.json`, log in `~/.local/state/claude-reaper/log` |
| `run_onchange_after_70-coordinator-throttle.sh.tmpl` | when the Throttle plist changes: loads the coordinator Throttle LaunchAgent (macOS), which records resource History and guards the Mac from agent overuse while Sean is logged in; launchd restarts it if it dies |

**oh-my-zsh is cloned by this repo**, by `run_onchange_after_15-oh-my-zsh.sh.tmpl`.
It has to be: the tracked `20-oh-my-zsh` fragment sources `$ZSH/oh-my-zsh.sh`,
so applying that fragment to a machine with no checkout makes every new shell
error. Owning the fragment means owning the clone. It is a `git clone`, never
the official `install.sh`, which replaces `~/.zshrc` with its own template and
would unhook the fragment loader.

Only the clone. oh-my-zsh self-updates via `omz update` and owns its own
`custom/` directory; chezmoi tracks none of its files.

Nothing here installs Claude skills or plugins. Which ones you want, and how
they get installed, is entirely up to you. The repo assumes `toolkit@common-skills`
is present but never reaches for it.

The herdr script runs `herdr integration install claude`, which writes
`~/.claude/hooks/herdr-agent-state.sh` so herdr can read Claude's
idle/working/blocked state. It's guarded by `herdr integration status`, so it
only installs once.

## gh-dash

[gh-dash](https://gh-dash.dev) is a terminal PR/issue dashboard. It is **not in
Homebrew** — it only ships as a `gh` extension, so `run_onchange_after_25-gh-extensions.sh`
installs it rather than the Brewfile. The script is guarded by
`gh extension list`, so it is a no-op once installed, and it skips silently if
`gh` is missing.

**gh-dash writes its own config on first run.** If `~/.config/gh-dash/config.yml`
is missing it generates a full default file, which `chezmoi re-add` will then
happily pull over the tracked version. The source here is deliberately kept in
gh-dash's own serialized shape (every default field, its key order, 4-space
indent) so a stray re-add is a no-op instead of a silent revert. Keep it that
way when editing.

`repoPaths` uses the `:owner/:repo` catch-all template, which resolves every
repo to `~/Development/repos/<owner>/<repo>` — no per-org entry needed.

**Two popups, one config.** `<prefix>ctrl+p` opens the PRs view and
`<prefix>ctrl+i` the Issues view. gh-dash has no launch flag for the starting
view — `defaults.view` in the config file is the only control — so
`home/dot_local/bin/executable_herdr-gh-dash` copies the config to
`~/.cache/herdr/gh-dash-<view>.yml` with that one line rewritten and passes it
as `--config`. Because `--config` overrides gh-dash's own lookup, the script
repeats that lookup first (repo-local `.gh-dash.yml`, then `$GH_DASH_CONFIG`,
then `~/.config/gh-dash/config.yml`). Keep `defaults.view` a single `view:` key
in the tracked config; adding a second one anywhere would make the rewrite
ambiguous.

gh-dash has no built-in issue creation, so `n` is bound to
`gh issue create --web` in both the PR and issue sections. `n` is free in the
default keymap; press `?` in the TUI for the full list before rebinding
anything else.

It reads whichever `gh` account is **active**, so it only shows orgs that
account can see. The per-org routing in the `toolkit:github` skill does not
apply to a long-running TUI.

## Global gitignore

`~/.config/git/ignore` is git's own default excludes file when
`core.excludesfile` is unset, so tracking it needs no git config of its own and
nothing in the repo sets one. It holds `tmp/`, ignored in every repo on the
machine without touching any repo's own `.gitignore`.

## Shell files

Shell config follows the **`toolkit:shell-config` fragment contract**: every topic
is a separate file in `~/.config/zsh/rc.d/`, with exactly one owner each, and
`~/.zshrc` does nothing but source them. The `NN` prefix is load order.

**`~/.zshrc` is still not managed**, for the same reason it never was: installers
append to it, and chezmoi overwrites whole files rather than merging, so managing
it means every apply silently deletes whatever an installer added. What replaced
the old `~/.zshrc-chezmoi` file is not chezmoi ownership — it is a single
loader block, appended once:

```sh
# >>> toolkit shell-config >>>
for _tk_fragment in "$HOME"/.config/zsh/rc.d/*.zsh(N); do
  source "$_tk_fragment"
done
unset _tk_fragment
# <<< toolkit shell-config <<<
```

`run_onchange_after_50-zshrc-loader.sh` adds it if the marker is absent, and
`zsh-fragment bootstrap` in `toolkit:shell-config` writes the identical block with
the identical guard — so whichever runs first wins and the other is a no-op. It is
`run_onchange_` rather than `run_` so `chezmoi status` stays empty when nothing has
changed; the cost is that it won't re-add the block if something strips it.

So no file is ever half-owned:

- **`~/.zshrc`** — the machine's. Installers write to it. Never synced, never
  overwritten.
- **`~/.config/zsh/rc.d/*.zsh`** — one owner each. The ones below are yours and
  synced everywhere; the rest belong to a toolkit skill.

**Fragments this repo manages:**

| Fragment | What |
|---|---|
| `00-path` | `~/.local/bin` on `PATH` — see below |
| `15-completions` | brew-linked completions on `fpath`, before oh-my-zsh runs `compinit` |
| `20-oh-my-zsh` | toolkit's fragment with `ZSH_THEME="ys"`; the theme is the reason it is tracked |
| `50-env` | `EDITOR`/`VISUAL`, `AWS_PAGER`, cargo env, `HELIX_RUNTIME` |
| `50-history` | history size and `setopt`s |
| `55-docker` | `DOCKER_HOST` for podman when Docker Desktop is absent |
| `55-herdr` | workspace auto-relabel on `cd`, and the `hr` remote-attach wrapper |

**Fragments deliberately left unmanaged**, because a toolkit skill owns them and
their content is detected per machine:

- `10-homebrew` — written by `toolkit:homebrew` from the *detected* prefix, so it
  differs between Apple Silicon, Intel, and Linuxbrew. Tracking it would ship one
  machine's absolute path to all of them.
- `30-mise` — written by `toolkit:mise` from wherever the binary actually is.

**`00-path` is this repo's, deliberately.** `toolkit:shell-config`'s
`zsh-fragment bootstrap` also writes it, but the guarantee matters too much to
depend on a skill having been run: `~/.local/bin` holds `chezmoi-sync`, the
`herdr-*` helpers and `uv`'s tool shims, and none of them resolve until it is on
`PATH`. Unlike `10-homebrew` and `30-mise` there is nothing detected in it — one
`$HOME`-relative line — so it travels safely. `bootstrap.sh` therefore needs no
special case: `chezmoi apply` puts it there on a cold machine.

It is the second place two owners overlap, and it behaves like `20-oh-my-zsh`:
if `zsh-fragment bootstrap` is ever run it rewrites the comment header to its
own, the `export` line is identical either way, and the next `chezmoi apply`
puts this repo's header back.

`20-oh-my-zsh` is the one place two owners overlap. `toolkit:oh-my-zsh`
`scripts/configure` only rewrites it when its own default content changes, and its
default theme is `robbyrussell`. If that ever happens, the fragment flips to the
default and the next `chezmoi apply` puts `ys` back.

**`~/.zshenv` is not managed.** What used to live there (brew shellenv, history
sizes, `AWS_PAGER`, cargo) is now in fragments, which the loader sources from
`~/.zshrc` — so it applies to interactive shells only. That is the contract's
intent, and the `run_onchange_` scripts here do not rely on it: each one activates
brew itself.

For differences you *want* tracked, put per-machine values in
`~/.config/chezmoi/chezmoi.toml` (outside this repo) under `[data]` and guard
with `{{ if .whatever }}` in a `.tmpl` file.

## Day to day

Edit the **live file**, not the source, then let `chezmoi-sync` pick it up:

```sh
$EDITOR ~/.config/zsh/rc.d/50-env.zsh   # edit the target
chezmoi-sync --claude status             # fetch, re-add, stage, print the diff
chezmoi-sync --claude apply              # run pending run_ scripts
```

`chezmoi-sync` (installed to `~/.local/bin` by `toolkit:chezmoi`, and deliberately
**not** chezmoi-managed) is the only entry point for anything that mutates state.
Read that skill for the full flow — the `PULL_NEEDED`/`PUSH_NEEDED`/`APPLY_NEEDED`
signals, adopting new files, and worktrees.

`git.autoCommit` and `autoPush` stay **off** in `home/.chezmoi.toml.tmpl`. Turning
them on produces `Update <path>` commits behind your back and defeats the approval
gate that `chezmoi-sync` exists for.

**mise gotcha:** `~/.config/mise/config.toml` is managed here, so `mise use -g`
writes to a chezmoi-managed file and creates drift. That is fine — `status`
re-adds edited targets, so the change lands in the next staged diff.

## Adding a config

```sh
chezmoi-sync --claude adopt ~/.config/foo/config.toml         # preview only
chezmoi-sync --claude adopt --yes ~/.config/foo/config.toml   # actually adopt
```

`adopt` wraps `chezmoi add` so the source-name attributes (`dot_`, `executable_`,
`symlink_`, `private_`) are derived rather than hand-written.

Prefer targeting single files when an app mixes config with runtime state
(sockets, logs, session files) — it avoids needing `.chezmoiignore` entries.
nvim is tracked this way (see below) rather than as a whole tree.

Never use the `exact_` prefix on a directory that holds state you don't track
(`~/.claude`, for instance) — `exact_` deletes unmanaged files.

## Helix

`config.toml` sets the theme. `languages.toml` overrides only what Helix gets
wrong out of the box; every other language works off Helix's built-in defaults
once the server binary is on `$PATH`.

**The servers come from Homebrew, not npm or mise.** `brew bundle` is already the
installer for everything else here, a Brewfile line is the whole record of what
is installed, and nothing ends up pinned to whichever Node version mise happens
to be pointing at. Python is the one exception: `ruff` and `jedi-language-server`
are Python tools, so `run_onchange_after_35-python-lsp.sh` installs them with
`uv tool install` into `~/.local/bin`.

| Language | Server | Comes from |
|---|---|---|
| Python | `ruff`, `jedi-language-server` | `uv tool install` |
| TypeScript, TSX, JavaScript, JSX | `typescript-language-server` | `typescript-language-server` |
| JSON, JSONC | `vscode-json-language-server` | `vscode-langservers-extracted` |
| CSS, SCSS | `vscode-css-language-server` | `vscode-langservers-extracted` |
| HTML | `vscode-html-language-server` | `vscode-langservers-extracted` |
| YAML | `yaml-language-server` | `yaml-language-server` |
| TOML | `taplo` | `taplo` |
| Markdown | `markdown-oxide` | `markdown-oxide` |
| Bash, sh, zsh | `bash-language-server` | `bash-language-server` |
| Lua | `lua-language-server` | `lua-language-server` |
| Dockerfile | `docker-langserver` | `dockerfile-language-server` |
| compose files | `docker-compose-langserver` | `docker-compose-langserver` |
| HCL, Terraform | `terraform-ls` | `terraform-ls` |

**`shellcheck` is installed for `bash-language-server`, not for its own sake.**
The server shells out to it for diagnostics if it finds it on `$PATH` and stays
quiet if it does not, so the Brewfile line is what turns shell linting on.

**`markdown-oxide` is chosen over `marksman`, which Helix tries first.** marksman
pulls in a whole dotnet runtime; markdown-oxide is a single Rust binary that does
the same job, so `languages.toml` pins Markdown to it rather than leaving the
default two-server list to fall through.

**`prettier` is the formatter for Markdown and the TS/JS family.** It beats
tsserver's built-in formatter and reads the project's own prettier config;
`%{buffer_name}` is what tells it which file it is formatting, which is how it
resolves both the parser and that config. Helix expands that token in formatter
args, confirmed against 25.07's source, not guessed. None of those languages set
`auto-format` by default, so prettier only runs on an explicit `:format`. CSS,
SCSS, HTML and JSON *do* default to `auto-format`, and they are left on their own
LSP's formatter, so saving one of those reformats it as it always did.

**A `.ts` file outside a project has no TypeScript LSP, and that is not
fixable here.** `typescript-language-server` resolves TypeScript from the
workspace's `node_modules`, which every real project has. Its fallback is the
copy Homebrew's `typescript` formula provides, and that formula is now TypeScript
7, which ships no `tsserver.js` at all, so the server refuses to start. Pointing
`tsserver.path` at some other install would fix the scratch-file case by
overriding the per-project TypeScript version everywhere else, which is a worse
trade.

**Deliberately not installed:** `ansible-language-server`, `superhtml` and
`tombi` (Helix lists them as alternates, and the primary server covers the same
ground), and `pkl-lsp` (it drags in a JDK and the X11 stack for a config
language).

`hx --health <language>` is the check for any of this, and `hx --health` alone
prints the whole table.

## Fresh

`config.json` holds only what differs from the built-in defaults; everything
else comes from Fresh's own 4400-line effective config, which
`fresh --cmd config show` prints. The tab bar is off - `ctrl+alt+b` lists open
buffers instead, and `ctrl+alt+t` brings the bar back for a look. `ctrl+alt`
rather than `ctrl+shift` because macOS terminals cannot send Ctrl+Shift, which
is also why `dot_config/ghostty/config` sets `macos-option-as-alt = left`.

`themes/terminal-flat-status.json` extends the built-in `terminal` theme, which
takes its colors from the terminal palette. It only overrides the eighteen
`status_*` keys, so the status bar reads as one white-on-dark-blue strip instead
of the built-in's patchwork of magenta, yellow and red indicators.

Fresh is installed but is not `$EDITOR`; `nvim` is, set in `50-env.zsh`.

## nvim

A [LazyVim](https://www.lazyvim.org) starter. Tracked file-by-file, not as a
tree, so plugin churn stays out of the repo:

- `init.lua`, `lua/config/*.lua` — LazyVim bootstrap and the (still-default) autocmd/keymap/option hooks.
- `lua/plugins/colorscheme.lua` — tokyonight-night with every background forced to `#000000`, matching the ghostty `background`.
- `lazyvim.json` — the enabled extras (svelte, typescript, json, markdown). Also holds a `news` counter that churns as LazyVim release notes are read; `chezmoi re-add` when it drifts.
- `dot_gitignore`, `dot_neoconf.json`, `stylua.toml` — starter scaffolding.

Deliberately **not** tracked, and safe to leave untracked in `$HOME`:

- `lazy-lock.json` — plugin lockfile; churns on every `:Lazy update`. Not tracking it means a new machine resolves plugins fresh.
- `lua/plugins/example.lua` — LazyVim's commented-out sample spec; a no-op (`if true then return {} end`).
- `LICENSE`, `README.md` — starter template boilerplate.

Adding a plugin means a new file under `lua/plugins/`, so adopt it:

```sh
chezmoi-sync --claude adopt --yes ~/.config/nvim/lua/plugins/whatever.lua
```

## bin scripts

`~/.local/bin` is on `$PATH` via the toolkit's `00-path` fragment, which this
repo does not manage.

**`uv` for these scripts comes from Homebrew, not mise.** Several of them use a
`uv run --script` shebang, and `env` resolves `uv` off whatever `$PATH` the
caller happens to have. mise's `$PATH` is directory-scoped: one untrusted
`mise.toml` makes mise abort config loading in that directory and drop *every*
global tool, so a mise-provided `uv` turns every one of these scripts into
`env: uv: No such file or directory` in some directories and not others.
Homebrew's `bin` is on `$PATH` unconditionally via `10-homebrew`, so `brew
install uv` is the only version that is always there. `uv` is deliberately
absent from `dot_config/mise/config.toml` for that reason — do not add it back.
A project that needs a pinned `uv` declares it in its own `mise.toml`, where
mise still wins.

- **`password.py <string>`** — deterministic password from SHA-256, copied to the
  clipboard. Uses a PEP 723 inline dependency block with a
  `uv run --script` shebang, so it needs no venv.
- **`herdr-space`** — rebuilds the current Herdr workspace to the standard
  layout: one `edit` tab, nvim top left, a free shell below it, another free
  shell on the right. Nothing starts Claude on its own; `<prefix>alt+c` opens
  a tab running it. It is the `space` popup (`<prefix>ctrl+s`), not a command to run in a
  pane: a popup has no pane id, so it can close every tab in the space without
  killing itself. It builds the new tab first and closes the old ones after,
  which also keeps the workspace from hitting zero tabs. Nothing is adopted or
  reused, so the result is identical whatever state the space was in, and every
  pane is spawned fresh by the server. It lists what it will close and waits for Enter
  (Ctrl+C cancels) — anything running in those tabs is killed. Split ratios, not cell
  counts, so the same layout scales across machines. Edit the `TABS` table at
  the top to change the layout.
- **`pbcopy`** — shadows `/usr/bin/pbcopy`, because `~/.local/bin` comes first on
  `$PATH`. Inside a Herdr pane it also emits OSC 52 to `/dev/tty`; Herdr consumes
  that and forwards it to the attached client, so an app that shells out to
  `pbcopy` reaches the clipboard of the machine you are sitting at rather than
  the one Herdr runs on. Only inside a pane whose `PATH` still has
  `~/.local/bin` first — a popup's login shell does not, which is why
  `herdr-popup-env` re-prepends it. Outside Herdr, or with no writable tty, it execs the
  real `pbcopy` unchanged. The host copy happens either way, so `pbpaste` on the
  Herdr machine stays in sync. Payloads past ~100k base64 bytes skip the OSC 52
  write, since terminals commonly reject them.
- **`open`** — shadows `/usr/bin/open` for the one case it gets wrong under
  `herdr --remote`: a single `http(s)://` argument. gh-dash's `o`, lazygit and
  `gh` all shell out to `open <url>` (Go's `cli/browser` resolves `open` through
  `$PATH`), which on a remote Mac launches a browser nobody is looking at. Herdr
  has no client-side URL open — `notification.show` and `client.window_title.set`
  are the only API calls that reach the attached client — so the shim does the
  next best thing: OSC 52 puts the URL on the clipboard of the machine you are
  sitting at. One paste and the page opens locally. No tunnel, no port, no ssh
  config change. Verified end to end from the mini — the URL reached the laptop's
  clipboard.

  **The feedback is Herdr's own clipboard toast**, not one of ours. A
  `notification.show` call returns `{"shown":false,"reason":"disabled"}`, because
  `[ui.toast] delivery` defaults to `"off"` and this repo's `config.toml` does not
  set it. `[ui.toast.clipboard]` is a separate setting that defaults to
  `enabled = true` and already flashes on the OSC 52 write, which is the only kind
  of feedback that survives a full-screen TUI painting over the screen.

  Everything else execs the real `open` untouched: `open .`, `open -a Foo`, file
  paths, any call with more than one argument.

  **Each machine you attach TO declares itself** by having an empty
  `~/.config/herdr/open-bridge`. Nothing can work this out at runtime:
  `session.snapshot` carries no client info, and the Herdr server does not
  inherit `SSH_CONNECTION` from the ssh session `herdr --remote` starts it under
  (measured on the mini — it is empty in a pane). The marker is the opt-in rather
  than the opt-out so an unconfigured machine keeps the real `open`.

  **The marker is machine-local and must stay unmanaged** — the same reasoning as
  the `00-path` and `10-homebrew` fragments. Track it and the laptop gets one
  too, and then a local `open` copies instead of opening. It is a file and not an
  env var because a popup's `bash -lc` reads bash login files and never the zsh
  fragments, so an export would never reach gh-dash. `HERDR_OPEN_BRIDGE=1` / `=0`
  override it for a one-off test.

`rewrite_git_dates.py` is deliberately not tracked — it stays machine-local.
