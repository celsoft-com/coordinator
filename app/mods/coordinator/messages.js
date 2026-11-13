// Messages on the hub: between slots, from the user, and to the user. Each is delivered into the receiving agent's
// terminal (hc send), or kept for the slot's next agent when none is running (given to it as its first prompt).
// Every change is an Event on the hub's log (log.js), and what's read is the hub's State (state.js). Messages to
// the user are unread on their sender's slot until the user has seen that slot. Run by Node, never loaded by the mod.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseSlot, sender, LABEL } from "./shared.js";
import { Refusal } from "./refusal.js";
import { readSlot } from "./records.js";
import { show as showIssue } from "./issues.js";

export const USER = "user";
const WORKTREES = join(homedir(), ".herdr/worktrees");
const line = (text) => text.split("\n")[0].slice(0, 200);

// log: the hub's log (log.js); agents(): the live agents by slot; hc(...args): herdr-core's command.
// deliver(address, text, failed, { only, sent }): types a message into an agent's terminal (hc send, which waits
// while the user has an unfinished draft there; `only`: only while its status is that), calling sent() once it
// has and failed() if it couldn't; the hub's server gives one that never waits.
export const sendArgs = (address, text, only) => ["send", ...(only ? ["--if", only] : []), address, text];
const typeIn = (hc) => (address, text, failed, { only, sent } = {}) => {
  try {
    hc(...sendArgs(address, text, only));
  } catch {
    return failed();
  }
  sent?.();
};

