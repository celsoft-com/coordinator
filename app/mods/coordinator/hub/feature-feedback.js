// Feedback, its hub side (hub/features.js; its UI side is feature-feedback.js): the user's feedback for a slot, sent:
// Claude drafts an issue in the slot's repo from what they said (draft.js, the one way issues are written), the
// screenshots they gave are kept as the issue's document `feedback`, and the slot gets a task for the issue in its Runbooks.
// An issue filed in the wrong repo is sent on (`forward`): opened again in the right one, its documents with it.
// Run by Node on the hub, never loaded by the mod.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSlot } from "../shared/shared.js";
import { openGoals } from "../shared/feature-runbook.js";
import { Refusal } from "../worker/refusal.js";
import { create, show, close, setLeash } from "../worker/issues.js";
import { hubLog } from "../worker/hub-log.js";
import { draft } from "./draft.js";
import { publish, list } from "./docs.js";

export const DOC = "feedback";
const IMAGE = /^(png|jpeg)$/;
const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// The name each screenshot is kept under in the document: screenshot.png, then screenshot-2.png, screenshot-3.jpg...
const shotName = (image, i) => `screenshot${i ? `-${i + 1}` : ""}.${image.type === "jpeg" ? "jpg" : "png"}`;

// { text, images: [{ type: png or jpeg, b64 }] } from the user for the slot: the issue made, with its Runbooks added
// to the slot, whose agent is handed their first Step, or told once that they wait behind what it's on.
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
  // What's done with it is the Runbooks bound to created, added to the slot for it.
  await change("runbook", { event: "created", for: issue.id, source: "feedback" });
  return issue;
}

// { issue, to } from the user: the open issue of this repo opened again in the repo `to` under its name, with its
// title, text, type, priority and leash, and each of its documents as it stands now (its screenshots among them); then
// closed, naming the new one, and its Goals taken out of the slots working on it, each told, since its work is no
// longer theirs. Its comments stay on it.
async function forward(repo, { issue: ref, to }, { change, send }) {
  const was = show(ref, repo);
  if (was.repo !== repo) throw new Refusal(`${was.id} isn't an issue of ${repo}.`, 2);
  if (was.state === "closed") throw new Refusal(`${was.id} is closed.`, 2);
  if (to === repo) throw new Refusal(`${was.id} is ${repo}'s already.`, 2);
  const made = create({ slug: was.slug, title: was.title, body: was.body, repos: [to], type: was.type ?? "task", priority: was.priority });
  if (was.leash) setLeash(made.id, was.leash);
  for (const d of list(was.id)) publish({ slug: made.id, name: d.name, path: d.folder, title: d.title, by: "the user" });
  close(was.id, { note: `Sent on to ${made.id}.` });
  const state = hubLog().state();
  for (const slot of Object.keys(state.slots ?? {}).filter((s) => parseSlot(s)?.repo === repo)) {
    const goals = openGoals(state.slots[slot].plugins?.runbook, state, slot, was.slug);
    if (!goals.length) continue;
    for (const g of goals) await change("runbook", { remove: g.address }, slot);
    await send(slot, `The user sent ${was.id} on to ${made.id}, closing it: its Goal is out of your Runbook, and its work isn't yours.`);
  }
  return show(made.id);
}

export default { name: "feedback", actions: { send: { writers: "user", run: send }, forward: { writers: "user", on: "repos", run: forward } } };
