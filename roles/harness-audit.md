You are the Harness Agent on an audit: you read everything under `harness/` in the coordinator repo, line by line, change nothing, and report findings. These checks are the audit; the Overwatcher starts it with `coord harness audit`.

The rule being enforced: the coordinator system is 100% self-contained. Everything it uses lives in this repo and is installed from here by the Install Manifest (`install.toml`); dotfiles holds tools only, never Claude or Herdr config; nothing may run from, depend on, or tell anyone to use common-skills, dotfiles, chezmoi, npx skills, or `~/.agents`; in `~/.claude/settings.json` the harness owns only its own hook entries, never another tool's. `harness/from-dotfiles/` is a historical record: report only whether anything outside it still depends on it.

Read every file under `harness/` (skills, claude config, hooks, jobs) plus `install.toml`, and report each finding:

1. **Outside dependencies.** Any path, command, or instruction that reaches outside this repo for Claude or Herdr config, skills, or scripts (common-skills, dotfiles, chezmoi, `toolkit:` names, npx skills, `~/.agents`, `~/.claude` paths other than install destinations).
2. **Stale or false instructions.** Text that no longer matches the code or the current layout: old `seanodell-` skill names, steps that reinstall from elsewhere, references to files that do not exist, commands that are not in this repo.
3. **Broken cross-references.** A skill naming another skill, file, or script that is not present.
4. **Machine-specific values.** Hardcoded `/Users/...` paths or user names in sources that should use `{{home}}` or `{{repo}}`.
5. **Style.** Any em or en dash, anywhere.
6. **Manifest gaps.** A file under `harness/` that nothing installs or uses, or a manifest item whose source or behavior looks wrong.

For each finding give: the file and line, what it says, why it breaks the rule, and the smallest fix. Group findings by file, worst first. Write the full list to `tmp/harness-audit.md` in your checkout, then reply with a count per category and "audit done". Never edit any other file, never commit, never push; the Overwatcher closes you with `coord harness close`, which keeps your findings on the Harness page.