export function messages({ log, agents, hc, deliver = typeIn(hc) }) {
  const tryHc = (...args) => {
    try {
      hc(...args);
    } catch {}
  };
  const onIssue = (slot) => {
    try {
      const i = showIssue(slot.track);
      return i.state !== "closed" && i.repos.includes(slot.repo);
    } catch {
      return false;
    }
  };
  const signed = (m) => `From ${sender(m.from)}${m.from.address ? ` (${m.from.address})` : ""}${m.about ? `, about ${m.about}` : ""}: ${m.message}`;
  const state = () => log.state();

  // Sends a message to a slot or the user; says how it went (delivered, queued for the slot's next agent, or kept for the user).
  function send({ from, to, message, about = null }) {
    if (!message?.trim()) throw new Refusal("Say something.", 2);
    if (to !== USER && !parseSlot(to)) throw new Refusal(`${to} isn't a slot (repo@track) or ${USER}.`, 2);
    if (to === from.slot) throw new Refusal("That's your own slot.", 4);
    const m = { at: new Date().toISOString(), from, to, about, message };
    if (to === USER) {
      m.state = "kept";
      log.append({ type: "message.sent", message: m });
      tryHc("label", "coordinator", `${LABEL.inbox}=${Date.now()}`);
    } else {
      const found = agents().filter((a) => a.slot === to);
      if (found.length > 1) throw new Refusal(`${to} has ${found.length} agents (${found.map((a) => a.address).join(", ")}); send to one with hc send <address>.`, 4);
      if (found.length === 1) {
        m.address = found[0].address;
        m.state = "delivered";
        log.append({ type: "message.sent", message: m });
        // Not delivered after all (its agent ended meanwhile): kept for the slot's next agent instead.
        deliver(m.address, signed(m), () => {
          log.append({ type: "message.undelivered", to, at: m.at });
          tryHc("label", "coordinator", `${LABEL.pending}=${Date.now()}`);
        });
        tryHc("label", m.address, `${LABEL.message}=← ${sender(from)}: ${line(message)}`);
      } else {
        const slot = parseSlot(to);
        // A slot not started yet is kept for when it is, if it's on an issue (Coordinator starts it to read this).
        // Or a slot the hub prepared on a machine agents run on (its record names the machine).
        if (!existsSync(join(WORKTREES, slot.repo, slot.track)) && !onIssue(slot) && !readSlot(to).machine) throw new Refusal(`There's no slot ${to} (no worktree at ~/.herdr/worktrees/${slot.repo}/${slot.track}, no machine it was started on, and ${slot.repo} isn't on an open issue ${slot.track}).`, 3);
        m.state = "queued";
        log.append({ type: "message.sent", message: m });
        tryHc("label", "coordinator", `${LABEL.pending}=${Date.now()}`);
      }
    }
    if (from.address) tryHc("label", from.address, `${LABEL.message}=→ ${to}: ${line(message)}`);
    return m;
  }

  // A reminder from the user to a slot's agent (at `address`), typed in only while it works, so it joins the turn
  // it's in and never starts one; recorded once it's in. done(true) then, done(false) when it wasn't working.
  function remind({ to, address, text }, done) {
    const m = { at: new Date().toISOString(), from: { slot: null, address: null }, to, about: null, message: text, address, state: "delivered", reminder: true };
    deliver(address, signed(m), () => done(false), {
      only: "working",
      sent: () => {
        log.append({ type: "message.sent", message: m });
        done(true);
      },
    });
  }

  // The messages kept for a slot's next agent.
  const kept = (slot) => {
    const ats = new Set(state().pending[slot] ?? []);
    return state().messages.filter((m) => m.to === slot && ats.has(m.at));
  };

  // The last `limit` messages, or those to or from one slot. One kept for a slot's next agent that it has since
  // been given (no longer waiting) says so: "given".
  function log_({ limit = 20, slot = null } = {}) {
    const all = state().messages;
    const waits = (m) => (state().pending[m.to] ?? []).includes(m.at);
    return (slot ? all.filter((m) => m.to === slot || m.from?.slot === slot) : all).slice(-limit).map((m) => (m.state === "queued" && !waits(m) ? { ...m, state: "given" } : m));
  }

  // Messages kept for a slot's next agent, as the text its agent starts with ("" when none wait), left kept.
  function peek({ slot }) {
    const waiting = kept(slot);
    return waiting.length ? `Messages came for this slot while no agent was running here:\n\n${waiting.map(signed).join("\n\n")}` : "";
  }

  // Messages kept for a slot's next agent, taken: the text its agent starts with, or "" when none wait.
  function take({ slot }) {
    const text = peek({ slot });
    if (state().pending[slot]) log.append({ type: "message.taken", slot });
    return text;
  }

  // Slots with messages waiting for their next agent: { slot: count }.
  const waiting = () => Object.fromEntries(Object.entries(state().pending).filter(([, ats]) => ats.length).map(([slot, ats]) => [slot, ats.length]));

  // The user's messages, by the slot that sent them: { slot: { unread, last } } (unread: since the user last saw it).
  function inbox() {
    const s = state().seen;
    const out = {};
    for (const m of state().messages.filter((m) => m.to === USER)) {
      const slot = m.from?.slot ?? "";
      const e = (out[slot] ??= { unread: 0, last: null });
      e.last = m;
      if (m.at > (s[slot] ?? "")) e.unread++;
    }
    return out;
  }

  // The user has seen a slot's messages.
  function markSeen({ slot }) {
    const at = new Date().toISOString();
    log.append({ type: "message.seen", slot, at });
    tryHc("label", "coordinator", `${LABEL.inbox}=${Date.now()}`);
    return { slot, seen: at };
  }

  return { peek, send, remind, log: log_, take, waiting, inbox, markSeen };
}

// The messages as they were kept before the hub's log (messages.jsonl, pending/, seen.json in `dir`), as State's
// part for them, to seed the log the first time.
export function seedMessages(dir) {
  const lines = (file) => {
    try {
      return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const messages = lines(join(dir, "messages.jsonl"));
  const pending = {};
  const root = join(dir, "pending");
  if (existsSync(root))
    for (const repo of readdirSync(root))
      for (const f of readdirSync(join(root, repo)).filter((f) => f.endsWith(".jsonl"))) {
        const ats = lines(join(root, repo, f)).map((m) => m.at);
        if (ats.length) pending[`${repo}@${f.slice(0, -6)}`] = ats;
      }
  let seen = {};
  try {
    seen = JSON.parse(readFileSync(join(dir, "seen.json"), "utf8"));
  } catch {}
  return { messages: messages.slice(-5000), pending, seen };
}
