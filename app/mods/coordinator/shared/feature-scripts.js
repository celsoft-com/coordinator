// Managed scripts, their data side (shared/features.js; the hub side is hub/feature-scripts.js): a repo's named
// scripts, each kept as { name, approved: { path, hash, content, description, args, at }, proposed: { path, hash,
// content, description, args, by, at } }, either missing, and the repo's visible list (`shown`, { repo, name } of any
// repo's scripts its agents want listed), and its Run Requests (`runs`, { id, name, slot, args, at }, ids from `next`):
// a slot's `script` on one of its scripts that waits for the user's review, run by the hub once they approve it. Together every repo's are one pool: any slot runs any approved one, as the
// exact content the user approved, with its own repo's secrets. A proposal (the hub's, reading the file itself) waits
// for the user, who approves exactly the content they read (its hash) or declines it. Approving, declining and
// removing are the user's alone, and no bus type does them; the hub keeps proposals and the visible list for agents.
// Pure: loaded by Node and by the mod.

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
export function usesOf(content, names = [], path = "") {
  const c = content ?? "";
  const shell = kindOf(path, c).kind === "shell" ? shellReads(c) : { read: [], optional: new Set() };
  const named = names.filter((n) => new RegExp(`(^|[^A-Za-z0-9_])${n}([^A-Za-z0-9_]|$)`).test(c));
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

export default {
  name: "scripts",
  on: "repos",
  fields: [
    "items.[].name",
    "items.[].approved.path", "items.[].approved.hash", "items.[].approved.content", "items.[].approved.description", "items.[].approved.args", "items.[].approved.at",
    "items.[].proposed.path", "items.[].proposed.hash", "items.[].proposed.content", "items.[].proposed.description", "items.[].proposed.args", "items.[].proposed.by", "items.[].proposed.at",
    "shown.[].repo", "shown.[].name",
    "next", "runs.[].id", "runs.[].name", "runs.[].slot", "runs.[].args", "runs.[].args.[]", "runs.[].at",
  ],
  references: [{ at: "shown.[].repo", to: "repo", remove: "shown.[]" }, { at: "runs.[].slot", to: "slot", remove: "runs.[]" }],
  empty: () => ({ items: [] }),
  change: (data, change, { at, refuse }) => {
    const { items } = data;
    const shown = data.shown ?? [];
    const ref = change.show ?? change.hide;
    if (ref) {
      if (typeof ref.repo !== "string" || !ref.repo || typeof ref.name !== "string" || !NAME.test(ref.name)) refuse("A script on the visible list is named by its repo and its name.");
      const rest = shown.filter((x) => x.repo !== ref.repo || x.name !== ref.name);
      return { ...data, shown: change.show ? [...rest, { repo: ref.repo, name: ref.name }] : rest };
    }
    const name = change.propose?.name ?? change.write?.name ?? change.ask?.name ?? change.approve?.name ?? change.decline ?? change.remove;
    if (typeof name !== "string" || !NAME.test(name)) refuse("A managed script's name is letters, digits, - and _.");
    const runs = data.runs ?? [];
    // Its Run Request kept beside a proposal that waits; the user's decision takes every one of the script out.
    const asked = (next) => {
      if (!change.ask) return next;
      const { slot, args = [] } = change.ask;
      if (typeof slot !== "string" || !slot || !Array.isArray(args) || args.some((a) => typeof a !== "string")) refuse("A Run Request names its slot and its arguments (words).");
      if (!scriptOf(next, name)?.proposed) refuse(`${name} has nothing waiting for review.`);
      const id = data.next ?? 1;
      return { ...next, next: id + 1, runs: [...(next.runs ?? []), { id, name, slot, args, at }] };
    };
    const decided = (next) => ({ ...next, runs: runs.filter((r) => r.name !== name) });
    const was = scriptOf({ items }, name);
    const keep = (item) => ({ ...data, items: put(items, item) });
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
    // it's saved, over any proposal waiting, whose Run Requests it answers as an approval would.
    if (change.write) {
      const { path, hash, content, description = null, args = null } = change.write;
      if (typeof path !== "string" || !path || path.startsWith("/") || path.split("/").includes("..")) refuse("A managed script's path is a file's in the repo.");
      if (!HASH.test(hash ?? "") || typeof content !== "string" || !content.trim()) refuse("A script written carries its content and its hash.");
      const how = kindOf(path, content);
      if (how.why) refuse(how.why);
      return decided(keep({ name, approved: { path, hash, content, description: text(description), args: text(args), at } }));
    }
    if (!was) refuse(`There's no managed script ${name}.`);
    if (change.approve) {
      if (!was.proposed) refuse(`${name} has nothing waiting for review.`);
      if (was.proposed.hash !== change.approve.hash) refuse(`${name} changed since it was shown: read it again.`);
      const { path, hash, content, description = null, args = null } = was.proposed;
      return decided(keep({ name, approved: { path, hash, content, description, args, at } }));
    }
    if (change.decline !== undefined) return decided(was.approved ? keep({ name, approved: was.approved }) : { ...data, items: without(items, name) });
    if (change.remove !== undefined) return decided({ ...data, items: without(items, name) });
    return refuse("A change proposes, writes, asks to run, approves, declines or removes a managed script, or shows or hides one on the visible list.");
  },
  writers: "user",
};
