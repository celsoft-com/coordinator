// Opens a folder in Zed on this computer: a local one directly, one on another machine over SSH, through the same
// target herdr-core reaches that machine by, so Zed edits it there.

import { hc } from "herdr";
import { sh } from "./machine.js";

// Zed's own command: on PATH once its Install CLI has run, else the one inside the app, which Install CLI links to.
const OPEN = `command -v zed >/dev/null 2>&1 && exec zed "$1"
for app in /Applications/Zed.app "$HOME/Applications/Zed.app"; do
  [ -x "$app/Contents/MacOS/cli" ] && exec "$app/Contents/MacOS/cli" "$1"
done
echo "Zed isn't installed on this computer (zed.dev)." >&2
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
  const r = await sh(null, OPEN, [target]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Zed didn't open (${r.code}).`);
}
