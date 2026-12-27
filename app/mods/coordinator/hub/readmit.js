// Locked-out agents: a slot's agent, running, whose token the hub's API refuses (401 on /bus), so it can't report, answer
// or close its Step while looking at rest. The hub finds them itself, never from what a refused caller says: of the
// agents State has, on the machine each one's slot was last started on, those whose launch file holds a token that isn't
// the one the hub knows. Each is given a fresh one in that file, which its Port reads at every call, so its Claude goes
// on where it is. An older agent of a slot, replaced since, is never State's, so it stays refused. A token goes only to
// the slot's machine, as input, and is never in State, a log or an answer.
// Run by Node on the hub, in a process of its own (coord slot readmit), never loaded by the mod.

import { UNREACHABLE, slotGroupOf } from "../shared/shared.js";
import { shownGroupOf } from "../shared/derive.js";
import { hubLog } from "../worker/hub-log.js";
import { readSlot, writeSlot } from "../worker/records.js";
import { knownToken, regive } from "../worker/start.js";
import { stepsOn } from "../worker/steps.js";

const TOLD = "The hub had lost your bus token, so it refused what you sent. It has given you a fresh one and the bus works again: send again whatever was refused, then carry on.";

// Every locked-out agent given a fresh token, and told (`say(to, message)`); one that can't be is marked `locked` on its
// slot's record, saying why, until it is or its slot starts again, and its group's lead (else the user) told once.
// { given: [slot], locked: [{ slot, why }], unread: [{ machine, why }] } (machines that couldn't be looked at).
export async function readmit({ say }) {
  const state = hubLog().state();
  const by = {};
  for (const [slot, a] of Object.entries(state.agents ?? {}))
    if (a.status !== UNREACHABLE && state.slots?.[slot]?.machine === a.machine) (by[a.machine] ??= []).push(slot);
  const out = { given: [], locked: [], unread: [] };
  await Promise.all(Object.entries(by).map(async ([machine, slots]) => {
    const steps = stepsOn(machine);
    let refused;
    try {
      ({ refused } = await steps.refusedTokens({ known: Object.fromEntries(slots.map((slot) => [slot, knownToken(slot)])) }));
    } catch (e) {
      return void out.unread.push({ machine, why: e.message });
    }
    for (const slot of slots.filter((x) => !refused.includes(x))) unlock(slot);
    for (const slot of refused) {
      try {
        const given = await regive(slot, async (known, token) => (await steps.putToken({ slot, known, token })).given);
        unlock(slot);
        if (!given) continue;
        out.given.push(slot);
        await say(slot, TOLD);
      } catch (e) {
        out.locked.push({ slot, why: e.message });
        if (readSlot(slot)?.locked) continue;
        writeSlot(slot, { locked: { at: new Date().toISOString(), why: e.message } });
        const lead = state.groups?.[shownGroupOf(state, slotGroupOf(state, slot))]?.lead;
        await say(lead && lead !== slot ? lead : "user", `${slot} is locked out: its agent runs, but the hub refuses its token and couldn't give it a fresh one (${e.message}), so it can't report, answer or close its Step. The hub tries again every minute.`);
      }
    }
  }));
  return out;
}

const unlock = (slot) => readSlot(slot)?.locked && writeSlot(slot, { locked: null });

// When the hub looks: soon after its API refuses a token (`refused()`), at most once every `every` ms however many are,
// and again after `retry` ms while a look leaves something undone. `look(done)` runs one, calling done(left).
export function readmitter(look, { every = 10_000, retry = 60_000 } = {}) {
  let last = -Infinity;
  let looking = false;
  let timer = null;
  let due = Infinity;
  const at = (when) => {
    if (when >= due) return;
    clearTimeout(timer);
    due = when;
    timer = setTimeout(() => {
      due = Infinity;
      if (looking) return at(Date.now() + every);
      looking = true;
      last = Date.now();
      look((left) => {
        looking = false;
        if (left) at(Date.now() + retry);
      });
    }, Math.max(0, when - Date.now()));
    timer.unref?.();
  };
  return () => at(Math.max(Date.now(), last + every));
}
