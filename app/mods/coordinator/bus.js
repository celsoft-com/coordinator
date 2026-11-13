// The bus: what an agent asks of the hub through its one MCP tool, send(type, body), each type a typed request the
// hub answers as that agent's slot (known by its token, never by what it says). Each is a coord command run on the
// hub for the slot, so the bus and the user's commands do one thing one way. Run by Node on the hub, never loaded by
// the mod.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSlot } from "./shared.js";

const str = (description) => ({ type: "string", description });
const int = (description) => ({ type: "integer", description });

// Each type: when to use it, its body (JSON schema), and the coord command it runs for the slot (`me`: repo@track,
// `track`: its track). A file the command needs is written here first (`file`).
export const TYPES = {
  message: {
    about: "A message to another slot (repo@track) or to the user. A slot with no agent keeps it for its next one; the user sees it in Coordinator.",
    body: { to: str("repo@track, or user"), text: str("what to say"), about: str("the issue it's about (optional)") },
    required: ["to", "text"],
    args: (b) => ["send", b.to, b.text, ...(b.about ? ["--about", b.about] : [])],
  },
  read: {
    about: "The latest messages to or from your slot, oldest first.",
    body: { limit: int("how many (default 20)") },
    args: (b, me) => ["log", String(b.limit ?? 20), "--slot", me],
  },
  stage: {
    about: "Which part of the work you're in (planning, building, or a word of your own), with what you're doing; shown on your slot.",
    body: { name: str("lowercase, such as planning"), text: str("what you're doing (optional)") },
    required: ["name"],
    args: (b) => ["stage", b.name, ...(b.text ? [b.text] : [])],
  },
  issue: {
    about: "An issue: title, what it's about, its leash and lead, each slot's status, plans and documents. Default: your track's.",
    body: { slug: str("the issue (optional)") },
    args: (b, _me, track) => ["issue", b.slug ?? track, "--json"],
  },
  issues: {
    about: "The open and held issues, with each slot's status.",
    body: {},
    args: () => ["issue", "ls", "--json"],
  },
  open: {
    about: "Opens a new issue on the hub, for work you found that isn't yours to do now; the user starts it from Coordinator's Issues. Its slug names its track (a branch name, such as fix-login); its repos default to yours.",
    body: { slug: str("its track: a branch name"), title: str("one line"), body: str("what it's about (optional)"), repos: str("its repos, comma-separated (optional; default: yours)"), type: str("bug, feature, task or chore (optional; default: task)") },
    required: ["slug", "title"],
    args: (b, me) => ["issue", "new", b.slug, b.title, "--body", b.body ?? "", "--repos", b.repos ?? parseSlot(me).repo, "--type", b.type ?? "task", "--json"],
  },
  comment: {
    about: "A comment on an issue (default: your track's).",
    body: { slug: str("the issue (optional)"), text: str("the comment") },
    required: ["text"],
    args: (b, _me, track) => ["issue", "comment", b.slug ?? track, b.text],
  },
  doc: {
    about: "An HTML page published into your issue, versioned on the hub; a plan links to one. Give its HTML, or the path of a file or folder (a folder holds index.html and what it loads: plan.json, screens/, mockups/) on your machine, in your worktree or absolute.",
    body: { html: str("the page's HTML (or give path)"), path: str("a file or folder on your machine (or give html)"), name: str("its name within the issue (optional)"), title: str("its title (optional)") },
    one: ["html", "path"],
    file: (b) => (b.html !== undefined ? ["page.html", b.html] : null),
    args: (b, me, track, file) => ["doc", "publish", file ?? b.path, "--issue", track, ...(file ? [] : ["--from-slot", me]), ...(b.name ? ["--name", b.name] : []), ...(b.title ? ["--title", b.title] : [])],
  },
  plan: {
    about: "Records a plan on your issue: a document you published (its name) or a URL. Gated work waits for the user's approval.",
    body: { document: str("the document's name, or a URL"), name: str("the plan's name (optional)") },
    required: ["document"],
    args: (b, _me, track) => ["plan", b.document, "--issue", track, ...(b.name ? ["--name", b.name] : [])],
  },
  property: {
    about: "A name and value shown on your slot (with an optional link); no value clears it.",
    body: { name: str("its name"), value: str("its value (optional)"), link: str("an https link (optional)") },
    required: ["name"],
    args: (b, me) => ["slot", "property", b.name, ...(b.value ? [b.value] : []), "--slot", me, ...(b.link ? ["--link", b.link] : [])],
  },
  badge: {
    about: "A short label shown on your slot, in a tone; no label clears it.",
    body: { name: str("its key"), label: str("its text (optional)"), tone: str("neutral, info, success, warning or danger (optional)") },
    required: ["name"],
    args: (b, me) => ["slot", "badge", b.name, ...(b.label ? [b.label] : []), "--slot", me, ...(b.tone ? ["--tone", b.tone] : [])],
  },
  follower: {
    about: "As your issue's lead: asks the user to bring another repo onto it, its slot following you on your machine.",
    body: { repo: str("the repo's name") },
    required: ["repo"],
    args: (b, _me, track) => ["issue", "follower", track, b.repo],
  },
  land: {
    about: "Lands your committed work, as your repo's settings say: the hub checks your branch is clean and on top of the default branch (rebase if it says so), then pushes it there or opens its PR and watches it, records your slot landed on its issue (more: a piece of the work, not the end of your part), and keeps your summary in the repo's history. Same as coord land in your shell.",
    body: { summary: str("one line: what this landing does"), built: str("what you built (optional)"), challenges: str("what was hard (optional)"), title: str("its title (optional; default: your last commit's)"), more: { type: "boolean", description: "a piece of the work, not the end of your part (optional)" } },
    required: ["summary"],
    args: (b) => ["land", "--summary", b.summary, ...(b.built ? ["--built", b.built] : []), ...(b.challenges ? ["--challenges", b.challenges] : []), ...(b.title ? ["--title", b.title] : []), ...(b.more ? ["--more"] : [])],
  },
  push: {
    about: "Pushes your slot's branch under its own name (never the default branch), landing nothing.",
    body: {},
    args: (_b, me) => ["push", "--slot", me],
  },
  pr: {
    about: "Opens a PR that's part of the work (a preview, a bootstrap), never a landing: your branch pushed and the PR opened, or the open one kept; it isn't watched.",
    body: { title: str("its title"), body: str("its description (optional)"), base: str("the branch it merges into (optional; default: the default branch)"), head: str("its head branch (optional; default: yours)") },
    required: ["title"],
    args: (b, me) => ["pr", "--slot", me, "--title", b.title, ...(b.body ? ["--body", b.body] : []), ...(b.base ? ["--base", b.base] : []), ...(b.head ? ["--head", b.head] : [])],
  },
  secrets: {
    about: "The names in your worktree's .env.secrets (and the repo's secrets.tmpl), each filled, empty or missing; never a value. Source the file for commands that need them; never read or print it.",
    body: {},
    args: (_b, me) => ["secrets", me, "--json"],
  },
  secret: {
    about: "A secret your work needs, added by name, empty, to your worktree's .env.secrets and the repo's; the user is told to fill it. Never ask for a value.",
    body: { name: str("its name, such as STRIPE_KEY") },
    required: ["name"],
    args: (b, me) => ["secrets", "add", b.name, "--slot", me],
  },
  paused: {
    about: "Stops you for now, when the throttle asked (memory is nearly out on your machine): send it once you've stopped at a safe point and committed what you can. You close, and are brought back once it's clear, carrying on from here.",
    body: {},
    args: () => ["paused"],
  },
  changes: {
    about: "What landed in a repo before, newest first.",
    body: { repo: str("the repo's name"), before: int("only those before this number (optional)") },
    required: ["repo"],
    args: (b) => ["changes", b.repo, "--json", ...(b.before ? ["--before", String(b.before)] : [])],
  },
};

