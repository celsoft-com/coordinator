# nvim config — notes for Claude

This is a LazyVim starter checkout. Most of it is scaffold; some of it is Sean's own.

## What belongs in chezmoi

Track it once it's actually *ours* — authored or deliberately edited by Sean (or Sean and Claude together) — not because it happens to live in this directory. Concretely:

- **Track**: anything we've written or changed — `lua/config/*.lua`, `lua/plugins/custom/**`, `init.lua`, `lazy-lock.json` (pins exact plugin commits; without it a fresh machine won't reproduce the same versions), `lazyvim.json` (records which `:LazyExtras` are enabled — same reasoning as lazy-lock.json), and any top-level `lua/plugins/*.lua` file once it's actually been edited from its starter default (check content, not mtime — a file can have a newer mtime without being genuinely edited; `dashboard.lua`, `explorer.lua`, and `markdown.lua` are examples of real customization, not scaffold, despite the bare LazyVim starter not shipping them at all).
- **Don't track (yet)**: untouched LazyVim starter scaffold — `example.lua`, `LICENSE`, `README.md`, and the near-empty `lua/config/{keymaps,autocmds,options}.lua` stubs (byte-identical to the starter template's own placeholder text). If one of these ever gets real content added, it graduates to "track it."
- **Never track**: `~/.local/share/nvim/lazy/` (plugin source, cloned by lazy.nvim from `lazy-lock.json` + the specs — reproducible, not hand-authored) or anything under `~/.local/share/nvim`/`~/.local/state/nvim` generally (shada, swap, undo history, lazy's own update-checker timestamps — machine-local runtime state).

chezmoi does not auto-track new files — after creating or editing something that qualifies, run `chezmoi add <path>`. `chezmoi unmanaged ~/.config/nvim` lists anything still untracked if you're unsure what's been missed.

## Adding a custom plugin or keymap

Put it in `lua/plugins/custom/`, one file per concern. Don't add to the top-level `lua/plugins/*.lua` files — those are LazyVim's starter template, not ours (see above).

### The subfolder gotcha

lazy.nvim's `{ import = "plugins" }` (`lua/config/lazy.lua`) does not recursively scan nested `.lua` files — a subfolder is only picked up if it has its own `init.lua`. `lua/plugins/custom/init.lua` already handles this: it `require`s every sibling file in that folder and merges their specs into one list. So adding a new plugin/keymap just means dropping a new file in `custom/` that returns a normal lazy.nvim spec table — nothing else to wire up.

## Clipboard

LazyVim sets `opt.clipboard = vim.env.SSH_CONNECTION and "" or "unnamedplus"`. So `y`/`p` are the
system clipboard on a local nvim, but inside an SSH'd herdr pane `'clipboard'` is deliberately left
unset and only `"+y` / `"+p` reach the host, via nvim's OSC 52 provider. Note nvim's own
`:h clipboard-osc52` warns that a terminal multiplexer can inhibit OSC 52 auto-detection, so this is
not guaranteed to work through herdr - if it does not, `vim.g.clipboard = 'osc52'` forces it.
