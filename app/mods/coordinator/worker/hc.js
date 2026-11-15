// herdr-core's hc on a hub: found on PATH or where Herdr installs it, and run. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export const HC = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local/bin")].map((d) => join(d, "hc")).find(existsSync) ?? "hc";

// hc's output; throws when it fails.
export const hc = (...args) => execFileSync(HC, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
