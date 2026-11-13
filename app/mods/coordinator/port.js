#!/usr/bin/env node
// The Port: an agent's one MCP server, `bus`, over stdio, with one tool, `send(type, body)`, which asks the hub as
// this agent's slot (bus.js). It reads the hub's address and the agent's token from the slot's launch file (start.js,
// mode 600), named as its one argument, so the token is never on a command line or in an environment.
// Run by Node on the agent's machine, never loaded by the mod.

import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const PROTOCOL = "2025-06-18";
let launch = null;

async function ask(type, body) {
  if (!launch.hub?.url) return { code: 1, stdout: "", stderr: "This agent has no hub to reach: the hub's API isn't set up." };
  try {
    const res = await fetch(`${launch.hub.url}/bus`, { method: "POST", headers: { authorization: `Bearer ${launch.token}`, "content-type": "application/json" }, body: JSON.stringify({ type, body }) });
    if (res.status === 401) return { code: 1, stdout: "", stderr: "The hub doesn't know this agent's token: a newer agent took this slot." };
    if (res.status === 503) return { code: 1, stdout: "", stderr: "The hub is restarting on new code; try again in a moment." };
    return await res.json();
  } catch (e) {
    return { code: 1, stdout: "", stderr: `Couldn't reach the hub at ${launch.hub.url}: ${e?.message ?? e}` };
  }
}

// The tool, described with the hub's catalog of types, read once at start.
async function tool() {
  const r = await ask("catalog");
  let types = [];
  try {
    types = JSON.parse(r.stdout);
  } catch {}
  const listed = types.map((t) => `- ${t.type}: ${t.about} Body: ${JSON.stringify(t.body.properties)}${t.body.required.length ? `, required ${t.body.required.join(", ")}` : ""}.`).join("\n");
  return {
    name: "send",
    description: `Everything you do with Coordinator: messages, issues, plans and documents, landing, your slot, repos and their settings, profiles, skills, the throttle, machines. One request, typed:\n${listed || "(the hub can't be reached now; try again)"}`,
    inputSchema: { type: "object", properties: { type: { type: "string", enum: types.length ? types.map((t) => t.type) : undefined }, body: { type: "object" } }, required: ["type"] },
  };
}

const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
const error = (id, code, message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`);

// Serves MCP on stdin and stdout for the agent whose launch file is at `file`.
export async function serve(file, input = process.stdin) {
  launch = JSON.parse(readFileSync(file, "utf8"));
  let described = null;
  for await (const line of createInterface({ input })) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    const { id, method, params } = msg;
    if (id === undefined) continue;
    if (method === "initialize") reply(id, { protocolVersion: params?.protocolVersion ?? PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "bus", version: "1.0.0" } });
    else if (method === "ping") reply(id, {});
    else if (method === "tools/list") reply(id, { tools: [(described ??= await tool())] });
    else if (method !== "tools/call") error(id, -32601, `No method ${method}.`);
    else if (params?.name !== "send") error(id, -32602, `There's one tool, send; not ${params?.name}.`);
    else {
      const r = await ask(params.arguments?.type, params.arguments?.body ?? {});
      const text = [r.stdout?.trim(), r.stderr?.trim()].filter(Boolean).join("\n") || (r.code === 0 ? "Done." : "It failed, saying nothing.");
      reply(id, { content: [{ type: "text", text }], isError: r.code !== 0 });
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await serve(process.argv[2]);
