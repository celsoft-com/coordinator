// Managed scripts, their hub side (hub/features.js; the data is shared/feature-scripts.js): the one way anything but
// the mod's own commands runs with secrets. Every repo's approved scripts are one pool that any slot runs
// (`script`, by repo/name, a bare name its own repo's): the hub hands the exact content the user approved, with the
// secrets that content names as input and no other, to the step on the slot's machine, which runs it in a private folder
// of its own and answers its output with each value masked by its name; a secret it uses that has no value is absent,
// named in the answer. A script waiting for the user's review is never refused: what the slot asks becomes a
// task of its Runbook (shared/feature-scripts.js `askFor`), beside its agent's own, where the user reviews it. An agent
// proposes a script (`script_propose`): the hub reads the file from its worktree itself and keeps its exact content and
// hash for that same review, refusing one that isn't a self-contained file or that's an approved script's content
// already. The user's one decision finishes every such task waiting on the script (`changed`), an approval running each
// ask first as `script` runs it, its masked output the task's result; `watcher` answers one the decision didn't reach
// and takes out a proposal no task waits on any more, both by the action `settle`. An agent lists its repo's scripts and
// those on its repo's visible list (`scripts`), searches the whole pool (`scripts` with `find`), and adds to or takes
// from that list (`script_list`). A script whose switch says so waits for the user's click before each run (`once`, for
// exactly the content and arguments they saw), or before its agent sees the output: that's held on the hub outside
// State (held.js), the run's task marked `waiting` on it, until the user shares it, given then as it would have been, or
// keeps it private (`share`), the agent told only whether the run succeeded. Landing scripts get the secrets they name
// (secretFor, land.js), never ask before they run, and have what they print held the same way (heldFor). Run by Node on
// the hub, never loaded by the mod.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseSlot } from "../shared/shared.js";
import { usesOf, namedIn, kindOf, askFor, askedOf, scriptTasks, unasked, withArgs } from "../shared/feature-scripts.js";
import { currentOf } from "../shared/feature-runbook.js";
import { repoSettingsOf } from "../shared/derive.js";
import { Refusal } from "../worker/refusal.js";
import { hubLog, hubState } from "../worker/hub-log.js";
import { changeFeature, readSlot } from "../worker/records.js";
import { stepsOn } from "../worker/steps.js";
import { hashOf } from "../worker/scripts.js";
import * as secrets from "../worker/secrets-store.js";
import * as repoList from "../worker/repo-list.js";
import { handlersFor } from "../worker/profiles.js";
import { hold, heldOf, letGo, letGoOthers } from "./held.js";

const dataOf = (repo) => hubState().repoPlugins?.[repo]?.plugins?.scripts ?? { items: [] };
const short = (full) => full.split("/").pop();
const idOf = (s) => `${s.repo}/${s.name}`;
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

// Every repo's scripts, each with its repo's short name.
const pool = () => repoList.list().map(short).flatMap((repo) => dataOf(repo).items.map((s) => ({ ...s, repo })));

// The secrets a script is given, { NAME: value }: the filled ones its approved content names, and no other.
const given = (s) => secrets.values(namedIn(s.approved.content, secrets.names()));

// The secret names an approved script uses, of every name the hub has or a repo declares, and those with no value.
function needs(s, all = secrets.view().keys) {
  const uses = usesOf(s.approved.content, all.map((k) => k.name), s.approved.path);
  const filled = new Set(all.filter((k) => k.state === "filled").map((k) => k.name));
  return { uses, missing: uses.filter((n) => !filled.has(n)) };
}
const lacks = (missing) => `The hub has no value for ${missing.join(", ")}`;

// What the hub hands a step for a landing script at `path` of the repo: the approved hash and the values of the secrets
// it names, when the user approved a managed script of the repo at that path; else null, and it runs with none.
export function secretFor(repo, path) {
  const ok = path && dataOf(repo).items.find((x) => x.approved?.path === path);
  return ok ? { path, hash: ok.approved.hash, values: given(ok) } : null;
}

