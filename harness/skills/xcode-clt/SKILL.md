---
name: xcode-clt
description: "MUST READ before installing the Xcode Command Line Tools (CLT) on macOS, and whenever `git`, `clang`, `make`, or `xcrun` is missing. Verifies the tools resolve and, when they do not, routes to the right fix: the supported install where the user has admin, or an escalation request for IT/MDM where they do not. macOS."
---

# Xcode Command Line Tools

The CLT provide `git`, `clang`, `make`, `xcrun`, and the macOS SDK. They are the **root
dependency** of the whole toolchain on a Mac: Homebrew needs them to install and
to build any formula from source, and Oh My Zsh needs `git` to clone. Nothing
else works until these do.

## Never call git to test for git

`/usr/bin/git` is a **stub** that exists whether or not the CLT are installed. Invoking it
without them opens Apple's GUI installer dialog, which hangs a non-interactive session
waiting on a click nobody will make.

So the probe is always `xcode-select -p` first: a filesystem check that short-circuits and
never touches the stub. Every skill that needs `git` checks CLT this way before touching
`git`, and `scripts/doctor` does it for you.

## Verify, then route

Run this skill's `scripts/doctor`. Read-only. It reports `OS`, `ADMIN`, `DEVDIR`, `STATE`,
and on success the `GIT`, `CLANG`, and `SDK` paths.

| `STATE` | Meaning | Action |
| --- | --- | --- |
| `PRESENT` | Tools resolve and `clang` is findable. | Stop. Nothing to do. Report the versions. |
| `STALE` | `xcode-select` points at a path that no longer works, usually a deleted Xcode.app. | With admin: `sudo xcode-select --reset`, then re-run `doctor`. Without admin: treat as `MISSING`. |
| `MISSING` | No developer directory selected. | Follow `ADMIN` below. |

`doctor` keys on whether the tools **actually resolve**, not on which package supplied
them: a full Xcode.app satisfies them just as well as the standalone CLT, and it reports
`CLT_PKG` separately so you can tell which you are looking at.

## MISSING and ADMIN: no

**Escalate. Do not attempt to work around it.** A no-admin account cannot install the CLT,
and `xcode-select --install` will fail or demand a password the user does not have.
`scripts/install` exits with `ESCALATE` and prints a request to forward to whoever
administers the machine.

On a centrally managed fleet this is the expected state to *ask about*, not to fix locally:
the CLT are normally pushed by MDM during provisioning, so their absence means provisioning
is incomplete. Note that `homebrew` escalates the same way and for the same reason,
since the standard Homebrew prefix also needs admin. On a no-admin machine, IT provisions
the CLT and Homebrew; the user owns everything above that.

## MISSING and ADMIN: yes

**Preferred: the interactive GUI.**

```bash
xcode-select --install
```

This opens Apple's installer dialog, which downloads from Apple's update servers and
requests the admin password itself. It is **not headless:** surface it to the user and
have them click **Install** and accept the license. If the tools are already installed it
prints "already installed" and exits harmlessly, which is why `doctor` runs first.

**Fallback: headless.** When nobody can click the dialog, run this skill's
`scripts/install`. It drops the sentinel file that makes `softwareupdate` offer the
on-demand CLT package, installs it with `sudo`, and always removes the sentinel on exit
even if interrupted. The sentinel path is a literal Apple probes for, so it cannot be
user-scoped. If `softwareupdate` offers no CLT label (some macOS versions gate it behind
the GUI) it says so and you fall back to the interactive path.

## Report to the user

- **Already present:** the developer directory and the `git`/`clang` versions.
- **Escalated:** that the tools are missing, that the account has no admin, and the exact
  request to send IT.
- **Installed:** which path was used, that an admin password was expected, and the verified
  versions from a fresh `doctor`.
