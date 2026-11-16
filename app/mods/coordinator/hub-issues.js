// The hub's issues, read through its API: the one way the panel and Issues read them.

import { checksOf } from "./check.js";
import { coordJson, hubUrl } from "./install.js";
import { keepPairing } from "./commands.js";
import { openLink } from "./machine.js";

// What a hub lacks before its issues can be read (Node, or being reachable), from its latest check.
export const lacks = (machine) => (checksOf(machine)?.problems ?? []).filter((p) => p.id === "node" || p.id === "reach");

// Claude's draft of a new issue from what it's about: { track, title, body, type, priority }.
// Claude may be asked up to three times, a minute each at most.
export const draftIssue = (text) => coordJson(["issue", "draft", text], { timeout: 200000 });

const fields = ({ title, body, repos, type, priority }) => [
  ...(title !== undefined ? ["--title", title] : []),
  ...(body !== undefined ? ["--body", body] : []),
  ...(repos !== undefined ? ["--repos", repos.join(",")] : []),
  ...(type !== undefined ? ["--type", type] : []),
  ...(priority !== undefined ? ["--priority", String(priority)] : []),
];

export const createIssue = (slug, { title, ...rest }) => coordJson(["issue", "new", slug, title, ...fields(rest)]);
export const editIssue = (slug, change) => coordJson(["issue", "edit", slug, ...fields(change)]);
export const closeIssue = (slug) => coordJson(["issue", "close", slug]);
export const reopenIssue = (slug) => coordJson(["issue", "reopen", slug]);

// The user approves a plan; its slots are told.
export const approvePlan = (slug, plan) => coordJson(["plan", "approve", plan, "--issue", slug]);
// The user's Land for a slot's Landing Ask: the hub lands the commit it asked at and tells its agent.
export const approveLanding = (slot) => coordJson(["land", "approve", slot], { timeout: 600000 });
// The user's Update of a slot's landing PR that's behind its base: { updated } or { conflict }.
export const updatePr = (slot) => coordJson(["land", "update", slot], { timeout: 600000 });

export const setLeash = (slug, leash) => coordJson(["issue", "leash", slug, leash]);
// The repo whose slot leads the issue's others, or null for none; its started slots are told.
export const setLead = (slug, repo) => coordJson(["issue", "lead", slug, repo ?? "none"]);

// The user's answer to the lead's ask to bring a repo on (yes adds it, following the lead); says the issue after.
export const answerFollower = (slug, repo, yes) => coordJson(["issue", "follower-answer", slug, repo, yes ? "yes" : "no"]);

// Opens a version of a document (the newest when none is given) in the user's browser, live on the hub: { url },
// with the code to type there ({ code, minutes }) while no browser has been paired yet.
export async function openDoc(slug, name, version) {
  const pairing = await coordJson(["hub", "pair", "--unless-paired"]);
  const url = `${await hubUrl()}/docs/${encodeURIComponent(slug)}/${encodeURIComponent(name)}/${version ? `v${version}/` : ""}`;
  await openLink(url);
  if (pairing.code) keepPairing(pairing.code);
  return { url, ...(pairing.code ? { code: pairing.code, minutes: pairing.minutes } : {}) };
}

// What to tell the user about a document just opened: the code to pair the browser with (a click copies it), or
// nothing.
export const pairingNote = (opened) =>
  opened?.code ? { title: "Pair this browser", body: `Click to copy ${opened.code}, then paste it on the page that opened. It works once, for ${opened.minutes} minutes.`, level: "info", action: { name: "coordinator.copy-pairing" } } : null;

// A code to pair the user's browser with the hub's pages, and the hub's pairing page opened to type it: { code, minutes }.
export async function pairBrowser() {
  const r = await coordJson(["hub", "pair"]);
  await openLink(`${await hubUrl()}/docs/`);
  return r;
}

export const addLink = (slug, label, url) => coordJson(["issue", "link", slug, label, url]);
export const removeLink = (slug, url) => coordJson(["issue", "link", slug, "-", url, "--remove"]);
export const addComment = (slug, text) => coordJson(["issue", "comment", slug, text]);
export const editComment = (slug, at, text) => coordJson(["issue", "comment", slug, "--at", at, text]);
export const removeComment = (slug, at) => coordJson(["issue", "comment", slug, "--at", at, "--remove"]);
export const blockOn = (slug, other) => coordJson(["issue", "block", slug, other]);
export const unblockOn = (slug, other) => coordJson(["issue", "unblock", slug, other]);
export const moveIssue = (slug, where) => coordJson(["issue", "move", slug, where]);
