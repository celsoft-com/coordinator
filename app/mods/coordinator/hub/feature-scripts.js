// Managed scripts, their hub side (hub/features.js; the data is shared/feature-scripts.js): the one way anything but
// the mod's own commands runs with Repo Secrets. Every repo's approved scripts are one pool that any slot runs
// (`script`, by repo/name, a bare name its own repo's): the hub hands the exact content the user approved, with the
// CALLING slot's repo's secrets as input, to the step on the slot's machine, which runs it in a private folder of its
// own and answers its output with each value masked by its name; a secret it uses that the caller's repo lacks is
// absent, named in the answer. An agent proposes a script (`script_propose`): the hub reads the file from its worktree
// itself and keeps its exact content and hash for the user's review, which is the user's alone, refusing one that
// isn't a self-contained file or that's an approved script's content already. An agent lists its repo's scripts and
// those on its repo's visible list (`scripts`), searches the whole pool (`scripts` with `find`), and adds to or takes
// from that list (`script_list`). Landing scripts get their own repo's secrets (secretFor, land.js). The slots a
// user's approval, decline or removal concerns are told of it (`changed`). Run by Node on the hub, never loaded by
// the mod.

import { parseSlot } from "../shared/shared.js";
import { scriptOf, usesOf, kindOf } from "../shared/feature-scripts.js";
import { repoSettingsOf, slotsOfRepo } from "../shared/derive.js";
import { Refusal } from "../worker/refusal.js";
import { hubState } from "../worker/hub-log.js";
import { changeFeature, readSlot } from "../worker/records.js";
import { stepsOn } from "../worker/steps.js";
import { values, view } from "../worker/secrets-store.js";
import * as repoList from "../worker/repo-list.js";
import { handlersFor } from "../worker/profiles.js";

const dataOf = (repo) => hubState().repoPlugins?.[repo]?.plugins?.scripts ?? { items: [] };
const short = (full) => full.split("/").pop();
const idOf = (s) => `${s.repo}/${s.name}`;

// Every repo's scripts, each with its repo's short name.
const pool = () => repoList.list().map(short).flatMap((repo) => dataOf(repo).items.map((s) => ({ ...s, repo })));

// Every secret name any repo on the hub has or declares: the names a script's content may use.
const allNames = () => [...new Set(repoList.list().map(short).flatMap((repo) => view(repo).keys.map((k) => k.name)))];

// What the hub hands a step for a landing script at `path` of the repo: the approved hash and the repo's own secrets'
// values, when the user approved a managed script of the repo at that path; else null, and it runs with none.
export function secretFor(repo, path) {
  const ok = path && dataOf(repo).items.find((x) => x.approved?.path === path);
  return ok ? { path, hash: ok.approved.hash, values: values(repo) } : null;
}

// The repo's landing script of `phase` (pre_land, during_land, post_land), as State's settings for it name it.
export const landingSecret = (repo, setting) => secretFor(repo, repoSettingsOf(hubState(), repo)[setting] ?? null);

// The script `ref` names for a slot of `repo`: repo/name, or a bare name of its own repo's.
function resolve(repo, ref) {
  if (typeof ref !== "string" || !ref) throw new Refusal("Name the script: repo/name, or a bare name for your own repo's. `scripts` lists them.", 2);
  const [of, name] = ref.includes("/") ? ref.split("/") : [repo, ref];
  const s = pool().find((x) => x.repo === of && x.name === name);
  if (!s) throw new Refusal(`There's no managed script ${name} of ${of}: \`scripts\` lists yours, and \`scripts\` with \`find\` searches every repo's. Propose one with \`script_propose\`.`, 2);
  return s;
}

// A script as a listing shows it, for a slot of `repo`: the secret names it uses, and those `repo` lacks.
function shown(s, repo, names) {
  const have = values(repo);
  const uses = usesOf(s.approved.content, names, s.approved.path);
  return { script: idOf(s), description: s.approved.description ?? null, args: s.approved.args ?? null, uses, missing: uses.filter((n) => !(n in have)) };
}

// { find }: the slot's repo's approved scripts and those on its visible list, or with `find`, every approved script
// in the pool whose name, description or secret names have it. Its own repo's scripts waiting for the user are named.
function list(slot, { find = null } = {}) {
  const repo = parseSlot(slot).repo;
  const names = allNames();
  const all = pool().filter((s) => s.approved);
  const q = typeof find === "string" && find.trim() ? find.trim().toLowerCase() : null;
  const on = new Set((dataOf(repo).shown ?? []).map(idOf));
  const picked = q
    ? all.filter((s) => [idOf(s), s.approved.description ?? "", ...usesOf(s.approved.content, names, s.approved.path)].some((x) => x.toLowerCase().includes(q)))
    : all.filter((s) => s.repo === repo || on.has(idOf(s)));
  const waiting = dataOf(repo).items.filter((s) => s.proposed).map((s) => s.name);
  return { scripts: picked.map((s) => ({ ...shown(s, repo, names), ...(on.has(idOf(s)) ? { visible: true } : {}) })), ...(waiting.length ? { waiting } : {}) };
}

