// The hub's command on groups (coord.js main).

import { parseSlot, slotGroupOf } from "../shared/shared.js";
import * as groups from "../worker/groups.js";
import { hubLog } from "../worker/hub-log.js";
import { handlersFor } from "../worker/profiles.js";
import { changeFeature } from "../worker/records.js";
import { USAGE, fail, failed, flags, me, print } from "../worker/run.js";
import { attempt } from "../worker/server-link.js";
import { followGoal, handOver } from "./feature-runbook.js";
import { say } from "./sending.js";

function printGroup(g, json) {
  if (json) return print(JSON.stringify(g, null, 2));
  print(`${g.name}${g.name !== g.id ? ` (${g.id})` : ""}: ${g.repos.length} repo${g.repos.length === 1 ? "" : "s"}${g.lead ? `, led by ${g.lead}` : ", no lead"}`);
  for (const s of g.slots) print(`  ${s.slot}: ${s.status}${s.machine ? ` on ${s.machine}` : ""}${s.branch ? `, branch ${s.branch}` : ""}${s.issue ? `, on ${s.issue}` : ""}${s.lead ? ", leads" : ""}`);
  for (const i of g.issues) print(`  issue ${i.slug} (${i.state}): ${i.title}`);
}

async function group(args) {
  const [sub, ...rest] = args;
  const f = flags(rest);
  // `name`: the group by its id or its name.
  const [name, repo] = f.rest;
  const user = { name: "the user" };
  try {
    if (sub === "ls") {
      const g = flags(args);
      const found = groups.list({ live: !g.all });
      if (g.json) return print(JSON.stringify(found, null, 2));
      for (const x of found) print(`${x.id}\t${x.name}\t${x.lead ?? "no lead"}\t${x.slots.map((s) => `${s.repo}: ${s.status}`).join(", ")}`);
    } else if (sub === "new") {
      printGroup(groups.create({ name, color: f.color && f.color !== "none" ? f.color : null, icon: f.icon && f.icon !== "none" ? f.icon : null }), f.json);
    } else if (sub === "edit") {
      // Renamed (--name), its icon's color changed (--color, a color's key, or none) or its icon (--icon, an icon's
      // key, or none); its id and slots stay.
      printGroup(groups.edit(name, { ...(f.name !== undefined ? { name: f.name } : {}), ...(f.color !== undefined ? { color: f.color === "none" ? null : f.color } : {}), ...(f.icon !== undefined ? { icon: f.icon === "none" ? null : f.icon } : {}) }), f.json);
    } else if (sub === "order") {
      const order = groups.reorder(name, repo ?? null);
      print(f.json ? JSON.stringify({ order }) : order.join(", "));
    } else if (sub === "rm") {
      const gone = groups.remove(name);
      print(f.json ? JSON.stringify(gone) : `Removed ${gone.name}.`);
    } else if (sub === "move") {
      // A slot (`name`) moved into the group `repo` names, by the user or an agent. Only a slot that led the group it left
      // is told (it leads no more); the rest read `group` when they need to, and its next start's brief names it.
      const r = groups.moveSlot(name, repo);
      if (r.led) await attempt("send", { from: user, to: r.slot, message: `You no longer lead the group ${r.from.name}: you're in ${r.to.name} now.${handlersFor(r.slot, "lead_cleared")}` });
      printGroup(r.to, f.json);
    } else if (sub === "lead") {
      // The lead, or none: only the slot made lead and the one that no longer leads are told; the rest read `group`
      // when they need to.
      const { group: g, was } = groups.setLead(name, !repo || repo === "none" ? null : repo);
      if (was && was !== g.lead) await attempt("send", { from: user, to: was, message: `You no longer lead the group ${g.name}.${handlersFor(was, "lead_cleared")}` });
      if (g.lead && g.lead !== was) {
        const p = parseSlot(g.lead);
        await attempt("send", { from: user, to: g.lead, message: `${groups.leadBrief(p.group, p.repo)}${handlersFor(g.lead, "lead_given")}` });
        // Its lead Runbooks put next, and the Step it's on handed over.
        changeFeature(g.lead, "runbook", { event: "lead" }, null);
        followGoal(g.lead);
        await handOver(g.lead, { send: say });
      }
      printGroup(g, f.json);
    } else {
      const g = flags(args);
      const named = g.rest[0] ?? (me().slot ? slotGroupOf(hubLog().state(), me().slot) : null);
      if (!named) fail(USAGE, 2);
      printGroup(groups.show(named), g.json);
    }
  } catch (e) {
    failed(e);
  }
}

export default { group };