// The catalog an agent is shown: each type, when to use it, and its body.
export const catalog = () => Object.entries(TYPES).map(([type, t]) => ({ type, about: t.about, body: { type: "object", properties: t.body, required: t.required ?? [] } }));

// What's wrong with a request, or null.
function wrong(type, body) {
  const t = TYPES[type];
  if (!t) return `There's no type ${type}; there are ${Object.keys(TYPES).join(", ")}.`;
  if (body !== undefined && (typeof body !== "object" || body === null || Array.isArray(body))) return "body is an object.";
  for (const k of t.required ?? []) if (body?.[k] === undefined || body[k] === "") return `${type} needs ${k}.`;
  if (t.one && t.one.filter((k) => body?.[k] !== undefined && body[k] !== "").length !== 1) return `${type} needs one of ${t.one.join(" or ")}.`;
  for (const [k, v] of Object.entries(body ?? {})) {
    const s = t.body[k];
    if (!s) return `${type} takes ${Object.keys(t.body).join(", ") || "nothing"}; not ${k}.`;
    if (s.type === "string" && typeof v !== "string") return `${k} is text.`;
    if (s.type === "integer" && !Number.isInteger(v)) return `${k} is a whole number.`;
    if (s.type === "boolean" && typeof v !== "boolean") return `${k} is true or false.`;
  }
  return null;
}

// One request from `slot`'s agent: run as that slot by `run(args, env)` (a coord command), answered as
// { code, stdout, stderr }.
export async function handle(slot, type, body, run) {
  const bad = wrong(type, body);
  if (bad) return { code: 2, stdout: "", stderr: bad };
  const t = TYPES[type];
  const { track } = parseSlot(slot);
  let dir = null;
  let file = null;
  const made = t.file?.(body ?? {});
  if (made) {
    const [name, text] = made;
    dir = mkdtempSync(join(tmpdir(), "coord-bus-"));
    file = join(dir, name);
    writeFileSync(file, text, { mode: 0o600 });
  }
  try {
    return await run(t.args(body ?? {}, slot, track, file), { COORD_AS_SLOT: slot });
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}
