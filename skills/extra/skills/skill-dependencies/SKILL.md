---
name: skill-dependencies
description: "How a skill handles a tool it needs: declare it via uv or mise so it is never missing; react to a genuine miss with one install and one retry; stop and ask rather than improvise. Read when a skill's command fails because a tool is not found."
verified: 2026-09-02
---

# Handling Missing Dependencies

Every skill in this collection defers to this skill for missing-tool handling. Skills never
precheck for tools and never hand-roll their own install logic.

This skill owns the **posture**: when to declare, when to react, when to stop. It does not
own how any particular tool is installed. Those live in one place each:

| Tool | Skill that owns installing it |
| --- | --- |
| Homebrew | `homebrew` |
| mise | `mise` |
| Xcode Command Line Tools | `xcode-clt` |
| Anything a shell needs to know about | `shell-config` |

Never restate an install command from one of those here, and never invent a second way to
install something they cover. If one of them is wrong, fix it there.

## Core rule: assume, don't check

Assume the tools are already installed. **Run the real command directly.** Never precheck
(`command -v`, `which`, `--version`) before doing the work: that spends time on the normal
path, where everything is present.

Only **react** when a command fails because a tool is missing (`command not found`,
exit 127).

## Three tiers, in order

1. **Declare it. The default, always first.** `uv` (PEP 723 `dependencies`) and mise
   (`#MISE tools={...}`) each provision what they cover, so a script's real dependencies
   belong in its own header, checked against `mise registry` for what mise can supply. A
   declared dependency never goes missing, which is why this tier is not really about
   failure handling at all.
2. **React with one install, then one retry.** For a tool this collection owns, follow that
   tool's own skill from the table above. For a script's tool dependency that `mise registry`
   genuinely has no entry for, `brew install <formula>` and retry the original command once.
   No approval needed here: a named formula is a known, deterministic, low-risk install.
3. **Stop and ask.** If the install fails, or nothing packages the tool, present the user with
   at least one concrete option and get approval. Do not improvise: no manual download, no
   alternate package manager, no silently skipping the step.

## Reacting to a missing tool

`uv` and `mise` are peers. Neither provisions the other, and neither substitutes for the
other: when a command calls `uv`, run `uv`; when it calls `mise`, run `mise`.

- **`uv` missing:** `brew install uv`, then retry the original command exactly as written.
- **`mise` missing:** follow `mise`, which installs it from its own official
  installer rather than through Homebrew, then retry.
- **`brew` missing:** follow `homebrew`, which installs it at the standard prefix
  and wires it into the shell through a `shell-config` fragment, then retry.
- **A script's declared tool missing:** the script's own `#MISE tools={...}` header should
  have covered it; fix the header rather than installing by hand.

If `uv run …` fails because `uv` is not found, the fix is `brew install uv` then `uv run …`
again. Never reach for mise to supply uv (`mise exec -- uv`, `mise use uv`), and never move a
failing mise command onto uv. Install the tool that is missing; run the command that was
written.

## Never

- Never precheck for a tool before using it.
- Never provide a missing tool by routing it through another; install the missing tool itself.
- Never substitute one tool for another; run the command that was written.
- Never ask the user to install something a skill can install reactively.
- Never use `sudo`, and never assume admin access. Where a tool genuinely needs privileges the
  user may not have, its own skill says what to do, including when to escalate to IT.
- Never improvise past a failed or unavailable install. That is tier 3: stop and ask.
