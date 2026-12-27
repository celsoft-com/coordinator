// Messages on the hub: between slots, from the user, and to the user. Each is delivered into the receiving agent's
// terminal (hc send), or kept for the slot's next agent when none is running (given to it as its first prompt).
// Every change is an Event on the hub's log (log.js), and what's read is the hub's State (state.js). Messages to
// the user are unread on their sender's slot until the user has seen that slot. Run by Node, never loaded by the mod.

import { parseSlot, sender, LABEL, UNREACHABLE } from "../shared/shared.js";
import { Refusal } from "../worker/refusal.js";
import { exists } from "../shared/schema.js";
import { heldFor } from "../shared/feature-limit.js";
import { messagesOf, waitingOf, inboxOf, groupIdOf } from "../shared/derive.js";

export const USER = "user";
export const LEAD = "lead:";
const line = (text) => text.split("\n")[0].slice(0, 200);

// log: the hub's log (log.js); agents(): the live agents by slot; hc(...args): herdr-core's command.
// deliver(address, text, failed, { only, sent }): types a message into an agent's terminal (hc send, which waits
// while the user has an unfinished draft there; `only`: only while its status is that), calling sent() once it
// has and failed() if it couldn't; the hub's server gives one that never waits. clock(): the time now, in ms.
export const sendArgs = (address, text, only) => ["send", ...(only ? ["--if", only] : []), address, text];
const typeIn = (hc) => (address, text, failed, { only, sent } = {}) => {
  try {
    hc(...sendArgs(address, text, only));
  } catch {
    return failed();
  }
  sent?.();
};

