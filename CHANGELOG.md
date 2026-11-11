# Changelog

## 0.1.2 (2026-11-10)

- A Profile's page shows each Event Handler's and Action's variables on its row and, with what each holds, in its dialog.
- Agents plan data model and UI work in two rounds: the approach with its data model and mockups first, then the rest one question at a time.

## 0.1.1 (2026-11-10)

- The coordinator is MIT licensed, and the package ships its LICENSE.
- `adopt` brings work already running in Herdr under the bus: name its Claude Session, and resume continues that conversation wired to the bus. Adopting a slot again replaces its record, and a refusal for a branch checked out elsewhere names the commands that fix it.

## 0.1.0 (2026-11-10)

First public release.

- One server runs a bus and a web page for Claude Code agents in Herdr: start agents on tracks in your repos, message them, answer their questions, and land their work, from your computer or your phone.
- Every agent works in a worktree of its own and reaches GitHub only through the bus, which lands its work by a push or a PR as each repo says; Landing Scripts run before, during, and after each landing.
- Agents plan before they build, publishing plans and other pages as their issue's documents, which the coordinator keeps for good and serves.
- Profiles kept in your repos set what each repo's agents get: skills from each source (shipped, attached folders, npx skills, marketplace plugins), event handlers, and actions.
- Runs on macOS and Linux; `npx @celsoft/coordinator init <folder>` makes a coordinator folder.
