// Opens a folder in Zed on this computer: a local one directly, one on another machine over SSH, through the same
// target herdr-core reaches that machine by, so Zed edits it there.

import { hc } from "herdr";
import { sh } from "./machine.js";

// The zed command when Zed's CLI is installed; else, for a local folder, the app itself.
const OPEN = `command -v zed >/dev/null 2>&1 && exec zed "$1"
[ "$2" = local ] && [ -d /Applications/Zed.app ] && exec open -a Zed "$1"
echo "Zed's command isn't installed: in Zed, choose Install CLI from the Zed menu." >&2
exit 3`;

// What Zed opens for a folder on a machine (null: this computer): the folder, or ssh://<target><folder>.
export async function zedTarget(machine, folder) {
  if (!machine) return folder;
  const r = await hc(["machine", "ls", "--json"]);
  const m = JSON.parse(r.stdout || "{}").machines?.find((x) => x.name === machine);
  if (!m) throw new Error(`herdr-core doesn't know ${machine}.`);
  if (m.via) throw new Error(`${machine} is reached through a command, not SSH, so Zed can't open it.`);
  return `ssh://${m.target}${folder.startsWith("/") ? "" : "/"}${folder}`;
}

export async function openInZed(machine, folder) {
  const target = await zedTarget(machine, folder);
  const r = await sh(null, OPEN, [target, machine ? "remote" : "local"]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Zed didn't open (${r.code}).`);
}
