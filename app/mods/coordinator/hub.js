// The hub, as the mod finds and keeps it: the one machine holding everything (issues, messages, settings, the
// user's logins, in ~/<HUB>), which the user chooses in Settings. A machine is a hub while that folder is there,
// so every computer with Herdr finds it the same way. Moved or shut down, its folder is kept as hub.off-<time>
// and comes back if that machine is made the hub again.

import { machines, terminals } from "herdr";
import { sh, machineLabel } from "./machine.js";
import { LABEL, parseJson } from "./shared.js";

const HUB = ".local/state/coordinator/hub";




// A hub's own settings, kept on it.
const DEFAULTS = { development: "~/Development" };


// Each ready machine as { machine, hub: null | { ...its settings } }; unreachable ones are left out.
export async function probeMachines() {
  const ready = machines().filter((m) => m.layout === "ready").map((m) => m.name);
  const probed = await Promise.all(
    ready.map(async (machine) => {
      const r = await sh(machine, `cd "$HOME/${HUB}" 2>/dev/null || exit 9; cat settings.json 2>/dev/null; exit 0`, [], { timeout: 20000 }).catch(() => null);
      if (!r || (r.code !== 0 && r.code !== 9)) return null;
      const kept = parseJson(r.stdout.trim()) ?? {};
      return { machine, hub: r.code === 9 ? null : { development: kept.development ?? DEFAULTS.development, throttle: kept.throttle !== false, machines: Array.isArray(kept.machines) ? kept.machines : [] } };
    }),
  );
  return probed.filter(Boolean);
}

// Changes some of a hub's settings, keeping the rest as they are on the hub.
export async function writeHubSettings(machine, change) {
  const now = await sh(machine, `cat "$HOME/${HUB}/settings.json" 2>/dev/null; exit 0`, [], { timeout: 20000 });
  const text = `${JSON.stringify({ ...(parseJson(now.stdout.trim()) ?? {}), ...change }, null, 2)}\n`;
  const r = await sh(machine, `d="$HOME/${HUB}"; [ -d "$d" ] && printf %s "$1" > "$d/settings.json"`, [text], { timeout: 20000 });
  if (r.code !== 0) throw new Error(`couldn't save ${machineLabel(machine)}'s hub settings: ${r.stderr.trim() || "it isn't a hub"}`);
}

// On: the hub folder made, or the latest one switched off brought back (true). Off: the folder kept, renamed.
export async function switchHub(machine, on) {
  const script = on
    ? `d="$HOME/${HUB}"; [ -d "$d" ] && { echo kept; exit 0; }; last=$(ls -d "$d".off-* 2>/dev/null | tail -n 1); if [ -n "$last" ]; then mv "$last" "$d" && echo kept; else mkdir -p "$d"; fi`
    : `d="$HOME/${HUB}"; [ -d "$d" ] || exit 0; mv "$d" "$d.off-$(date +%Y%m%d-%H%M%S)"`;
  const r = await sh(machine, script);
  if (r.code !== 0) throw new Error(`couldn't switch ${machineLabel(machine)} ${on ? "on" : "off"} as a hub: ${r.stderr.trim()}`);
  // Switched on: whether it holds a hub from before (kept), or starts empty.
  return r.stdout.trim() === "kept";
}

// A hub shut down: its server stopped and its folder switched off (kept, so it comes back whole if chosen again).
export async function shutDownHub(machine) {
  await sh(machine, `command -v hc >/dev/null 2>&1 && hc rm coordinator >/dev/null 2>&1; exit 0`);
  await switchHub(machine, false);
}

// What the hub's server last announced (labels on its coordinator terminal: LABEL.changed, inbox, pending),
// by machine key ("" here): { [key]: labels }.
export function serverLabels() {
  const out = {};
  for (const t of terminals()) {
    if (t.name !== "coordinator") continue;
    const at = String(t.address ?? "");
    out[at.includes("/") ? at.slice(0, at.indexOf("/")) : ""] = t.labels ?? {};
  }
  return out;
}

// When the hub's issues last changed, by machine key.
export const changeStamps = () => Object.fromEntries(Object.entries(serverLabels()).map(([k, l]) => [k, l[LABEL.changed] ?? ""]));
