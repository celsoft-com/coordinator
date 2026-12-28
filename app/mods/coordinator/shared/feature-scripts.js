// Managed scripts, their data side (shared/features.js; the hub side is hub/feature-scripts.js): a repo's named
// scripts, each kept as { name, approved: { path, hash, content, description, args, at }, proposed: { path, hash,
// content, description, args, by, at } }, either missing, and the repo's visible list (`shown`, { repo, name } of any
// repo's scripts its agents want listed). Together every repo's are one pool: any slot runs any approved one, as the
// exact content the user approved, with the secrets that content names (`namedIn`). A proposal (the hub's, reading the file itself) waits
// for the user in the Runbook of each slot that asks for it (its kind of Wait, below), where they approve exactly the
// content they read (its hash) or decline it, one decision answering every slot; it's kept only while a task waits on
// it. Approving, declining and removing are the user's alone, and no bus type does them; the hub keeps proposals and
// the visible list for agents. Its two switches (`asks`, { run?, output? }) are the user's alone too, each on without the
// other and both kept as the script changes: `run`, each run waits for their click, which covers that run with those
// arguments; `output`, what a run printed waits for them to share it with the agent or keep it private, held on the hub
// outside State (hub/held.js). Pure: loaded by Node and by the mod.

import runbook, { treeOf } from "./feature-runbook.js";
import { onRunbook, onUser, stepsIn } from "./runbook.js";

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const HASH = /^[0-9a-f]{64}$/;

const without = (items, name) => items.filter((x) => x.name !== name);
const put = (items, item) => (items.some((x) => x.name === item.name) ? items.map((x) => (x.name === item.name ? item : x)) : [...items, item]);
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

// The managed script `name` of a repo's data, or null.
export const scriptOf = (data, name) => (data?.items ?? []).find((x) => x.name === name) ?? null;

// Every name in `content` that's a variable its environment gives: one of `names` (secret names) it mentions, and those
// it reads from its environment by name (process.env, os.environ, os.getenv; $NAME or ${NAME} in a shell script), but
// for the environment's own and Coordinator's, and a shell script's optional ones: read only with a default
// (${NAME:-x}, ${NAME-x}, ${NAME:+x}, ${NAME+x}) or given one (${NAME:=x}, ${NAME=x}).
const OWN = new Set(["PATH", "HOME", "USER", "SHELL", "TMPDIR", "PWD", "LANG", "TERM", "NODE_ENV"]);
const READS = [/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g, /process\.env\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\]/g, /os\.environ\s*\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g, /os\.(?:environ\.get|getenv)\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g];
const SHELL_READ = /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)(:?[-=+?])?|([A-Za-z_][A-Za-z0-9_]*))/g;
const SECRET_LIKE = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/;
function shellReads(c) {
  const required = new Set();
  const optional = new Set();
  const given = new Set();
  for (const m of c.matchAll(SHELL_READ)) {
    const name = m[1] ?? m[3];
    const op = m[2]?.replace(":", "") ?? "";
    (op === "=" ? given : op === "-" || op === "+" ? optional : required).add(name);
  }
  return { read: [...required].filter((n) => !given.has(n) && SECRET_LIKE.test(n)), optional: new Set([...given, ...[...optional].filter((n) => !required.has(n))]) };
}
// Of the secret names `names`, those `content` holds as a word of its own, wherever it does: what a script is given, so
// one it reads in a way usesOf doesn't count (with a default, or taken apart from its whole environment) is still its.
export const namedIn = (content, names) => names.filter((n) => new RegExp(`(^|[^A-Za-z0-9_])${n}([^A-Za-z0-9_]|$)`).test(content ?? ""));

export function usesOf(content, names = [], path = "") {
  const c = content ?? "";
  const shell = kindOf(path, c).kind === "shell" ? shellReads(c) : { read: [], optional: new Set() };
  const named = namedIn(c, names);
  const read = [...READS.flatMap((p) => [...c.matchAll(p)].map((m) => m[1])), ...shell.read];
  return [...new Set([...named, ...read])].filter((n) => !OWN.has(n) && !n.startsWith("COORD_") && !shell.optional.has(n));
}

