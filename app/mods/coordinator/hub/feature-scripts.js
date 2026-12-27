// Managed scripts, their hub side (hub/features.js; the data is shared/feature-scripts.js): the one way anything but
// the mod's own commands runs with Repo Secrets. Every repo's approved scripts are one pool that any slot runs
// (`script`, by repo/name, a bare name its own repo's): the hub hands the exact content the user approved, with the
// CALLING slot's repo's secrets as input, to the step on the slot's machine, which runs it in a private folder of its
// own and answers its output with each value masked by its name; a secret it uses that the caller's repo lacks is
// absent, named in the answer. A script waiting for the user's review is never refused: what the slot asks becomes a
// task of its Runbook (shared/feature-scripts.js `askFor`), beside its agent's own, where the user reviews it. An agent
// proposes a script (`script_propose`): the hub reads the file from its worktree itself and keeps its exact content and
// hash for that same review, refusing one that isn't a self-contained file or that's an approved script's content
// already. The user's one decision finishes every such task waiting on the script (`changed`), an approval running each
// ask first as `script` runs it, its masked output the task's result; `watcher` answers one the decision didn't reach
// and takes out a proposal no task waits on any more, both by the action `settle`. An agent lists its repo's scripts and
// those on its repo's visible list (`scripts`), searches the whole pool (`scripts` with `find`), and adds to or takes
// from that list (`script_list`). Landing scripts get their own repo's secrets (secretFor, land.js). Run by Node on the
// hub, never loaded by the mod.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseSlot } from "../shared/shared.js";
import { usesOf, kindOf, askFor, scriptTasks, waitersOf, unasked } from "../shared/feature-scripts.js";
import { repoSettingsOf } from "../shared/derive.js";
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
  if (remove && s.repo === repo) throw new Refusal(`${idOf(s)} is ${repo}'s own script, and a repo's own scripts are always listed: only another repo's is taken off its visible list.`, 2);
  changeFeature(repo, "scripts", { [remove ? "hide" : "show"]: { repo: s.repo, name: s.name } }, null);
  return { script: idOf(s), visible: !remove, said: remove ? `${idOf(s)} is off ${repo}'s visible list.` : `${idOf(s)} is on ${repo}'s visible list: \`scripts\` lists it for every slot of ${repo}.` };
}

// The file at `path` of the slot's worktree, read by the hub itself: { content, hash }, refused unless it's one
// self-contained file.
async function readOf(slot, path) {
  const read = await stepsOn(readSlot(slot)?.machine).scriptRead({ name: slot, path });
  const kind = kindOf(path, read.content);
  if (!kind.kind) throw new Refusal(kind.why, 2);
  return read;
}

// { name, path, description, args } from the slot's worktree, for the user's review.
async function propose(slot, { name, path, description, args }, { change }) {
  if (!name || !path) throw new Refusal("Name the script and its path in the repo.", 2);
  if (!description?.trim()) throw new Refusal("Say what the script does (description): it's how other repos' agents find it.", 2);
  const repo = parseSlot(slot).repo;
  const read = await readOf(slot, path);
  const same = pool().find((x) => x.approved?.hash === read.hash);
  if (same?.repo === repo && same.name === name && same.approved.path === path) return { name, path, approved: true, said: `${name} is approved as it is: run it with \`script\`.` };
  if (same) throw new Refusal(`It's the same content as ${idOf(same)}, approved already: run that with \`script\` (name ${idOf(same)}).`, 2);
  changeFeature(repo, "scripts", { propose: { name, path, content: read.content, hash: read.hash, description, args: args ?? null, by: slot } }, null);
  const task = await ask(slot, `${repo}/${name}`, null, change);
  return { name, path, hash: read.hash, task, said: `It waits for the user's review, as the task ${task} of your Runbook. Once they approve this exact content, any slot runs it with \`script\`; you're told what they decide. Carry on meanwhile; don't ask them yourself.` };
}

