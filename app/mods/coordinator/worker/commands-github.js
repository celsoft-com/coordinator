// GitHub's command: the accounts of the hub and of each machine (coord.js main).

import { existsSync } from "node:fs";
import { HUB } from "./issues.js";
import * as repoSettings from "./repo-settings.js";
import { fail, failed, flags, io, print } from "./run.js";
import { call } from "./server-link.js";

// GitHub by org on this hub: gh's accounts, and which acts for each org with its commit name, email and SSH.
async function github(args) {
  const accounts = await import("./accounts.js");
  const f = flags(args);
  const [sub, org] = f.rest;
  // The development folder: the hub's setting, or on a machine the one the hub hands over (--dev).
  const dev = f.dev || ((await import("./hub-settings.js")).hubSettings().development ?? "~/Development");
  try {
    if (sub === "set") {
      const r = accounts.setOrg(org, f.forget ? null : { login: f.login, name: f.name, email: f.email, ssh: f.ssh });
      accounts.recordGithub(dev);
      print(f.json ? JSON.stringify(r) : `Set ${org}.`);
    } else if (sub === "accounts") {
      const r = accounts.signedIn();
      print(f.json ? JSON.stringify(r) : r.accounts.map((a) => `${a.login}${a.active ? " (active)" : ""}${r.received.includes(a.login) ? ", from the app" : ""}`).join("\n") || "No accounts.");
    } else if (sub === "sign-in") {
      const r = await call("githubSignIn", { login: f.login ?? null });
      print(f.json ? JSON.stringify(r) : `Paste ${r.code} at ${r.url}, then approve.`);
    } else if (sub === "receive") {
      const r = accounts.receive(org, io().input(), dev);
      print(f.json ? JSON.stringify(r) : `Signed in as ${r.login}.`);
    } else if (sub === "orgs-receive") {
      const r = accounts.receiveOrgs(io().input(), dev);
      print(f.json ? JSON.stringify(r) : `Orgs: ${r.orgs.join(", ") || "none"}.`);
    } else if (sub === "give") {
      // On the hub: its accounts given to one machine (named), else every machine agents run on but its own.
      if (!existsSync(HUB)) fail("This machine isn't the hub.", 6);
      const machines = await import("./machines.js");
      const names = org ? [org] : machines.agentMachines().filter((m) => !machines.isSelf(m));
      const r = await accounts.giveAll(names, machines.coordOn, dev);
      print(f.json ? JSON.stringify(r) : Object.entries(r).map(([m, x]) => `${m}: ${x.error ?? Object.entries(x.accounts).map(([l, a]) => `${l} ${a.state}`).join(", ")}`).join("\n") || "No machines to give to.");
    } else if (sub === "given") {
      print(JSON.stringify(accounts.givenOut()));
    } else if (sub === "forget") {
      const r = accounts.forget(org);
      if (existsSync(HUB)) accounts.recordGithub(dev);
      print(f.json ? JSON.stringify(r) : `Signed out ${r.login}.`);
    } else if (sub === "clone") {
      const to = accounts.clone(org, dev);
      print(f.json ? JSON.stringify({ checkout: to }) : `Cloned into ${to}.`);
    } else if (sub === "apply") {
      const r = accounts.apply(repoSettings.checkoutOf(org).checkout, dev);
      print(f.json ? JSON.stringify(r) : r.length ? `Set ${r.join(", ")}.` : "Nothing missing.");
    } else {
      const r = { accounts: accounts.ghAccounts(), orgs: accounts.orgs(dev) };
      if (f.json) print(JSON.stringify(r, null, 2));
      else for (const [o, v] of Object.entries(r.orgs)) print(`${o}\t${v.login ?? "-"}\t${v.email ?? "-"}\t${v.from}`);
    }
  } catch (e) {
    failed(e);
  }
}

export default { github };