// { name, remove }: a script of the pool put on the slot's repo's visible list, or taken off it.
function visible(slot, { name, remove = false }) {
  const repo = parseSlot(slot).repo;
  const s = remove && typeof name === "string" && name.includes("/") ? { repo: name.split("/")[0], name: name.split("/")[1] } : resolve(repo, name);
  changeFeature(repo, "scripts", { [remove ? "hide" : "show"]: { repo: s.repo, name: s.name } }, null);
  return { script: idOf(s), visible: !remove, said: remove ? `${idOf(s)} is off ${repo}'s visible list.` : `${idOf(s)} is on ${repo}'s visible list: \`scripts\` lists it for every slot of ${repo}.` };
}

// { name, path, description, args } from the slot's worktree, for the user's review.
async function propose(slot, { name, path, description, args }, { by, send }) {
  if (!name || !path) throw new Refusal("Name the script and its path in the repo.", 2);
  if (!description?.trim()) throw new Refusal("Say what the script does (description): it's how other repos' agents find it.", 2);
  const repo = parseSlot(slot).repo;
  const read = stepsOn(readSlot(slot)?.machine).scriptRead({ name: slot, path });
  const kind = kindOf(path, read.content);
  if (!kind.kind) throw new Refusal(kind.why, 2);
  const same = pool().find((x) => x.approved?.hash === read.hash);
  if (same?.repo === repo && same.name === name && same.approved.path === path) return { name, path, approved: true, said: `${name} is approved as it is: run it with \`script\`.` };
  if (same) throw new Refusal(`It's the same content as ${idOf(same)}, approved already: run that with \`script\` (name ${idOf(same)}).`, 2);
  changeFeature(repo, "scripts", { propose: { name, path, content: read.content, hash: read.hash, description, args: args ?? null, by: by ?? "user" } }, null);
  if (by) await send("user", `${slot} proposes the managed script ${repo}/${name} (${path}), which any slot may run with its own repo's secrets: read its content and approve or decline it in ${repo}'s Configure, or a slot's Secrets.`);
  return { name, path, hash: read.hash, said: "It waits for the user's review; once they approve this exact content, any slot runs it with `script`." };
}

// { name, args } run for the slot as the approved content, with its own repo's secrets: { ok, status, output }, each
// secret masked, and `missing`, the secret names it uses that the slot's repo lacks.
async function run(slot, { name, args = [] }) {
  const repo = parseSlot(slot).repo;
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) throw new Refusal("args is a list of words.", 2);
  const s = resolve(repo, name);
  if (!s.approved) throw new Refusal(`${idOf(s)} waits for the user's review: it runs once they approve it.`, 3);
  const have = values(repo);
  const missing = usesOf(s.approved.content, allNames(), s.approved.path).filter((n) => !(n in have));
  const { path, content, hash } = s.approved;
  const r = stepsOn(readSlot(slot)?.machine).scriptRun({ name: slot, path, content, hash, values: have, unset: missing, args, issue: readSlot(slot)?.issue ?? null });
  return { script: idOf(s), ...r, ...(missing.length ? { missing, said: `${repo} has no value for ${missing.join(", ")}, which it uses: add each with \`secret\`, and the user gives its value.` } : {}) };
}

// Who's told of a change to the managed script `name` of `repo`: the slot that proposed it (`by`), and every slot of
// its repo and of each repo whose visible list holds it, running or not (a message waits for a slot's next agent).
function concerned(state, repo, name, by) {
  const repos = [repo, ...Object.entries(state.repoPlugins ?? {}).filter(([r, x]) => r !== repo && (x.plugins?.scripts?.shown ?? []).some((v) => v.repo === repo && v.name === name)).map(([r]) => r)];
  return [...new Set([...(by ? [by] : []), ...repos.flatMap((r) => slotsOfRepo(state, r))])].filter((s) => state.slots?.[s]);
}

