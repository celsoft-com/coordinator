// Slot records: what each slot keeps on its machine beyond any one agent, at
// ~/.local/state/coordinator/slots/<repo>/<track>.json: its stage (as its agent
// named it), its landing (method, state, PR or commit), and its own properties
// (name, value, link) and badges (label, tone), set by anyone. Its issue reads
// its status from here. Run by Node, never loaded by the mod.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { parseSlot } from "./shared.js";

const ROOT = join(homedir(), ".local/state/coordinator/slots");
export const TONES = ["neutral", "info", "success", "warning", "danger"];

// Every Herdr client sees terminals' labels live: a change bumps one on this machine's server terminal,
// so the app reads slots and issues again at once.
export function announce() {
  const hc = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local/bin")].map((d) => join(d, "hc")).find(existsSync) ?? "hc";
  try {
    execFileSync(hc, ["label", "coordinator", `coord.issues=${Date.now()}`], { stdio: "ignore" });
  } catch {}
}

const file = (slot) => {
  const s = parseSlot(slot);
  return s ? join(ROOT, s.repo, `${s.track}.json`) : null;
};

export function readSlot(slot) {
  const f = file(slot);
  let r = {};
  try {
    if (f) r = JSON.parse(readFileSync(f, "utf8"));
  } catch {}
  return { slot, stage: null, landing: null, properties: [], badges: [], ...r };
}

// Merges a change into the slot's record (a function gets the record and returns the change).
export function writeSlot(slot, change) {
  const f = file(slot);
  if (!f) return null;
  const now = readSlot(slot);
  const next = { ...now, ...(typeof change === "function" ? change(now) : change), slot, updated: new Date().toISOString() };
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, `${JSON.stringify(next, null, 2)}\n`);
  announce();
  return next;
}

// A property by name, replaced in place; no value clears it.
export function setProperty(slot, { name, value, link, by }) {
  return writeSlot(slot, (r) => {
    const rest = r.properties.filter((p) => p.name !== name);
    if (!value) return { properties: rest };
    const at = r.properties.findIndex((p) => p.name === name);
    const p = { name, value, ...(link ? { link } : {}), by: by ?? null, at: new Date().toISOString() };
    return { properties: at >= 0 ? r.properties.map((x, i) => (i === at ? p : x)) : [...rest, p] };
  });
}

// A badge by name (never shown), with its label and tone, replaced in place; no label clears it.
export function setBadge(slot, { name, label, tone = "neutral", by }) {
  return writeSlot(slot, (r) => {
    const rest = r.badges.filter((b) => b.name !== name);
    if (!label) return { badges: rest };
    const at = r.badges.findIndex((b) => b.name === name);
    const b = { name, label, tone, by: by ?? null, at: new Date().toISOString() };
    return { badges: at >= 0 ? r.badges.map((x, i) => (i === at ? b : x)) : [...rest, b] };
  });
}

// The stage a slot shows: its landing's (landing, pr, landed) when that's newer than what its agent last named,
// else the agent's own; { name, text }, both "" when there's none.
export function keptStage(record) {
  const landing = ["landing", "pr", "landed"].includes(record.landing?.state) ? record.landing : null;
  const own = record.stage;
  if (landing && (!own || (landing.at ?? "") > (own.at ?? ""))) return { name: landing.state, text: "" };
  return { name: own?.name ?? "", text: own?.text ?? "" };
}
