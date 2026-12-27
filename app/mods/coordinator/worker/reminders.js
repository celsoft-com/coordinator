// Reminders: what an agent's profiles tell it every so many of its turns. Its turns are herdr-core's count for its
// terminal; a reminder due is kept by the hub and carried in the answer to the agent's next bus call, never typed into
// its terminal, so nobody sees it there and it never starts a turn. Run by Node on the hub, never loaded by the mod.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE } from "./folders.js";

// The profiles' reminders as one list: the same text at the same pace once, naming every profile that gives it.
export function gather(reminders) {
  const out = [];
  for (const r of reminders) {
    const same = out.find((o) => o.text === r.text && o.every === r.every);
    if (same) same.profiles = [...new Set([...same.profiles, ...(r.profile ? [r.profile] : [])])];
    else out.push({ every: r.every, text: r.text, profiles: r.profile ? [r.profile] : [] });
  }
  return out;
}

// The count for `agent` ({ address, turn }) moved on to its turn now: the turns it has taken since it started
// (a new terminal starts afresh), and the reminders due and not yet given. `counting` is the last one, or null.
export function step(counting, agent, reminders) {
  const fresh = !counting || counting.address !== agent.address || agent.turn < counting.last;
  const c = fresh ? { address: agent.address, last: agent.turn, turns: 0, due: [] } : { address: counting.address, last: counting.last, turns: counting.turns, due: [...counting.due] };
  const from = c.turns;
  c.turns += Math.max(0, agent.turn - c.last);
  c.last = agent.turn;
  for (const r of reminders) if (Math.floor(c.turns / r.every) > Math.floor(from / r.every) && !c.due.some((d) => d.text === r.text)) c.due.push(r);
  return c;
}

// Each slot's count, kept in `file` (reminding.json, by slot), so counting never touches a slot's record.
export const REMINDING = () => join(STATE(), "reminding.json");
const counts = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
export function keep(file, slot, c) {
  const all = counts(file);
  all[slot] = c;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(all, null, 2)}\n`);
}
export const countOf = (file, slot) => counts(file)[slot] ?? null;

// The reminders due for `slot`, as it's told them, taken: given once, with its next bus answer.
export function takeDue(file, slot) {
  const c = countOf(file, slot);
  if (!c?.due?.length) return [];
  keep(file, slot, { ...c, due: [] });
  return c.due.map((r) => `From the user: ${said(r)}`);
}

// What the agent is sent: from the user, saying which profiles give it and how often.
export const said = (r) =>
  `Reminder (${r.profiles.length ? `your ${r.profiles.join(", ")} profile${r.profiles.length > 1 ? "s" : ""}, ` : ""}every ${r.every} turns): ${r.text}`;