// The user approved, declined or removed a managed script: the slots it concerns are told, each with its profiles'
// handlers of the event; a decline only its proposer, since nothing changed for anyone else. Never a value: only the
// names of the secrets it uses.
async function changed(repo, change, before, after, { state, send }) {
  const name = change.approve?.name ?? change.decline ?? change.remove;
  if (typeof name !== "string") return;
  const id = `${repo}/${name}`;
  const was = scriptOf(before, name);
  const now = scriptOf(after, name);
  const by = was?.proposed?.by ?? null;
  const tell = (slots, event, say) => Promise.all(slots.map((slot) => send(slot, `${say(slot)}${handlersFor(slot, event)}`)));
  if (change.approve && now?.approved) {
    const { content, path, args } = now.approved;
    const uses = usesOf(content, allNames(), path);
    const lacks = (slot) => {
      const of = parseSlot(slot).repo;
      const have = values(of);
      const missing = uses.filter((n) => !(n in have));
      return missing.length ? ` ${of} has no value for ${missing.join(", ")}: add each with \`secret\`, and the user gives its value.` : "";
    };
    await tell(concerned(state, repo, name, by), "script_approved", (slot) =>
      `The user approved ${slot === by ? "the managed script you proposed, " : "the managed script "}${id}${was?.approved ? " (a new version)" : ""}: run it with \`script\` (name ${id}). Its arguments: ${args ?? "none"}. The secrets it uses: ${uses.join(", ") || "none"}.${lacks(slot)}`);
  } else if (change.decline !== undefined && was?.proposed && by) {
    await tell([by], "script_declined", () => `The user declined what you proposed for the managed script ${id}: ${now?.approved ? "what they approved before still runs, unchanged" : "it can't run, since none of it is approved"}.`);
  } else if (change.remove !== undefined && was) {
    const slots = was.approved ? concerned(state, repo, name, by) : by ? [by] : [];
    await tell(slots, "script_removed", () => `The user removed the managed script ${id}: it can't run now (\`script\` refuses it). If your work needs it, propose it again with \`script_propose\`.`);
  }
}

export default {
  name: "scripts",
  changed,
  actions: { propose: { writers: "own", run: propose }, run: { writers: "own", run }, list: { writers: "own", run: list }, visible: { writers: "own", run: visible } },
  bus: [
    {
      type: "script",
      action: "run",
      about: "Runs a managed script the user reviewed and approved, any repo's (repo/name; a bare name is your repo's), as the exact content they approved, never a file of a checkout, in a private folder of its own on your machine. Its environment gets your repo's secrets alone, never the script's repo's: a secret it uses that your repo lacks is absent (it fails on its own), and the answer names those in `missing` so you add each with `secret`. Answers its exit status and output, each secret's value replaced by its name ([NAME]).",
      short: "run an approved managed script, any repo's, with your repo's secrets",
      body: { name: { type: "string", description: "repo/name, or a bare name for your repo's" }, args: { type: "array", items: { type: "string" }, description: "its arguments (optional)" } },
      required: ["name"],
    },
    {
      type: "scripts",
      action: "list",
      about: "The approved managed scripts you'd use: your repo's own and those on its visible list, each with what it does, its arguments, the secret names it uses and those your repo lacks; with `find`, every repo's whose name, description or secret names have it. Search before proposing one: a script another repo has runs for you with your repo's secrets.",
      short: "list your repo's managed scripts, or search every repo's",
      body: { find: { type: "string", description: "words to search the whole pool for (optional)" } },
      required: [],
    },
    {
      type: "script_list",
      action: "visible",
      about: "Puts another repo's managed script on your repo's visible list, so `scripts` lists it for every slot of your repo, or takes it off (remove). No approval: it only changes what's listed. Keep the list to scripts used often; find the rest with `scripts` and `find`.",
      short: "put a script on your repo's visible list, or take it off",
      body: { name: { type: "string", description: "repo/name" }, remove: { type: "boolean", description: "take it off (optional)" } },
      required: ["name"],
    },
    {
      type: "script_propose",
      action: "propose",
      about: "Puts a script in your worktree before the user as one of your repo's managed scripts, named: its exact content is kept for their review, and once they approve it any slot of any repo runs it (`script`) with its own repo's secrets. One self-contained file: a shell script, a Node script importing only node: modules, or a Python script with uv's inline `# /// script` header; else refused. An approved script's content again is refused, naming it. Any change to it waits for their review again.",
      short: "propose a managed script for the user's review",
      body: {
        name: { type: "string", description: "its name (letters, digits, - and _)" },
        path: { type: "string", description: "its path in the repo" },
        description: { type: "string", description: "what it does, one line: how others find it" },
        args: { type: "string", description: "the arguments it takes, as its usage (optional)" },
      },
      required: ["name", "path", "description"],
    },
  ],
};