// The repo's landing script of `phase` (pre_land, during_land, post_land), as State's settings for it name it.
export const landingSecret = (repo, setting) => secretFor(repo, repoSettingsOf(hubState(), repo)[setting] ?? null);

// The repo's approved script at `path` when the user reads its output before an agent does, or null.
export function privateAt(repo, path) {
  const s = path && dataOf(repo).items.find((x) => x.approved?.path === path);
  return s?.asks?.output ? { ...s, repo } : null;
}

// The script `ref` names for a slot of `repo`: repo/name, or a bare name of its own repo's.
function resolve(repo, ref) {
  if (typeof ref !== "string" || !ref) throw new Refusal("Name the script: repo/name, or a bare name for your own repo's. `scripts` lists them.", 2);
  const [of, name] = ref.includes("/") ? ref.split("/") : [repo, ref];
  const s = pool().find((x) => x.repo === of && x.name === name);
  if (!s) throw new Refusal(`There's no managed script ${name} of ${of}: \`scripts\` lists yours, and \`scripts\` with \`find\` searches every repo's. Propose one with \`script_propose\`.`, 2);
  return s;
}

// A script as a listing shows it: the secret names it uses, those with no value, and when the user is asked.
const shown = (s, all) => ({
  script: idOf(s),
  description: s.approved.description ?? null,
  args: s.approved.args ?? null,
  ...needs(s, all),
  ...(s.asks ? { asks_user: [...(s.asks.run ? ["before it runs"] : []), ...(s.asks.output ? ["before you see its output"] : [])] } : {}),
});

// { find }: the slot's repo's approved scripts and those on its visible list, or with `find`, every approved script
// in the pool whose name, description or secret names have it. Its own repo's scripts waiting for the user are named.
function list(slot, { find = null } = {}) {
  const repo = parseSlot(slot).repo;
  const keys = secrets.view().keys;
  const all = pool().filter((s) => s.approved);
  const q = typeof find === "string" && find.trim() ? find.trim().toLowerCase() : null;
  const on = new Set((dataOf(repo).shown ?? []).map(idOf));
  const picked = q
    ? all.filter((s) => [idOf(s), s.approved.description ?? "", ...needs(s, keys).uses].some((x) => x.toLowerCase().includes(q)))
    : all.filter((s) => s.repo === repo || on.has(idOf(s)));
  const waiting = dataOf(repo).items.filter((s) => s.proposed).map((s) => s.name);
  return { scripts: picked.map((s) => ({ ...shown(s, keys), ...(on.has(idOf(s)) ? { visible: true } : {}) })), ...(waiting.length ? { waiting } : {}) };
}

