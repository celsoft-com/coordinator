// Private names: what a repo whose settings say private_names: true never publishes. Its list is the secret
// PRIVATE_NAMES on the hub, one for every repo, a regular expression a line, any case, handed to a slot's machine as the input of the one step
// that pushes. Everything a push would publish is checked first; a refusal says where a name is, never what it is, and
// neither does any error here. Run by Node on the slot's machine, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { Refusal } from "./refusal.js";

// The code of a push refused for holding a private name (one refused for its list has a plain refusal's).
export const PRIVATE = 8;
const SHOWN = 12;
const MASK = "[private]";
const refuse = (text, code) => {
  throw new Refusal(text, code);
};

const git = (cwd, args, input) => {
  try {
    return execFileSync("git", args, { cwd, input, maxBuffer: Infinity, stdio: ["pipe", "pipe", "pipe"] });
  } catch (e) {
    throw new Refusal(`git ${args[0]} failed: ${String(e.stderr || e.message).trim()}`);
  }
};

// Whether a commit's .coordinator/settings.json turns the check on: anything it says for private_names but false, or a
// file that can't be read as JSON naming it.
function asks(cwd, commit) {
  let text;
  try {
    text = execFileSync("git", ["show", `${commit}:.coordinator/settings.json`], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return false;
  }
  try {
    return (JSON.parse(text)?.private_names ?? false) !== false;
  } catch {
    return text.includes("private_names");
  }
}

function patterns(list) {
  const where = "This repo's settings say private_names: true, so nothing is pushed unchecked, and the secret PRIVATE_NAMES";
  const how = "The user gives it its value in Coordinator (Secrets, in the panel's header).";
  if (!list) refuse(`${where} has no value. ${how}`);
  const lines = list.split(/\r?\n/).map((l, i) => ({ text: l.trim(), n: i + 1 })).filter((l) => l.text);
  if (!lines.length) refuse(`${where} holds no names. ${how}`);
  return lines.map(({ text, n }) => {
    let re = null;
    try {
      re = new RegExp(text, "gim");
    } catch {}
    if (!re) refuse(`${where}'s line ${n} isn't a regular expression. ${how}`);
    if ("".search(re) === 0) refuse(`${where}'s line ${n} matches an empty string, so it would match everything. ${how}`);
    return re;
  });
}

// The lines (from 1) of `text` a name starts on.
function linesIn(text, names) {
  const starts = names.flatMap((re) => [...text.matchAll(re)].map((m) => m.index)).sort((a, b) => a - b);
  const out = new Set();
  let line = 1;
  let at = 0;
  for (const s of starts) {
    for (let i = text.indexOf("\n", at); i !== -1 && i < s; i = text.indexOf("\n", at)) {
      line++;
      at = i + 1;
    }
    out.add(line);
  }
  return [...out];
}

// A path as a refusal may show it: each part holding a name masked whole, or all of it when a name spans its parts.
function masked(path, names) {
  const holds = (s) => names.some((re) => s.search(re) !== -1);
  const shown = path.split("/").map((p) => (holds(p) ? MASK : p)).join("/");
  return holds(shown) ? MASK : shown;
}

// The files a commit adds or changes, as it leaves them (of a merge, those unlike every parent's): [{ path, blob }],
// blob null for a submodule.
function changed(cwd, commit) {
  const parts = git(cwd, ["diff-tree", "--root", "-r", "-c", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-commit-id", commit]).toString("utf8").split("\0");
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const parents = parts[i].match(/^:+/)[0].length;
    const fields = parts[i].slice(parents).split(" ");
    const mode = fields[parents];
    if (mode === "000000") continue;
    out.push({ path: parts[i + 1], blob: mode === "160000" ? null : fields[2 * parents + 1] });
  }
  return out;
}

// Each blob's text, read by one git process: a Map by its id.
function read(cwd, blobs) {
  const out = new Map();
  if (!blobs.length) return out;
  const all = git(cwd, ["cat-file", "--batch"], `${blobs.join("\n")}\n`);
  let at = 0;
  for (const blob of blobs) {
    const head = all.indexOf(10, at);
    const [, type, size] = all.toString("utf8", at, head).split(" ");
    if (type !== "blob") refuse(`A file's content (${blob.slice(0, 7)}) couldn't be read, so nothing was pushed.`);
    out.set(blob, all.toString("utf8", head + 1, head + 1 + Number(size)));
    at = head + 1 + Number(size) + 1;
  }
  return out;
}

// Refuses a push of `commit` (to `branch`) that would publish a private name: in any commit origin's default branch
// (`base`) doesn't have (each file it adds or changes, whole, that file's name, its message, its author and committer),
// in the branch's name, or in `texts` ([what, text], such as a PR's title). Passes at once in a repo that doesn't ask
// for it: `names` is the hub's word ({ on, list }), and the default branch's settings or the pushed commit's turn it on
// too, so no branch turns off its own check.
export function checkNames({ cwd, base, commit, branch, names, texts = [] }) {
  if (!names?.on && !asks(cwd, `origin/${base}`) && !asks(cwd, commit)) return;
  const res = patterns(names?.list);
  // The default branch alone: the pushed branch fetched too would renew its push's lease over what someone else put there.
  git(cwd, ["fetch", "-q", "origin", base]);
  const found = [];
  const look = (what, text) => {
    for (const n of linesIn(text ?? "", res)) found.push(`${what}, line ${n}`);
  };
  if (linesIn(branch, res).length) found.push("the branch's name");
  for (const [what, text] of texts) look(what, text);
  const seen = new Set();
  for (const c of git(cwd, ["rev-list", "--reverse", `origin/${base}..${commit}`]).toString().split("\n").filter(Boolean)) {
    const of = `commit ${c.slice(0, 7)}`;
    const [who, message] = git(cwd, ["log", "-1", "--no-show-signature", "--format=%an%n%ae%n%cn%n%ce%x00%B", c]).toString("utf8").split("\0");
    if (linesIn(who, res).length) found.push(`the author or committer of ${of}`);
    look(`the message of ${of}`, message);
    const files = changed(cwd, c).filter(({ path, blob }) => !seen.has(`${blob} ${path}`));
    const text = read(cwd, [...new Set(files.map((f) => f.blob).filter(Boolean))]);
    for (const { path, blob } of files) {
      seen.add(`${blob} ${path}`);
      const shown = masked(path, res);
      if (linesIn(path, res).length) found.push(`the name of ${shown} (${of})`);
      if (blob) for (const n of linesIn(text.get(blob), res)) found.push(`${shown}, line ${n} (${of})`);
    }
  }
  if (!found.length) return;
  const more = found.length > SHOWN ? `\n- and ${found.length - SHOWN} more` : "";
  refuse(`Nothing was pushed: it holds private names (the secret PRIVATE_NAMES), in\n${found.slice(0, SHOWN).map((f) => `- ${f}`).join("\n")}${more}\nTake each out. A name in an earlier commit needs that commit rewritten, not a new one on top.`, PRIVATE);
}
