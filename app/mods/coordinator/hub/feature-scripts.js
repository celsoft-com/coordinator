// Managed scripts, their hub side (hub/features.js; the data is shared/feature-scripts.js): the one way anything but
// the mod's own commands runs with a repo's Repo Secrets. An agent proposes a script (`script_propose`): the hub reads
// the file from its worktree itself and keeps its exact content and hash for the user's review, which is the user's
// alone. An agent runs one (`script`): the hub hands the repo's secrets, as input, to the step on the slot's machine,
// which runs the file in the repo's main checkout there (never the worktree) with them in its environment alone, and
// only while it hashes to what the user approved; its output comes back with each value masked by its name. A file
// changed since is refused, and its new content proposed for review. Landing scripts get them the same way
// (secretFor, land.js). Run by Node on the hub, never loaded by the mod.

import { parseSlot } from "../shared/shared.js";
import { scriptOf } from "../shared/feature-scripts.js";
import { repoSettingsOf } from "../shared/derive.js";
import { Refusal } from "../worker/refusal.js";
import { hubState } from "../worker/hub-log.js";
import { changeFeature, readSlot } from "../worker/records.js";
import { stepsOn } from "../worker/steps.js";
import { values } from "../worker/secrets-store.js";

const dataOf = (repo) => hubState().repoPlugins?.[repo]?.plugins?.scripts ?? { items: [] };
const namesOf = (repo) => dataOf(repo).items.map((x) => x.name);

// What the hub hands a step for a script at `path` of the repo: the approved hash and the secrets' values, when the
// user approved a managed script at that path; else null, and it runs with none.
export function secretFor(repo, path) {
  const ok = path && dataOf(repo).items.find((x) => x.approved?.path === path);
  return ok ? { path, hash: ok.approved.hash, values: values(repo) } : null;
}

// The repo's landing script of `phase` (pre_land, during_land, post_land), as State's settings for it name it.
export const landingSecret = (repo, setting) => secretFor(repo, repoSettingsOf(hubState(), repo)[setting] ?? null);

// Its content and hash kept as a proposal, the user told.
async function proposeAs(slot, name, path, read, by, send) {
  const repo = parseSlot(slot).repo;
  changeFeature(repo, "scripts", { propose: { name, path, content: read.content, hash: read.hash, by: by ?? "user" } }, null);
  if (by) await send("user", `${slot} proposes the managed script ${name} (${path}) of ${repo}, to run with its secrets: read its content and approve or decline it in the repo's Configure, or a slot's Secrets.`);
}

// { name, path } from the slot's worktree, for the user's review.
async function propose(slot, { name, path }, { by, send }) {
  if (!name || !path) throw new Refusal("Name the script and its path in the repo.", 2);
  const read = stepsOn(readSlot(slot)?.machine).scriptRead({ name: slot, path });
  const was = scriptOf(dataOf(parseSlot(slot).repo), name);
  if (was?.approved?.path === path && was.approved.hash === read.hash) return { name, path, approved: true, said: `${name} is approved as it is: run it with \`script\`.` };
  await proposeAs(slot, name, path, read, by, send);
  return { name, path, hash: read.hash, said: "It waits for the user's review; it runs with the secrets once they approve this exact content (and it's on the default branch)." };
}

// { name, args } run for the slot: { ok, status, output }, each secret masked.
async function run(slot, { name, args = [] }, { by, send }) {
  const repo = parseSlot(slot).repo;
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) throw new Refusal("args is a list of words.", 2);
  const s = scriptOf(dataOf(repo), name);
  if (!s) throw new Refusal(`There's no managed script ${name} of ${repo}; ${namesOf(repo).length ? `there are ${namesOf(repo).join(", ")}` : "it has none"}. Propose one with \`script_propose\`.`, 2);
  if (!s.approved) throw new Refusal(`${name} waits for the user's review: it runs once they approve it.`, 3);
  const r = stepsOn(readSlot(slot)?.machine).scriptRun({ name: slot, path: s.approved.path, hash: s.approved.hash, values: values(repo), args, issue: readSlot(slot)?.issue ?? null });
  if (r.changed) {
    if (s.proposed?.hash !== r.changed.hash) await proposeAs(slot, name, s.approved.path, r.changed, by, send);
    throw new Refusal(`${name} (${s.approved.path}) isn't what the user approved, so it didn't run: its content in the main checkout waits for their review.`, 3);
  }
  return r;
}

export default {
  name: "scripts",
  actions: { propose: { writers: "own", run: propose }, run: { writers: "own", run } },
  bus: [
    {
      type: "script",
      action: "run",
      about: "Runs one of your repo's managed scripts, a script the user reviewed and approved, from the repo's default branch as its main checkout on your machine has it (never your worktree), with the repo's secrets in its environment alone. Answers its exit status and output, each secret's value replaced by its name ([NAME]). One not approved, or changed since, doesn't run and waits for the user's review.",
      short: "run a managed script the user approved, with the repo's secrets",
      body: { name: { type: "string", description: "the script's name" }, args: { type: "array", items: { type: "string" }, description: "its arguments (optional)" } },
      required: ["name"],
    },
    {
      type: "script_propose",
      action: "propose",
      about: "Puts a script in your worktree before the user as one of your repo's managed scripts, named: its exact content is kept for their review, and it runs with the repo's secrets (`script`) only once they approve it and it's on the default branch. Any change to it waits for their review again.",
      short: "propose a managed script for the user's review",
      body: { name: { type: "string", description: "its name (letters, digits, - and _)" }, path: { type: "string", description: "its path in the repo" } },
      required: ["name", "path"],
    },
  ],
};
