# CLAUDE.md

Repo-specific instructions for the chezmoi dotfiles source. Personal style, the
sync workflow, and cross-project rules live in `~/.claude/CLAUDE.md`.

## chezmoi mechanics live in `toolkit:chezmoi`

**The chezmoi workflow is not documented here.** It lives in the **`toolkit:chezmoi`** skill,
from the `common-skills` marketplace: the `chezmoi-sync` entry point, the staged-diff and
approval flow, `PULL_NEEDED`/`PUSH_NEEDED`/`APPLY_NEEDED`, adopting new files, worktrees, and
the setup facts (source location, the config template, `init` vs `apply`, `autoCommit` off).

Read it before any chezmoi operation, and **do not restate it here** - a `CLAUDE.md` is only
visible inside its own repo, so a copy here would drift from the skill that owns it.

**This repo installs no skills or plugins.** It assumes `toolkit@common-skills` is
installed, and `toolkit:chezmoi` in particular. If those skills are not listed, say so
and stop; do not install anything. How they get installed is the user's call alone.

**`chezmoi-sync` is owned by the toolkit plugin**, installed to `~/.local/bin` by that
skill. It is deliberately **not** chezmoi-managed: two owners would fight on every plugin
update. Do not `chezmoi add` it back.

This file records only what is specific to *this* repo: the shell-fragment ownership, Herdr,
and popup material below.

## Shell config lives in fragments, and toolkit owns most of them

Shell config follows the **`toolkit:shell-config`** contract: every topic is one file in
`~/.config/zsh/rc.d/`. `README.md` has the full table of which fragments this repo tracks.

- **`~/.zshrc` is not managed, and must not become managed.** Installers append to it and
  chezmoi overwrites whole files, so owning it means every apply silently drops whatever
  an installer added. `run_onchange_after_50-zshrc-loader.sh` appends the loader block if
  the marker is missing and touches nothing else. That is the whole extent of this repo's
  claim on the file - new shell config is a new fragment, never a line in `~/.zshrc`.
- **Keep the loader block byte-identical to `zsh-fragment bootstrap`'s**, and keep the
  guard grepping the same `# >>> toolkit shell-config >>>` marker, or the two will
  double-append. The marker itself is **frozen** upstream and does not track the skill's
  rename - only the comment line inside the block says `seanodell-shell-config`. Re-read
  `cmd_bootstrap` in the skill's `scripts/zsh-fragment` when touching this; the two drifted
  apart once already on exactly that rename.
- **`10-homebrew` and `30-mise` are deliberately unmanaged.** Their content is a detected
  absolute path, so tracking one would ship this machine's layout to every other. If a
  machine is missing them, run the owning toolkit skill, or `bootstrap.sh` writes both;
  do not adopt them here.
- **`00-path` is this repo's, not `toolkit:shell-config`'s, and that is a deliberate
  takeover.** `~/.local/bin` holds `chezmoi-sync`, the `herdr-*` helpers and `uv`'s tool
  shims; none of them resolve until it is on `PATH`, so the guarantee must not depend on a
  skill having been run. It is safe to track where `10-homebrew` and `30-mise` are not
  because nothing in it is detected - one `$HOME`-relative line. It is the second
  two-owner overlap after `20-oh-my-zsh` and behaves the same way: `zsh-fragment bootstrap`
  rewrites the comment header to its own, the `export` line is identical either way, and
  the next `chezmoi apply` puts this repo's header back. Do not "resolve" the overlap by
  handing it back to the skill.
- **The fragment only covers interactive shells**, because the loader lives in `~/.zshrc`.
  A `run_onchange_` script runs under `sh` and sees none of it, which is what
  `.chezmoitemplates/sh-prelude` exists for - see below. Owning `00-path` does not change
  that.
- **This repo clones oh-my-zsh, in `run_onchange_after_15-oh-my-zsh.sh.tmpl`.** It has to:
  the tracked `20-oh-my-zsh` fragment sources `$ZSH/oh-my-zsh.sh`, so applying it to a
  machine with no checkout errors in every new shell. `toolkit:oh-my-zsh` `scripts/install`
  does the same clone; keep the `oh-my-zsh.*` git config keys in step with it or `omz update`
  stops working. Never reach for the official `install.sh` in either place. It is
  `run_onchange_` like the other scripts, so it will not re-clone if the checkout is later
  deleted - that is the same tradeoff `50-zshrc-loader` makes.
