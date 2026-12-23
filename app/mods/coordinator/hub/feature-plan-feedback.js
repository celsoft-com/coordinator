// Plan feedback, its hub side (hub/features.js; its UI side is feature-plan-feedback.js): the user's request for
// changes to one version of a document a slot's Runbook waits on (a Wait on a document, such as a plan), sent from the
// document's page or its Wait in the Slot view. Recorded on the document's issue as the user's comment naming the
// document and version, and told to each slot whose Runbook waits on it, as a message from the user (a slot with no
// agent started for it, as any message of theirs starts one), so its agent revises the document and republishes it
// under the same name, its Wait staying open on the new version. Keeps no data of its own; answered inside the hub's
// server (`quick`), as a comment is. Run by Node on the hub,
// never loaded by the mod.

import { hubLog } from "../worker/hub-log.js";
import { show, comment, openComments } from "../worker/issues.js";
import { Refusal } from "../worker/refusal.js";
import { docUrl, parseIssue, commentOn, commentText } from "../shared/shared.js";
import { next, onRunbook } from "../shared/runbook.js";
import { treeOf, issueFor, puts } from "../shared/feature-runbook.js";

// The slots whose Runbook has a Wait running that puts the document `name` of the issue `id` before the user.
export function waitingOn(state, id, name) {
  return Object.entries(state.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) return [];
    try {
      const tree = treeOf(runbook, state, slot);
      return next(tree).running.some((x) => puts(x, name) && issueFor(state, slot, tree, x) === id) ? [slot] : [];
    } catch {
      return [];
    }
  });
}

// Tells each slot waiting on the document, from the user: { slots, sent }.
async function tell(slots, told, message) {
  const sent = [];
  for (const slot of slots) {
    const { m, wake } = await message(slot, told);
    sent.push({ slot, state: m?.state ?? null, ...(wake ? { wake } : {}) });
  }
  return { slots, sent };
}
const issueIn = (repo, ref) => {
  const issue = show(ref, repo);
  if (parseIssue(issue.id)?.repo !== repo) throw new Refusal(`${issue.id} isn't an issue of ${repo}.`, 2);
  return issue;
};
const isText = (v) => typeof v === "string" && v.trim() !== "";

// { issue, document, version, at?, text, part?, quote? } from the user, about the version of the document they read
// (`at` when it was published, so one republished in place is told apart), or about a part of a plan: what it's part of
// and its words. Recorded and told to each slot waiting on it at once. On a plan it's open, shown on its page, until a
// version names it handled (docs.js publish) or the user takes it back. Refused for a document nothing waits on, and
// for a version replaced since unless it quotes its words.
async function send(repo, { issue: ref, document: name, version, at, text, part, quote }, { message }) {
  if (!isText(text)) throw new Refusal("Say what to change.", 2);
  const said = text.trim();
  if ((part !== undefined || quote !== undefined) && !(isText(part) && isText(quote))) throw new Refusal("A comment on a part needs its part and its quote.", 2);
  const issue = issueIn(repo, ref);
  const state = hubLog().state();
  const slots = waitingOn(state, issue.id, name);
  if (!slots.length) throw new Refusal(`Nothing waits on ${name} of ${issue.id}: requesting changes is for a document a slot's Runbook waits on.`, 3);
  const newest = state.docs?.[repo]?.[issue.slug]?.[name]?.versions?.at(-1);
  if (!newest || newest.n < version) throw new Refusal(`There's no version ${version} of ${name} on ${issue.id}.`, 3);
  if (!quote && (newest.n !== version || (at !== undefined && newest.at !== at))) throw new Refusal(`Version ${version} of ${name} was replaced by version ${newest.n}, published ${newest.at}: read it first.`, 4);
  const doc = { name, version, ...(quote ? { part: part.trim(), quote: quote.trim() } : {}), ...(newest.plan ? { open: true } : {}) };
  const { issue: saved } = comment(issue.id, { text: said, by: "the user", doc });
  const made = saved.comments.at(-1).at;
  const r = (await import("./api.js")).reach();
  const link = r ? ` (${docUrl(r.url, issue.id, name, version)})` : "";
  const how = newest.plan
    ? `Revise ${name} and republish it under the same name, naming this comment (\`doc\` with name ${name} and handled "${made}"): their page shows the new version where they are, and clears only the comments you name. More may come, each on its own. Your Wait on it stays open and puts the new version before the user.`
    : `Revise ${name} and republish it under the same name (\`doc\` with name ${name}); your Wait on it stays open and puts the new version before the user. Their words are also its issue's comment made at ${made}.`;
  return { comment: made, ...(await tell(slots, `Changes requested on ${name}, version ${version}, of ${issue.id}${link}:\n${commentOn(doc)}${said}\n${how}`, message)) };
}

// { issue, document, comment, text } or { ..., remove: true } from the user: their comment made at `comment`, still
// open on a plan, reworded or taken back, and each slot waiting on it told. Refused once it's handled.
async function change(repo, { issue: ref, document: name, comment: at, text, remove = false }, { message }) {
  const issue = issueIn(repo, ref);
  const was = openComments(issue, name).find((c) => c.at === at);
  if (!was) throw new Refusal("That comment was handled already.", 3);
  if (!remove && !isText(text)) throw new Refusal("Say what to change.", 2);
  comment(issue.id, { at, by: "the user", ...(remove ? { remove: true } : { text }) });
  const which = `comment on ${name} of ${issue.id} made at ${at}`;
  return { comment: at, ...(await tell(waitingOn(hubLog().state(), issue.id, name), remove ? `The user took back their ${which}, so there's nothing to do for it:\n${commentText(was)}` : `The user reworded their ${which}. It says now:\n${commentOn(was.doc)}${text.trim()}`, message)) };
}

const users = (run) => ({ writers: "user", quick: true, run });
export default { name: "plan-feedback", on: "repos", actions: { send: users(send), change: users(change) } };
