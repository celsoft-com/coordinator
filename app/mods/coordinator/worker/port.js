#!/usr/bin/env node
// The Port: an agent's one MCP server, `bus`, over stdio, with one tool, `send(type, body)`, which asks the hub as
// this agent's slot (bus.js). It reads the hub's address and the agent's token from the slot's launch file (start.js,
// mode 600), named as its one argument, so the token is never on a command line or in an environment.
// Run by Node on the agent's machine, never loaded by the mod.

import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const PROTOCOL = "2025-06-18";
// Refused by its token: it's an older agent of its slot, or one whose token the hub lost, which it gives a fresh one
// where it runs (hub/readmit.js) and tells.
const REFUSED = "The hub doesn't know this agent's token, so nothing was done. If a newer agent took this slot, this one is finished. Otherwise the hub gives it a fresh one, usually within a minute, and tells you here once it has: end your turn and wait for that.";
let file = null;
let launch = null;

// Its launch file is read at every call: the hub rewrites the address in it when its own moves (hub/moved.js).
async function ask(type, body) {
  launch = JSON.parse(readFileSync(file, "utf8"));
  if (!launch.hub?.url) return { code: 1, stdout: "", stderr: "This agent has no hub to reach: the hub's API isn't set up." };
  try {
    const res = await fetch(`${launch.hub.url}/bus`, { method: "POST", headers: { authorization: `Bearer ${launch.token}`, "content-type": "application/json" }, body: JSON.stringify({ type, body }) });
    if (res.status === 401) return { code: 1, stdout: "", stderr: REFUSED };
    if (res.status === 503) return { code: 1, stdout: "", stderr: "The hub is restarting on new code; try again in a moment." };
    return await res.json();
  } catch (e) {
    return { code: 1, stdout: "", stderr: `Couldn't reach the hub at ${launch.hub.url}: ${e?.message ?? e}` };
  }
}

// The one tool, `send`, described with a catalog of types ([{ type, about, body }]); `what`: what the caller does with
// it, in a line.
// One type as the tool's description lists it, and as `catalog` on the bus gives it.
export const typeLine = (t) => `- ${t.type}: ${t.about} Body: ${JSON.stringify(t.body.properties)}${t.body.required.length ? `, required ${t.body.required.join(", ")}` : ""}.`;

export function sendTool(types, what = "Everything you do with Coordinator: messages, issues, plans and documents, landing, your slot, repos and their settings, profiles, skills, the throttle, machines.") {
  const listed = types.map(typeLine).join("\n");
  return {
    name: "send",
    description: `${what} One request, typed:\n${listed || "(the hub can't be reached now; try again)"}`,
    // The type is any word, never a fixed list: a type the hub gained since the agent started (catalog lists it) can be
    // sent, and the hub refuses one it doesn't have, naming those it does.
    inputSchema: { type: "object", properties: { type: { type: "string", description: "one of the types listed above, or one catalog lists now" }, body: { type: "object" } }, required: ["type"] },
  };
}

// The one tool, `send`, described in short: each type on one line, its body's fields (? optional) and a few words
// (`short`, by type), so the whole fits where a long description would be cut off.
export function compactTool(types, short, what) {
  const listed = types.map((t) => `- ${t.type}(${Object.keys(t.body.properties).map((k) => (t.body.required.includes(k) ? k : `${k}?`)).join(", ")}): ${short[t.type] ?? t.about}`).join("\n");
  return { ...sendTool(types, what), description: `${what} Each type's body fields in brackets, ? optional:\n${listed}` };
}

// The answer to one MCP message (JSON-RPC), or null for a notification: `describe()` gives the tool, `ask(type, body)`
// runs a request ({ code, stdout, stderr }).
export async function mcpAnswer(msg, { describe, ask }) {
  const { id, method, params } = msg ?? {};
  if (id === undefined) return null;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const error = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (method === "initialize") return reply({ protocolVersion: params?.protocolVersion ?? PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "bus", version: "1.0.0" } });
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: [await describe()] });
  if (method !== "tools/call") return error(-32601, `No method ${method}.`);
  if (params?.name !== "send") return error(-32602, `There's one tool, send; not ${params?.name}.`);
  const r = await ask(params.arguments?.type, params.arguments?.body ?? {});
  const text = [r.stdout?.trim(), r.stderr?.trim()].filter(Boolean).join("\n") || (r.code === 0 ? "Done." : "It failed, saying nothing.");
  return reply({ content: [{ type: "text", text }], isError: r.code !== 0 });
}

// The agent's tool as the hub describes it, read once at start.
async function tool() {
  const r = await ask("tool");
  try {
    return JSON.parse(r.stdout);
  } catch {
    return sendTool([]);
  }
}

// Serves MCP on stdin and stdout for the agent whose launch file is at `path`.
export async function serve(path, input = process.stdin) {
  file = path;
  launch = JSON.parse(readFileSync(file, "utf8"));
  let described = null;
  const describe = async () => (described ??= await tool());
  for await (const line of createInterface({ input })) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    const answer = await mcpAnswer(msg, { describe, ask });
    if (answer) process.stdout.write(`${JSON.stringify(answer)}\n`);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await serve(process.argv[2]);
