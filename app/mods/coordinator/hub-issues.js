// Every hub's issues, read with coord on each: the one way the panel and Issues read them.

import { hubs } from "./store.js";
import { checksOf } from "./check.js";
import { coordJson } from "./install.js";
import { machineKey, openLink } from "./machine.js";
import { appHome, readTextFile } from "herdr";
import * as fs from "fs/promises";

// What a hub lacks before its issues can be read (Node, or being reachable), from its latest check.
export const lacks = (machine) => (checksOf(machine)?.problems ?? []).filter((p) => p.id === "node" || p.id === "reach");

// { issues: [{ machine, ...issue }], errors: { [machine key]: why } } from every online hub that can answer.
export async function readHubIssues() {
  const issues = [];
  const errors = {};
  for (const h of hubs().filter((h) => h.online && lacks(h.machine).length === 0)) {
    try {
      for (const i of await coordJson(h.machine, ["issue", "ls", "--all"])) issues.push({ machine: h.machine, ...i });
    } catch (e) {
      errors[machineKey(h.machine)] = String(e?.message ?? e);
    }
  }
  return { issues, errors };
}

// One issue on a hub, or null when there's none of that name.
export const showIssue = (machine, slug) => coordJson(machine, ["issue", slug]).catch(() => null);

// Claude's draft of a new issue from what it's about: { track, title, type }.
// Claude may be asked up to three times, a minute each at most.
export const draftIssue = (machine, text) => coordJson(machine, ["issue", "draft", text], { timeout: 200000 });

const fields = ({ title, body, repos, type }) => [
  ...(title !== undefined ? ["--title", title] : []),
  ...(body !== undefined ? ["--body", body] : []),
  ...(repos !== undefined ? ["--repos", repos.join(",")] : []),
  ...(type !== undefined ? ["--type", type] : []),
];

export const createIssue = (machine, slug, { title, ...rest }) => coordJson(machine, ["issue", "new", slug, title, ...fields(rest)]);
export const editIssue = (machine, slug, change) => coordJson(machine, ["issue", "edit", slug, ...fields(change)]);
export const closeIssue = (machine, slug) => coordJson(machine, ["issue", "close", slug]);
export const reopenIssue = (machine, slug) => coordJson(machine, ["issue", "reopen", slug]);

// An issue's documents: [{ name, title, versions, folder }].
export const listDocs = (machine, slug) => coordJson(machine, ["doc", "ls", "--issue", slug]).catch(() => []);

// The user approves a plan; its slots are told.
export const approvePlan = (machine, slug, plan) => coordJson(machine, ["plan", "approve", plan, "--issue", slug]);

export const setLeash = (machine, slug, leash) => coordJson(machine, ["issue", "leash", slug, leash]);
// The repo whose slot leads the issue's others, or null for none; its started slots are told.
export const setLead = (machine, slug, repo) => coordJson(machine, ["issue", "lead", slug, repo ?? "none"]);

// The user's answer to the lead's ask to bring a repo on (yes adds it, following the lead); says the issue after.
export const answerFollower = (machine, slug, repo, yes) => coordJson(machine, ["issue", "follower-answer", slug, repo, yes ? "yes" : "no"]);

// Opens a version of a document (the newest when none is given) in the user's browser: its files copied from
// the hub into the app's folder on this computer, then index.html opened. Says where it was copied.
export async function openDoc(machine, slug, name, version) {
  const v = await coordJson(machine, ["doc", "files", name, "--issue", slug, ...(version ? ["--version", String(version)] : [])]);
  const into = `${appHome()}/coordinator/docs/${machineKey(machine) || "local"}/${slug}/${name}/${v.version}`;
  for (const f of v.files) {
    const text = await readTextFile(`${v.folder}/${f}`, { on: machine });
    if (text === null) continue;
    const to = `${into}/${f}`;
    await fs.mkdir(to.slice(0, to.lastIndexOf("/")), { recursive: true });
    await fs.writeFile(to, text);
  }
  await openLink(`file://${into}/index.html`);
  return into;
}

export const addLink = (machine, slug, label, url) => coordJson(machine, ["issue", "link", slug, label, url]);
export const removeLink = (machine, slug, url) => coordJson(machine, ["issue", "link", slug, "-", url, "--remove"]);
export const addComment = (machine, slug, text) => coordJson(machine, ["issue", "comment", slug, text]);
export const blockOn = (machine, slug, other) => coordJson(machine, ["issue", "block", slug, other]);
export const unblockOn = (machine, slug, other) => coordJson(machine, ["issue", "unblock", slug, other]);
export const moveIssue = (machine, slug, where) => coordJson(machine, ["issue", "move", slug, where]);
