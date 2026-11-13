// Reminders: what an agent's profiles tell it every so many of its turns, sent by the hub through herdr-core.
// Its turns are herdr-core's count for its terminal; a reminder is sent only while it works, so it joins the turn
// it's in and never counts as one. Run by Node on the hub, never loaded by the mod.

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
// (a new terminal starts afresh), and the reminders due and not yet sent. `counting` is the last one, or null.
// A reminder typed in at the very end of a turn waits in the agent's queue and starts the next one itself:
// `startedByReminder(turn)` says a turn began at once after the one before (turns.js), and such a turn, right
// after a reminder was typed in, isn't counted.
export function step(counting, agent, reminders, startedByReminder = () => false) {
  const fresh = !counting || counting.address !== agent.address || agent.turn < counting.last;
  const c = fresh ? { address: agent.address, last: agent.turn, turns: 0, due: [], typedIn: null } : { ...counting, due: [...counting.due] };
  const from = c.turns;
  for (let t = c.last + 1; t <= agent.turn; t++) if (!(c.typedIn === t - 1 && startedByReminder(t))) c.turns += 1;
  if (agent.turn > c.last) c.typedIn = null;
  c.last = agent.turn;
  for (const r of reminders) if (Math.floor(c.turns / r.every) > Math.floor(from / r.every) && !c.due.some((d) => d.text === r.text)) c.due.push(r);
  return c;
}

// What the agent is sent: from the user, saying which profiles give it and how often.
export const said = (r) =>
  `Reminder (${r.profiles.length ? `your ${r.profiles.join(", ")} profile${r.profiles.length > 1 ? "s" : ""}, ` : ""}every ${r.every} turns): ${r.text}`;