- **`20-oh-my-zsh` is tracked only for `ZSH_THEME="ys"`.** It is the toolkit's fragment
  otherwise, and `toolkit:oh-my-zsh` `scripts/configure` will overwrite it back to
  `robbyrussell` if its own default ever changes. `chezmoi apply` puts `ys` back.
- **`15-completions` sits at 15 on purpose** - `fpath` additions must land after
  `10-homebrew` sets `$HOMEBREW_PREFIX` and before `20-oh-my-zsh` runs `compinit`. Do not
  renumber it into the 50s.
- **`~/.zshenv` is not managed and holds no config any more.** Everything moved into
  fragments, which means it is interactive-only now. The `run_onchange_` scripts here each
  activate brew themselves rather than relying on it.

## Cold start

- **`bootstrap.sh` at the repo root is the cold-start path, and it is not a chezmoi
  target.** `.chezmoiroot` is `home/`, so a repo-level file is never applied - no ignore
  entry needed. It exists because the toolkit skills that used to be step one need Claude
  Code, which needs a machine that already works.
- **It cannot be curl'd.** `seanodell/dotfiles` is private, so there is no raw URL that
  resolves before `gh auth login`. It is written to be pasted. Keep it short enough for
  that, and free of anything that would be a secret in a paste buffer.
- **HTTPS for the first clone, on purpose.** `gh auth setup-git` clones a private repo with
  no SSH key at all, and `toolkit:setup-org-key` owns the per-org keys - a bash copy of that
  logic here would be a second implementation that drifts, and it would miss the scope
  refresh and pending-invite cases the skill handles. The skill's
  `https://github.com/seanodell/` rewrite matches the remote the bootstrap sets, so the
  remote upgrades itself to SSH later with no edit and no re-init. Do not "fix" the
  bootstrap to use SSH.
- **It asks for `read:org` and `admin:public_key` at login** so `toolkit:setup-org-key`
  never needs the `gh auth refresh` switch-and-switch-back dance afterwards.
- **oh-my-zsh has to be cloned before the first apply**, not after. `20-oh-my-zsh.zsh` is
  managed and sources `$ZSH/oh-my-zsh.sh`; apply it onto a machine with no `~/.oh-my-zsh`
  and every new shell errors.
- **The two fragments are written after apply, not before.** `30-mise` needs a mise path,
  and mise arrives with the Brewfile during apply. Their content is byte-identical to what
  `toolkit:homebrew` and `toolkit:mise` emit, so a later `scripts/configure` reports
  NOCHANGE instead of rewriting - verified by diff, keep it that way.
- **It never calls `git` to test for git.** `/usr/bin/git` is a stub that opens Apple's GUI
  installer when the CLT are absent, which hangs a non-interactive run. The probe is
  `xcode-select -p`.

## Every run_ script starts with the shared prelude

- **`home/.chezmoitemplates/sh-prelude` is the first line of every `run_onchange_` script**,
  as `{{ template "sh-prelude" . }}` directly under `set -e`. It activates Homebrew from
  whichever of the three standard prefixes exists and prepends `~/.local/bin`. A new script
  gets the same line; do not hand-roll either half again.
- **It exists because a silent skip reads as success.** chezmoi runs these under `sh` with
  the environment it inherited, so no fragment is loaded. `40-rtk-init` and `45-herdr` had
  no brew activation at all and only guarded with `command -v`, so from a thin environment
  they would skip and report nothing wrong - a machine with no rtk init and no herdr popups,
  and an apply that looked fine. Four other scripts each carried their own verbatim copy of
  the brew loop.
- **Keep the prelude's file free of a trailing newline.** The template action emits the file
  verbatim and each script follows it with a blank line; a trailing newline in the source
  renders two.
- **Editing the prelude re-runs every script**, because it changes each rendered script's
  content and `run_onchange_` hashes the rendered form. They are all idempotent, but one of
  them is `brew bundle --global`, so expect a slow apply. That is the cost of the shared
  file and it was accepted deliberately.
