---
name: serve
description: "Serve local HTML or static assets over HTTP with live reload, on localhost or reachable from another device over the LAN or Tailscale, so a page can be opened in a real browser instead of as a file:// URL. Use when the user asks to serve, preview, or open a local page or static site, or when something you built needs a real HTTP origin (fetch, modules, CORS, service workers). Not for running an app's own dev server: use that project's start command instead."
verified: 2026-08-24
---

# Serve a local file over HTTP

One command, no setup, no config file, no dependency install. `scripts/serve` runs a
detached python3 server per target.

## The one rule: name what gets served

**The server serves exactly what your `--allow` patterns match, and nothing else. There are
no other content checks.** No gitignore awareness, no dotfile skipping, no secret detection.
A pattern that reaches a `.env`, a private key, or `.git/` will serve it, to whoever can
reach the port.

So **you** choose the patterns, and you choose them narrowly. This is a real decision, not a
formality: get it wrong and you publish a credential.

1. **Start from the entry file.** `--allow 'report.html'` is a complete, safe answer for a
   single page.
2. **Add only the asset paths that page actually needs**, scoped to a directory:
   `--allow 'assets/**' --allow 'css/*.css'`.
3. **Never reach for `**` or `**/*`** to save yourself from reading the page. Serving a whole
   tree is the failure mode this design exists to prevent.
4. **Look before you widen.** `ls` the directory you are about to match. If a pattern would
   pull in anything you cannot name and vouch for, tighten it.

Running with no `--allow` at all serves the entire tree under the root. The wrapper prints
`WARNING: no --allow given; the entire tree under ROOT is served.` Treat that warning as a
bug in your invocation. Do it only if the user explicitly asked for a whole directory and
you have told them plainly what is in it.

## Start

```bash
scripts/serve start <file-or-dir> --allow '<glob>' [--allow '<glob>' ...]
```

- A **file** serves its parent directory and auto-scopes the allowlist to just that file.
  `serve start report.html` is already narrow; no `--allow` needed.
- A **directory** needs explicit patterns. Patterns are globs relative to the root, with
  stdlib `glob` semantics (`*`, `?`, `[abc]`, and `**` for recursive).
- `index.html` is used as the directory index when a pattern matches it.
- Prints `URL:`, `ID:`, `ROOT:`, `RELOAD:`, `BIND:`, `ALLOW:`, `MATCHED:`, `IDLE_MINUTES:`,
  `LOG:`, one per line.

**Check `MATCHED:` before handing over the URL.** It is the file count your patterns
resolved to. A number far larger than you expected means a pattern is too broad: stop and
tighten it rather than shipping the URL.

Give the user the `URL:` line. Do not open the browser yourself unless asked.

Flags:

| Flag | Effect |
| --- | --- |
| `--allow GLOB` | Serve files matching this glob, relative to the root. Repeatable. |
| `--idle MIN` | Shut down after MIN minutes with no requests. Default 30. |
| `--no-reload` | Serve bytes verbatim, no injected script. |
| `--bind WHERE` | `local` (default), `lan`, `tailscale`, or a literal address. |

**Leave `--idle` alone.** The 30 minute default is what stops a forgotten server running
for days. `--idle 0` disables shutdown entirely and is almost never what you want: a server
left on `lan` or `tailscale` with no timeout stays reachable to other machines indefinitely.
Pass it only when the user explicitly asks for a server that outlives the session, and say
plainly that it will run until stopped.

**The script owns the port.** It picks the first free one and puts it in the URL it prints.
Never choose, check, or mention a port: just relay the `URL:` line.

## Choosing the bind target

Run this first and offer the user the targets it reports as available:

```bash
scripts/serve hosts
```

It prints one line per target (`local: 127.0.0.1 localhost`, `lan: <ip> <ip>`,
`tailscale: <ip> <magicdns-name>`) or `UNAVAILABLE` for one that cannot be resolved
(no default route, Tailscale not installed or logged out).

**Ask with `AskUserQuestion`, not in prose**, offering only the available targets (an agent
Coordinator started asks as a question in your Runbook instead: `step`, a Wait with
`for: "answer"`, the targets its choices):

- **Local (recommended):** `127.0.0.1`, this machine only.
- **LAN:** reachable from other devices on the same network, e.g. a phone on the same wifi.
- **Tailscale:** reachable from your tailnet devices anywhere, over the MagicDNS name.

Skip the prompt only when the user already named the target ("serve it on tailscale", "just
localhost").

Each target binds **that address only**, so a Tailscale server is not exposed to the LAN and
vice versa. Widen the bind and the allowlist matters more, not less: tighten patterns before
choosing `lan` or `tailscale`.

## Manage

```bash
scripts/serve hosts             # available bind targets
scripts/serve list              # id, url, root for every live server
scripts/serve stop <id|port>    # or: stop all
scripts/serve log <id|port>     # recent requests; -n N for more lines
```

Servers outlive the session, so `list` first rather than starting a second one for the same
directory. Dead entries are reaped automatically.

## Live reload

Reload is **on by default**. The server injects a small script before `</body>` of every HTML
response; it long-polls `/__reload`, and the browser reloads when any **allowed** file
changes. So editing a file is enough: never tell the user to refresh, and never restart the
server after an edit.

Consequences worth knowing:

- **Patterns are re-evaluated as it runs.** A file created later that matches an existing
  pattern is served, and triggers a reload, with no restart. A pattern is a standing
  instruction, not a one-time snapshot: another reason to keep it narrow.
- **HTML is modified in flight.** Use `--no-reload` when byte-for-byte output matters.
- **An open tab keeps the server alive**, because its polling counts as traffic. The idle
  timer fires once the last tab closes.
- **Reload polls are excluded from the log**, so `serve log` shows only real requests.

## Reading the log to debug a page

`serve log` is the fastest way to find out why a page looks wrong. Two lines matter:

- **`404`** on an asset: the file is missing, or your patterns do not cover it. Check the
  patterns first; a missing stylesheet is usually an allowlist gap, not a missing file.
- **`BLOCKED "<path>" (no allow pattern matches)`:** the page asked for something outside
  the allowlist. Widen deliberately and narrowly, or leave it blocked.

## What the server guarantees on its own

Only these, and they are about paths, not content:

- **Requests cannot escape the root.** `../` and percent-encoded traversal are refused.
- **A match that resolves outside the root is dropped**, so a symlink in the tree cannot
  be used to reach `/etc/hosts` or a sibling repo.
- **Only files are served.** Directories resolve to an index or a listing of allowed files.

Everything else is your patterns. The server will not second-guess them.

## Failure

`scripts/serve` reports `FAIL: <reason>` and exits non-zero.

- **`python3 not found`:** install it with `xcode-select --install` (the Command Line Tools
  carry it) or `brew install python`.
- **`no free port`:** everything in 8000-8099 is taken; `serve list` and `serve stop`
  something.
- **`bind target ... is unavailable`:** run `serve hosts` and pick a target it lists.
- **`server did not start`:** the last 20 log lines are printed above the failure.

## Not this skill

- **A project's own dev server** (Vite, Next, Django, `mise run dev`): run that instead;
  this serves static files only, with no build step and no API.
- **Sharing a page with someone outside your network:** publish an Artifact, or deploy it to
  a static host. `--bind lan` reaches the local network only and `--bind tailscale`
  reaches your tailnet only; neither is a public URL.
