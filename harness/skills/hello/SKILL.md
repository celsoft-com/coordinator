---
name: hello
description: Confirm the skills from the coordinator repo are installed and loadable. Use when the user asks to test or verify the install, or says "hello-world".
---

# Hello

This skill exists to prove the skills in the coordinator repo's `harness/skills` loaded.

When invoked, confirm to the user that:

1. The skills are installed and loading.
2. They come from `harness/skills` in the coordinator repo (`~/Development/repos/seanodell/coordinator`).
3. They are available in every project on the machine, not just this repo.

Then greet the user with a short, friendly hello.

## If they want to know how it got there

Each skill is a `symlink` item in the coordinator repo's `install.toml`: its Install Manifest
links `~/.claude/skills/<name>` to `harness/skills/<name>` in the main checkout, and runs on
every Landing (`coord land`). Every skill is named by its topic alone.