- **`lookPath` and `output` in a hash comment are not covered by it.** Those are evaluated by
  chezmoi's own process before the script runs, so on a cold machine `40-rtk` and `45-herdr`
  still record `absent`. That is self-healing: once the Brewfile installs the tool, the next
  apply sees a changed hash and re-runs the script. Do not try to fix it in the prelude.
- **`scriptEnv` in the chezmoi config is a real key and was rejected for this.** It sets
  literal values, so using it for `PATH` means rebuilding the whole variable and freezing it
  at `init` time rather than apply time.

## Claude style reminders

- **`~/.claude/STYLE.md` is the only copy of the style rules**, and `~/.claude/CLAUDE.md`
  points at it in prose rather than importing it. An `@STYLE.md` import inlines the file,
  which puts a second copy in context and defeats the point.
- **Two hook events, because neither covers the other's gap.** `UserPromptSubmit` lands
  after the prompt, so it can never repair the seam straight after a compaction;
  `SessionStart` fires there with `source=compact` and covers it. `SessionStart` alone
  decays across a long session, which is what the prompt hook is for.
- **The prompt hook is throttled to every 10th turn, and that is a cost decision.** An
  injection stays in the transcript, so firing every turn is quadratic - measured at ~80
  tokens a shot over 50 turns it is ~102k tokens every turn against ~1.2k at every 10th.
  `EVERY` at the top of `style-reminder.sh` is the dial.
- **The counter is keyed by `session_id` from the hook's stdin JSON**, under
  `$TMPDIR/claude-style-reminder/`. Resuming a session keeps counting; a new session starts
  at one. `SessionStart` output is not counted, so the first reminder lands at turn 10.
- **Only `UserPromptSubmit`, `UserPromptExpansion`, `SessionStart` and `PostModelSwitch`
  put stdout into model context.** `SubagentStart` does not, so subagents cannot be reached
  this way at all. That is accepted, not an oversight.
- **`~/.claude/settings.json` stays unmanaged**, same as `55-claude-secret-hook`. orca and
  herdr each rewrite their own blocks in it and Claude Code writes `theme` and `permissions`
  itself, so chezmoi owning the file would fight three owners.
  `run_onchange_after_60-claude-style-hooks.sh.tmpl` merges the two entries in and is a
  no-op once they are there.

## Helix language servers

- **Adding a language means two files, not one.** A `brew "..."` line in
  `home/dot_Brewfile` and, only if Helix's defaults are wrong for it, a
  `[[language]]` block in `home/dot_config/helix/languages.toml`. The README's
  Helix table is the record of what is installed and why; keep it in step.
- **Homebrew is the source for every server except the Python pair.** `ruff` and
  `jedi-language-server` are Python tools and go through `uv tool install` in
  `run_onchange_after_35-python-lsp.sh`. Do not install a server with `npm -g` or
  through mise: mise's Node version moves and would take the server with it.
- **Helix expands `%{buffer_name}` in formatter args.** That is what lets
  `prettier --stdin-filepath` pick the parser and find the project's config.
  Verified against 25.07's `helix-view/src/document.rs`, which runs formatter args
  through `expansion::expand`. The debug log prints the *unexpanded* args, so a log
  line showing a literal `%{buffer_name}` is not evidence that it failed.
- **`:format` cannot be tested by driving Helix under `expect`.** The formatter
  runs (it shows in `hx -vv --log`) but the edit never lands, with any formatter,
  expansion or not. Test the formatter binary directly instead and read Helix's
  source for the wiring.
- **Homebrew's `typescript` is 7.x and ships no `tsserver.js`.** So
  `typescript-language-server` starts only where the workspace has its own
  TypeScript in `node_modules`. Do not "fix" it with `tsserver.path`: that
  overrides the per-project TypeScript version everywhere to rescue scratch files.

## Fresh editor

- **`fresh` is `brew "fresh-editor"`, not `brew "fresh"`.** The cask named `fresh` is an
  unrelated macOS app from Ironic Software. There are no cheatsheet rows for it yet.
- **Only `config.json` is tracked out of `~/.config/fresh/`.** `tsconfig.json` and
  `types/*.d.ts` are regenerated by the editor for TypeScript autocomplete, and
  `plugins/packages/` is a set of git clones fresh manages itself - none of the three
  should be adopted. Editor state lives in `~/Library/Application Support/fresh/` and in
  `/tmp/fresh-$UID/`, which is machine state, never config.
