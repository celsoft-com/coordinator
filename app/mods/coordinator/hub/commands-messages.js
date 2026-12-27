// The hub's commands on messages, and the agents there are to have them (coord.js main).

import { sender } from "../shared/shared.js";
import { USAGE, fail, flags, me, print } from "../worker/run.js";
import { call } from "../worker/server-link.js";
import { sendWaking } from "./sending.js";

async function send(args) {
  const f = flags(args);
  const [to, ...words] = f.rest;
  if (!to || !words.length) fail(USAGE, 2);
  const { m, wake: w } = await sendWaking({ from: me(), to, message: words.join(" "), about: f.about ?? null });
  if (f.json) print(JSON.stringify(w ? { ...m, wake: w } : m, null, 2));
  else if (m.state === "delivered") print(`Sent to ${m.to} (${m.address}).`);
  else if (m.state === "held") print(`Held for ${m.to} (${m.address}): its agent takes it once it can (the prompt it's on closed, its machine back in reach, Claude's usage limit over).`);
  else if (m.state !== "queued") print("Sent to the user.");
  else if (w?.how) print(`${m.to} has no agent running: the hub is ${w.how === "resume" ? "resuming" : "starting"} it on ${w.on}, and its agent opens with your message; you're told if it fails to start.`);
  else print(`${m.to} has no agent running: kept for its next one${w?.why ? `; ${w.why}` : ""}.`);
}

async function log(args) {
  const f = flags(args);
  const found = await call("log", { limit: Number(f.rest[0]) || 20, slot: f.slot ?? null });
  if (f.json) print(JSON.stringify(found, null, 2));
  else for (const m of found) print(`${m.at}  ${sender(m.from)} -> ${m.to}${m.about ? ` (about ${m.about})` : ""}: ${m.message}`);
}

async function inbox() {
  print(JSON.stringify({ inbox: await call("inbox"), waiting: await call("waiting") }, null, 2));
}

async function seen(args) {
  print(JSON.stringify(await call("seen", { slot: args[0] ?? "" }), null, 2));
}

async function ls() {
  for (const a of await call("ls")) print(`${a.slot}\t${a.address}\t${a.status}`);
}

export default { send, log, inbox, seen, ls };
