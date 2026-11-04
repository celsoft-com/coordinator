---
name: markdown-review
description: "MUST READ whenever you and the user are writing, editing or reviewing a markdown document together and the user needs to read it: a design doc, plan, guide, README, spec or any other .md file. Publishes the file as-is to a Claude artifact that renders it, so the user reads it formatted and comments on it, and republishes after every change."
verified: 2026-10-25
---

# Markdown review

The user reads markdown rendered, not raw. While a markdown file is being written or reviewed
together, it lives on a Claude artifact made of three files:

1. **`index.html`:** this skill's `assets/index.html`, a renderer that never changes.
2. **`document.json`:** `{ "file": "<name>.md" }`, telling the renderer which file to load.
3. **`<name>.md`:** the markdown file itself, published unchanged under its real name.

The `.md` file in the repo stays the source of truth. The artifact is only a view of it.

## Publish

1. **Stage:** run this skill's `scripts/stage <markdown-file> <out-dir>`, with `<out-dir>` a
   folder for this document in the session's scratch directory, such as
   `<scratch>/markdown-review/<name>`. It prints three lines:
   ```
   PAGE: <out-dir>/index.html
   MANIFEST: <out-dir>/document.json
   MARKDOWN: <name>.md <- <absolute path>
   ```
2. **Publish** with the Artifact tool:
   - `file_path`: the `PAGE` path.
   - `files`: `{"document.json": "<MANIFEST path>", "<name>.md": {"from": "<absolute path>", "contentType": "text/markdown"}}`.
   - `icon`: `document`, on the first publish only.
   - `description`: one sentence naming the document.
3. **Link:** give the user the artifact link.

A `files` source must be under the working directory or the scratch directory. When the
markdown file is elsewhere, copy it into `<out-dir>` first and publish the copy.

Images the markdown references by relative path render only if published too: add each to
`files` under the same relative path.

## After every change

Republish whenever the markdown file changes, without being asked:

- **Same session:** publish again with the same `file_path` and the `<name>.md` entry in
  `files`. The page and `document.json` need no restaging.
- **Later session:** the scratch folder is gone. Run `scripts/stage` again, read the artifact
  with `action: "read"`, then publish with its `url`.
- **Renamed file:** restage so `document.json` names the new file, and remove the old one
  with `"<old>.md": null` in `files`.

## Review

Comments use the artifact's built-in comments: the user selects text and comments on it, and
you read and answer the threads with `ArtifactComments`. Never add a comment or notes UI to
the page; see the `artifacts` skill.

Apply the changes a comment asks for to the `.md` file in the repo, never to the artifact,
then republish.

## The renderer

- **Markdown:** GitHub-flavored, through `marked`, sanitized with `DOMPurify`.
- **Diagrams:** fenced `mermaid` blocks render as diagrams.
- **Title:** the browser tab shows the document's first heading.
- **Outline:** a side panel lists the headings and jumps to each; it and the document scroll
  separately, and on narrow screens it opens from an Outline button.
- **Themes:** light and dark follow the viewer.

Change the renderer only in this skill's `assets/index.html`, so every document gets the fix.