// What a slot's agent asks of the user for the script `id` put in its Runbook, beside the Step it's on: the address of
// the task that waits, the one there already when it's the same ask.
async function ask(slot, id, args, change) {
  const { with: asked, ...wait } = askFor(id, args);
  await change("runbook", { add: { ...wait, with: asked }, now: true });
  return waitersOf(hubState(), id).find((w) => w.slot === slot && JSON.stringify(w.step.with) === JSON.stringify(asked))?.step.address;
}

// The managed script `ref` names for `slot` (repo/name, or a bare name of its own repo's), refused when there's none.
export const scriptFor = (slot, ref) => resolve(parseSlot(slot).repo, ref);

// The approved script `s` run for `slot` as `script` runs it, with its own repo's secrets: { script, ok, status,
// output }, each secret masked and its output whole, and `missing`, the secret names it uses that the slot's repo
// lacks. `keep`: as runContent's, output longer than that many characters kept whole in a file on the slot's machine.
export async function runFor(slot, s, args, keep = null) {
  const repo = parseSlot(slot).repo;
  const have = values(repo);
  const missing = usesOf(s.approved.content, allNames(), s.approved.path).filter((n) => !(n in have));
  const { path, content, hash } = s.approved;
  const r = await stepsOn(readSlot(slot)?.machine).scriptRun({ name: slot, path, content, hash, values: have, unset: missing, args, issue: readSlot(slot)?.issue ?? null, keep });
  return { script: idOf(s), ...r, ...(missing.length ? { missing, said: `${repo} has no value for ${missing.join(", ")}, which it uses: add each with \`secret\`, and the user gives its value.` } : {}) };
}

// { name, args, path?, description? } run for the slot as the approved content, with its own repo's secrets. One that
// waits for the user's review (only proposed, or `path`, a file of the slot's worktree, read and proposed at once as
// a new script or a change to an approved one) is never refused for it: its run becomes a task of the slot's Runbook,
// and once the user decides its result, or their decline, is that task's.
async function run(slot, { name, args = [], path = null, description = null }, { change }) {
  const repo = parseSlot(slot).repo;
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) throw new Refusal("args is a list of words.", 2);
  const asked = async (s) => {
    const task = await ask(slot, idOf(s), args, change);
    return { script: idOf(s), asked: true, task, said: `${idOf(s)} waits for the user's review, as the task ${task} of your Runbook. Once they decide, its result (or their decline) is that task's, and you're told. Carry on meanwhile; don't ask them yourself.` };
  };
  if (path) {
    const bare = typeof name === "string" && name ? name.split("/").pop() : (path.split("/").pop() ?? "").replace(/\.[^.]*$/, "");
    if (typeof name === "string" && name.includes("/") && name.split("/")[0] !== repo) throw new Refusal(`A path is a file of your own worktree: name it as one of ${repo}'s scripts (a bare name).`, 2);
    const read = await readOf(slot, path);
    const same = pool().find((x) => x.approved?.hash === read.hash);
    if (same) return runFor(slot, same, args);
    const was = dataOf(repo).items.find((x) => x.name === bare);
    const what = text(description) ?? was?.proposed?.description ?? was?.approved?.description ?? null;
    changeFeature(repo, "scripts", { propose: { name: bare, path, content: read.content, hash: read.hash, description: what, args: was?.approved?.args ?? null, by: slot } }, null);
    return asked({ repo, name: bare });
  }
  const s = resolve(repo, name);
  if (s.approved) return runFor(slot, s, args);
  return asked(s);
}

// A file name for each kind of script the user writes, when they give none.
const EXT = { shell: "sh", node: "mjs", python: "py" };

// The user's own script for `repo`, written in the Scripts popup: { name, kind, content, path?, description?, args? },
// hashed here and kept approved for use (the Feature's `write`).
async function write(repo, { name, kind, content, path = null, description = null, args = null }, { change }) {
  if (typeof content !== "string" || !content.trim()) throw new Refusal("A script needs its content.", 2);
  const file = text(path) ?? (EXT[kind] ? `${name}.${EXT[kind]}` : null);
  if (!file) throw new Refusal("A script is shell, node or python.", 2);
  const body = kind === "python" && !/^# \/\/\/ script\s*$/m.test(content) ? `# /// script\n# dependencies = []\n# ///\n${content}` : content;
  return change("scripts", { write: { name, path: file, content: body, hash: hashOf(body), description, args } }, repo);
}

