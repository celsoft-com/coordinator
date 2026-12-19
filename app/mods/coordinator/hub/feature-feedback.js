// Feedback, its hub side (hub/features.js; its UI side is feature-feedback.js): the user's feedback for a slot, sent:
// Claude drafts an issue in the slot's repo from what they said (draft.js, the one way issues are written), the
// screenshots they gave are kept as the issue's document `feedback`, and the slot gets a task for the issue in its Runbooks.
// Run by Node on the hub, never loaded by the mod.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSlot } from "../shared/shared.js";
import { taskFor } from "../shared/feature-runbook.js";
import { Refusal } from "../worker/refusal.js";
import { create } from "../worker/issues.js";
import { hubLog } from "../worker/hub-log.js";
import { draft } from "./draft.js";
import { publish } from "./docs.js";

export const DOC = "feedback";
const IMAGE = /^(png|jpeg)$/;
const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// The name each screenshot is kept under in the document: screenshot.png, then screenshot-2.png, screenshot-3.jpg...
const shotName = (image, i) => `screenshot${i ? `-${i + 1}` : ""}.${image.type === "jpeg" ? "jpg" : "png"}`;

// { text, images: [{ type: png or jpeg, b64 }] } from the user for the slot: the issue made, with the task added (and
// told to the slot's agent, as Tasks tells one the user adds).
async function send(slot, { text, images = [] }, { change }) {
  const at = parseSlot(slot ?? "");
  if (!at) throw new Refusal(`${slot} isn't a slot: repo@group.`, 2);
  if (!hubLog().state().slots?.[slot]) throw new Refusal(`${slot} isn't a slot the hub has.`, 3);
  if (!Array.isArray(images) || images.some((i) => !IMAGE.test(i?.type ?? ""))) throw new Refusal("A screenshot is a PNG or a JPEG.", 2);
  const d = draft(text);
  const shots = images.map(shotName);
  const said = shots.length === 1
    ? `The user's screenshot is this issue's document \`${DOC}\`: \`docs\` on the bus, with its name, gives its files, ${shots[0]} among them.`
    : `The user's ${shots.length} screenshots are this issue's document \`${DOC}\`: \`docs\` on the bus, with its name, gives its files, ${shots.join(", ")} among them; read them all.`;
  const body = shots.length ? `${d.body}\n\n${said}` : d.body;
  const issue = create({ slug: d.slug, title: d.title, body, repos: [at.repo], type: d.type, priority: d.priority });
  if (shots.length) {
    const dir = mkdtempSync(join(tmpdir(), "coord-feedback-"));
    try {
      images.forEach((image, i) => writeFileSync(join(dir, shots[i]), Buffer.from(image.b64, "base64")));
      const imgs = shots.map((s) => `<img src="${s}" style="max-width: 100%; display: block; margin-top: 16px">`).join("");
      writeFileSync(join(dir, "index.html"), `<!doctype html><meta charset="utf-8"><title>${escape(d.title)}</title><body style="font-family: system-ui; margin: 24px"><h1>${escape(d.title)}</h1><p style="white-space: pre-wrap">${escape(text.trim())}</p>${imgs}</body>`);
      publish({ slug: issue.id, name: DOC, path: dir, title: "Feedback", by: "the user" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const after = await change("runbook", { add: { kind: "work", text: taskFor(issue) } });
  return { ...issue, task: after.sections[""].at(-1).add.id };
}

export default { name: "feedback", actions: { send: { writers: "user", run: send } } };
