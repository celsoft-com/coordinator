// The hub's issues, read through its API: the one way the panel and an issue's popup read them.

import { checksOf } from "./check.js";
import { coordJson, hubUrl } from "./install.js";
import { openLink } from "./machine.js";

// What a hub lacks before its issues can be read (Node, or being reachable), from its latest check.
export const lacks = (machine) => (checksOf(machine)?.problems ?? []).filter((p) => p.id === "node" || p.id === "reach");

// Claude's draft of a new issue from what it's about: { slug, title, body, type, priority }.
// Claude may be asked up to three times, a minute each at most.
export const draftIssue = (text) => coordJson(["issue", "draft", text], { timeout: 200000 });

// The user's feedback for a slot ({ text, image: { type, b64 } or null }): Claude drafts it as an issue of the slot's
// repo, its screenshot kept as the issue's document, and the slot gets a task for it. The issue, with `task`, its T.
export const sendFeedback = (slot, feedback) => coordJson(["issue", "feedback", slot], { input: JSON.stringify(feedback), timeout: 200000 });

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
// Opens a version of a document (the newest when none is given) in the user's browser, live on the hub: { url }. A
// browser not paired yet gets the hub's pairing page, which asks every Coordinator for a code (pairingAsked).
export async function openDoc(slug, name, version) {
  const url = `${await hubUrl()}/docs/${encodeURIComponent(slug)}/${encodeURIComponent(name)}/${version ? `v${version}/` : ""}`;
  await openLink(url);
  return { url };
}

// The hub's page opened in the user's browser, to pair it: the page asks, and the notification offers a code.
export const pairBrowser = async () => openLink(`${await hubUrl()}/docs/`);

// A code to pair the user's browser with the hub's pages, the one before stopping working: { code, minutes, url }.
export const pairingCode = () => coordJson(["hub", "pair"]);

export const addLink = (slug, label, url) => coordJson(["issue", "link", slug, label, url]);
export const removeLink = (slug, url) => coordJson(["issue", "link", slug, "-", url, "--remove"]);
export const addComment = (slug, text) => coordJson(["issue", "comment", slug, text]);
export const editComment = (slug, at, text) => coordJson(["issue", "comment", slug, "--at", at, text]);
export const removeComment = (slug, at) => coordJson(["issue", "comment", slug, "--at", at, "--remove"]);
export const blockOn = (slug, other) => coordJson(["issue", "block", slug, other]);
export const unblockOn = (slug, other) => coordJson(["issue", "unblock", slug, other]);
export const moveIssue = (slug, where) => coordJson(["issue", "move", slug, where]);