// The longest output kept as a task's result: a longer one is kept whole in a file on the slot's machine
// (worker/scripts.js `kept`), which the task's note names, never cut.
export const MAX = 6000;

// What an approved script is, for the agent that asked for it only to be approved: how to run it and what its repo lacks.
function howTo(slot, { id, item }) {
  const { content, path, args } = item.approved;
  const uses = usesOf(content, allNames(), path);
  const { repo } = parseSlot(slot);
  const have = values(repo);
  const missing = uses.filter((n) => !(n in have));
  return `Approved: run it with \`script\` (name ${id}). Its arguments: ${args ?? "none"}. The secrets it uses: ${uses.join(", ") || "none"}.${missing.length ? ` ${repo} has no value for ${missing.join(", ")}: add each with \`secret\`, and the user gives its value.` : ""}`;
}

// A script Wait the user's decision reached, carried out and finished: approved, its ask run first when it asks to run
// (taken up by one process alone, however long it takes); declined, finished as declined. Its slot's profiles' words at
// the event go to its agent first. Never a value: a note names secrets, and an output has each masked.
async function finish({ slot, step, ...script }, approved, { change, send }) {
  const at = step.address;
  const args = step.with.args ?? null;
  try {
    await change("runbook", { taken: at, pid: process.pid }, slot);
  } catch (e) {
    if (e.refused) return { slot, task: at, taken: true };
    throw e;
  }
  const event = approved ? "script_approved" : "script_declined";
  const words = handlersFor(slot, event).trim();
  if (words) await send(slot, `The user ${approved ? "approved" : "declined"} the managed script ${script.id}. ${words}`);
  let close;
  if (!approved) close = { note: `The user declined it${args ? ", so it didn't run" : ""}.${script.item?.approved ? " What they approved before still runs, unchanged." : ""}` };
  else if (!args) close = { note: howTo(slot, script) };
  else {
    try {
      const r = await runFor(slot, { repo: script.repo, name: script.name, approved: script.item.approved }, args, MAX);
      const how = `${r.ok ? "It succeeded." : `It failed (exit status ${r.status ?? "none"}).`}${r.said ? ` ${r.said}` : ""}`;
      close = r.file ? { note: `${how} Its output: ${r.characters} characters, too long for a message, so it's kept whole in ${r.file}: read it there.` } : { note: how, result: r.output || "(no output)" };
    } catch (e) {
      close = { note: `It couldn't run: ${e?.message ?? e}` };
    }
  }
  await change("runbook", { close: at, ...close }, slot);
  return { slot, task: at, ...close };
}

// The script Waits running on the script `id`, not taken up yet.
const waitsOn = (state, id) => waitersOf(state, id).filter((w) => w.step.kind === "wait");

// The user approved or declined a script: every slot's Wait on it is finished by that one decision, each told and started
// as the Runbook Feature does, one that fails keeping none of the others from it. (A Script Step waiting on it is run
// again by the Runbook's own watcher.)
async function changed(repo, change, _before, _after, { state, change: also, send }) {
  const name = change.approve?.name ?? change.decline;
  if (typeof name !== "string") return;
  const failed = [];
  for (const w of waitsOn(state, `${repo}/${name}`)) await finish(w, Boolean(change.approve), { change: also, send }).catch((e) => failed.push(e));
  if (failed.length) throw failed[0];
}

// What `watcher` asks for: { slot, address }, a Wait whose script waits for no review any more (one reached with it
// approved already, or a decision cut short) finished as the script stands; or { drop }, the repo's proposal of that name
// no task waits on taken out.
async function settle(repo, { slot, address, drop }, { change, send }) {
  if (drop) {
    await change("scripts", { drop }, repo);
    return { dropped: `${repo}/${drop}` };
  }
  const w = scriptTasks(hubState()).find((x) => x.slot === slot && x.step.address === address);
  if (!w || w.item?.proposed) throw new Refusal(`${address} of ${slot} doesn't wait to be finished.`, 2);
  return finish(w, Boolean(w.item?.approved), { change, send });
}

