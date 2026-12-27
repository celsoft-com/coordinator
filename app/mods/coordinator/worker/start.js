// A slot's start, prepared by the hub for the machine the user picked: everything the hub alone knows (the user's
// profiles and settings for the repo, who leads its group, the issue it works on, the messages kept for it, an agent
// token of its own) handed to that machine as one launch file, which `coord agent` there runs in the terminal the
// hub then opens in the slot's space (work.js).
// Run by Node on the hub and on each machine, never loaded by the mod.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HUB } from "./folders.js";
import { workBrief } from "./issues.js";
import { leadBrief } from "./groups.js";
import { Refusal } from "./refusal.js";
import { development } from "./hub-settings.js";
import { parseSlot, WORKTREE, slotGroupOf } from "../shared/shared.js";
import { tenetsText } from "../shared/feature-tenets.js";
import { hubState } from "./hub-log.js";
import { readSlot, writeSlot, keptStage } from "./records.js";
import * as profiles from "./profiles.js";
import * as repoSettings from "./repo-settings.js";
import * as machines from "./machines.js";
import { gather } from "./reminders.js";
import { exclusive, lockedSync } from "./lock.js";
import { writePrivate } from "./secrets.js";
import { execFileSync } from "node:child_process";

const TOKENS = () => join(HUB(), "agents.json");
const sha = (text) => createHash("sha256").update(text).digest("hex");
const readJson = (file, or) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return or;
  }
};

// Where a slot's launch file is on its machine.
export const launchFile = (state, repo, group) => join(state, "launch", repo, group, "launch.json");

// The hub's own clone of a repo, under its development folder.
const cloneOf = (full) => join(development(), "repos", full);

// The reminders the slot's profiles give its agent (the user's, and the repo's own from its default branch where the
// hub has a clone), each text and pace once (reminders.js), which the hub gives with the agent's bus answers as they come due.
export const remindersFor = (repo, full) => gather(givenFor(repo, full).reminders);

