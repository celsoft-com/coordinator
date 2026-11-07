# Changelog

## 0.1.0 (2026-11-07)

First public release.

- One server runs a bus and a web page for Claude Code agents in Herdr: start agents on tracks in your repos, message them, answer their questions, and land their work, from your computer or your phone.
- Every agent works in a worktree of its own and reaches GitHub only through the bus, which lands its work by a push or a PR as each repo says.
- Profiles, skill groups, event handlers, and actions set what each repo's agents get; the Home keeps them as files you can commit.
- Runs on macOS and Linux; `npx @seanodell/coordinator init <folder>` makes a coordinator folder.
