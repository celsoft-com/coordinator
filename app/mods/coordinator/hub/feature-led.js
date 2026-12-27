// Led, its hub side (hub/features.js; its data is shared/feature-led.js): a lead told, by itself, as a follower needs it
// (shared/feature-runbook.js `standingOf`): one that rests on its task, waits for the user, is blocked on a prompt, failed
// to start or to land, or ended without landing. Watched with the agents, from State in memory: what has stood for a few
// seconds and wasn't told goes in one message, once the lead rests, by its action `tell` in a process of its own, which
// starts a lead with no agent. A lead asked for its handoff (hub/feature-rest.js) is told once it's shut down, so nothing
// is typed into an agent about to end, and one that has no agent while messages are kept for it is started again until
// it comes up. Nothing is written but what was told. Run by Node on the hub.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hubLog } from "../worker/hub-log.js";
import { changeFeature } from "../worker/records.js";
import { followersOf, followersAtWork, needText, SEE_TO } from "../shared/feature-runbook.js";
import { limitedOn } from "../shared/feature-limit.js";
import { untold } from "../shared/feature-led.js";
import { wakeFor } from "./work.js";

const RUN = fileURLToPath(new URL("./hub-run.js", import.meta.url));
const AS_USER = { ...process.env, COORD_AS_SLOT: "" };
// How long a need stands before it's told, so a pause between two turns never is; one no agent runs for, which may be
// starting; and a task its agent rests on again after the lead was told of it, so work done in turns isn't told at each.
const STANDS_MS = 8_000;
const STARTING_MS = 3 * 60_000;
const RESTS_AGAIN_MS = 10 * 60_000;
// How long what's asked of a process is left to it before the same is asked again.
const AGAIN_MS = 60_000;
// How long a lead has messages kept and no agent before it's started again, and how long between tries.
const KEPT_MS = 2 * 60_000;
const RETRY_MS = 10 * 60_000;

const standsFor = (n) => (n.later ? STARTING_MS : n.again ? RESTS_AGAIN_MS : STANDS_MS);

// How long an agent shut down for resting may take to end; one still there after that is told as any.
const ENDS_MS = 2 * 60_000;

// Whether a lead can be told now: no usage limit stops it, and it has no agent (the message starts it), or its agent rests
// and isn't about to end.
function ready(state, lead, now) {
  const agent = state.agents?.[lead];
  if (limitedOn(state, agent?.machine ?? state.slots?.[lead]?.machine, now)) return false;
  if (!agent) return true;
  const { asked, rested } = state.slots?.[lead]?.plugins?.rest ?? {};
  return ["idle", "done"].includes(agent.status) && (!asked || (Boolean(rested) && now - Date.parse(rested) >= ENDS_MS));
}

// What `lead` was told of these followers ([follower]) noted on each.
function note(lead, followers) {
  for (const f of followers) changeFeature(f.slot, "led", { lead, keys: f.needs.map((n) => n.key) });
}

// The followers of `lead` that need it, listed to it in what its Runbook answered (stepText): noted as told.
export const listed = (lead) => note(lead, untold(hubLog().state(), lead).filter(([, needs]) => needs.some((n) => !n.later)).map(([f]) => ({ ...f, needs: f.needs.filter((n) => !n.later) })));

// `lead` told what these followers (`slots`) need that it wasn't told, as they stand now.
async function tell(lead, { slots }, { tell: say }) {
  const state = hubLog().state();
  const needs = ready(state, lead, Date.now()) ? untold(state, lead).filter(([f]) => slots.includes(f.slot)) : [];
  if (!needs.length) return { told: [] };
  await say(lead, `${needs.length > 1 ? "Followers need" : "A follower needs"} you:\n${needs.map(([f, n]) => needText(f, n)).join("\n")}\n${SEE_TO}`);
  note(lead, needs.map(([f]) => f));
  return { told: needs.map(([f]) => f.slot) };
}

const run = (args, input) => {
  const p = spawn(process.execPath, [RUN, ...args], { detached: true, stdio: [input ? "pipe" : "ignore", "ignore", "ignore"], env: AS_USER });
  if (input) p.stdin.end(JSON.stringify(input));
  p.unref();
};
const tellIn = (lead, slots) => run(["feature", "led", lead, "--action", "tell"], { slots });
// `again`: tried before, so the user, told then, isn't told again when it fails.
const startIn = (lead, again) => run(["slot", "wake", lead, ...(again ? ["--again"] : [])]);

// Whether the hub can start `lead` now for the messages kept for it.
const canStart = (state, lead) => Boolean(wakeFor(lead, state)?.how);

// What runs after each read of the slots' agents.
export function watcher(ask = tellIn, start = startIn) {
  let since = new Map();
  let kept = new Map();
  const asked = new Map();
  let last = null;
  let leads = [];
  return ({ state, now }) => {
    if (state !== last) {
      leads = Object.values(state.groups ?? {}).map((g) => g.lead).filter((lead) => lead && followersOf(state, lead).length).map((lead) => ({ lead, needs: untold(state, lead) }));
      last = state;
    }
    const stood = new Map();
    const waiting = new Map();
    for (const { lead, needs } of leads) {
      const due = needs.filter(([f, list]) => list.filter((n) => {
        const key = `${lead} ${f.slot} ${n.key}`;
        stood.set(key, since.get(key) ?? now);
        return now - stood.get(key) >= standsFor(n);
      }).length);
      if (due.length && ready(state, lead, now)) {
        const what = JSON.stringify(due.map(([f, list]) => [f.slot, list.map((n) => n.key)]));
        const was = asked.get(lead);
        if (!was || now - was.at >= (was.what === what ? AGAIN_MS : STANDS_MS)) {
          asked.set(lead, { at: now, what });
          ask(lead, due.map(([f]) => f.slot));
        }
      }
      if (state.agents?.[lead] || !state.pending?.[lead]?.length || !followersAtWork(state, lead).length) continue;
      const w = kept.get(lead) ?? { next: now + KEPT_MS, again: false };
      if (now >= w.next && canStart(state, lead)) {
        start(lead, w.again);
        waiting.set(lead, { next: now + RETRY_MS, again: true });
      } else waiting.set(lead, w);
    }
    since = stood;
    kept = waiting;
  };
}

export default { name: "led", actions: { tell: { writers: "user", run: tell } }, watchAgents: () => watcher() };
