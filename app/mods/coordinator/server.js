// coord serve: this machine's coordinator server. One per machine, run by
// herdr-core as the hidden terminal "coordinator" and started on demand by the
// coord client; it answers newline-delimited JSON calls on a socket in its
// state folder. herdr-core does the listing and delivery; this keeps the
// record and the landings, and watches landing PRs.
// Run by Node, never loaded by the mod.

import { createServer } from "node:net";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSlot, slotName, slotOf } from "./shared.js";
import { Landings, STAGE } from "./land.js";
import { Refusal } from "./refusal.js";
import { writeSlot, readSlot, setProperty, setBadge, keptStage, TONES } from "./records.js";

export const STATE = join(homedir(), ".local/state/coordinator");
export const SOCKET = join(STATE, "coord.sock");
const LOG = join(STATE, "messages.jsonl");
const STORE = join(STATE, "state.json");
const WATCH_MS = 60_000;
const HEARD = "coord.msg";
const STAGE_TEXT = "coord.stage_text";
const HERE = dirname(fileURLToPath(import.meta.url));

// The code's version: a hash of the files that run, so a client can tell a server running older code.
export function codeVersion() {
  const h = createHash("sha256");
  for (const f of readdirSync(HERE).filter((f) => f.endsWith(".js")).sort()) h.update(readFileSync(join(HERE, f)));
  return h.digest("hex").slice(0, 12);
}

const hc = (...args) => execFileSync("hc", args, { encoding: "utf8" });

// What survives a restart: the landings being watched.
function store() {
  let data = {};
  try {
    data = JSON.parse(readFileSync(STORE, "utf8"));
  } catch {}
  const s = { landings: data.landings ?? {} };
  s.save = () => writeFileSync(STORE, `${JSON.stringify({ landings: s.landings }, null, 2)}\n`);
  return s;
}

// Live terminals whose program reports an agent status, in a slot's worktree.
function agents() {
  return JSON.parse(hc("ls", "--json"))
    .terminals.filter((t) => t.status)
    .map((t) => ({ address: t.address, status: t.status, ...slotOf(t.cwd) }))
    .filter((a) => a.repo)
    .map((a) => ({ ...a, slot: slotName(a.repo, a.track) }));
}

function send({ from, to, message }) {
  const found = agents().filter((a) => a.slot === to);
  if (found.length === 0) throw new Refusal(`No agent is running for ${to}. \`coord ls\` lists the ones that are.`, 3);
  if (found.length > 1) throw new Refusal(`${to} has ${found.length} agents (${found.map((a) => a.address).join(", ")}); send to one with hc send <address>.`, 4);
  const sent = { at: new Date().toISOString(), from, to, address: found[0].address, message };
  hc("send", sent.address, `From ${from.slot ?? "the user"} (${from.address ?? "no terminal"}): ${message}`);
  // The latest message each way, a label on both agents' terminals, so every Herdr client shows it live.
  const line = message.split("\n")[0].slice(0, 200);
  hc("label", sent.address, `${HEARD}=\u2190 ${from.slot ?? "the user"}: ${line}`);
  if (from.address) hc("label", from.address, `${HEARD}=\u2192 ${to}: ${line}`);
  appendFileSync(LOG, `${JSON.stringify(sent)}\n`);
  return sent;
}

// The stages landing sets; agents name any other.
const LANDING_STAGES = ["landing", "pr", "landed"];
const STAGE_NAME = /^[a-z][a-z0-9_]{0,23}$/;

// An agent names its slot's stage, shown live on its terminal (every Herdr client sees it) and kept on its issue.
function stage({ from, name, text }) {
  if (!from.slot) throw new Refusal("Run coord stage in a slot's worktree, ~/.herdr/worktrees/<repo>/<track>.", 2);
  if (!STAGE_NAME.test(name ?? "")) throw new Refusal("A stage is one lowercase word or snake_case, at most 24 characters, such as planning or building.", 2);
  if (LANDING_STAGES.includes(name)) throw new Refusal(`${name} is landing's own stage: coord land sets it.`, 4);
  const line = (text ?? "").split("\n")[0].slice(0, 200);
  if (from.address) hc("label", from.address, `${STAGE}=${name}`, `${STAGE_TEXT}=${line}`);
  writeSlot(from.slot, { stage: { name, text: line || null, at: new Date().toISOString() } });
  return { slot: from.slot, stage: name, text: line || null };
}

// A slot's kept stage shown again on its agent's new terminal (a resume, a restart): its landing's when that's
// newer than what the agent last named.
function relabel({ from }) {
  if (!from.slot || !from.address) return { slot: from.slot, stage: null };
  const { name, text } = keptStage(readSlot(from.slot));
  try {
    hc("label", from.address, `${STAGE}=${name}`, `${STAGE_TEXT}=${text}`);
  } catch {}
  return { slot: from.slot, stage: name || null };
}

function log({ limit = 20 }) {
  let lines = [];
  try {
    lines = readFileSync(LOG, "utf8").split("\n").filter(Boolean);
  } catch {}
  return lines.slice(-limit).map((l) => JSON.parse(l));
}

// path: the client's PATH, since the terminal herdr-core runs this in may have a thinner one (no hc, gh, git).
export function serve(path) {
  if (path) process.env.PATH = path;
  mkdirSync(STATE, { recursive: true });
  const landings = new Landings(store(), hc);
  rmSync(SOCKET, { force: true });
  const version = codeVersion();
  const methods = {
    hello: () => ({ version, pid: process.pid }),
    ls: () => agents(),
    send,
    log,
    land: (p) => landings.land(p),
    stage,
    slot: ({ slot }) => ({ ...readSlot(slot), watching: landings.store.landings[slot] ?? null }),
    relabel,
    property: ({ from, slot, name, value, link }) => {
      if (!parseSlot(slot)) throw new Refusal(`${slot} isn't a slot: repo@track.`, 2);
      if (!name?.trim()) throw new Refusal("A property needs a name.", 2);
      if (link && !/^https:\/\//.test(link)) throw new Refusal("A property's link is an https URL.", 2);
      return setProperty(slot, { name: name.trim(), value: value?.trim(), link, by: from.slot ?? "the user" });
    },
    badge: ({ from, slot, name, label, tone }) => {
      if (!parseSlot(slot)) throw new Refusal(`${slot} isn't a slot: repo@track.`, 2);
      if (!name?.trim()) throw new Refusal("A badge needs a name, which keys it.", 2);
      if (tone && !TONES.includes(tone)) throw new Refusal(`A badge's tone is ${TONES.join(", ")}.`, 2);
      return setBadge(slot, { name: name.trim(), label: label?.trim(), tone, by: from.slot ?? "the user" });
    },
    status: () => ({ landings: landings.store.landings }),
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
        let reply;
        try {
          const { method, params } = JSON.parse(line);
          if (!methods[method]) throw new Refusal(`unknown method ${method}`, 2);
          reply = { result: methods[method](params ?? {}) };
        } catch (e) {
          reply = { error: { message: e.message, code: e instanceof Refusal ? e.code : 1 } };
        }
        conn.write(`${JSON.stringify(reply)}\n`);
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
  watch();
}