// How a script runs, from its path and content: { kind: "node" | "uv" | "shell" }, or { why } it isn't one
// self-contained file Coordinator can run: a shell script, a Node script importing only Node's own modules (node:...),
// or a Python script declaring its dependencies inline with uv's `# /// script` header.
const ONE_FILE = "A managed script is one self-contained file: a shell script, a Node script importing only Node's own modules (node:...), or a Python script with uv's inline `# /// script` header.";
export function kindOf(path, content) {
  const c = content ?? "";
  const bang = /^#!(.*)/.exec(c)?.[1] ?? "";
  const ext = /\.([a-z]+)$/i.exec(path ?? "")?.[1]?.toLowerCase() ?? "";
  if (["mjs", "js", "cjs"].includes(ext) || /\bnode\b/.test(bang)) {
    const imports = [/\bimport\s+(?:[^'"`;]*?\bfrom\s+)?["']([^"']+)["']/g, /\bimport\s*\(\s*["']([^"']+)["']/g, /\brequire\s*\(\s*["']([^"']+)["']/g]
      .flatMap((p) => [...c.matchAll(p)].map((m) => m[1]))
      .filter((s) => !s.startsWith("node:"));
    if (imports.length) return { why: `It imports ${[...new Set(imports)].join(", ")}: ${ONE_FILE}` };
    return { kind: "node" };
  }
  if (ext === "py" || /\b(python[0-9.]*|uv)\b/.test(bang)) {
    if (!/^# \/\/\/ script\s*$/m.test(c)) return { why: `It's Python without uv's inline \`# /// script\` header (an empty one when it needs no packages): ${ONE_FILE}` };
    return { kind: "uv" };
  }
  if (["sh", "bash", "zsh"].includes(ext) || /\b(sh|bash|zsh|dash)\b/.test(bang)) return { kind: "shell" };
  return { why: ONE_FILE };
}

const parsed = (slot, ref) => (String(ref ?? "").includes("/") ? String(ref).split("/") : [slot.split("@")[0], String(ref ?? "")]);
// The script a slot's Step names (repo/name, or a bare name its own repo's): { id, repo, name, item }, `item` as State
// has it, or null.
export function scriptIn(state, slot, ref) {
  const [repo, name] = parsed(slot, ref);
  return { id: `${repo}/${name}`, repo, name, item: scriptOf(state?.repoPlugins?.[repo]?.plugins?.scripts, name) };
}

// What a slot's agent asks of the user for the script `id`, as a Wait in its Runbook: with `args`, to run it with them
// once approved, else to approve it for later use.
export const withArgs = (args) => (args?.length ? ` with ${args.join(" ")}` : "");
// `approved`: to run what they approved already, which asks before each run.
export const askFor = (id, args = null, { approved = false } = {}) => ({ kind: "wait", text: args ? `Run ${id}${withArgs(args)}` : `Approve ${id} for later use`, with: { for: "script", script: id, ...(args ? { args } : {}), ...(approved ? { approved } : {}) } });

// What a running task naming a script asks of the user now: its "content" reviewed, one "run" of what they approved, its
// "output" shared or kept private; null when it asks nothing. A Script Step is marked `waiting` for the one it stopped
// at (hub/feature-runbook.js), `once` a run, asked until they decide whatever the switch is by then.
export function askedOf({ step: x, item }) {
  if (x.state !== "running" || x.waiting === "run") return null;
  if (x.waiting?.output) return "output";
  if (x.with?.ran || (x.kind === "script" && !["review", "once"].includes(x.waiting))) return null;
  const once = x.kind === "script" ? x.waiting === "once" : Boolean(x.with?.approved);
  if (item?.proposed && !once && (x.kind === "wait" || !item.approved)) return "content";
  return item?.approved && (once || (x.kind === "wait" && item.asks?.run && x.with?.args)) ? "run" : null;
}

// Every unfinished task of any slot's Runbook that waits, or will, on the user for a script: [{ slot, step, id, item }],
// a script Wait, or a Script Step whose script isn't approved or that asks something of them now (one that's approved
// else runs as it stands). Worked out once per State, since it resolves every slot's Runbook.
const tasksKept = new WeakMap();
export function scriptTasks(state) {
  if (!state) return [];
  if (!tasksKept.has(state)) tasksKept.set(state, Object.freeze(tasksIn(state)));
  return tasksKept.get(state);
}
function tasksIn(state) {
  return Object.entries(state.slots ?? {}).flatMap(([slot, r]) => {
    const data = r.plugins?.runbook;
    if (!onRunbook(data)) return [];
    let steps;
    try {
      steps = stepsIn(treeOf(data, state, slot).items);
    } catch {
      return [];
    }
    return steps
      .filter((x) => !["done", "skipped"].includes(x.state) && (x.kind === "script" || (x.kind === "wait" && x.with?.for === "script")))
      .map((step) => ({ slot, step, ...scriptIn(state, slot, step.with?.script) }))
      .filter((w) => w.step.kind === "wait" || !w.item?.approved || askedOf(w));
  });
}
// Those whose user reviews the content of the script `id` now, each answered by the one decision.
export const waitersOf = (state, id) => scriptTasks(state).filter((w) => w.id === id && askedOf(w) === "content");

// The proposals no task waits on any more, as [repo, name]: a slot closed, a Goal removed or an ask taken back.
export function unasked(state) {
  const all = Object.entries(state?.repoPlugins ?? {}).flatMap(([repo, r]) => (r.plugins?.scripts?.items ?? []).filter((s) => s.proposed).map((s) => [repo, s.name]));
  if (!all.length) return [];
  const asked = new Set(scriptTasks(state).filter((w) => !["run", "output"].includes(askedOf(w))).map((w) => w.id));
  return all.filter(([repo, name]) => !asked.has(`${repo}/${name}`));
}

// The asks kept with the scripts before they were tasks (each Run Request, and each proposal its proposer asked no run
// of), put once in their slots' Runbooks, and a proposal no slot is there to ask for taken out (`scripts.asked`).
export const ASKED = "script-asks";
export function withAsks(state, at) {
  let s = state;
  const ask = (slot, id, args) => {
    const r = s.slots?.[slot];
    if (!r || waitersOf(s, id).some((w) => w.slot === slot && (!args || w.step.kind === "script"))) return;
    try {
      const refuse = (why) => {
        throw new Error(why);
      };
      const next = runbook.change(r.plugins?.runbook ?? runbook.empty(), { add: askFor(id, args), now: true }, { at, by: slot, state: s, slot, refuse });
      s = { ...s, slots: { ...s.slots, [slot]: { ...r, plugins: { ...r.plugins, runbook: next } } } };
    } catch {}
  };
  const repos = Object.entries(state.repoPlugins ?? {}).filter(([, r]) => r.plugins?.scripts);
  for (const [repo, r] of repos) {
    const { items = [], runs = [] } = r.plugins.scripts;
    for (const x of runs) if (scriptOf({ items }, x.name)?.proposed) ask(x.slot, `${repo}/${x.name}`, x.args ?? []);
    for (const x of items) if (x.proposed?.by) ask(x.proposed.by, `${repo}/${x.name}`, null);
  }
  const gone = new Set(unasked(s).map((x) => x.join("/")));
  const kept = ([repo, r]) => {
    const { runs: _runs, next: _next, ...data } = r.plugins.scripts;
    const items = data.items.flatMap((x) => (!gone.has(`${repo}/${x.name}`) ? [x] : x.approved ? [{ name: x.name, approved: x.approved }] : []));
    return [repo, { ...r, plugins: { ...r.plugins, scripts: { ...data, items } } }];
  };
  return { ...s, repoPlugins: { ...s.repoPlugins, ...Object.fromEntries(repos.map(kept)) } };
}

// Its kind of Wait: what the user decides of a script, for a slot that asks for it (askedOf). What they decide is
// carried out by its hub side, which closes it.
const asking = (state, slot, x) => askedOf({ step: x, item: scriptIn(state, slot, x.with?.script).item });
const SAYS = { run: (id) => `let the script ${id} run once`, output: (id, x) => `read what the script ${id} printed (it ran and ${x.waiting.ok ? "succeeded" : "failed"}), then share it with the agent or keep it private` };
const wait = {
  for: "script",
  form: '{ for: "script", script: "repo/name", args? } (the user\'s review of a managed script, run with args once approved, or without args only approved for later use; `script` and `script_propose` add it for you)',
  // `approved` and `ran` are the hub's own: a run of what's approved already, and one that ran, whose output waits.
  check: (w) => typeof w.script === "string" && Boolean(w.script) && (w.args === undefined || (Array.isArray(w.args) && w.args.every((a) => typeof a === "string"))) && Object.keys(w).every((k) => ["for", "script", "args", "approved", "ran"].includes(k)),
  says: (x) => (SAYS[x.waiting?.output ? "output" : x.waiting === "once" || x.with.approved ? "run" : ""] ?? ((id) => `review the script ${id}`))(x.with.script, x),
  asks: (state, slot, x) => Boolean(asking(state, slot, x)),
  also: (x) => x.kind === "script" && onUser(x.waiting),
  refuses: (state, slot, x) => {
    const what = asking(state, slot, x);
    const { id } = scriptIn(state, slot, x.with.script);
    if (what === "content") return `${id} waits for the user's review: they approve or decline it from this task's Review.`;
    return what ? `${id} waits for the user to ${SAYS[what](id, x)}, from this task's Review.` : null;
  },
};

export default {
  name: "scripts",
  wait,
  on: "repos",
  fields: [
    "items.[].name",
    "items.[].approved.path", "items.[].approved.hash", "items.[].approved.content", "items.[].approved.description", "items.[].approved.args", "items.[].approved.at",
    "items.[].proposed.path", "items.[].proposed.hash", "items.[].proposed.content", "items.[].proposed.description", "items.[].proposed.args", "items.[].proposed.by", "items.[].proposed.at",
    "items.[].asks.run", "items.[].asks.output",
    "shown.[].repo", "shown.[].name",
    // Each repo's Run Requests before they were tasks (withAsks), kept so the log replays.
    "next", "runs.[].id", "runs.[].name", "runs.[].slot", "runs.[].args", "runs.[].args.[]", "runs.[].at",
  ],
  references: [{ at: "shown.[].repo", to: "repo", remove: "shown.[]" }, { at: "runs.[].slot", to: "slot", remove: "runs.[]" }],
  empty: () => ({ items: [] }),
  change: (data, change, { at, repo, state, refuse, strict }) => {
    const { items } = data;
    const shown = data.shown ?? [];
    const ref = change.show ?? change.hide;
    if (ref) {
      if (typeof ref.repo !== "string" || !ref.repo || typeof ref.name !== "string" || !NAME.test(ref.name)) refuse("A script on the visible list is named by its repo and its name.");
      const rest = shown.filter((x) => x.repo !== ref.repo || x.name !== ref.name);
      return { ...data, shown: change.show ? [...rest, { repo: ref.repo, name: ref.name }] : rest };
    }
    const name = change.propose?.name ?? change.write?.name ?? change.ask?.name ?? change.approve?.name ?? change.decline ?? change.drop ?? change.remove ?? change.switch?.name;
    if (typeof name !== "string" || !NAME.test(name)) refuse("A managed script's name is letters, digits, - and _.");
    const runs = data.runs ?? [];
    // From before a slot's ask was a task of its Runbook, kept so the log replays: its Run Request beside a proposal
    // that waits, every one of the script taken out by the user's decision, and a write or a removal deciding it too.
    const asTasks = Boolean(state?.imported?.includes(ASKED));
    if (strict && change.ask) refuse("A slot asks to run a script from its Runbook.");
    const asked = (next) => {
      if (!change.ask) return next;
      const { slot, args = [] } = change.ask;
      if (typeof slot !== "string" || !slot || !Array.isArray(args) || args.some((a) => typeof a !== "string")) refuse("A Run Request names its slot and its arguments (words).");
      if (!scriptOf(next, name)?.proposed) refuse(`${name} has nothing waiting for review.`);
      const id = data.next ?? 1;
      return { ...next, next: id + 1, runs: [...(next.runs ?? []), { id, name, slot, args, at }] };
    };
    const decided = (next) => (data.runs ? { ...next, runs: runs.filter((r) => r.name !== name) } : next);
    const was = scriptOf({ items }, name);
    // Its switches stay whatever becomes of its content.
    const keep = (item) => ({ ...data, items: put(items, { ...item, ...(was?.asks ? { asks: was.asks } : {}) }) });
    if (change.ask && !change.propose) return asked(data);
    if (change.propose) {
      const { path, hash, content, by } = change.propose;
      if (typeof path !== "string" || !path || path.startsWith("/") || path.split("/").includes("..")) refuse("A managed script's path is a file's in the repo.");
      if (!HASH.test(hash ?? "") || typeof content !== "string") refuse("A proposal carries its content and its hash.");
      if (was?.approved?.path === path && was.approved.hash === hash) return keep({ name, approved: was.approved });
      const said = { description: text(change.propose.description), args: text(change.propose.args) };
      return asked(keep({ name, ...(was?.approved ? { approved: was.approved } : {}), proposed: { path, hash, content, ...said, by: by ?? null, at } }));
    }
    // The user's own script, written in the Scripts popup (hub/feature-scripts.js `write` hashes it): approved for use as
    // it's saved. An agent's change waiting for review still waits, now a change to this.
    if (change.write) {
      const { path, hash, content, description = null, args = null } = change.write;
      if (typeof path !== "string" || !path || path.startsWith("/") || path.split("/").includes("..")) refuse("A managed script's path is a file's in the repo.");
      if (!HASH.test(hash ?? "") || typeof content !== "string" || !content.trim()) refuse("A script written carries its content and its hash.");
      const how = kindOf(path, content);
      if (how.why) refuse(how.why);
      return decided(keep({ name, approved: { path, hash, content, description: text(description), args: text(args), at }, ...(asTasks && was?.proposed ? { proposed: was.proposed } : {}) }));
    }
    if (!was) refuse(`There's no managed script ${name}.`);
    if (change.switch) {
      const { run = Boolean(was.asks?.run), output = Boolean(was.asks?.output) } = change.switch;
      if (typeof run !== "boolean" || typeof output !== "boolean") refuse("A script's switches, run and output, are each on or off.");
      const { asks: _a, ...item } = was;
      return { ...data, items: put(items, { ...item, ...(run || output ? { asks: { ...(run ? { run } : {}), ...(output ? { output } : {}) } } : {}) }) };
    }
    if (change.approve) {
      if (!was.proposed) refuse(`${name} has nothing waiting for review.`);
      if (was.proposed.hash !== change.approve.hash) refuse(`${name} changed since it was shown: read it again.`);
      const { path, hash, content, description = null, args = null } = was.proposed;
      return decided(keep({ name, approved: { path, hash, content, description, args, at } }));
    }
    // A proposal no task waits on any more, taken out by the hub.
    if (change.drop !== undefined && strict && !unasked(state).some((x) => x[0] === repo && x[1] === name)) refuse(`${was.proposed ? "a task waits for the user's review of" : "Nothing waits for review of"} ${name}.`);
    if ((change.decline ?? change.drop) !== undefined) return decided(was.approved ? keep({ name, approved: was.approved }) : { ...data, items: without(items, name) });
    // `version`, when it was approved: exactly what was shown is removed. What waits for review stays, a new script then.
    if (change.remove !== undefined && change.version !== undefined && was.approved?.at !== change.version) refuse(`${name} changed since it was shown: read it again.`);
    if (change.remove !== undefined) return asTasks && was.proposed ? keep({ name, proposed: was.proposed }) : decided({ ...data, items: without(items, name) });
    return refuse("A change proposes, writes, approves, declines or removes a managed script, sets its switches, or shows or hides one on the visible list.");
  },
  writers: "user",
};
