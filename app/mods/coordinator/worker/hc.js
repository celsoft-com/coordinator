// herdr-core's hc on a hub: found on PATH or where Herdr installs it, and run. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export const HC = () => [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local/bin")].map((d) => join(d, "hc")).find(existsSync) ?? "hc";

// hc's output; throws when it fails.
export const hc = (...args) => execFileSync(HC(), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// One request to herdr-core's API (hc connect), its result; throws with herdr-core's own `kind` when it refuses.
export function api(method, params) {
  const out = execFileSync(HC(), ["connect"], { encoding: "utf8", input: `${JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })}\n`, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024, timeout: 60_000 });
  const answer = out.split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 1);
  if (!answer) throw new Error(`herdr-core gave no answer to ${method}.`);
  if (answer.error) throw Object.assign(new Error(`${method}: ${answer.error.message}`), { kind: answer.error.data?.kind ?? null });
  return answer.result;
}
