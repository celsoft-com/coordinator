// Managed scripts, their hub side (hub/features.js; the data is shared/feature-scripts.js): the one way anything but
// the mod's own commands runs with Repo Secrets. Every repo's approved scripts are one pool that any slot runs
// (`script`, by repo/name, a bare name its own repo's): the hub hands the exact content the user approved, with the
// CALLING slot's repo's secrets as input, to the step on the slot's machine, which runs it in a private folder of its
// own and answers its output with each value masked by its name; a secret it uses that the caller's repo lacks is
// absent, named in the answer. A script waiting for the user's review is never refused: the slot's Run Request is
// kept, the user told (the mod's notice), and the user's decision answers it (`changed`). An agent proposes a script (`script_propose`): the hub reads the file from its worktree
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
import { hashOf } from "../worker/scripts.js";
import { values, view } from "../worker/secrets-store.js";
import * as repoList from "../worker/repo-list.js";
import { handlersFor } from "../worker/profiles.js";

const dataOf = (repo) => hubState().repoPlugins?.[repo]?.plugins?.scripts ?? { items: [] };
const short = (full) => full.split("/").pop();
const idOf = (s) => `${s.repo}/${s.name}`;
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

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

// The file at `path` of the slot's worktree, read by the hub itself: { content, hash }, refused unless it's one
// self-contained file.
function readOf(slot, path) {
  const read = stepsOn(readSlot(slot)?.machine).scriptRead({ name: slot, path });
  const kind = kindOf(path, read.content);
  if (!kind.kind) throw new Refusal(kind.why, 2);
  return read;
}

// { name, path, description, args } from the slot's worktree, for the user's review.
async function propose(slot, { name, path, description, args }) {
  if (!name || !path) throw new Refusal("Name the script and its path in the repo.", 2);
  if (!description?.trim()) throw new Refusal("Say what the script does (description): it's how other repos' agents find it.", 2);
  const repo = parseSlot(slot).repo;
  const read = readOf(slot, path);
  const same = pool().find((x) => x.approved?.hash === read.hash);
  if (same?.repo === repo && same.name === name && same.approved.path === path) return { name, path, approved: true, said: `${name} is approved as it is: run it with \`script\`.` };
  if (same) throw new Refusal(`It's the same content as ${idOf(same)}, approved already: run that with \`script\` (name ${idOf(same)}).`, 2);
  changeFeature(repo, "scripts", { propose: { name, path, content: read.content, hash: read.hash, description, args: args ?? null, by: slot } }, null);
  return { name, path, hash: read.hash, said: "It waits for the user's review: they're told now. Once they approve this exact content, any slot runs it with `script`." };
}

// The managed script `ref` names for `slot` (repo/name, or a bare name of its own repo's), refused when there's none.
export const scriptFor = (slot, ref) => resolve(parseSlot(slot).repo, ref);

// The approved script `s` run for `slot` as `script` runs it, with its own repo's secrets: { script, ok, status,
// output }, each secret masked and its output whole, and `missing`, the secret names it uses that the slot's repo
// lacks. `keep`: as runContent's, output longer than that many characters kept whole in a file on the slot's machine.
export function runFor(slot, s, args, keep = null) {
  const repo = parseSlot(slot).repo;
  const have = values(repo);
  const missing = usesOf(s.approved.content, allNames(), s.approved.path).filter((n) => !(n in have));
  const { path, content, hash } = s.approved;
  const r = stepsOn(readSlot(slot)?.machine).scriptRun({ name: slot, path, content, hash, values: have, unset: missing, args, issue: readSlot(slot)?.issue ?? null, keep });
  return { script: idOf(s), ...r, ...(missing.length ? { missing, said: `${repo} has no value for ${missing.join(", ")}, which it uses: add each with \`secret\`, and the user gives its value.` } : {}) };
}