export function messages({ log, agents, hc, deliver = typeIn(hc), clock = Date.now }) {
  const tryHc = (...args) => {
    try {
      hc(...args);
    } catch {}
  };
  const signed = (m) => `From ${sender(m.from)}${m.from.address ? ` (${m.from.address})` : ""}${m.about ? `, about ${m.about}` : ""}: ${m.message}`;
  const state = () => log.state();

  // The slot leading the group `lead:<group>` names now (by its id or its name), or `to` as it is. A colon is never in a
  // slot address, so a repo named lead keeps lead@<group>.
  function leadOf(to) {
    if (!to.startsWith(LEAD)) return to;
    const ref = to.slice(LEAD.length).trim();
    const id = groupIdOf(state(), ref);
    if (!id) throw new Refusal(`There's no group ${ref}.`, 3);
    const group = state().groups[id];
    if (!group.lead) throw new Refusal(`The group ${group.name ?? id} has no lead.`, 3);
    return group.lead;
  }

  // Sends a message to a slot, a group's lead or the user; says how it went (delivered, queued for the slot's next agent,
  // or kept for the user). The message names the slot it went to, and `step`, the Work Step it hands over, for which the
  // hub starts a slot with no agent (hub/work.js dueStart). `given`: the Steps of its Runbook it tells the slot's agent
  // of, and `seen`, the changes to its Runbooks it tells (hub/runbook-changes.js), refused, nothing sent, when it was told
  // of one already.
  function send({ from, to: address, message, about = null, step = null, given = [], seen = null }) {
    if (!message?.trim()) throw new Refusal("Say something.", 2);
    const to = leadOf(address);
    if (to !== USER && !parseSlot(to)) throw new Refusal(`${to} isn't a slot (repo@group), ${LEAD}<group> or ${USER}.`, 2);
    if (to === from.slot) throw new Refusal("That's your own slot.", 4);
    const m = { at: new Date().toISOString(), from, to, about, message, ...(step ? { step } : {}) };
    const told = { ...(given.length ? { given } : {}), ...(seen ? { seen } : {}) };
    if (to === USER) {
      m.state = "kept";
      log.append({ type: "message.sent", message: m });
      tryHc("label", "coordinator", `${LABEL.inbox}=${Date.now()}`);
    } else {
      const live = agents().filter((a) => a.slot === to);
      // One State has and herdr-core doesn't list (its machine out of reach): held for it, as release says.
      const away = live.length ? null : state().agents?.[to];
      const found = away ? [away] : live;
      if (found.length > 1) throw new Refusal(`${to} has ${found.length} agents (${found.map((a) => a.address).join(", ")}); send to one with hc send <address>.`, 4);
      if (found.length === 1) {
        m.address = found[0].address;
        // Behind a message already held for this agent, it waits its turn; while a usage limit stops it, for that to be over.
        const known = { machine: state().agents?.[to]?.machine ?? state().slots?.[to]?.machine, status: found[0].status, said: found[0].said };
        const stopped = heldFor(state(), known, clock());
        if (away || stopped || held().some((h) => h.to === to && h.address === m.address)) {
          m.state = "held";
          log.append({ type: "message.sent", message: m, ...told });
          // State may not know yet that it stopped, so it goes out only once the hub has read its agents.
          if (!stopped) release();
        } else {
          m.state = "delivered";
          log.append({ type: "message.sent", message: m, ...told });
          deliver(m.address, signed(m), () => notTaken(m));
        }
        tryHc("label", m.address, `${LABEL.message}=← ${sender(from)}: ${line(message)}`);
      } else {
        // Kept for the slot's next agent: a slot of a group (one of its repos), started or not.
        const slot = parseSlot(to);
        const group = state().groups?.[slot.group];
        if (!group) throw new Refusal(`There's no slot ${to}: there's no group ${slot.group}.`, 3);
        if (!(group.repos ?? []).includes(slot.repo)) throw new Refusal(`There's no slot ${to}: ${slot.repo} isn't in the group ${slot.group}.`, 3);
        m.state = "queued";
        log.append({ type: "message.sent", message: m, ...told });
        tryHc("label", "coordinator", `${LABEL.pending}=${Date.now()}`);
      }
    }
    if (from.address) tryHc("label", from.address, `${LABEL.message}=→ ${to}: ${line(message)}`);
    return m;
  }

  // A message its agent didn't take: held for that agent while it still runs (hc send refuses a program blocked on a
  // prompt, such as AskUserQuestion), else kept for the slot's next agent, or dropped when its slot is gone since. One
  // held as its agent started (take) is so before State has that agent.
  const liveAt = (m) => state().agents?.[m.to]?.address === m.address || (m.state === "held" && agents().some((a) => a.slot === m.to && a.address === m.address));
  function notTaken(m) {
    if (liveAt(m)) {
      if (m.state !== "held") log.append({ type: "message.held", to: m.to, at: m.at });
      return;
    }
    if (!exists(state(), "slot", m.to)) return void log.append({ type: "message.dropped", to: m.to, at: m.at });
    log.append({ type: "message.undelivered", to: m.to, at: m.at });
    tryHc("label", "coordinator", `${LABEL.pending}=${Date.now()}`);
  }

  // Held messages, oldest first.
  const held = () => state().messages.filter((m) => m.state === "held");

  // Types in each agent's oldest held message once State shows it isn't blocked, out of reach or stopped by a usage limit
  // (the next follows once it's in); one whose agent is gone is kept for the slot's next agent. Run as the hub reads its
  // agents (agents.read).
  const releasing = new Set();
  function release() {
    const first = new Set();
    for (const m of held()) {
      if (!liveAt(m)) {
        notTaken(m);
        continue;
      }
      const key = `${m.to}\n${m.address}`;
      if (first.has(key)) continue;
      first.add(key);
      // One just started that State doesn't have yet waits for the next read.
      if (releasing.has(key) || ["blocked", UNREACHABLE, undefined].includes(state().agents?.[m.to]?.status) || heldFor(state(), state().agents[m.to], clock())) continue;
      releasing.add(key);
      deliver(m.address, signed(m), () => {
        releasing.delete(key);
        notTaken(m);
      }, {
        sent: () => {
          releasing.delete(key);
          log.append({ type: "message.released", to: m.to, at: m.at });
          release();
        },
      });
    }
  }

  // The messages kept for a slot's next agent.
  const kept = (slot) => {
    const ats = new Set(state().pending[slot] ?? []);
    return state().messages.filter((m) => m.to === slot && ats.has(m.at));
  };

  // The last `limit` messages, or those to or from one slot (derive.js).
  const log_ = (p = {}) => messagesOf(state(), p);

  // Messages kept for a slot's next agent, as the text its agent starts with ("" when none wait), left kept.
  function peek({ slot }) {
    const waiting = kept(slot);
    return waiting.length ? `Messages came for this slot while no agent was running here:\n\n${waiting.map(signed).join("\n\n")}` : "";
  }

  // Messages kept for a slot's next agent, taken: the text its agent starts with, or "" when none wait. `ats` the ones
  // its agent at `address` was given, when it started from an earlier peek: any that came since are held for it.
  function take({ slot, ats = null, address = null }) {
    const text = peek({ slot });
    if (state().pending[slot]) log.append({ type: "message.taken", slot, ...(ats && address ? { ats, address } : {}) });
    if (address) release();
    return text;
  }

  // Slots with messages waiting for their next agent, and the user's messages by slot (derive.js).
  const waiting = () => waitingOf(state());
  const inbox = () => inboxOf(state());

  // The user has seen a slot's messages: recorded only while some are unread.
  function markSeen({ slot }) {
    if (!inbox()[slot]?.unread) return { slot, seen: state().seen?.[slot] ?? null };
    const at = new Date().toISOString();
    log.append({ type: "message.seen", slot, at });
    tryHc("label", "coordinator", `${LABEL.inbox}=${Date.now()}`);
    return { slot, seen: at };
  }

  return { peek, send, release, log: log_, take, waiting, inbox, markSeen };
}