// { name, remove }: a script of the pool put on the slot's repo's visible list, or taken off it.
function visible(slot, { name, remove = false }) {
  const repo = parseSlot(slot).repo;
  const s = remove && typeof name === "string" && name.includes("/") ? { repo: name.split("/")[0], name: name.split("/")[1] } : resolve(repo, name);
  if (remove && s.repo === repo) throw new Refusal(`${idOf(s)} is ${repo}'s own script, and a repo's own scripts are always listed: only another repo's is taken off its visible list. To have it removed for good, propose it with \`script_remove\`.`, 2);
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
// the task that waits, the one there already when it's the same ask. `approved`: to run what they approved already.
async function ask(slot, id, args, change, { approved = false } = {}) {
  const { with: asked, ...wait } = askFor(id, args, { approved });
  await change("runbook", { add: { ...wait, with: asked }, now: true });
  return scriptTasks(hubState()).find((w) => w.slot === slot && askedOf(w) && JSON.stringify(w.step.with) === JSON.stringify(asked))?.step.address;
}

// A task of the slot's marked waiting on the user for the output its run `r` holds (runFor's `held`).
const markHeld = (slot, address, r) => changeFeature(slot, "runbook", { waiting: address, on: { output: r.held, ok: r.ok, status: r.status ?? null } }, null);

// The output the run `r` of the script `id` holds put before the user as a task of the slot's Runbook, beside the Step
// its agent is on, in one go: the task's address.
const putHeld = (slot, id, text, args, r) => hubLog().locked(() => {
  const on = currentOf(hubState().slots[slot].plugins?.runbook, hubState(), slot)?.address;
  changeFeature(slot, "runbook", { add: { kind: "wait", text, with: { for: "script", script: id, ...(args ? { args } : {}), ran: r.held } }, now: true, ...(on ? { after: on } : {}) }, null);
  const { address } = scriptTasks(hubState()).find((w) => w.slot === slot && w.step.with.ran === r.held).step;
  markHeld(slot, address, r);
  return address;
});

// What a failed landing script (`s`, as privateAt gives it) printed held for the user, `when` it ran (such as Before
// landing): { task, said }, its task and what's said in the output's place; with no slot open to ask from, not kept.
export function heldFor(slot, s, when, { ok, status = null, output }) {
  const r = hubState().slots?.[slot];
  if (!r || r.closed) return { task: null, said: "Its output is yours to read first, but its slot is closed, so it wasn't kept." };
  const task = putHeld(slot, idOf(s), `Read what ${s.approved.path} printed (${when}): it failed.`, null, { held: hold({ ok, status, output }), ok, status });
  return { task, said: `The user reads its output first, as the task ${task} of ${slot}'s Runbook, then shares it or keeps it private.` };
}

// The managed script `ref` names for `slot` (repo/name, or a bare name of its own repo's), refused when there's none.
export const scriptFor = (slot, ref) => resolve(parseSlot(slot).repo, ref);

// The approved script `s` run for `slot` as `script` runs it, with the secrets it names: { script, ok, status, output },
// each secret masked and its output whole, and `missing`, the secret names it uses that have no value. `keep`: as
// runContent's, output longer than that many characters kept whole in a file on the slot's machine. One whose output the
// user reads first answers `held` in its place, the id it's held by (held.js), so no caller has it to give away.
export async function runFor(slot, s, args, keep = null) {
  const { missing } = needs(s);
  const { path, content, hash } = s.approved;
  const machine = readSlot(slot)?.machine;
  const input = { name: slot, path, content, hash, values: given(s), unset: missing, args, issue: readSlot(slot)?.issue ?? null, keep: s.asks?.output ? null : keep };
  if (!s.asks?.output) return came(s, missing, await stepsOn(machine).scriptRun(input));
  let r;
  try {
    r = await stepsOn(machine).scriptRun(input);
  } catch (e) {
    // Never its own words, which may quote what was printed.
    throw new Refusal(`It couldn't run on ${machine ?? "the hub"}, or what came of it didn't reach the hub.`, e.code);
  }
  const { output, ...rest } = came(s, missing, r);
  return { ...rest, held: hold({ ...rest, output }) };
}
// What a run came to (`r`), with its script and the secrets it uses that have no value.
function came(s, missing, r) {
  return { script: idOf(s), ...r, ...(missing.length ? { missing, said: `${lacks(missing)}, which it uses: add each with \`secret\`, and the user gives its value.` } : {}) };
}

// { name, args, path?, description? } run for the slot as the approved content, with the secrets it names. One that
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
  // One approved: run at once and answered, but as its switches say.
  const runNow = async (s) => {
    const id = idOf(s);
    if (s.asks?.run) {
      const task = await ask(slot, id, args, change, { approved: true });
      return { script: id, asked: true, task, said: `The user is asked before each run of ${id}, so this one waits for their click, as the task ${task} of your Runbook. Once they decide, its result (or their decline) is that task's, and you're told. Carry on meanwhile; don't ask them yourself.` };
    }
    const { held, ...r } = await runFor(slot, s, args);
    if (!held) return r;
    const task = putHeld(slot, id, `Run ${id}${withArgs(args)}`, args, { ...r, held });
    return { ...r, task, said: `${r.said ? `${r.said} ` : ""}It ran and ${r.ok ? "succeeded" : "failed"}. The user reads its output before you do, as the task ${task} of your Runbook: once they decide, it's that task's result, or they kept it private, and you're told. Carry on meanwhile; never run it again to see it, or ask them yourself.` };
  };
  if (path) {
    const bare = typeof name === "string" && name ? name.split("/").pop() : (path.split("/").pop() ?? "").replace(/\.[^.]*$/, "");
    if (typeof name === "string" && name.includes("/") && name.split("/")[0] !== repo) throw new Refusal(`A path is a file of your own worktree: name it as one of ${repo}'s scripts (a bare name).`, 2);
    const read = await readOf(slot, path);
    const same = pool().find((x) => x.approved?.hash === read.hash);
    if (same) return runNow(same);
    const was = dataOf(repo).items.find((x) => x.name === bare);
    const what = text(description) ?? was?.proposed?.description ?? was?.approved?.description ?? null;
    changeFeature(repo, "scripts", { propose: { name: bare, path, content: read.content, hash: read.hash, description: what, args: was?.approved?.args ?? null, by: slot } }, null);
    return asked({ repo, name: bare });
  }
  const s = resolve(repo, name);
  return s.approved ? runNow(s) : asked(s);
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

// What an approved script is, for the agent that asked for it only to be approved: how to run it and what has no value.
function howTo({ id, item }) {
  const { args } = item.approved;
  const { uses, missing } = needs(item);
  return `Approved: run it with \`script\` (name ${id}). Its arguments: ${args ?? "none"}. The secrets it uses: ${uses.join(", ") || "none"}.${missing.length ? ` ${lacks(missing)}: add each with \`secret\`, and the user gives its value.` : ""}`;
}

const last = (text, n) => String(text ?? "").trim().split("\n").slice(-n).join("\n");
// The most a Script Step keeps as its result, what a later one names.
const RESULT = 8000;

// How a run `r` of the script `id` ends its task `step`, as a change to its slot's Runbook: a Wait closed with what it
// came to; a Script Step done, or failed (a fix Step put before it). `priv`: the user kept its output private, so never a
// word of it.
export function endOf(step, id, r, { priv = false } = {}) {
  const at = step.address;
  const status = `exit status ${r.status ?? "none"}`;
  const how = r.ok ? "It succeeded." : `It failed (${status}).`;
  const said = r.said ? `\n${r.said}` : "";
  if (step.kind === "script" && !r.ok) {
    const printed = priv ? "the user kept its output private" : r.output ? `the end of its output:\n${last(r.output, 20)}` : "it printed nothing";
    return { fail: at, why: `the script ${id} failed (${status}); ${printed}${said}` };
  }
  if (priv) return { close: at, note: `${how} The user kept its output private.${said}` };
  if (step.kind === "script") return { close: at, note: `It succeeded${last(r.output, 5) ? `: ${last(r.output, 5)}` : "."}${said}`, result: String(r.output ?? "").trim().slice(0, RESULT) };
  const note = `${how}${r.said ? ` ${r.said}` : ""}`;
  if (r.file) return { close: at, note: `${note} Its output: ${r.characters} characters, too long for a message, so it's kept whole in ${r.file}: read it there.` };
  return { close: at, note, result: r.output || "(no output)" };
}

