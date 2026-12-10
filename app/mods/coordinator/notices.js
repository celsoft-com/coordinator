// What Coordinator tells the user, kept as this computer's notices in Herdr's shared notes (never a popup), drawn by
// the bell after the tab bar and its list (notices-dialog.js). This module alone writes them; marking one read
// clears it.

import { shared, setShared, run, openOverlay } from "herdr";
import { reportError } from "./errors.js";

export const NOTICES = "coordinator.notices";
const MAX = 100;

// The notices, newest first: { at (when, also its id), title, body?, level, action? }. An action is a Herdr command
// ({ name, args }) or one of Coordinator's popups ({ overlay }, openOverlay's own).
export const notices = () => shared(NOTICES) ?? [];

// Tells the user something, as a popup took it: { title, body?, level?, action? }. The oldest past MAX are dropped.
// A notice is for what needs the user (an approval, a decision, a failure to act on) or what they'd otherwise miss,
// and stays until they read it; routine completions (started, done, closed, landed, made) are never posted.
export function post({ title, body, level = "info", action }) {
  const list = notices();
  const at = Math.max(Date.now(), (list[0]?.at ?? 0) + 1);
  setShared(NOTICES, [{ at, title, ...(body ? { body } : {}), level, ...(action ? { action } : {}) }, ...list].slice(0, MAX));
  if (level === "error") reportError("notice", { message: body ? `${title}: ${body}` : title, stack: null });
}

export function markRead(at) {
  const list = notices();
  if (list.some((n) => n.at === at)) setShared(NOTICES, list.filter((n) => n.at !== at));
}

export function markAllRead() {
  if (notices().length) setShared(NOTICES, []);
}

// A notice clicked: its action run, as its popup's click did, and it marked read.
export function follow(n) {
  if (n.action?.name) run(n.action.name, n.action.args ?? {});
  if (n.action?.overlay) openOverlay(n.action.overlay);
  markRead(n.at);
}

// How long ago a notice came, as a list shows it: now, 5m, 2h, 3d.
export function age(at, now = Date.now()) {
  const m = Math.floor((now - at) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / (60 * 24))}d`;
}

// What to tell the user when slots' stages move on: a PR opened, which waits for review. Work landing is routine and
// told to no one. Only changes count, never what a stage was when the panel first saw it.

const SAID = { pr: (slot) => [`${slot}: PR open`, "info"] };

// From the stages last seen ({ address: stage }) and now ([{ address, slot, stage, pane }]): the notices to post,
// and the stages to remember.
export function stageNotices(seen, now) {
  const next = {};
  const notes = [];
  for (const a of now) {
    const stage = a.stage ?? null;
    next[a.address] = stage;
    if (!(a.address in seen) || seen[a.address] === stage || !SAID[stage]) continue;
    const [title, level] = SAID[stage](a.slot);
    notes.push({ title, level, ...(a.pane ? { action: { name: "pane.focus", args: { pane: a.pane } } } : {}) });
  }
  return { next, notes };
}