- **`config.json` is sparse, and JSONC.** It holds only what differs from the built-in
  defaults; `fresh --cmd config show` prints the *merged* 4400-line result, which is output
  to read, not a file to save. Comments and trailing commas parse (verified against 0.4.10),
  so a `//` note in there survives.
- **The config is layered**: built-in defaults, then `~/.config/fresh/config.json`, then a
  repo's `.fresh/config.json`, then `.fresh/session.json`. `languages` and `lsp` deep-merge
  field by field, but **list settings replace wholesale** - a `keybindings` or `on_save`
  array in a project config drops the layer below it rather than adding to it.
- **A workspace is Restricted until trusted, and that gates LSP and env activation.**
  Fresh's `env.detectors` handle mise, direnv and `.venv` natively, but none of it - nor any
  language server - runs in a folder that has not been trusted once. A repo with no LSP in
  fresh is almost always this, not a missing server.
- **The theme is a user file, and the bare-filename reference is the portable form.**
  `"theme": "terminal-flat-status.json"` resolves against `~/.config/fresh/themes/`, which
  is what lets one `config.json` travel; `file://${HOME}/...` also works but hard-codes a
  path. Only *built-in* themes are valid `extends` targets - user themes cannot chain.
- **A partial `ui` section in a theme is safe.** Overrides are applied key by key from the
  raw JSON (`theme/types.rs`, `apply_theme_overrides`), so naming a few keys does not reset
  the rest to hardcoded defaults - they still come from `extends`. `null` means "no
  override", not "use the default".
- **The builtin `terminal` theme is what made the status bar a patchwork**, and flattening
  it takes all 18 `status_*` keys, not just `status_bar_fg`/`_bg`: the palette, LSP,
  separator, and warning/error indicators each carry their own pair plus hover variants.
- **`ctrl+alt` is the only free modifier left, which is why the bindings use it.** Every
  `ctrl+<letter>` in the merged macOS keymap is taken except `i`, `j` and `m`, and those
  three are the terminal's Tab, LF and CR. `ctrl+alt` is what the macOS overlay itself
  substitutes for the Ctrl+Shift combos macOS terminals cannot send. It only reaches fresh
  because of the Ghostty `macos-option-as-alt` line.
