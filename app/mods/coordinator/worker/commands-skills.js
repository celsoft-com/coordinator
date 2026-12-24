// The skills command: the hub's installs, and one applied on this machine (coord.js main).

import { USAGE, fail, failed, print } from "./run.js";

async function skills(args) {
  const skills = await import("./skills.js");
  const [sub, arg] = args.filter((a) => a !== "--json");
  try {
    if (!sub) print(JSON.stringify(skills.view(), null, 2));
    else if (sub === "add") print(JSON.stringify(skills.add(arg), null, 2));
    else if (sub === "rm") print(JSON.stringify(skills.remove(arg), null, 2));
    else if (sub === "sync") await skills.sync(arg ? Number(arg) : undefined);
    else if (sub === "sync-soon") skills.syncSoon();
    else if (sub === "install-here") skills.installHere(JSON.parse(arg));
    else if (sub === "uninstall-here") skills.uninstallHere(JSON.parse(arg));
    else if (sub === "uninstall-everywhere") await skills.uninstallEverywhere(JSON.parse(arg));
    else if (sub === "groups") print(JSON.stringify(skills.groups().map((g) => ({ name: g.name, title: g.title, kind: g.kind, skills: g.skills.map((k) => k.name) })), null, 2));
    else fail(USAGE, 2);
  } catch (e) {
    failed(e);
  }
}

export default { skills };