// { name, args, path?, description? } run for the slot as the approved content, with its own repo's secrets. One that
// waits for the user's review (only proposed, or `path`, a file of the slot's worktree, read and proposed at once as
// a new script or a change to an approved one) is never refused for it: its Run Request is kept, the user is told,
// and once they decide the slot gets its result, or their decline, as a message.
async function run(slot, { name, args = [], path = null, description = null }) {
  const repo = parseSlot(slot).repo;
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) throw new Refusal("args is a list of words.", 2);
  const ask = { slot, args };
  const asked = (s) => ({ script: idOf(s), asked: true, said: `${idOf(s)} waits for the user's review: they're asked now. Once they decide, its result (or their decline) comes to you as a message. Carry on with other work meanwhile; don't ask them yourself.` });
  if (path) {
    const bare = typeof name === "string" && name ? name.split("/").pop() : (path.split("/").pop() ?? "").replace(/\.[^.]*$/, "");
    if (typeof name === "string" && name.includes("/") && name.split("/")[0] !== repo) throw new Refusal(`A path is a file of your own worktree: name it as one of ${repo}'s scripts (a bare name).`, 2);
    const read = readOf(slot, path);
    const same = pool().find((x) => x.approved?.hash === read.hash);
    if (same) return runFor(slot, same, args);
    const was = dataOf(repo).items.find((x) => x.name === bare);
    const what = text(description) ?? was?.proposed?.description ?? was?.approved?.description ?? null;
    changeFeature(repo, "scripts", { propose: { name: bare, path, content: read.content, hash: read.hash, description: what, args: was?.approved?.args ?? null, by: slot }, ask }, null);
    return asked({ repo, name: bare });
  }
  const s = resolve(repo, name);
  if (s.approved) return runFor(slot, s, args);
  changeFeature(s.repo, "scripts", { ask: { name: s.name, ...ask } }, null);
  return asked(s);
}

// A file name for each kind of script the user writes, when they give none.
const EXT = { shell: "sh", node: "mjs", python: "py" };

// The user's own script for `repo`, written in the Scripts popup: { name, kind, content, path?, description?, args? },
// hashed here and kept approved for use (the Feature's `write`), what it answers then told as an approval is.
async function write(repo, { name, kind, content, path = null, description = null, args = null }, { change }) {
  if (typeof content !== "string" || !content.trim()) throw new Refusal("A script needs its content.", 2);
  const file = text(path) ?? (EXT[kind] ? `${name}.${EXT[kind]}` : null);
  if (!file) throw new Refusal("A script is shell, node or python.", 2);
  const body = kind === "python" && !/^# \/\/\/ script\s*$/m.test(content) ? `# /// script\n# dependencies = []\n# ///\n${content}` : content;
  return change("scripts", { write: { name, path: file, content: body, hash: hashOf(body), description, args } }, repo);
}

// Who's told of a change to the managed script `name` of `repo`: the slot that proposed it (`by`), and every slot of
// its repo and of each repo whose visible list holds it, running or not (a message waits for a slot's next agent).
function concerned(state, repo, name, by) {
  const repos = [repo, ...Object.entries(state.repoPlugins ?? {}).filter(([r, x]) => r !== repo && (x.plugins?.scripts?.shown ?? []).some((v) => v.repo === repo && v.name === name)).map(([r]) => r)];
  return [...new Set([...(by ? [by] : []), ...repos.flatMap((r) => slotsOfRepo(state, r))])].filter((s) => state.slots?.[s]);
}

// What a Run Request's slot is told of its run, its output masked: whole when it's at most MAX characters, else kept
// whole in a file on the slot's machine (worker/scripts.js `kept`) that the message names, never cut.
export const MAX = 6000;
function result(r) {
  const out = r.file ? `${r.characters} characters, too long for a message, so it's kept whole in ${r.file}: read it there.` : `\n${r.output || "(none)"}`;
  return `${r.ok ? "It succeeded" : `It failed (exit status ${r.status ?? "none"})`}${r.said ? `. ${r.said}` : ""}. Its output:${r.file ? " " : ""}${out}`;
}

