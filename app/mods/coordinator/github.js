// GitHub on a hub, through gh: cloning private repos, pushing agents' branches
// (gh is git's sign-in over HTTPS once set up), and opening and watching PRs.
// Connecting runs gh's own sign-in there in a terminal Herdr peeks at: a code
// to enter on github.com/login/device from any device, then gh sets git up to
// use it. The token stays in gh's own store on that machine; Coordinator never
// sees or keeps it.

import { hc, run, terminals, notify } from "herdr";
import { userShell } from "./machine.js";

const LOGIN = `[ -n "$1" ] && PATH="$1:$PATH" && export PATH
echo "Connecting GitHub on this machine for Coordinator, through gh."
echo
gh auth login --hostname github.com --git-protocol https --web && gh auth setup-git --hostname github.com && {
  echo; echo "Connected: $(gh api user -q .login 2>/dev/null). You can close this."
} || { echo; echo "Not connected. Close this and try again from Coordinator's Settings."; }
read -r _`;

const TRIES = 20; // a quarter second each: Herdr learns of a new terminal on another machine shortly after it starts

// Shows the terminal once Herdr knows it; one that ended first is reported with what it printed.
function peekWhenKnown(cx, address, tries = TRIES) {
  const t = terminals().find((x) => x.address === address);
  if (t && t.state === "live") return run("terminal.peek", { terminal: address });
  if (t || tries === 0)
    return cx.spawn(async () => {
      const out = (await hc(["read", address]).catch(() => null))?.stdout?.trim();
      notify({ title: "GitHub's sign-in didn't stay open", body: out ? out.split("\n").slice(-4).join("\n") : `${address} ended or never showed.`, level: "error" });
    });
  cx.timer.after(250, (cx) => peekWhenKnown(cx, address, tries - 1));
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
      notify({ title: `Couldn't open GitHub's sign-in on ${machine ?? "this computer"}`, body: String(e?.message ?? e), level: "error" });
    }
  });
}
