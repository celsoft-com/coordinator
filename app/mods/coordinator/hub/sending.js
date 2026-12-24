// What the hub's commands (commands-*.js) ask of its server for the slots they work on: a message sent, waking its slot;
// what's kept for a slot's start; the throttle's word on one. Run by Node on the hub, never loaded by the mod.

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { live } from "../worker/install-code.js";
import { Refusal } from "../worker/refusal.js";
import { io } from "../worker/run.js";
import { attempt, call } from "../worker/server-link.js";
import { reach } from "./api.js";
import { wakeFor } from "./work.js";

// A message sent as `coord send` sends one, its answer { m, wake }: a lead address (lead:<group>) goes to the slot
// leading that group now, m.to; kept for a slot with no agent, the hub starts or resumes it (wake, work.js wakeFor), in
// a process of its own, to read it, or says why it waits ({ why }).
export async function sendWaking({ from, to, message, about = null }) {
  const m = await call("send", { from, to, message, about });
  // Kept already, so what keeps it from starting one (no machine runs agents, say) is why it waits, never a failure.
  let wake = null;
  try {
    wake = m?.state === "queued" ? wakeFor(m.to) : null;
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    wake = { why: e.message };
  }
  const sender = from?.slot ?? null;
  if (wake?.how) spawn(process.execPath, [live("hub/hub-run.js"), "slot", "wake", m.to, ...(sender && sender !== m.to ? ["--from", sender] : [])], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref();
  return { m, wake };
}

// A message of Coordinator's own to a slot or the user.
export const say = (to, message) => attempt("send", { from: { name: "coordinator" }, to, message });

// What the hub's server keeps for a slot, for its start: its messages (peeked, then taken once its agent is up), and
// how its agent reaches the hub.
export const kept = () => ({ peek: (slot) => attempt("peek", { slot }), take: (slot) => attempt("take", { slot }), send: say, by: io().as(), hub: reach() });

// Whether the throttle holds a slot's start ({ held }); one that can't be asked holds none.
export const admit = async (s) => (await attempt("admit", s)) ?? { held: false };