// A script Wait the user's decision reached, carried out and finished: approved, its ask run first when it asks to run
// (taken up by one process alone, however long it takes), then waiting on them again when they read its output first;
// declined, finished as declined; with its script `gone`, as that. A decision on its content (not on `one` run) has its
// event's words of the slot's profiles go to its agent first. Never a value: a note names secrets, and an output has
// each masked.
async function finish({ slot, step, ...script }, approved, { change, send }, { one = false, gone = false } = {}) {
  const at = step.address;
  const args = step.with.args ?? null;
  try {
    await change("runbook", { taken: at, pid: process.pid }, slot);
  } catch (e) {
    if (e.refused) return { slot, task: at, taken: true };
    throw e;
  }
  const event = approved ? "script_approved" : "script_declined";
  const words = one || gone || step.with.ran ? "" : handlersFor(slot, event).trim();
  if (words) await send(slot, `The user ${approved ? "approved" : "declined"} the managed script ${script.id}. ${words}`);
  let close;
  if (step.with.ran) close = { note: "It ran, but its output didn't stay on the hub. See what it did before you run it again." };
  else if (gone) close = { note: `There's no approved script ${script.id} any more${args ? ", so it didn't run" : ""}.` };
  else if (!approved && one) close = { note: "The user declined it, so it didn't run." };
  else if (!approved) close = { note: `The user declined it${args ? ", so it didn't run" : ""}.${script.item?.approved ? " What they approved before still runs, unchanged." : ""}` };
  else if (!args) close = { note: howTo(script) };
  else {
    try {
      const r = await runFor(slot, { ...script.item, repo: script.repo }, args, MAX);
      if (r.held) {
        markHeld(slot, at, r);
        return { slot, task: at, ok: r.ok, status: r.status, held: true };
      }
      close = endOf(step, script.id, r);
    } catch (e) {
      close = { note: `It couldn't run: ${e?.message ?? e}` };
    }
  }
  await change("runbook", { close: at, ...close }, slot);
  return { slot, task: at, ...close };
}

