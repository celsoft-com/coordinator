// coord: what agents run on their machine to reach each other, by slot.
// Installed and kept current by the Coordinator mod; herdr-core (hc) does the
// listing and delivery. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { parseSlot, slotName, slotOf } from "./shared.js";

const USAGE = `coord ls                       the agents on this machine, by slot
coord send <slot> "<message>"  deliver a message to that slot's agent (slot: org/repo@track)`;

const hc = (...args) => execFileSync("hc", args, { encoding: "utf8" });

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

// Live terminals whose program reports an agent status, in a slot's worktree.
function agents() {
  return JSON.parse(hc("ls", "--json"))
    .terminals.filter((t) => t.status)
    .map((t) => ({ address: t.address, status: t.status, ...slotOf(t.cwd) }))
    .filter((a) => a.repo);
}

function ls() {
  for (const a of agents()) console.log(`${slotName(a.repo, a.track)}\t${a.address}\t${a.status}`);
}

function send(slot, message) {
  if (!parseSlot(slot) || !message) fail(USAGE, 2);
  const to = agents().filter((a) => slotName(a.repo, a.track) === slot);
  if (to.length === 0) fail(`No agent is running for ${slot}. \`coord ls\` lists the ones that are.`, 3);
  if (to.length > 1) fail(`${slot} has ${to.length} agents (${to.map((a) => a.address).join(", ")}); send to one with hc send <address>.`, 4);
  const me = slotOf(process.cwd());
  const from = `${me ? slotName(me.repo, me.track) : "the user"} (${process.env.HC_TERMINAL_ID ?? "no terminal"})`;
  hc("send", to[0].address, `From ${from}: ${message}`);
  console.log(`Sent to ${slot} (${to[0].address}).`);
}

const [command, ...args] = process.argv.slice(2);
if (command === "ls") ls();
else if (command === "send") send(args[0], args.slice(1).join(" "));
else fail(USAGE, command ? 2 : 0);
