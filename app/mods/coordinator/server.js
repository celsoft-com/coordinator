// coord serve: this machine's coordinator server. One per machine, run by
// herdr-core as the hidden terminal "coordinator" and started on demand by the
// coord client; it answers newline-delimited JSON calls on a socket in its
// state folder. herdr-core does the listing and delivery; this keeps the record.
// Run by Node, never loaded by the mod.

import { createServer } from "node:net";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { slotName, slotOf } from "./shared.js";

export const STATE = join(homedir(), ".local/state/coordinator");
export const SOCKET = join(STATE, "coord.sock");
const LOG = join(STATE, "messages.jsonl");
const HERE = dirname(fileURLToPath(import.meta.url));

// The code's version: a hash of the files that run, so a client can tell a server running older code.
export function codeVersion() {
  const h = createHash("sha256");
  for (const f of ["coord.js", "server.js", "shared.js"]) h.update(readFileSync(join(HERE, f)));
  return h.digest("hex").slice(0, 12);
}

export class Refusal extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

// hc as the client found it: the server runs in a terminal of herdr-core's, whose PATH may lack it.
let HC = "hc";
const hc = (...args) => execFileSync(HC, args, { encoding: "utf8" });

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
  appendFileSync(LOG, `${JSON.stringify(sent)}\n`);
  return sent;
}

function log({ limit = 20 }) {
  let lines = [];
  try {
    lines = readFileSync(LOG, "utf8").split("\n").filter(Boolean);
  } catch {}
  return lines.slice(-limit).map((l) => JSON.parse(l));
}

export function serve(hcPath) {
  HC = hcPath ?? HC;
  mkdirSync(STATE, { recursive: true });
  rmSync(SOCKET, { force: true });
  const version = codeVersion();
  const methods = {
    hello: () => ({ version, pid: process.pid }),
    ls: () => agents(),
    send,
    log,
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
}
