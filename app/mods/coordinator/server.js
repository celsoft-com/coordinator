// coord serve: the hub's server, the only one there is, run by herdr-core on the hub as the terminal
// "coordinator" and started on demand by coord there. It answers the mod and agents over the hub's API (the quick
// requests itself), and coord on the hub over a socket in its state folder; keeps the records; lands slots and
// watches their PRs; reads every machine for the throttle; and keeps the user's GitHub accounts given to every
// machine. herdr-core does the listing and delivery.
// Run by Node, never loaded by the mod.

import { createServer } from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSlot, slotName, slotOf, sender, LABEL } from "./shared.js";
import { Landings } from "./land.js";
import { changes } from "./changes.js";
import { checkoutOf } from "./repo-settings.js";
import { handlersFor } from "./profiles.js";
import { messages } from "./messages.js";
import { Throttles, stats } from "./throttle.js";
import { HUB } from "./issues.js";
import { hc } from "./hc.js";
import { Refusal } from "./refusal.js";
import { startSignIn, signInStatus } from "./accounts.js";
import * as api from "./api.js";
import { agentMachines, coordOnAsync, isSelf, selfName } from "./machines.js";
import { writeSlot, readSlot, setProperty, setBadge, TONES } from "./records.js";

export const STATE = join(homedir(), ".local/state/coordinator");
export const SOCKET = join(STATE, "coord.sock");
const STORE = join(STATE, "state.json");
const WATCH_MS = 60_000;
const GIVE_MS = 10 * 60_000;
const READ_MS = 20_000;
const STAGE_TEXT = LABEL.stageText;
const STAGE = LABEL.stage;
const HERE = dirname(fileURLToPath(import.meta.url));

// The code's version: a hash of the files that run, so a client can tell a server running older code.
export function codeVersion() {
  const h = createHash("sha256");
  for (const f of readdirSync(HERE).filter((f) => f.endsWith(".js")).sort()) h.update(readFileSync(join(HERE, f)));
  return h.digest("hex").slice(0, 12);
}


// This machine's own terminals only: herdr-core also lists those of the machines it reaches (machine/t7), and a
// hub's server acts on its own machine alone, never another's agents.
export const ownTerminal = (t) => !String(t.address ?? "").includes("/");

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

// What survives a restart: the landings being watched.
function store() {
  let data = {};
  try {
    data = JSON.parse(readFileSync(STORE, "utf8"));
  } catch {}
  const s = { landings: data.landings ?? {}, stuck: data.stuck ?? {} };
  s.save = () => writeFileSync(STORE, `${JSON.stringify({ landings: s.landings, stuck: s.stuck }, null, 2)}\n`);
  return s;
}

// On the hub, a terminal on a machine agents run on (machine/t7): its agents are the hub's to deliver to.
const onAgentMachine = (t) => existsSync(HUB) && agentMachines().includes(String(t.address ?? "").split("/")[0]);

// Live terminals whose program reports an agent status, in a slot's worktree: this machine's own, and on the hub,
// those on every machine agents run on.
function agents() {
  return JSON.parse(hc("ls", "--json"))
    .terminals.filter((t) => t.status && (ownTerminal(t) || onAgentMachine(t)))
    .map((t) => ({ address: t.address, status: t.status, ...slotOf(t.cwd) }))
    .filter((a) => a.repo)
    .map((a) => ({ ...a, slot: slotName(a.repo, a.track) }));
}


// The stages landing sets; agents name any other.
const LANDING_STAGES = ["landing", "pr", "landed"];
const STAGE_NAME = /^[a-z][a-z0-9_]{0,23}$/;

// An agent names its slot's stage, shown live on its terminal (every Herdr client sees it) and kept on its issue.
function stage({ from, name, text }) {
  if (!from.slot) throw new Refusal("A stage is a slot's: name it (--slot repo@track), or send stage on the bus.", 2);
  if (!STAGE_NAME.test(name ?? "")) throw new Refusal("A stage is one lowercase word or snake_case, at most 24 characters, such as planning or building.", 2);
  if (LANDING_STAGES.includes(name)) throw new Refusal(`${name} is landing's own stage: land sets it.`, 4);
  const line = (text ?? "").split("\n")[0].slice(0, 200);
  if (from.address) hc("label", from.address, `${STAGE}=${name}`, `${STAGE_TEXT}=${line}`);
  writeSlot(from.slot, { stage: { name, text: line || null, at: new Date().toISOString() } });
  return { slot: from.slot, stage: name, text: line || null };
}




