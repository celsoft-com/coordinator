// GitHub on a hub, through gh: cloning private repos, pushing agents' branches
// (gh is git's sign-in over HTTPS once set up), and opening and watching PRs.
// Connecting runs gh's own sign-in there in a terminal Herdr peeks at: a code
// to enter on github.com/login/device from any device, then gh sets git up to
// use it. The token stays in gh's own store on that machine; Coordinator never
// sees or keeps it.

import { hc, run, terminals, notify, exec, window } from "herdr";
import { userShell, machineLabel } from "./machine.js";

const LOGIN = `[ -n "$1" ] && PATH="$1:$PATH" && export PATH
echo "Connecting GitHub on this machine for Coordinator, through gh."
echo "Coordinator copies the code below and opens github.com/login/device on your computer; paste it there."
echo
# No browser here: the person is at their own computer, where Coordinator opens the page.
GH_BROWSER=true gh auth login --hostname github.com --git-protocol https --web && gh auth setup-git --hostname github.com && {
  echo; echo "Connected: $(gh api user -q .login 2>/dev/null). You can close this."
} || { echo; echo "Not connected. Close this and try again from Coordinator's Settings."; }
read -r _`;

const TRIES = 20; // a quarter second each: Herdr learns of a new terminal on another machine shortly after it starts

// Shows the terminal once Herdr knows it; one that ended first is reported with what it printed.
function peekWhenKnown(cx, address, tries = TRIES) {
  const t = terminals().find((x) => x.address === address);
  if (t && t.state === "live") {
    run("terminal.peek", { terminal: address });
    return handOver(cx, address);
  }
  if (t || tries === 0)
    return cx.spawn(async () => {
      const out = (await hc(["read", address]).catch(() => null))?.stdout?.trim();
      notify({ title: "GitHub's sign-in didn't stay open", body: out ? out.split("\n").slice(-4).join("\n") : `${address} ended or never showed.`, level: "error" });
    });
  cx.timer.after(250, (cx) => peekWhenKnown(cx, address, tries - 1));
}

const DEVICE = "https://github.com/login/device";

// Once gh prints its one-time code: the code on the person's clipboard and GitHub's device page open in
// their browser, both on their own computer (exec without a machine runs here).
function handOver(cx, address, tries = 120) {
  cx.spawn(async (cx) => {
    const text = (await hc(["read", address]).catch(() => null))?.stdout ?? "";
    const code = text.match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1];
    if (!code) {
      if (tries > 0 && terminals().some((x) => x.address === address && x.state === "live")) cx.timer.after(500, (cx) => handOver(cx, address, tries - 1));
      return;
    }
    cx.write_to_clipboard(code);
    const opener = window()?.platform === "macos" ? "open" : window()?.platform === "windows" ? "explorer.exe" : "xdg-open";
    await exec(opener, [DEVICE]).catch(() => null);
    notify({ title: `GitHub code ${code} copied`, body: `Paste it at ${DEVICE}, open in your browser, then approve. Press Enter in the sign-in terminal if it asks.`, level: "info" });
  });
}

// Opens gh's sign-in on the machine in a terminal shown over the current tab, once Herdr sees it.
export function connectGitHub(machine, cx) {
  cx.spawn(async (cx) => {
    try {
      const { path } = await userShell(machine);
      const r = await hc(["run", "--bg", "--no-parent", "--no-notify", ...(machine ? ["--on", machine] : []), "--", "sh", "-c", LOGIN, "sh", path]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim());
      let address;
      try {
        address = JSON.parse(r.stdout).address;
      } catch {
        address = r.stdout.trim().split(/\s+/).pop();
      }
      peekWhenKnown(cx, address);
    } catch (e) {
      notify({ title: `Couldn't open GitHub's sign-in on ${machineLabel(machine)}`, body: String(e?.message ?? e), level: "error" });
    }
  });
}
