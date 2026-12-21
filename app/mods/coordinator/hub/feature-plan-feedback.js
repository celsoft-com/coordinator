// Plan feedback, its hub side (hub/features.js; its UI side is feature-plan-feedback.js): the user's request for
// changes to one version of a document a slot's Runbook waits on (a Wait on a document, such as a plan), sent from the
// document's page or its Wait in the Slot view. Recorded on the document's issue as the user's comment naming the
// document and version, and told to each slot whose Runbook waits on it, as a message from the user (a slot with no
// agent started for it, as any message of theirs starts one), so its agent revises the document and republishes it
// under the same name, its Wait staying open on the new version. Keeps no data of its own; answered inside the hub's
// server (`quick`), as a comment is. Run by Node on the hub,
// never loaded by the mod.

import { hubLog } from "../worker/hub-log.js";
import { show, comment } from "../worker/issues.js";
import { Refusal } from "../worker/refusal.js";
import { docUrl, parseIssue } from "../shared/shared.js";
import { next, onRunbook } from "../shared/runbook.js";
import { treeOf, issueFor } from "../shared/feature-runbook.js";

// The slots whose Runbook has a Wait running on the document `name` of the issue `id`.
export function waitingOn(state, id, name) {
  return Object.entries(state.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) return [];
    try {
      const tree = treeOf(runbook, state, slot);
      return next(tree).running.some((x) => x.kind === "wait" && x.with?.for === "document" && x.with.document === name && issueFor(state, slot, tree, x) === id) ? [slot] : [];
    } catch {
      return [];
    }
  });
}

// { issue, document, version, at?, text } from the user, about the version of the document they read (`at` when it was
// published, so one republished in place is told apart): recorded and told to each slot waiting on it. Refused for a
// version replaced since, and for a document nothing waits on.
async function send(repo, { issue: ref, document: name, version, at, text }, { message }) {
  const said = String(text ?? "").trim();
  if (!said) throw new Refusal("Say what to change.", 2);
  const issue = show(ref, repo);
  if (parseIssue(issue.id)?.repo !== repo) throw new Refusal(`${issue.id} isn't an issue of ${repo}.`, 2);
  const state = hubLog().state();
  const slots = waitingOn(state, issue.id, name);
  if (!slots.length) throw new Refusal(`Nothing waits on ${name} of ${issue.id}: requesting changes is for a document a slot's Runbook waits on.`, 3);
  const newest = state.docs?.[repo]?.[issue.slug]?.[name]?.versions?.at(-1);
  if (!newest || newest.n < version) throw new Refusal(`There's no version ${version} of ${name} on ${issue.id}.`, 3);
  if (newest.n !== version || (at !== undefined && newest.at !== at)) throw new Refusal(`Version ${version} of ${name} was replaced by version ${newest.n}, published ${newest.at}: read it first.`, 4);
  const { issue: saved } = comment(issue.id, { text: said, by: "the user", doc: { name, version } });
  const made = saved.comments.at(-1).at;
  const r = (await import("./api.js")).reach();
  const link = r ? ` (${docUrl(r.url, issue.id, name, version)})` : "";
  const told = `Changes requested on ${name}, version ${version}, of ${issue.id}${link}:\n${said}\nRevise ${name} and republish it under the same name (\`doc\` with name ${name}); your Wait on it stays open and puts the new version before the user. Their words are also its issue's comment made at ${made}.`;
  const sent = [];
  for (const slot of slots) {
    const { m, wake } = await message(slot, told);
    sent.push({ slot, state: m?.state ?? null, ...(wake ? { wake } : {}) });
  }
  return { comment: made, slots, sent };
}

export default { name: "plan-feedback", on: "repos", actions: { send: { writers: "user", quick: true, run: send } } };