// A request from a slot (on the bus) with its agent's terminal, found among `agents()`, so labels reach it.
export const addressed = (from, agents) => (from?.slot && !from.address ? { ...from, address: agents().find((a) => a.slot === from.slot)?.address ?? null } : from);

// path: the client's PATH, since the terminal herdr-core runs this in may have a thinner one (no hc, gh, git).
export function serve(path) {
  if (path) process.env.PATH = path;
  mkdirSync(STATE, { recursive: true });
  const mail = messages({ state: STATE, agents, hc });
  const history = changes(STATE);
  const THROTTLE = join(STATE, "throttle.json");
  // Each machine's memory and its agents', read every 20 seconds (the hub's own computer here, the rest with coord
  // stats there, never holding the server up); a machine out of reach has no reading, and its level holds.
  const readings = {};
  const machineOfTerminal = (t) => (String(t.address).includes("/") ? String(t.address).split("/")[0] : selfName());
  const throttle = new Throttles(readJson(THROTTLE) ?? {}, {
    hc: (...a) => {
      try {
        hc(...a);
      } catch {}
    },
    tell: (slot, message) => mail.send({ from: { name: "coordinator" }, to: slot, message }),
    user: (message) => mail.send({ from: { name: "coordinator" }, to: "user", message }),
    // Every agent in a slot, on every machine herdr-core reaches, with its status, idle since, and machine.
    agents: () =>
      JSON.parse(hc()).terminals
        .filter((t) => t.status && slotOf(t.cwd))
        .map((t) => ({ slot: slotName(slotOf(t.cwd).repo, slotOf(t.cwd).track), address: t.address, status: t.status?.state ?? t.status, idleSince: t.status_ms ?? null, machine: machineOfTerminal(t) })),
    readings: () => readings,
    // Switched off in the hub's settings ("throttle": false), it holds and closes nothing.
    on: () => readJson(join(HUB, "settings.json"))?.throttle !== false,
    save: (all) => writeFileSync(THROTTLE, `${JSON.stringify(all, null, 2)}\n`),
  });
  let reading = false;
  const readMachines = async () => {
    if (reading) return;
    reading = true;
    try {
      const terminals = JSON.parse(hc()).terminals;
      const self = selfName();
      // The hub's own computer, when agents run on it.
      if (agentMachines().includes(self) || terminals.some((t) => ownTerminal(t) && t.status && slotOf(t.cwd))) readings[self] = stats(terminals);
      else delete readings[self];
      // Every machine at once, so one asleep or out of reach delays none of the others.
      await Promise.all(agentMachines().filter((m) => !isSelf(m)).map(async (m) => {
        try {
          const r = JSON.parse(await coordOnAsync(m, ["stats"], 30));
          readings[m] = { sample: r.sample, memory: Object.fromEntries(Object.entries(r.memory ?? {}).map(([a, b]) => [`${m}/${a}`, b])) };
        } catch {
          delete readings[m];
        }
      }));
      throttle.tick();
    } catch (e) {
      console.error(`throttle: ${e.message}`);
    } finally {
      reading = false;
    }
  };
  const withAddress = (from) => addressed(from, agents);
  const landings = new Landings(store(), {
    hc,
    tell: (slot, message) => mail.send({ from: { name: "coordinator" }, to: slot, message }),
    addressOf: (slot) => agents().find((a) => a.slot === slot)?.address ?? null,
    history,
  });
  rmSync(SOCKET, { force: true });
  const version = codeVersion();
  const fresh = () => !existsSync(join(HERE, ".installing")) && codeVersion() === version;
  let api_ = api.listen((m) => console.error(m), fresh, () => methods);
  const methods = {
    hello: () => ({ version, pid: process.pid }),
    ls: () => agents(),
    // A request on the bus names its slot, not its terminal: the slot's agent's is found here, so its labels show.
    send: (p) => mail.send({ ...p, from: withAddress(p.from) }),
    log: (p) => mail.log(p),
    take: (p) => mail.take(p),
    peek: (p) => mail.peek(p),
    waiting: () => mail.waiting(),
    inbox: () => mail.inbox(),
    seen: (p) => mail.markSeen(p),
    // A refusal carries what the slot's profiles tell it then.
    land: (p) => {
      try {
        return landings.land(p);
      } catch (e) {
        const s = p.slot ? parseSlot(p.slot) : slotOf(p.cwd);
        if (e instanceof Refusal && s) e.message += handlersFor(slotName(s.repo, s.track), "land_refused");
        throw e;
      }
    },
    stage: (p) => stage({ ...p, from: withAddress(p.from) }),
    changes: (p) => {
      const { checkout, base } = p.from ? checkoutOf(p.repo) : {};
      return history.read(p.repo, { ...p, checkout, base });
    },
    status: () => ({ landings: landings.store.landings, stuck: landings.store.stuck }),
    slot: ({ slot }) => ({ ...readSlot(slot), watching: landings.store.landings[slot] ?? null }),
    throttle: () => throttle.status(),
    admit: (p) => throttle.admit(p),
    paused: ({ from }) => throttle.paused(from.slot, from.address ?? agents().find((a) => a.slot === from.slot)?.address ?? null),
    throttleDone: ({ slot }) => throttle.done(slot),
    property: ({ from, slot, name, value, link }) => {
      if (!parseSlot(slot)) throw new Refusal(`${slot} isn't a slot: repo@track.`, 2);
      if (!name?.trim()) throw new Refusal("A property needs a name.", 2);
      if (link && !/^https:\/\//.test(link)) throw new Refusal("A property's link is an https URL.", 2);
      return setProperty(slot, { name: name.trim(), value: value?.trim(), link, by: sender(from) });
    },
    badge: ({ from, slot, name, label, tone }) => {
      if (!parseSlot(slot)) throw new Refusal(`${slot} isn't a slot: repo@track.`, 2);
      if (!name?.trim()) throw new Refusal("A badge needs a name, which keys it.", 2);
      if (tone && !TONES.includes(tone)) throw new Refusal(`A badge's tone is ${TONES.join(", ")}.`, 2);
      return setBadge(slot, { name: name.trim(), label: label?.trim(), tone, by: sender(from) });
    },
    // GitHub's sign-in, run here by gh as this server's child, so it outlives the call that started it.
    // The hub's API, listening once the hub has a token (coord hub token asks after making one).
    listenApi: () => {
      api_ ??= api.listen((m) => console.error(m), fresh, () => methods);
      return { listening: Boolean(api_) };
    },
    githubSignIn: () => startSignIn(),
    githubSignInStatus: () => signInStatus(),
    stop: () => {
      setImmediate(() => process.exit(0));
      return { stopping: true };
    },
  };
  const server = createServer((conn) => {
    let buffer = "";
    conn.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        // A method may answer later (a promise), as GitHub's sign-in does once gh gives its code.
        const failed = (e) => ({ error: { message: e.message, code: e instanceof Refusal ? e.code : 1 } });
        Promise.resolve()
          .then(() => {
            const { method, params } = JSON.parse(line);
            if (!methods[method]) throw new Refusal(`unknown method ${method}`, 2);
            return methods[method](params ?? {});
          })
          .then((result) => ({ result }), failed)
          .then((reply) => conn.write(`${JSON.stringify(reply)}\n`));
      }
    });
  });
  server.listen(SOCKET, () => console.log(`coord serving on ${SOCKET} (${version})`));
  const watch = () => {
    try {
      landings.watch();
    } catch (e) {
      console.error(`watching landings: ${e.message}`);
    }
  };
  setInterval(watch, WATCH_MS);
  // The hub's GitHub accounts kept given to every machine agents run on (a new account, a renewed token, one signed
  // out), from a process of its own, since reaching machines takes a while.
  const giveGithub = () => {
    if (!existsSync(HUB)) return;
    spawn(process.execPath, [join(HERE, "coord.js"), "github", "give", "--json"], { detached: true, stdio: "ignore" }).unref();
  };
  setInterval(giveGithub, GIVE_MS);
  setTimeout(giveGithub, 30_000).unref?.();
  setInterval(readMachines, READ_MS);
  readMachines();
  watch();
}