// The slot's task at `address` asking `what` of the user now, refused when it doesn't.
function askingAt(slot, address, what) {
  const w = scriptTasks(hubState()).find((x) => x.slot === slot && x.step.address === address);
  if (!w || askedOf(w) !== what) throw new Refusal(`${address} of ${slot} doesn't wait for that now.`, 2);
  return w;
}

// The user's click on one run a slot's task asks for: run once, with exactly the content (`hash`) and arguments they saw,
// or declined, a Script Step then failing.
async function once(slot, { address, hash, args = [], decline = false }, ctx) {
  const w = askingAt(slot, address, "run");
  const now = (w.step.with.args ?? []).map(String);
  if (!decline && (hash !== w.item.approved.hash || JSON.stringify(args) !== JSON.stringify(now))) throw new Refusal(`${w.id} or its arguments changed since it was shown: read it again.`, 2);
  if (w.step.kind === "wait") return finish(w, !decline, ctx, { one: true });
  if (decline) {
    await ctx.change("runbook", { taken: address, pid: process.pid });
    const why = `the user declined this run of ${w.id}`;
    await ctx.change("runbook", { fail: address, why });
    return { address, failed: why };
  }
  // The Runbook's hub side loads this one, so it's read as the Step runs.
  const { default: runbook } = await import("./feature-runbook.js");
  return runbook.actions.run.run(slot, { address, once: hash }, ctx);
}

// What the run a slot's task waits on printed, for the user alone to read: { script, ok, status, output }.
function output(slot, { address }) {
  const w = askingAt(slot, address, "output");
  const r = heldOf(w.step.waiting.output);
  if (!r) throw new Refusal(`What ${w.id} printed isn't on the hub any more. Keep private finishes its task.`, 3);
  return { script: w.id, ok: r.ok, status: r.status ?? null, output: r.output };
}

// The user's decision on that output, deleted from the hub either way: shared, its task ends as it would have with it;
// else as kept private.
async function share(slot, { address, share: yes = false }, { change }) {
  const w = askingAt(slot, address, "output");
  if (yes) output(slot, { address });
  const { output: held, ok, status } = w.step.waiting;
  let r = heldOf(held) ?? { ok, status };
  if (yes && w.step.kind === "wait" && r.output.length > MAX) r = { ...r, ...(await stepsOn(readSlot(slot)?.machine).scriptKept({ name: slot, path: w.item?.approved?.path ?? w.name, output: r.output })) };
  await change("runbook", { taken: address, pid: process.pid });
  await change("runbook", endOf(w.step, w.id, r, { priv: !yes }));
  letGo(held);
  return { slot, task: address, shared: Boolean(yes) };
}

// The Waits running on the content of the script `id`, not taken up yet.
const waitsOn = (state, id) => scriptTasks(state).filter((w) => w.id === id && w.step.kind === "wait" && w.step.state === "running" && !w.step.waiting && !w.step.with.approved && !w.step.with.ran);
// Whether a script Wait runs with nothing left to ask of the user, and nobody carrying it out.
const unanswered = (w) => w.step.kind === "wait" && w.step.state === "running" && w.step.waiting !== "run" && !askedOf(w);

