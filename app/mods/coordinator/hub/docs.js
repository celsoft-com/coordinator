// Documents and plans on an issue, kept on the hub. A document is an HTML page (a file, or a folder with an
// index.html) an agent publishes into its issue under a name, kept in numbered versions: each publish adds the next,
// so the user always reads which version they're shown, and every one stays. A plan is a document (or any link) recorded on the issue, approved by the user; approval records the
// version it was given to. Folder: docs/<repo>/<issue>/<name>/: one folder per version.
// Run by Node, never loaded by the mod.

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { HUB } from "../worker/folders.js";
import { show, setPlans, openComments, handleComments } from "../worker/issues.js";
import { parseIssue, commentText } from "../shared/shared.js";
import { planProblems, notAPlan } from "../shared/plan-format.js";
import { unpack } from "../worker/skills.js";
import { Refusal } from "../worker/refusal.js";
import { announce } from "../worker/records.js";
import { hubLog } from "../worker/hub-log.js";

const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_BYTES = 64 * 1024 * 1024;
// An issue's documents' folder: by its repo and name.
const root = (id) => {
  const { repo, slug } = parseIssue(id);
  return join(HUB(), "docs", repo, slug);
};
const folder = (id, name) => join(root(id), name);
const now = () => new Date().toISOString();

// A document's record, as the hub's State keeps it.
function readDoc(id, name) {
  const p = parseIssue(id);
  const d = p ? hubLog().state().docs?.[p.repo]?.[p.slug]?.[name] : null;
  return d ? { ...d, name } : null;
}

function size(path) {
  const s = statSync(path);
  if (!s.isDirectory()) return s.size;
  return readdirSync(path).reduce((n, f) => n + size(join(path, f)), 0);
}

// The paths of a folder's files, relative to it.
const filesIn = (dir, rel = "") => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? filesIn(join(dir, f), `${rel}${f}/`) : [`${rel}${f}`]));

// The page every plan is drawn on: the plan skill's, as this hub ships it.
const planPage = () => readFileSync(join(unpack(), "default/plan/assets/index.html"), "utf8");
const isPlanPage = (html) => html.includes('"coord-plan-page"');

// Why what's at `path` isn't in the plan format, each reason in a few words; empty when it is.
function outsideFormat(path, isDir) {
  if (!isDir || !existsSync(join(path, "plan.json"))) return ["it's a page of its own, with no plan.json"];
  const own = existsSync(join(path, "index.html")) && !isPlanPage(readFileSync(join(path, "index.html"), "utf8")) ? ["its index.html is a page of its own, where Coordinator's goes: leave it out"] : [];
  let plan;
  try {
    plan = JSON.parse(readFileSync(join(path, "plan.json"), "utf8"));
  } catch (e) {
    return [...own, `plan.json isn't JSON (${e.message})`];
  }
  return [...own, ...planProblems(plan, filesIn(path))];
}

// The user's comments on a document still open, in words, or nothing.
export const stillOpen = (open) => (open.length ? `Still open on it: ${open.map((c) => `${c.at} (${commentText(c).replace(/\s+/g, " ")})`).join("; ")}.` : "");