// The user approved, declined or removed a managed script: the slots it concerns are told, each with its profiles'
// handlers of the event; a decline only its proposer, since nothing changed for anyone else. Never a value: only the
// names of the secrets it uses. Its Run Requests (taken out by the same change) are answered: on an approval each is
// run now, exactly as \`script\` runs it, and its slot messaged the masked result; else its slot is told it didn't run.
async function changed(repo, change, before, after, { state, send }) {
  const name = change.approve?.name ?? change.write?.name ?? change.decline ?? change.remove;
  if (typeof name !== "string") return;
  const id = `${repo}/${name}`;
  const was = scriptOf(before, name);
  const now = scriptOf(after, name);
  const by = was?.proposed?.by ?? null;
  const waiting = (before?.runs ?? []).filter((r) => r.name === name && state.slots?.[r.slot]);
  const tell = (slots, event, say) => Promise.all(slots.map((slot) => send(slot, `${say(slot)}${handlersFor(slot, event)}`)));
  const words = (r) => (r.args.length ? ` with ${r.args.join(" ")}` : "");
  if ((change.approve || change.write) && now?.approved) {
    const { content, path, args } = now.approved;
    const uses = usesOf(content, allNames(), path);
    const lacks = (slot) => {
      const of = parseSlot(slot).repo;
      const have = values(of);
      const missing = uses.filter((n) => !(n in have));
      return missing.length ? ` ${of} has no value for ${missing.join(", ")}: add each with \`secret\`, and the user gives its value.` : "";
    };
    await tell(concerned(state, repo, name, by).filter((slot) => !waiting.some((r) => r.slot === slot)), "script_approved", (slot) =>
      `The user approved ${slot === by ? "the managed script you proposed, " : "the managed script "}${id}${was?.approved ? " (a new version)" : ""}: run it with \`script\` (name ${id}). Its arguments: ${args ?? "none"}. The secrets it uses: ${uses.join(", ") || "none"}.${lacks(slot)}`);
    for (const r of waiting) {
      let said;
      try {
        said = result(runFor(r.slot, { repo, name, approved: now.approved }, r.args, MAX));
      } catch (e) {
        said = `It couldn't run: ${e?.message ?? e}`;
      }
      await send(r.slot, `The user approved the managed script ${id}, and your run of it${words(r)} ran now. ${said}${handlersFor(r.slot, "script_approved")}`);
    }
    return;
  }
  if (change.decline !== undefined && was?.proposed && by) {
    await tell([by], "script_declined", () => `The user declined what you proposed for the managed script ${id}: ${now?.approved ? "what they approved before still runs, unchanged" : "it can't run, since none of it is approved"}.`);
  } else if (change.remove !== undefined && was) {
    const slots = was.approved ? concerned(state, repo, name, by) : by ? [by] : [];
    await tell(slots, "script_removed", () => `The user removed the managed script ${id}: it can't run now (\`script\` refuses it). If your work needs it, propose it again with \`script_propose\`.`);
  }
  for (const r of waiting)
    await send(r.slot, `Your run of the managed script ${id}${words(r)} didn't run: the user ${change.remove !== undefined ? "removed the script" : "declined it"}.${handlersFor(r.slot, change.remove !== undefined ? "script_removed" : "script_declined")}`);
}

export default {
  name: "scripts",
  changed,
  // Its \`changed\` runs waiting requests on machines, so its data's changes run in a process of their own.
  slow: true,
  actions: { write: { writers: "user", on: "repos", run: write }, propose: { writers: "own", run: propose }, run: { writers: "own", run }, list: { writers: "own", run: list }, visible: { writers: "own", run: visible } },
  bus: [
    {
      type: "script",
      action: "run",
      about: "Runs a managed script, any repo's (repo/name; a bare name is your repo's), as the exact content the user approved, never a file of a checkout, in a private folder of its own on your machine. Just run the script you need: one not approved yet (only proposed, or a file of your worktree you name with `path`, proposed as you run it, a change to an approved one included) is never refused for it: the user is asked then, you're answered `asked`, and once they decide its result (or their decline) comes to you as a message. Never hold back or ask the user yourself. Its environment gets your repo's secrets alone, never the script's repo's: a secret it uses that your repo lacks is absent (it fails on its own), and the answer names those in `missing` so you add each with `secret`. Answers its exit status and its whole output, never cut, each secret's value replaced by its name ([NAME]); a result that comes as a message names the file on your machine holding its output when it's too long for one. Never make a script page or compress its output to fit.",
      short: "run a managed script with your repo's secrets (asks the user if unapproved)",
      body: {
        name: { type: "string", description: "repo/name, or a bare name for your repo's" },
        args: { type: "array", items: { type: "string" }, description: "its arguments (optional)" },
        path: { type: "string", description: "a file of your worktree to run as this script, proposed for review when it isn't approved as it is (optional)" },
        description: { type: "string", description: "with path, what it does, one line (optional)" },
      },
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
