// Led, its hub side (hub/features.js; its data is shared/feature-led.js): a lead told, by itself, as a follower needs it
// (shared/feature-runbook.js `standingOf`): one that rests on its task, waits for the user, is blocked on a prompt, failed
// to start or to land, or ended without landing; and of an open issue in a repo it hears of that no slot is on
// (shared/derive.js `unslottedOf`), once for each. Watched with the agents, from State in memory: what has stood for a few
// seconds and wasn't told goes in one message, once the lead rests, by its action `tell` in a process of its own, which
// starts a lead with no agent. A lead asked for its handoff (hub/feature-rest.js) is told once it's shut down, so nothing
// is typed into an agent about to end, and one that has no agent while messages are kept for it is started again until
// it comes up. Nothing is written but what was told. Run by Node on the hub.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hubLog } from "../worker/hub-log.js";
import { changeFeature } from "../worker/records.js";
import { followersAtWork, needText, SEE_TO } from "../shared/feature-runbook.js";
import { unslottedOf } from "../shared/derive.js";
import { limitedOn } from "../shared/feature-limit.js";
import { toldOf, untold } from "../shared/feature-led.js";
import { wakeFor } from "./work.js";

const RUN = fileURLToPath(new URL("./hub-run.js", import.meta.url));
const AS_USER = { ...process.env, COORD_AS_SLOT: "" };
// How long a need stands before it's told, and one that may only be on its way (standingOf's `later`): an agent
// starting; one resting on its task, which works in turns; and one resting while a program of its own runs (its tests in
// the background, say), which Claude Code wakes as it ends, told in the end since a program may never end; and an open
// issue with no slot, which whoever opened it may be about to start.
const STANDS_MS = 8_000;
const LATER_MS = { starting: 3 * 60_000, resting: 15 * 60_000, running: 60 * 60_000, unslotted: 15 * 60_000 };
// How long what's asked of a process is left to it before the same is asked again.
const AGAIN_MS = 60_000;
// How long a lead has messages kept and no agent before it's started again, and how long between tries.
const KEPT_MS = 2 * 60_000;
const RETRY_MS = 10 * 60_000;

const standsFor = (n) => LATER_MS[n.later] ?? STANDS_MS;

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

// Of each follower's needs ([follower, needs]), those `is` picks, and the followers with any.
const some = (list, is) => list.map(([f, needs]) => [f, needs.filter((n) => is(f, n))]).filter(([, needs]) => needs.length);

// What `lead` was told now ([follower, needs]) noted on each follower, with what it was told before that still stands; on
// its own slot, every issue it was told of, so one that had a slot since isn't told again.
function note(lead, told) {
  for (const [f, needs] of told) {
    const keys = [...toldOf(hubLog().state(), lead, f.slot), ...needs.map((n) => n.key)];
    changeFeature(f.slot, "led", { lead, keys: f.slot === lead ? keys : f.needs.map((n) => n.key).filter((k) => keys.includes(k)) });
  }
}

// What `lead` is told of `needs` ([follower, needs]): its followers', then the issues with no slot.
function toldText(lead, needs) {
  const followers = needs.filter(([f]) => f.slot !== lead);
  const issues = needs.filter(([f]) => f.slot === lead).flatMap(([, n]) => n);
  return [
    ...(followers.length ? [`${followers.length > 1 ? "Followers need" : "A follower needs"} you:`, ...followers.map(([f, n]) => needText(f, n)), SEE_TO] : []),
    ...(issues.length ? [`${issues.length > 1 ? "Open issues have" : "An open issue has"} no slot working on ${issues.length > 1 ? "them" : "it"}:`, ...issues.map((n) => `- ${n.why}`), "Decide for each: `start` it, or leave it when other work covers it or it's to wait. You're told of each once."] : []),
  ].join("\n");
}

// The followers of `lead` that need it, listed to it in what its Runbook answered (stepText): noted as told.
export const listed = (lead) => note(lead, some(untold(hubLog().state(), lead), (_f, n) => !n.later));

// `lead` told what's due of its followers' needs and its own slot's (`due`, [slot, [key]] for each) that it wasn't told and still stands.
async function tell(lead, { due }, { tell: say }) {
  const state = hubLog().state();
  const needs = ready(state, lead, Date.now()) ? some(untold(state, lead), (f, n) => due.some(([slot, keys]) => slot === f.slot && keys.includes(n.key))) : [];
  if (!needs.length) return { told: [] };
  await say(lead, toldText(lead, needs));
  note(lead, needs);
  return { told: needs.map(([f]) => f.slot) };
}

const run = (args, input) => {
  const p = spawn(process.execPath, [RUN, ...args], { detached: true, stdio: [input ? "pipe" : "ignore", "ignore", "ignore"], env: AS_USER });
  if (input) p.stdin.end(JSON.stringify(input));
  p.unref();
};
const tellIn = (lead, due) => run(["feature", "led", lead, "--action", "tell"], { due });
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
      leads = Object.values(state.groups ?? {}).map((g) => g.lead).filter(Boolean).map((lead) => ({ lead, needs: untold(state, lead) }));
      last = state;
    }
    const stood = new Map();
    const waiting = new Map();
    for (const { lead, needs } of leads) {
      const due = some(needs, (f, n) => {
        const key = `${lead} ${f.slot} ${n.later ?? ""} ${n.key}`;
        stood.set(key, since.get(key) ?? now);
        return now - stood.get(key) >= standsFor(n);
      }).map(([f, list]) => [f.slot, list.map((n) => n.key)]);
      if (due.length && ready(state, lead, now)) {
        const what = JSON.stringify(due);
        const was = asked.get(lead);
        if (!was || now - was.at >= (was.what === what ? AGAIN_MS : STANDS_MS)) {
          asked.set(lead, { at: now, what });
          ask(lead, due);
        }
      }
      if (state.agents?.[lead] || !state.pending?.[lead]?.length || !(followersAtWork(state, lead).length || unslottedOf(state, lead).length)) continue;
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
