// Feedback, its hub side (hub/features.js; its UI side is feature-feedback.js): the user's feedback for a slot, sent:
// Claude drafts an issue in the slot's repo from what they said (draft.js, the one way issues are written), the
// screenshot they gave is kept as the issue's document `feedback`, and the slot gets a task for the issue (Tasks).
// Run by Node on the hub, never loaded by the mod.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSlot } from "../shared/shared.js";
import { taskFor } from "../shared/feature-tasks.js";
import { Refusal } from "../worker/refusal.js";
import { create } from "../worker/issues.js";
import { hubLog } from "../worker/hub-log.js";
import { draft } from "./draft.js";
import { publish } from "./docs.js";

export const DOC = "feedback";
const IMAGE = /^(png|jpeg)$/;
const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// { text, image: { type: png or jpeg, b64 } or null } from the user for the slot: the issue made, with the task added
// (and told to the slot's agent, as Tasks tells one the user adds).
async function send(slot, { text, image = null }, { change }) {
  const at = parseSlot(slot ?? "");
  if (!at) throw new Refusal(`${slot} isn't a slot: repo@group.`, 2);
  if (!hubLog().state().slots?.[slot]) throw new Refusal(`${slot} isn't a slot the hub has.`, 3);
  if (image && !IMAGE.test(image.type ?? "")) throw new Refusal("A screenshot is a PNG or a JPEG.", 2);
  const d = draft(text);
  const shot = image ? `screenshot.${image.type === "jpeg" ? "jpg" : "png"}` : null;
  const body = shot ? `${d.body}\n\nThe user's screenshot is this issue's document \`${DOC}\`: \`docs\` on the bus, with its name, gives its files, ${shot} among them.` : d.body;
  const issue = create({ slug: d.slug, title: d.title, body, repos: [at.repo], type: d.type, priority: d.priority });
  if (shot) {
    const dir = mkdtempSync(join(tmpdir(), "coord-feedback-"));
    try {
      writeFileSync(join(dir, shot), Buffer.from(image.b64, "base64"));
      writeFileSync(join(dir, "index.html"), `<!doctype html><meta charset="utf-8"><title>${escape(d.title)}</title><body style="font-family: system-ui; margin: 24px"><h1>${escape(d.title)}</h1><p style="white-space: pre-wrap">${escape(text.trim())}</p><img src="${shot}" style="max-width: 100%"></body>`);
      publish({ slug: issue.id, name: DOC, path: dir, title: "Feedback", by: "the user" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const after = await change("tasks", { text: taskFor(issue) });
  return { ...issue, task: after.items.at(-1).id };
}

export default { name: "feedback", actions: { send: { writers: "user", run: send } } };