// Publishes path (an .html file, a folder with index.html, or a plan: a folder with plan.json) as the issue's document
// `name`; says its version, which notes whether it's in the plan format, and one that is gets the hub's own page. One
// that's for the user's approval (`approval`, or the issue's plan already) is refused outside the format. `handled`: the
// user's comments on it this version answers, each by when it was made, cleared from the page they read it on.
// Its record is read and saved holding the log's lock, so two publishes never take the same version.
export const publish = (args) => hubLog().locked(() => publish_(args));
function publish_({ slug: ref, name, path, title, by, approval = false, handled = [] }) {
  const issue = show(ref);
  const slug = issue.id;
  if (!NAME.test(name ?? "")) throw new Refusal("A document's name is lowercase letters, digits and single dashes, like plan or design-notes.", 2);
  if (!path || !existsSync(path)) throw new Refusal(`There's nothing at ${path}.`, 2);
  const isDir = statSync(path).isDirectory();
  const outside = outsideFormat(path, isDir);
  const paged = isDir ? existsSync(join(path, "index.html")) : /\.html?$/i.test(path);
  const meant = approval || (issue.plans ?? []).some((p) => p.doc && p.target === name) || (isDir && !paged && existsSync(join(path, "plan.json")));
  if (meant && outside.length) throw new Refusal(notAPlan(name, outside), 2);
  const plan = !outside.length;
  if (!plan && !paged) throw new Refusal("Publish an .html file, or a folder with an index.html.", 2);
  const open = openComments(issue, name);
  const unknown = handled.filter((at) => !open.some((c) => c.at === at));
  if (unknown.length) throw new Refusal(`No open comment on ${name} was made at ${unknown.join(", ")}. ${stillOpen(open) || "None is open."}`, 2);
  if (size(path) > MAX_BYTES) throw new Refusal("A document is at most 64MB.", 2);
  const doc = readDoc(slug, name) ?? { title: title ?? name, publisher: by, versions: [] };
  const n = (doc.versions.at(-1)?.n ?? 0) + 1;
  const into = join(folder(slug, name), String(n));
  const staged = `${into}.new`;
  rmSync(staged, { recursive: true, force: true });
  mkdirSync(staged, { recursive: true });
  if (isDir) cpSync(path, staged, { recursive: true, dereference: false, filter: (src) => !statSync(src, { throwIfNoEntry: false })?.isSymbolicLink?.() });
  else cpSync(path, join(staged, "index.html"));
  if (plan) writeFileSync(join(staged, "index.html"), planPage());
  rmSync(into, { recursive: true, force: true });
  renameSync(staged, into);
  const version = { n, at: now(), by, plan };
  doc.versions = [...doc.versions.filter((v) => v.n !== n), version];
  if (title) doc.title = title;
  hubLog().append({ type: "doc.saved", repo: issue.repo, slug: issue.slug, name, doc: { ...doc, name: undefined } });
  // A plan's approval is of what was there: published again, it waits for the user's word on what's there now.
  const plans = issue.plans ?? [];
  if (plans.some((p) => p.target === name && p.approved)) setPlans(slug, plans.map((p) => (p.target === name ? { ...p, approved: null } : p)));
  if (handled.length) handleComments(slug, name, handled, n);
  announce();
  return { slug, name, title: doc.title, version: n, folder: into, open: open.filter((c) => !handled.includes(c.at)) };
}

// The issue's documents, each with its versions and the folder of its newest.
export function list(ref) {
  const slug = show(ref).id;
  if (!existsSync(root(slug))) return [];
  return readdirSync(root(slug))
    .map((name) => readDoc(slug, name))
    .filter(Boolean)
    .map((d) => ({ ...d, folder: join(folder(slug, d.name), String(d.versions.at(-1)?.n ?? 1)) }));
}

// One version's files (paths relative to its folder), for copying to the user's computer.
export function files(ref, name, n) {
  const slug = show(ref).id;
  const doc = readDoc(slug, name);
  if (!doc) throw new Refusal(`No document ${name} on ${slug}.`, 3);
  const v = n ?? doc.versions.at(-1)?.n;
  const root = join(folder(slug, name), String(v));
  return { slug, name, version: v, folder: root, files: filesIn(root) };
}

// A document's files (files()) kept on another machine through its steps (steps.js writeTree), for an agent there
// to read: the same, its folder there.
export async function filesOn(got, steps) {
  const { repo, slug } = parseIssue(got.slug);
  const files = got.files.map((rel) => ({ rel, b64: readFileSync(join(got.folder, rel)).toString("base64") }));
  return { ...got, folder: (await steps.writeTree({ rel: `${repo}/${slug}/${got.name}/${got.version}`, files })).folder };
}

// Records a plan on the issue: a document of it (by name) or a link, named for it unless named; a known one renamed
// only when named. `review`: put before the user again (a Runbook's Wait on it began), its approval cleared when it's
// of an older version than the newest. A document outside the plan format is refused, but one from before versions noted
// whether they're in it. `replaces`: a plan (as withdrawPlan takes it) withdrawn in the same change.
export const recordPlan = (args) => hubLog().locked(() => recordPlan_(args));
function recordPlan_({ slug: ref, target, name, by, review = false, replaces, waiting }) {
  const issue = show(ref);
  const slug = issue.id;
  const isDoc = !/^https?:\/\//.test(target);
  if (isDoc && !readDoc(slug, target)) throw new Refusal(`No document ${target} on ${slug}: publish it with coord doc publish first, or give a link.`, 3);
  if (isDoc && readDoc(slug, target).versions.at(-1)?.plan === false) throw new Refusal(notAPlan(target, ["it was published as a page of its own"]), 2);
  let plans = [...(issue.plans ?? [])];
  if (replaces !== undefined) {
    const gone = plans[withdrawable(plans, slug, replaces, by, waiting)];
    if (gone.target === target) throw new Refusal(`${target} can't replace itself: republish it instead.`, 2);
    plans = plans.filter((p) => p !== gone);
  }
  const at = plans.findIndex((p) => p.target === target);
  const newest = isDoc ? readDoc(slug, target)?.versions.at(-1) ?? null : null;
  if (at >= 0) plans[at] = { ...plans[at], ...(name ? { name } : {}), ...(review && plans[at].approved && !approvedNow(plans[at].approved, newest) ? { approved: null } : {}) };
  else plans.push({ name: name || target, target, doc: isDoc, by, at: now(), approved: null });
  return setPlans(slug, plans);
}