// The user approved or declined a script: every slot's Wait on it is finished by that one decision, each told and started
// as the Runbook Feature does, one that fails keeping none of the others from it. (A Script Step waiting on it is run
// again by the Runbook's own watcher, and a run that asks first asks now.)
async function changed(repo, change, _before, _after, { state, change: also, send }) {
  const name = change.approve?.name ?? change.decline;
  if (typeof name !== "string") return;
  const failed = [];
  for (const w of waitsOn(state, `${repo}/${name}`).filter((w) => !change.approve || askedOf(w) !== "run")) await finish(w, Boolean(change.approve), { change: also, send }).catch((e) => failed.push(e));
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
  if (!w || !unanswered(w)) throw new Refusal(`${address} of ${slot} doesn't wait to be finished.`, 2);
  return finish(w, Boolean(w.item?.approved), { change, send }, { gone: !w.item?.approved });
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
// two cases once it has stood STANDS_MS; and an output held that no task names any more let go.
export function watcher(run = asUser) {
  let since = new Map();
  return ({ state, now }) => {
    const tasks = scriptTasks(state);
    letGoOthers(new Set(tasks.map((w) => w.step.waiting?.output).filter(Boolean)));
    const found = [
      ...unasked(state).map(([repo, name]) => [repo, { drop: name }]),
      ...tasks.filter(unanswered).map((w) => [state.repoPlugins?.[w.repo] ? w.repo : parseSlot(w.slot).repo, { slot: w.slot, address: w.step.address }]),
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
  actions: { write: { writers: "user", on: "repos", run: write }, settle: { writers: "user", on: "repos", run: settle }, once: { writers: "user", run: once }, output: { writers: "user", quick: true, run: output }, share: { writers: "user", run: share }, propose: { writers: "own", run: propose }, run: { writers: "own", run }, list: { writers: "own", run: list }, visible: { writers: "own", run: visible } },
  bus: [
    {
      type: "script",
      action: "run",
      about: "Runs a managed script, any repo's (repo/name; a bare name is your repo's), as the exact content the user approved, never a file of a checkout, in a private folder of its own on your machine. Just run the script you need: one not approved yet (only proposed, or a file of your worktree you name with `path`, proposed as you run it, a change to an approved one included) is never refused for it: you're answered `asked`, and it waits for the user as a task in your Runbook, beside the one you're on, holding up nothing. Once they decide, its result (or their decline) is that task's, and you're told. It's the only way to ask: never hold back or ask the user yourself. Take back an ask you no longer need (`step` with change { skip: its address, why }). Its environment gets the secrets its content names and no other, whichever repo's it is: one it uses that has no value is absent (it fails on its own), and the answer names those in `missing` so you add each with `secret`. Answers its exit status and its whole output, never cut, each secret's value replaced by its name ([NAME]); a result that comes later names the file on your machine holding its output when it's too long for one. One the user wants to be asked about before each run answers `asked` too, that run waiting for their click; one whose output they read first runs at once and answers only whether it succeeded, its output its task's result once they share it (`scripts` says which, `asks_user`). Never make a script page or compress its output to fit.",
      short: "run a managed script with the secrets it names (asks the user if unapproved)",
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
      about: "The approved managed scripts you'd use: your repo's own and those on its visible list, each with what it does, its arguments, the secret names it uses and those with no value; with `find`, every repo's whose name, description or secret names have it. Search before proposing one: a script another repo has runs for you too, with the secrets it names.",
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
      about: "Puts a script in your worktree before the user as one of your repo's managed scripts, named: its exact content waits for their review as a task in your Runbook, beside the one you're on, and once they approve it any slot of any repo runs it (`script`) with the secrets it names. To run it yourself, just send `script`, which asks by itself. One self-contained file: a shell script, a Node script importing only node: modules, or a Python script with uv's inline `# /// script` header; else refused. An approved script's content again is refused, naming it. Any change to it waits for their review again.",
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