const RUN = fileURLToPath(new URL("./hub-run.js", import.meta.url));
// The action `settle` run in a process of its own, as the user.
const asUser = (repo, input) => {
  const p = spawn(process.execPath, [RUN, "feature", "scripts", repo, "--action", "settle"], { detached: true, stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, COORD_AS_SLOT: "" } });
  p.stdin.end(JSON.stringify(input));
  p.unref();
};
// How long something has to stand before it's settled, so what a command is still doing (a proposal before its task, a
// decision before its Waits) never is, and how long before it's asked again.
const STANDS_MS = 5_000;
const AGAIN_MS = 60_000;

// What's watched with the agents (hub/features.js `watchAgents`), from State in memory: `settle` asked for each of its
// two cases once it has stood STANDS_MS.
export function watcher(run = asUser) {
  let since = new Map();
  return ({ state, now }) => {
    const found = [
      ...unasked(state).map(([repo, name]) => [repo, { drop: name }]),
      ...scriptTasks(state).filter((w) => w.step.kind === "wait" && w.step.state === "running" && w.step.waiting !== "run" && !w.item?.proposed).map((w) => [state.repoPlugins?.[w.repo] ? w.repo : parseSlot(w.slot).repo, { slot: w.slot, address: w.step.address }]),
    ];
    const seen = new Map();
    for (const [repo, input] of found) {
      const key = JSON.stringify([repo, input]);
      let due = since.get(key) ?? now + STANDS_MS;
      if (now >= due) {
        run(repo, input);
        due = now + AGAIN_MS;
      }
      seen.set(key, due);
    }
    since = seen;
  };
}

export default {
  name: "scripts",
  changed,
  watchAgents: () => watcher(),
  // Its \`changed\` runs what waits for a decision on machines, so its data's changes run in a process of their own.
  slow: true,
  actions: { write: { writers: "user", on: "repos", run: write }, settle: { writers: "user", on: "repos", run: settle }, propose: { writers: "own", run: propose }, run: { writers: "own", run }, list: { writers: "own", run: list }, visible: { writers: "own", run: visible } },
  bus: [
    {
      type: "script",
      action: "run",
      about: "Runs a managed script, any repo's (repo/name; a bare name is your repo's), as the exact content the user approved, never a file of a checkout, in a private folder of its own on your machine. Just run the script you need: one not approved yet (only proposed, or a file of your worktree you name with `path`, proposed as you run it, a change to an approved one included) is never refused for it: you're answered `asked`, and it waits for the user as a task in your Runbook, beside the one you're on, holding up nothing. Once they decide, its result (or their decline) is that task's, and you're told. It's the only way to ask: never hold back or ask the user yourself. Take back an ask you no longer need (`step` with change { skip: its address, why }). Its environment gets your repo's secrets alone, never the script's repo's: a secret it uses that your repo lacks is absent (it fails on its own), and the answer names those in `missing` so you add each with `secret`. Answers its exit status and its whole output, never cut, each secret's value replaced by its name ([NAME]); a result that comes later names the file on your machine holding its output when it's too long for one. Never make a script page or compress its output to fit.",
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
      about: "Puts another repo's managed script on your repo's visible list, so `scripts` lists it for every slot of your repo, or takes it off (remove); your repo's own are always listed. No approval: it only changes what's listed. Keep the list to scripts used often; find the rest with `scripts` and `find`.",
      short: "put a script on your repo's visible list, or take it off",
      body: { name: { type: "string", description: "repo/name" }, remove: { type: "boolean", description: "take it off (optional)" } },
      required: ["name"],
    },
    {
      type: "script_propose",
      action: "propose",
      about: "Puts a script in your worktree before the user as one of your repo's managed scripts, named: its exact content waits for their review as a task in your Runbook, beside the one you're on, and once they approve it any slot of any repo runs it (`script`) with its own repo's secrets. To run it yourself, just send `script`, which asks by itself. One self-contained file: a shell script, a Node script importing only node: modules, or a Python script with uv's inline `# /// script` header; else refused. An approved script's content again is refused, naming it. Any change to it waits for their review again.",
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
