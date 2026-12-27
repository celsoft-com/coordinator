// Slot records: what each slot keeps on the hub beyond any one agent, in the hub's State (changed only by Events on
// its log): the machine it runs on, its stage (as its agent
// named it), its landing (method, state, PR or commit), its work PRs, its badges (label, tone), set by anyone, and its
// Features' data (shared/features.js). Its issue reads
// its status from here. Run by Node, never loaded by the mod.

import { hc } from "./hc.js";
import { hubLog } from "./hub-log.js";
import { parseSlot, LABEL } from "../shared/shared.js";
import { featureOf, refusal, refusedFor, recordsOf, KEY, STORE } from "../shared/features.js";
import { groupIdOf } from "../shared/derive.js";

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
  return { slot, stage: null, landing: null, badges: [], ...r };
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

// A badge by name (never shown), with its label and tone, replaced in place; no label clears it.
export function setBadge(slot, { name, label, tone = "neutral", by }) {
  hubLog().append({ type: "slot.badge", slot, name, label: label || null, tone, by: by ?? null });
  announce();
  return readSlot(slot);
}

// A record of `records` ("slots" or "groups") as `ref` names it (a slot, or a group by its id or name): { records,
// key (the slot, or the group's id), owner (its own agent: the slot, or the group's lead) }.
export function recordOf(records, ref) {
  if (records === "hub") {
    if (ref !== "hub") throw refusal(`The hub's own record is named hub, not ${ref}.`);
    return { records, key: "hub", owner: null };
  }
  if (records === "repos") {
    const state = hubLog().state();
    const key = (ref ?? "").split("@")[0].split("/").pop();
    if (!(state.repos ?? []).some((r) => r.split("/").pop() === key)) throw refusal(`${ref} isn't one of the hub's repos.`);
    return { records, key, owner: key };
  }
  if (records === "groups") {
    const state = hubLog().state();
    const key = groupIdOf(state, ref ?? "");
    if (!key) throw refusal(`No group ${ref}.`);
    return { records, key, owner: state.groups[key].lead ?? null };
  }
  if (!parseSlot(ref ?? "")) throw refusal(`${ref} isn't a slot: repo@group.`);
  return { records, key: ref, owner: ref };
}

// The record the Feature named `name` keeps its data on, as `ref` names it: recordOf's, with the Feature as `f`.
export function featureRecord(name, ref) {
  const f = featureOf(name);
  if (!f) throw refusal(`There's no Feature ${name}.`);
  return { f, ...recordOf(recordsOf(f), ref) };
}

// A Feature's data on its record (a slot, or a group) changed by its own rules (state.js plugin.changed), as `by`
// asks: { before, after, key, owner, changed }; with `dry`, only checked.
export function changeFeature(ref, name, change, by = null, { dry = false } = {}) {
  const { f, records, key, owner } = featureRecord(name, ref);
  const no = refusedFor(f.writers, by, owner, `change a ${KEY[records]}'s ${name}`, records);
  if (no) throw refusal(no);
  const data = () => hubLog().state()[STORE[records]]?.[key]?.plugins?.[name] ?? f.empty();
  const before = data();
  // A change its Feature answers with its data as it was (a read) changes nothing, so nothing is written. Checked
  // `strict`, as the hub appends it, so what the append would refuse is refused here, never run past its check.
  const state = hubLog().state();
  const ctx = { at: new Date().toISOString(), [KEY[records]]: key, by, record: state[STORE[records]]?.[key], state, strict: true, refuse: (why) => { throw refusal(why); } };
  if (f.change(before, change, ctx) === before) return { before, after: before, key, owner, changed: false };
  // Only checked (`dry`): refused as it would be, nothing written.
  if (dry) return { before, after: before, key, owner, changed: false };
  hubLog().append({ type: "plugin.changed", feature: name, [KEY[records]]: key, change, by });
  announce();
  return { before, after: data(), key, owner, changed: true };
}

// The stage a slot shows: its landing's (landing, pr, landed) when that's newer than what its agent last named,
// else the agent's own; { name, text }, both "" when there's none.
export function keptStage(record) {
  const landing = ["landing", "pr", "landed"].includes(record.landing?.state) ? record.landing : null;
  const own = record.stage;
  if (landing && (!own || (landing.at ?? "") > (own.at ?? ""))) return { name: landing.state, text: "" };
  return { name: own?.name ?? "", text: own?.text ?? "" };
}
