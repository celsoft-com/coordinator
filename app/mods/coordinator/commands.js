// The mod's own commands, run as "coordinator.<command>" (a notification's click, herdr-app do), each given to the
// copy of the mod that listens for them (the panel's buttons, there whenever Coordinator's layout is).

import { notify, shared, setShared } from "herdr";

// The code for pairing the user's browser, kept while it's good, for copy-pairing.
export const PAIRING = "coordinator.pairing";
export const keepPairing = (code) => setShared(PAIRING, code ?? null);

// Runs one command.
export function handle(command, cx) {
  if (command === "copy-pairing") {
    const code = shared(PAIRING);
    if (!code) return;
    cx.write_to_clipboard(code);
    notify({ title: "Copied", body: `${code} is on the clipboard: paste it on the hub's page.`, level: "info" });
  }
}
