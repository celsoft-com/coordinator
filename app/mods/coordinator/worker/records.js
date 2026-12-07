// Slot records: what each slot keeps on the hub beyond any one agent, in the hub's State (changed only by Events on
// its log): the machine it runs on, its stage (as its agent
// named it), its landing (method, state, PR or commit), its work PRs, and its own properties
// (name, value, link) and badges (label, tone), set by anyone. Its issue reads
// its status from here. Run by Node, never loaded by the mod.

import { hc } from "./hc.js";
import { hubLog } from "./hub-log.js";
import { parseSlot, LABEL } from "../shared/shared.js";
import { featureOf, refusal } from "../shared/features.js";

export const TONES = ["neutral", "info", "success", "warning", "danger"];

// Every Herdr client sees terminals' labels live: a change bumps one on the hub's server terminal,
// so the app reads slots and issues again at once.
export function announce() {
  try {
    hc("label", "coordinator", `${LABEL.changed}=${Date.now()}`);
  } catch {}
}

// A slot's record, as the hub's State keeps it (state.js).
export function readSlot(slot) {
  const r = hubLog().state().slots?.[slot] ?? {};
  return { slot, stage: null, landing: null, properties: [], badges: [], ...r };
}

// Sets fields of the slot's record (machine, stage, landing, reminders), the rest kept: an Event on the hub's log.
export function writeSlot(slot, fields) {
  if (!parseSlot(slot)) return null;
  hubLog().append({ type: "slot.set", slot, fields });
  announce();
  return readSlot(slot);
}

// A work PR the slot opened, kept on its record by its link.
export function addWorkPr(slot, pr) {
  hubLog().append({ type: "slot.workPr", slot, pr });
  announce();
  return readSlot(slot);
}

// A property by name, replaced in place; no value clears it.
export function setProperty(slot, { name, value, link, by }) {
  hubLog().append({ type: "slot.property", slot, name, value: value || null, link: link || null, by: by ?? null });
  announce();
  return readSlot(slot);
}

// The user's own task list for the slot changed (state.js slot.task): a task added with its text (no id), or the
// task with that id given new text, removed (as it's done), or moved into the place of task `to`. Says the slot's
// tasks after it.
export function setTask(slot, { id, text, remove, to }) {
  hubLog().append({ type: "slot.task", slot, ...(id != null ? { id } : {}), ...(text !== undefined ? { text } : {}), ...(remove ? { remove: true } : {}), ...(to != null ? { to } : {}) });
  announce();
  return readSlot(slot).tasks ?? { next: 1, items: [] };
}

// A badge by name (never shown), with its label and tone, replaced in place; no label clears it.
export function setBadge(slot, { name, label, tone = "neutral", by }) {
  hubLog().append({ type: "slot.badge", slot, name, label: label || null, tone, by: by ?? null });
  announce();
  return readSlot(slot);
}

// Who may change each Feature's data (shared/features.js), `by` being the slot whose agent asks, or null for the user.
const WRITERS = {
  user: (by) => (by ? "Only the user changes a slot's {name}." : null),
  own: (by, slot) => (by && by !== slot ? "An agent changes only its own slot's {name}." : null),
  agents: () => null,
};

// A Feature's data on the slot changed by its own rules (state.js plugin.changed), as `by` asks: { before, after }.
export function changeFeature(slot, name, change, by = null) {
  const f = featureOf(name);
  if (!f) throw refusal(`There's no Feature ${name}.`);
  if (!parseSlot(slot)) throw refusal(`${slot} isn't a slot: repo@group.`);
  const no = WRITERS[f.writers](by, slot);
  if (no) throw refusal(no.replace("{name}", name));
  const before = readSlot(slot).plugins?.[name] ?? f.empty();
  hubLog().append({ type: "plugin.changed", feature: name, slot, change, by });
  announce();
  return { before, after: readSlot(slot).plugins[name] };
}

// The stage a slot shows: its landing's (landing, pr, landed) when that's newer than what its agent last named,
// else the agent's own; { name, text }, both "" when there's none.
export function keptStage(record) {
  const landing = ["landing", "pr", "landed"].includes(record.landing?.state) ? record.landing : null;
  const own = record.stage;
  if (landing && (!own || (landing.at ?? "") > (own.at ?? ""))) return { name: landing.state, text: "" };
  return { name: own?.name ?? "", text: own?.text ?? "" };
}
