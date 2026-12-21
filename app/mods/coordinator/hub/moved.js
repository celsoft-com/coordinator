// The hub's address, recorded in its State (`hub.url`) by its server once its API listens. When it differs from the
// one recorded (or none was, from before the hub served at its Tailscale name), everything holding the old one is
// brought onto it: paired browsers are forgotten, since their cookies belong to the old origin, and each machine
// with an agent running rewrites its launch files, which those agents' Ports read at every call. The mod and the
// console bring themselves onto it (install.js). Run by Node on the hub, never loaded by the mod.

import { reach } from "./api.js";
import { forgetBrowsers } from "./pages.js";
import { hubSettings, setHubSettings } from "../worker/hub-settings.js";
import { hubLog } from "../worker/hub-log.js";
import { stepsOn } from "../worker/steps.js";

// { url, moved: false } when nothing moved; else { url, was, moved: { machine: { rewritten } | { error } } }.
export async function checkAddress() {
  const url = reach()?.url ?? null;
  const was = hubSettings().url ?? null;
  if (!url || url === was) return { url, moved: false };
  setHubSettings({ url });
  forgetBrowsers();
  const machines = [...new Set(Object.values(hubLog().state().agents ?? {}).map((a) => a.machine ?? ""))];
  const moved = {};
  for (const m of machines) {
    try {
      moved[m] = await stepsOn(m).launchUrl({ url });
    } catch (e) {
      moved[m] = { error: e.message };
    }
  }
  return { url, was, moved };
}
