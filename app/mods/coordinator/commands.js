// The mod's own commands, run as "coordinator.<command>" (a notification's click, herdr-app do), each given to the
// copy of the mod that listens for them (the panel's buttons, there whenever Coordinator's layout is).

import { pairingCode } from "./hub-issues.js";
import { post } from "./notices.js";

// What the panel shows when a hub page asks for a pairing code (State's pairingAsked): a click gets one.
export const PAIRING_ASKED = { title: "Pair a browser", body: "A hub page asks for a code. Click for one.", level: "info", action: { name: "coordinator.pair-browser" } };

// Runs one command.
export function handle(command, cx) {
  if (command === "pair-browser")
    return pairingCode().then(({ code, minutes }) => {
      cx.write_to_clipboard(code);
      post({ title: "Pair this browser", body: `${code} is on the clipboard: paste it on the hub's page. It works once, for ${minutes} minutes.`, level: "info" });
    }, (e) => post({ title: "Couldn't get a pairing code", body: String(e?.message ?? e), level: "error" }));
}
