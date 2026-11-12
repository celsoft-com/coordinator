// Issues: the hub's own tracker. An issue is a piece of work named by a slug,
// which is also its track: starting it puts an agent on that track in each of
// its repos. Each is a folder in the hub's issues/: issue.json (title, state,
// repos, times) and body.md (what it's about). Read and written only by coord
// on the hub, for agents and the mod alike. Run by Node, never loaded by the mod.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { TRACK } from "./shared.js";
import { Refusal } from "./land.js";

export const HUB = join(homedir(), ".local/state/coordinator/hub");
const ROOT = join(HUB, "issues");
const STATES = ["open", "closed"];
const REPO = /^[A-Za-z0-9._-]+$/;

function hub() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub; issues live on the hub, chosen in Coordinator's Settings.", 6);
}

function slugOk(slug) {
  if (!TRACK.test(slug ?? "")) throw new Refusal("An issue's slug is its track's name: letters, digits, dot, dash and underscore.", 2);
}

const folder = (slug) => join(ROOT, slug);
const now = () => new Date().toISOString();

function read(slug) {
  try {
    const meta = JSON.parse(readFileSync(join(folder(slug), "issue.json"), "utf8"));
    let body = "";
    try {
      body = readFileSync(join(folder(slug), "body.md"), "utf8");
    } catch {}
    return { slug, ...meta, body };
  } catch {
    return null;
  }
}

// Every Herdr client sees core terminals' labels live: a change bumps one on this machine's server
// terminal (named coordinator), so the app reads issues again at once. No server running, no push.
export const CHANGED = "coord.issues";
function announce() {
  const hc = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local/bin")].map((d) => join(d, "hc")).find(existsSync) ?? "hc";
  try {
    execFileSync(hc, ["label", "coordinator", `${CHANGED}=${Date.now()}`], { stdio: "ignore" });
  } catch {}
}

function save(issue) {
  const { slug, body, ...meta } = issue;
  mkdirSync(folder(slug), { recursive: true });
  writeFileSync(join(folder(slug), "issue.json"), `${JSON.stringify({ ...meta, updated: now() }, null, 2)}\n`);
  writeFileSync(join(folder(slug), "body.md"), body ?? "");
  announce();
  return read(slug);
}

function repos(list) {
  const out = [...new Set((list ?? []).map((r) => r.trim()).filter(Boolean))];
  const bad = out.find((r) => !REPO.test(r));
  if (bad) throw new Refusal(`${bad} isn't a repo name (the folder under repos/<org>/).`, 2);
  return out;
}

export function list({ all = false } = {}) {
  hub();
  if (!existsSync(ROOT)) return [];
  return readdirSync(ROOT)
    .map(read)
    .filter((i) => i && (all || i.state === "open"))
    .sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? ""));
}

export function show(slug) {
  hub();
  slugOk(slug);
  const issue = read(slug);
  if (!issue) throw new Refusal(`No issue ${slug}. \`coord issue ls\` lists them.`, 3);
  return issue;
}

export function create({ slug, title, body = "", repos: names = [] }) {
  hub();
  slugOk(slug);
  if (!title?.trim()) throw new Refusal("An issue needs a title.", 2);
  if (read(slug)) throw new Refusal(`There's an issue ${slug} already.`, 4);
  return save({ slug, title: title.trim(), state: "open", repos: repos(names), created: now(), body });
}

// Changes what's given: title, body, repos (the whole list), state.
export function update(slug, change) {
  const issue = show(slug);
  if (change.title !== undefined && !change.title.trim()) throw new Refusal("An issue needs a title.", 2);
  if (change.state !== undefined && !STATES.includes(change.state)) throw new Refusal(`An issue is ${STATES.join(" or ")}.`, 2);
  const next = { ...issue };
  if (change.title !== undefined) next.title = change.title.trim();
  if (change.body !== undefined) next.body = change.body;
  if (change.repos !== undefined) next.repos = repos(change.repos);
  if (change.state !== undefined) next.state = change.state;
  return save(next);
}