// A plan taken off the issue (by its target, else its name), so it's no longer before the user; its document stays
// among the issue's. A slot (by, its address) withdraws only a plan it recorded, the user any; one a running Wait of its
// slot's Runbook waits on (waiting(slot, target)) is revised by republishing it instead.
export const withdrawPlan = (args) => hubLog().locked(() => withdrawPlan_(args));
function withdrawPlan_({ slug: ref, plan, by, waiting }) {
  const issue = show(ref);
  const plans = [...(issue.plans ?? [])];
  const at = withdrawable(plans, issue.id, plan, by, waiting);
  const gone = plans[at];
  plans.splice(at, 1);
  return { issue: setPlans(issue.id, plans), plan: gone };
}

function withdrawable(plans, slug, plan, by, waiting) {
  const p = plans[planAt(plans, slug, plan)];
  if (/@/.test(by ?? "") && p.by !== by) throw new Refusal(`${p.name} on ${slug} isn't ${by}'s plan: a slot withdraws only a plan it recorded.`, 4);
  if (waiting?.(p.by, p.target)) throw new Refusal(`${p.target} is what ${p.by}'s Runbook waits on: republish it under the same name instead, and its Wait puts the new version before the user.`, 4);
  return plans.indexOf(p);
}

// Where a plan is among an issue's: by its target (its document or link, unique on the issue), else by its name, which
// two plans may share, refused then.
function planAt(plans, slug, plan) {
  const at = plans.findIndex((p) => p.target === plan);
  if (at >= 0) return at;
  const named = plans.filter((p) => p.name === plan);
  if (named.length > 1) throw new Refusal(`${named.length} plans on ${slug} are named ${plan}: name its document instead (${named.map((p) => p.target).join(", ")}).`, 2);
  if (!named.length) throw new Refusal(`No plan ${plan} on ${slug}.`, 3);
  return plans.indexOf(named[0]);
}

// The user approves a plan (by its target or name): recorded with the version it was given to. Given the version
// they read (seen: { n, at }, its number and when it was published), refused when that isn't still the newest, a
// publish replacing it in place included, or when the plan is approved already. One the user gave in an agent's own
// session (session: { by, words }, the slot recording it and what the user said) is the same record noting both,
// only for a plan that slot recorded, and for a document only with the version the user read (seen: { n }).
export const approvePlan = (args) => hubLog().locked(() => approvePlan_(args));
function approvePlan_({ slug: ref, plan, seen, session }) {
  const issue = show(ref);
  const slug = issue.id;
  const plans = [...(issue.plans ?? [])];
  const at = planAt(plans, slug, plan);
  const p = plans[at];
  if (session && p.by !== session.by) throw new Refusal(`${p.name} on ${slug} isn't ${session.by}'s plan: only the slot that recorded a plan records the user's approval of it from its session.`, 4);
  if (session && p.doc && !seen) throw new Refusal(`Give the version of ${p.name} the user read.`, 2);
  const newest = p.doc ? readDoc(slug, p.target)?.versions.at(-1) ?? null : null;
  const version = newest?.n ?? null;
  const approved = approvedNow(p.approved, newest) ? p.approved : null;
  if (seen) {
    if (approved) throw new Refusal(`${p.name} on ${slug} is approved already${approved.version ? ` (version ${approved.version})` : ""}.`, 4);
    if (!newest || newest.n !== seen.n || (seen.at !== undefined && newest.at !== seen.at)) throw new Refusal(`Version ${seen.n} of ${p.name} was replaced${newest ? ` by version ${newest.n}, published ${newest.at}` : ""}: read it first.`, 4);
  } else if (session && approved) throw new Refusal(`${p.name} on ${slug} is approved already${approved.version ? ` (version ${approved.version})` : ""}.`, 4);
  plans[at] = { ...p, approved: { at: now(), version, ...(session ? { session } : {}) } };
  const saved = setPlans(slug, plans);
  return { issue: saved, plan: plans[at], tell: session ? null : approvalFor(saved, plans[at]) };
}

// Whether a plan's approval is of its document as it stands (newest, its newest version): that version, given after it
// was published (a republish in place sets its time anew). A link's approval always is.
const approvedNow = (approved, newest) => Boolean(approved) && (!newest || (approved.version === newest.n && approved.at >= newest.at));

// Who hears a plan is approved: the slot that made it, never its whole group; one the user recorded goes to the
// issue's lead, else to no one. Others read it on the issue, or are told by the lead.
export function approvalFor(issue, plan) {
  if (/@/.test(plan.by ?? "")) return plan.by;
  const lead = issue.slots?.find((s) => s.lead);
  return lead ? lead.slot : null;
}

export const docName = (path) => basename(path).replace(/\.html?$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
