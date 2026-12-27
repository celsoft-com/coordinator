// A Stuck Checkout (State's `stuck`: a repo's main checkout the hub couldn't fast-forward after a landing) handed to a
// slot, once, in a process of its own (`coord landings rescue <key>`, which land.js keepCurrent starts while the record
// has no issue): an issue opened in its repo and started in a new slot on the checkout's machine, in the group its
// landing slot worked in when that group has a lead, else a loose slot, with the Runbooks bound to `rescue`
// (Coordinator's rescue Runbook tells its lead, else the user, and has its agent sort it out). When uncommitted files
// keep it behind, they're moved into that slot's branch first (steps.js rescue), never while one changed in the last
// half hour, and the checkout fast-forwarded; any other cause is the slot's task with nothing moved, unless it's over by
// then (origin couldn't be fetched, say), when the record is let go and nothing opened. A start that
// fails is told to its lead, else the user.
// Run by Node on the hub, never loaded by the mod.

import { basename } from "node:path";
import { DEFAULT_GROUP } from "../shared/shared.js";
import { stepsOn } from "../worker/steps.js";
import { hubLog } from "../worker/hub-log.js";
import * as repoList from "../worker/repo-list.js";
import * as issues from "../worker/issues.js";
import { placeSlot, startIssue } from "./work.js";

// How long a checkout's uncommitted files must have stayed unchanged before they're moved (COORD_RESCUE_QUIET_MS:
// tests shorten it).
const quiet = () => Number(process.env.COORD_RESCUE_QUIET_MS ?? 30 * 60_000);

const stamp = (d) => d.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");

// Says what happened: { slot, issue, moved, said }, { recent }, { changed }, or null when there's nothing to do (the
// record gone, an issue opened for it already, or its repo off the hub's list).
export async function rescue(key, { kept, admit, say }) {
  const s = hubLog().state().stuck?.[key];
  if (!s || s.issue) return null;
  const repo = basename(s.checkout);
  if (!repoList.byName(repo)) return null;
  const machine = s.machine ?? hubLog().state().hub?.self ?? "";
  const where = machine ? ` on ${machine}` : "";
  const slug = `main-checkout-${stamp(new Date())}`;
  const steps = stepsOn(machine || null);
  const r = await steps.rescue({ checkout: s.checkout, base: s.base, branch: slug, quiet: quiet() });
  if (r.recent) return { recent: true };
  if (r.changed) return { changed: r.changed };
  const moved = r.moved ?? [];
  // With nothing to move, tried again first: what kept it behind may be over, such as origin out of reach a moment.
  const why = moved.length ? s.why : await steps.fastForward({ checkout: s.checkout, base: s.base });
  if (!why) {
    hubLog().append({ type: "watch.put", kind: "stuck", key, value: null });
    return null;
  }
  const body = [
    `The hub couldn't bring the main checkout ${s.checkout}${where} up to origin/${s.base}${s.slot ? ` after ${s.slot} landed` : ""}: ${why}.`,
    moved.length
      ? `Its uncommitted files were moved out of it, unchanged, and committed on this slot's branch ${slug} (${r.commit.slice(0, 7)}, from the checkout's own commit), then the checkout was restored and brought up to date: ${moved.join(", ")}.`
      : "Nothing was moved: the main checkout is as it was, still retried each minute.",
    "Figure out what to do with what's there: land what's worth keeping, hand it to the issue it belongs to, or drop it, asking the user what only they can decide.",
    "Tests: the work kept lands, or what's dropped is gone, and the main checkout is current.",
  ].join("\n\n");
  const id = hubLog().locked(() => {
    if (hubLog().state().stuck?.[key]?.issue) return null;
    const made = issues.create({ slug, title: `Main checkout of ${repo}${where} left behind`, body, repos: [repo], type: "task" }).id;
    hubLog().append({ type: "watch.put", kind: "stuck", key, value: { ...hubLog().state().stuck[key], issue: made } });
    return made;
  });
  if (!id) return null;
  if (moved.length && !(await steps.fastForward({ checkout: s.checkout, base: s.base }))) hubLog().append({ type: "watch.put", kind: "stuck", key, value: null });
  const group = s.group && hubLog().state().groups?.[s.group]?.lead ? s.group : null;
  const lead = group ? hubLog().state().groups[group].lead : null;
  const slot = placeSlot(repo, group ?? DEFAULT_GROUP, slug);
  let said;
  try {
    said = await startIssue(id, { slot, on: machine, kept, admit, event: "rescue" });
  } catch (e) {
    said = `The main checkout ${s.checkout}${where} was left behind (${why}), so ${id} was opened${moved.length ? ` and its uncommitted files moved to ${slot}'s branch` : ""}, but ${slot} didn't start: ${e.message}`;
    await say(lead ?? "user", said);
  }
  return { slot, issue: id, moved, said };
}
