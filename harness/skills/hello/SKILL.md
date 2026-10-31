---
name: hello
description: Confirm the common-skills collection is installed and loadable. Use when the user asks to test or verify the install, or says "hello-world".
---

# Hello

This skill exists to prove the `common-skills` collection loaded.

When invoked, confirm to the user that:

1. The collection is installed and its skills are loading.
2. It came from `seanodell/common-skills`.
3. It is available in every project on the machine, not just this repo.

Then greet the user with a short, friendly hello.

## If they want to know how it got there

```shell
npx skills add seanodell/common-skills -g
```

That works for Claude Code, Cursor, Codex, and any other agent reading the Agent Skills
spec. Every skill is named by its topic alone.