- **Context beats breadth in key resolution, so the `global` picker keys are shadowed.**
  `ctrl+;` and `ctrl+'` are `quick_open_buffers` / `quick_open_files` in the `global`
  context, but the macOS overlay binds both in `normal` for error navigation, and `global`
  is the root fallback of the chain rather than a trump (`input/keybindings.rs`, issue
  #2941). A *user* binding outranks every built-in in any context, which is the one lever
  that always works.
- **`macos-option-as-alt = left` in `dot_config/ghostty/config` is there for Fresh.** Its
  default keymap is the `macos` overlay, which routes everything macOS terminals cannot send
  as Ctrl+Shift onto `alt+` instead - menus, word motion, live grep, the dock, hover. With
  Ghostty's default Option handling those all arrive as composed unicode and silently do
  nothing. Right Option still composes.
- **The keymaps are embedded verbatim in the binary**, so they can be read without
  guessing: search the `fresh` binary for `"inherits": "default"` and carve out the JSON.
  `crates/fresh-editor-core/keymaps/{default,macos}.json` upstream matched 0.4.10 byte for
  byte. `fresh --cmd config show` does *not* list them - `keybindings` there is the user's
  own overrides and is empty.
- **`fresh --cmd script run` needs a capability token that only exists inside a Fresh
  session.** From an outside shell it fails with "no capability token", and `--session` is
  not a flag - the session comes from `$FRESH_SESSION`, which a Fresh terminal sets. So
  driving it from a Claude Bash call only works from a pane already inside Fresh.

## Herdr

**Generic Herdr facts live in `toolkit:herdr`** - the popup/pane distinction, the
`HERDR_ACTIVE_*` env, `pane process-info`, the `--remote` keybinding default, and how to
diagnose a dead binding. Read that skill first. Only this repo's own wiring is below.

- **`hr` in `55-herdr.zsh` pins `--remote-keybindings server`**, so this repo's
  `config.toml` is the single source of truth for bindings on a remote attach. There is no
  server-side override: `[remote]` only has `manage_ssh_config`, and
  `HERDR_REMOTE_KEYBINDINGS` is an internal handoff var that ignores bogus values, so do
  not rely on it.
- **`run_onchange_after_45-herdr.sh.tmpl` reloads the server config on apply.** It hashes
  `dot_config/herdr/config.toml` into a comment so a config edit re-triggers the script,
  then calls `herdr server reload-config` (a failure just means no server is running, and
  is ignored). Without the hash the script only re-ran on a herdr version bump, so config
  changes landed on disk but not in the live server.
- **`home/dot_local/bin/executable_herdr-api` exists because the CLI lags the socket API.**
  `herdr-api pane.focus '{"pane_id":"w3:p7"}'` does what `herdr pane focus` cannot.
  `herdr api schema --json` is the authority on method names and params.
- **Only the pane's own shell may relabel the space.** `55-herdr.zsh` calls
  `_herdr_relabel_by_git_remote` at load time, and any interactive zsh inherits
  `HERDR_WORKSPACE_ID` from the pane - so Claude Code's `zsh -i` shell-snapshot shells were
  renaming the space to whatever directory they started in. The `_HERDR_RELABEL_SHELL`
  marker is exported with the pane shell's `$$`; a child sees it under a different pid and
  skips both the load-time call and the `chpwd` hook. `exec zsh` keeps the same `$$`, so a
  reload still relabels. This is not a `chpwd` bug - a plain `cd` from Claude's Bash tool
  never fires it, because non-interactive zsh reads `.zshenv` only and never loads the
  fragment.
- **The marker can also leak the other direction: into a pane's own top-level shell.** A
  workspace created by `herdr workspace create` run from an already-loaded interactive
  shell inherits that caller shell's exported `_HERDR_RELABEL_SHELL`, not an unset one - so
  the new pane's real `-zsh` login shell sees a marker that matches neither empty nor its
  own `$$`, and never relabels at all, permanently. The guard also trusts `-o login`
  unconditionally now, since a pane's own top-level shell is always a login shell and a
  `zsh -i` snapshot child never is - that distinguishes them without relying on the
  marker's value being trustworthy.
- **A worktree's space-tree label is branch-only; org/repo goes on the tab instead.**
  `herdr worktree open` (see `seanodell-herdr`/`seanodell-start-work`) tags a workspace so
  the space tree nests it under its main checkout's row, which already shows org/repo - so
  `_herdr_relabel_by_git_remote` labels a worktree with just the branch (detected by
  `git rev-parse --git-dir` diverging from `--git-common-dir`) to avoid every worktree of one
  repo showing the identical label. But `herdr agent list` (the Agents sidebar) is flat, with
  no parent row to inherit org/repo from, and its default row template
  (`ui.sidebar.agents.rows`) shows `workspace` and `tab` side by side - so the same function
  also renames the *tab* to org/repo, scoped to worktrees only. A main checkout's tabs are
  real and user-named (`edit`/`git`/`docker` from the popup layout below); renaming one to
  org/repo there would clobber it for a workspace whose label already carries org/repo.
- **Nothing herdr offers opens a URL on the attached client.** `notification.show`
  and `client.window_title.set` are the only two socket-API methods that reach the
  client at all; `[remote]` has exactly one key, `manage_ssh_config`, and there is
  no port forwarding, tunnel, or env passthrough. Ctrl-click on a pane link is
  handled by the *server*, so under `--remote` it opens the remote machine's
  browser. The documented way to get a click to your own machine is the
  terminal-native bypass - Shift-Cmd-click, or `ui.mouse_capture = false` - which
  needs the URL visible as text and so does not help a TUI like gh-dash. What does
  cross is OSC 52, which is why `~/.local/bin/open` bridges to the clipboard
  instead of launching anything. Do not go looking for a URL-open API again.
- **The herdr server does not inherit `SSH_CONNECTION`**, and `session.snapshot`
  carries no client info, so nothing at runtime can tell a `--remote` attach from a
  local one. `~/.local/bin/open` keys off an unmanaged `~/.config/herdr/open-bridge`
  marker on each machine you attach to. Do not chezmoi-add that marker - it would
  land on the laptop and make a local `open` copy instead of open.
- **`notification.show` is dead unless `[ui.toast] delivery` is set.** It defaults
  to `"off"` and this repo's `config.toml` does not set it, so the call returns
  `{"shown":false,"reason":"disabled"}` and nothing appears. `[ui.toast.clipboard]`
  is a *different* setting, defaults to `enabled = true`, and is what flashes on an
  OSC 52 write. Do not add a `notification.show` call for feedback without turning
  delivery on first, which also switches on herdr's background agent notifications.
- **The sidebar is rendered from the *client's* config, not the server's.** On a `--remote`
  attach the UI uses the near machine's theme, sidebar settings and keybindings, so
  `[ui.sidebar.spaces]` here changes nothing on a screen attached from elsewhere - the same
  trap `hr`'s `--remote-keybindings server` exists for, and there is no equivalent switch for
  rows. Diagnose it by setting `theme.custom.sidebar_bg` to a loud color and reloading: no
  change means you are editing the wrong machine's config. The *tokens* cross fine, because
  workspace metadata comes from the server.
- **`git_status` is ahead/behind counts only, and renders nothing when both are zero.** It
  never looks at the working tree, no release through 0.9.3 or the 2026-09-29 preview adds a
  dirty indicator, and there is no token for one. A custom `$dirty` workspace metadata token
  pushed from a shell hook was built and then removed as not worth its upkeep: nothing fires
  on an editor save, so the count went stale constantly.
- **`herdr-mise-tasks` re-asserts focus from a `nohup`ed process** a moment after focusing
  inline, because a popup is modal and restores focus on close. It also skips panes whose
  `shell_pid` and `foreground_process_group_id` differ, and panes with an `agent` field.

## Popups

- **Popups are plugin panes, not `type = "popup"` bindings.** Titles, sizes, and commands
  all live in `home/dot_config/herdr/popups/herdr-plugin.toml`; the key bindings in
  `config.toml` are `type = "shell"` and do nothing but call `herdr-popup <entrypoint>`.
  The indirection exists because a manifest `title` renders on the popup border and a
  `type = "popup"` binding can never be named - see `toolkit:herdr`. Do not try `title`,
  `label`, or `name` on a binding again.
- **The manifest is one `[[panes]]` entry, and `config.toml` needs a matching
  `<prefix>ctrl+<letter>` binding.** Adding a tool means both, not one - the manifest's
  `id` is the entrypoint the binding names by hand, and nothing validates that they still
  match. A renamed `id` without a matching rename in `config.toml` dead-keys silently.
  There used to be a single `ctrl+p` menu binding that listed every manifest entry with a
  `key` field, so a new tool needed no new binding - it was reverted because the extra
  keystroke and lookup cost more than the validation it bought. Keep the cheatsheet's
  `herdr/popups` rows in step with whatever letters `config.toml` actually binds.
- **A popup is a singleton, and nothing a popup spawns outlives it.** Upstream calls it "a
  singleton session resource"; a second `plugin.pane.open` while one is up is refused with
  `popup already open`. And herdr kills the popup's whole process tree on close - `nohup`
  does not help, and neither does `os.setsid()`. Both were measured, not guessed. Anything
  that must outlive a popup has to go through a plugin `[[actions]]` entry instead, which
  runs on the herdr server rather than as a child of the popup.
- **`herdr-mise-tasks`'s `nohup`ed focus re-assert cannot work, for that reason.** It is a
  known-dead line, not a working trick to copy. Fixing it means routing it through an
  action.
- **A plugin pane gets `HERDR_PLUGIN_CONTEXT_JSON`, not `HERDR_ACTIVE_*`.** Those vars only
  reach a `keys.command` shell. Inside the popup, read `tab_id` / `focused_pane_id` /
  `focused_pane_cwd` out of the JSON, and take the cwd from `$PWD` (`plugin.pane.open` set
  it). `herdr-mise-tasks` was silently finding no target pane until it did this. The struct
  is `PluginInvocationContext` in `herdr api schema --json`, and it carries more than those
  three: `workspace_id`, `workspace_cwd`, `workspace_label`, `tab_label`, `worktree`,
  `selected_text`, `clicked_url`. `workspace_cwd` is the one to anchor a layout to, since a
  focused pane's cwd may have wandered.
- **`herdr-popup` goes through `herdr-api plugin.pane.open`**, not the CLI, because
  `herdr plugin pane open --placement` omits `popup`.
- **`herdr-popup` relinks and retries whenever an open fails.** `herdr plugin link` needs a
  running server, and on a fresh machine `chezmoi apply` runs first; the apply script's
  hash would then stop it retrying and leave every popup dead. Keep that fallback.
- **A popup's `bash -lc` gets macOS's `/usr/bin/python3` 3.9, not the one on an
  interactive `PATH`.** So no `tomllib` - if a future popup script needs to parse TOML or
  otherwise shell out to python, it has to hold at that version, or reach for something
  else (awk, jq) the way `herdr-popup-env` and friends do.
- **Manifest commands are exec'd directly, with no shell**, so each one goes through
  `bash -lc` to pick up `PATH`. The working directory comes from the open request, where
  `herdr-popup` forwards `HERDR_ACTIVE_PANE_CWD`, which is what keeps lazygit and
  lazydocker opening in the active pane's repo.
- **A popup's `bash -lc` puts `/usr/bin` ahead of `~/.local/bin`.** macOS runs
  `path_helper` from `/etc/profile` in every login shell, and it rebuilds `PATH`
  with the system entries first, appending whatever was already there. So `open`
  and `pbcopy` resolved to the system copies inside every popup and the shims that
  bridge them to the attached client never ran - gh-dash opened a browser on the
  server, lazygit copied to the server's clipboard. `path_helper` also drops
  Homebrew entirely, so `fzf`, `jq` and `mise` are missing too - that is what
  broke `quick-help` and `mise-tasks`, which never went through the wrapper.
- **`home/dot_local/bin/herdr-popup-path` is the single fix, and it is sourced,
  not run.** It runs `brew shellenv` (searching the three standard prefixes) and
  re-prepends `~/.local/bin`. Every popup entrypoint sources it first:
  `herdr-popup-env`, `herdr-cheatsheet`, `herdr-mise-tasks`, and
  `herdr-popup-focus` (a plugin action, which is `bash -lc` too). A new popup
  script that skips it will die with "not found" the moment it starts.
- **External tools route through `herdr-popup-env`**, which sources `.env` and re-execs
  under `mise exec --` when the cwd has a mise config, so a popup sees the same project
  env a shell command would. `quick-help` and `mise-tasks` are excluded on purpose: one is
  a static viewer, the other already runs mise itself. They still need the PATH fix, which
  is why it lives in `herdr-popup-path` rather than in this wrapper.

## Space layout popup

- **`herdr-space` is the `space` popup (`<prefix>ctrl+s`) and nothing else.** It used to run
  from a pane inside the layout it was building, which is where `park_caller`, the
  wait-for-an-idle-caller dance, the adopt-the-unnamed-tab branch and the "has N panes,
  expected M" bail-out all came from. A popup is not a pane - no id, absent from `pane list`
  - so it can close every tab in the workspace without killing itself, and all of that logic
  is gone. It builds from scratch every time; there is no idempotent-fill-in path any more.
- **Build the new tab first, close the old ones after.** Closing every tab first takes the
  workspace to zero tabs, which closes the workspace itself. The order is the whole reason
  the rewrite works, not a stylistic choice.
- **The fresh env comes from the server, not from the popup.** Panes are spawned by the
  herdr server, so a new pane's env is the server's plus whatever `--env` passes. A popup's
  own environment never reaches the panes it creates - making new panes is the entire win.
- **Its manifest command sources `herdr-popup-path` in the `bash -lc` itself**, unlike every
  other entrypoint, because `herdr-space` is a `uv run --script` shebang and cannot source a
  bash file. It still needs the fix: `uv` and `herdr` both come from Homebrew.
- **A brand new pane answers `pane process-info` before its shell exists**, and that
  answer omits `shell_pid`, `foreground_process_group_id` and `foreground_processes`
  entirely rather than reporting an empty list - indexing them crashed the first version.
  Read every field with `.get`. `pane run` itself is not racy: eight back-to-back sends into
  a pane split milliseconds earlier all landed.
- **Final focus goes through the `focus` plugin action**, same as `herdr-mise-tasks` - a
  closing popup restores focus and kills anything it spawned. The `focus` Leaf flag in
  `TABS` picks the pane.

## Worktrees

- **Herdr's own worktree actions are the only route now** - `<prefix>shift+g`, the space
  right-click menu, `herdr worktree create`. The `herdr-worktree` popup that used to own
  `<prefix>ctrl+w` was deleted as redundant: the built-in dialog does the same prompt, and a
  `worktree.created` hook does the layout it used to do inline.
- **`[worktrees] directory` sets only the root; the `<repo>/<branch-slug>` under it is
  hard-coded.** So Herdr cannot reproduce `seanodell-git-workflow`'s
  `worktrees/<branch>/<org>/<repo>`, and there is no template key, no per-repo override, and no
  pre-create event to compute one from - `worktree.created`/`.opened`/`.removed` all fire after
  the fact. Sharing the root (`~/Development/worktrees`) is the closest it gets; org is dropped
  and a repo named like a branch's first segment would collide. Do not go looking for a path
  pattern setting again.
- **The built-in dialog branches off the source workspace's HEAD, not `origin/<default>`,
  and does no fetch.** That is what was given up with `worktree-add`, which fetched, resolved
  the default branch, and passed `--no-track`. `seanodell-start-work` still uses the task, so
  the standard layout and that behavior are both still reachable from there.
- **`[[events]] on = "worktree.created"` in `popups/herdr-plugin.toml` runs
  `herdr-worktree-created`**, which pulls the workspace and path out of
  `HERDR_PLUGIN_EVENT_JSON` and calls `herdr-space --workspace ID --cwd PATH`. Event names in a
  manifest are dotted (`worktree.created`), unlike the underscored `type` inside the payload.
- **`HERDR_PLUGIN_EVENT_JSON` is an envelope, `{"event": "...", "data": {...}}`**, so the
  payload the api schema documents sits under `.data` - and the workspace's id field is
  `workspace_id`, not `id`. Getting both wrong made the hook exit 0 in 60ms, indistinguishable
  from a hook that never fired, which is why the script fails loudly and prints the raw event
  rather than exiting 0 when a field is missing. Verified against a real
  `herdr worktree create`, not from the schema.
- **An event hook runs on the herdr server, not as a child of anything**, so unlike a popup it
  survives - and unlike a popup it gets no `HERDR_PLUGIN_CONTEXT_JSON` worth reading, only the
  event JSON. Its cwd is the plugin directory. A failure is silent apart from
  `herdr plugin log list`.
- **It still needs `herdr-popup-path`.** The hook command goes through `bash -lc` for the same
  reason every popup entrypoint does, so `path_helper` strips Homebrew and `uv`/`herdr` vanish.
- **`herdr-space --workspace ID --cwd PATH` skips the confirmation**, because the only thing it
  closes is the brand new workspace's default tab. With no arguments the script is unchanged:
  it still requires the plugin context and still confirms.

## Quick help popup

- **Adding a TUI popup means updating the cheatsheet in the same commit.** `<prefix>ctrl+h` renders `home/dot_config/herdr/cheatsheet.tsv` through `home/dot_local/bin/executable_herdr-cheatsheet`. A new tool needs three things: a `<tool>/start` row in the top block saying how you begin a command in it, a `<tool>/<area>` section of its keys, and a color in the `tint` map in the renderer. The binding itself is documented as a `herdr/popups` row. Untinted scopes fall back to magenta and read as lazygit.
- **Pull the keys from the tool's own docs, not from memory.** Every section in there was taken from upstream documentation or the installed binary. Guessed bindings are worse than absent ones.
- **The file is tab-separated, three columns, and order is meaningful.** fzf runs with `--no-sort`, so file order is display order: the `*/start` block and the `legend/*` rows are first on purpose. `awk -F'\t' 'NF!=3{print FNR}' cheatsheet.tsv` catches a malformed row.
- **`<leader>` and `<prefix>` are dimmed by the renderer** when they lead a longer key, so a row's key column should be written as `<leader>ff` or `<prefix>ctrl+g`, never spelled out as "space then f then f".