// What the slot's profiles give its agent, combined as its start combines them: the user's, and the repo's own from
// its default branch where the hub has a clone, with the Default skills unless the repo's settings turn them off.
export function givenFor(repo, full) {
  const checkout = cloneOf(full);
  const at = existsSync(checkout) ? checkout : null;
  let base = "main";
  try {
    base = execFileSync("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().replace(/^origin\//, "");
  } catch {}
  let defaults = true;
  try {
    defaults = repoSettings.effective(repo, at, base).defaults;
  } catch {}
  return profiles.combine(profiles.forRepo(repo, at, base, { full }), { defaults });
}

// A slot's new agent token kept as its hash, in place of the one before. Starts run at once, each in a process of its
// own, so the file is changed under its lock, and replaced whole since the hub's API reads it at any moment.
function keepToken(slot, token) {
  lockedSync(`${TOKENS()}.lock`, () => {
    const tokens = readJson(TOKENS(), {});
    tokens[slot] = sha(token);
    writePrivate(TOKENS(), `${JSON.stringify(tokens, null, 2)}\n`);
  });
}
const freshToken = () => randomBytes(32).toString("hex");

// One change of a slot's token at a time, from the launch file delivered to its hash kept, so two at once never leave
// the slot's agent holding one token and the hub another. A holder older than a delivery can take is gone.
const DELIVER_S = 120;
async function changingToken(slot, work) {
  let out;
  const held = () => exclusive(join(HUB(), `token-${slot}.lock`), { stale: (DELIVER_S + 60) * 1000 }, async () => void (out = await work()), () => new Promise((r) => setTimeout(r, 100)));
  while (!(await held()));
  return out;
}

// A locked-out agent's slot (hub/readmit.js) given a fresh token, `give(known, token)` putting it in the launch file its
// Port reads at every call, on its machine: only while that file still holds one the hub doesn't know (`known`: the
// hash the hub has, or null), so a start that came between is left alone. Whether it was given.
export const regive = (slot, give) =>
  changingToken(slot, async () => {
    const token = freshToken();
    const given = await give(knownToken(slot), token);
    if (given) keepToken(slot, token);
    return given;
  });

// The hash of the token the hub knows a slot's agent by, or null: only ever handed to the slot's machine as input.
export const knownToken = (slot) => readJson(TOKENS(), {})[slot] ?? null;

// The slot prepared on machine `on`: its machine recorded, and the launch file written there with a new agent token (the
// one before stops working, once that file is there: one that can't be delivered locks nobody out). `first`: its
// first task and the messages kept for it, given to its agent first; `task`: that task alone. `hub`: how its agent reaches the hub ({ url }).
export async function prepare({ slot, full, on, first = "", task = "", hub = null }) {
  const s = parseSlot(slot);
  if (!s) throw new Refusal(`${slot} isn't a slot: repo@group.`, 2);
  if (!machines.agentMachines().includes(on)) throw new Refusal(`${on} doesn't run agents: switch it on in Settings, Hub, Machines.`, 2);
  const token = freshToken();
  // A start that failed before, and an agent locked out before, are cleared as this one begins.
  const was = readSlot(slot);
  writeSlot(slot, { machine: on, reminders: remindersFor(s.repo, full), ...(was?.failed ? { failed: null } : {}), ...(was?.locked ? { locked: null } : {}) });
  const launch = {
    slot: s,
    full,
    mine: profiles.own(),
    settings: repoSettings.own(s.repo),
    lead: leadBrief(s.group, s.repo),
    // Its repo's tenets as the user set them, overriding any design or plan it works on.
    tenets: tenetsText(s.repo, hubState().repoPlugins?.[s.repo]?.plugins?.tenets),
    // The group it works in, its address's unless the user moved it.
    group: slotGroupOf(hubState(), slot),
    // The issue it works on, given to an agent starting afresh (not one carrying its conversation on).
    work: readSlot(slot)?.issue ? workBrief(readSlot(slot).issue, s.repo, task) : "",
    first,
    hub,
    token,
    // Its stage as the hub keeps it, shown on its terminal again at start.
    stage: keptStage(readSlot(slot)),
  };
  const { folder } = await changingToken(slot, async () => {
    const received = JSON.parse(await machines.coordOn(on, ["slot", "receive", slot], DELIVER_S, JSON.stringify(launch)));
    keepToken(slot, token);
    return received;
  });
  return { slot, machine: on, folder };
}

// The slot a token belongs to, or null.
export function slotOfToken(token) {
  if (!token) return null;
  const h = sha(token);
  return Object.entries(readJson(TOKENS(), {})).find(([, v]) => v === h)?.[0] ?? null;
}

// On the machine: the launch file kept where `coord agent` finds it, private to the user.
export function receive(state, slot, text) {
  const s = parseSlot(slot);
  if (!s) throw new Refusal(`${slot} isn't a slot: repo@group.`, 2);
  const launch = JSON.parse(text);
  writePrivate(launchFile(state, s.repo, s.group), JSON.stringify(launch));
  return { slot, kept: true, folder: join(homedir(), WORKTREE(s.repo, s.group)) };
}

// On the machine: the slot's launch file, or null when the hub hasn't prepared it.
export const readLaunch = (state, repo, group) => readJson(launchFile(state, repo, group), null);

// On the machine, whether the slot's launch file holds a token other than the one the hub knows (`known`, its hash, or
// null for none); one with no launch file has none to refuse.
const refusedHere = (state, slot, known) => {
  const s = parseSlot(slot);
  const token = s && readLaunch(state, s.repo, s.group)?.token;
  return Boolean(token) && sha(token) !== known;
};

// On the machine: which of these slots ({ slot: known }) have a launch file whose token the hub refuses.
export const refusedOf = (state, known) => Object.keys(known).filter((slot) => refusedHere(state, slot, known[slot]));

// On the machine: a fresh token put in the slot's launch file, read by its Port at its next call, only while the one
// there is refused. Whether it was.
export function putToken(state, slot, known, token) {
  if (!refusedHere(state, slot, known)) return false;
  const s = parseSlot(slot);
  writePrivate(launchFile(state, s.repo, s.group), JSON.stringify({ ...readLaunch(state, s.repo, s.group), token }));
  return true;
}
