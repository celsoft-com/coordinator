// The hub's commands on Features' data (shared/features.js), and the bus's catalog (coord.js main).

import { STORE, featureOf, recordsOf, refusedFor } from "../shared/features.js";
import { runHere } from "../worker/coord.js";
import { hubLog } from "../worker/hub-log.js";
import { liveRoot, versionFile } from "../worker/install-code.js";
import { typeLine } from "../worker/port.js";
import { changeFeature, recordOf } from "../worker/records.js";
import { fail, failed, flags, io, me, print } from "../worker/run.js";
import { attempt } from "../worker/server-link.js";
import * as bus from "./bus.js";
import { actionOf, answeredOf, changedOf, recordsOfHub } from "./features.js";
import { sendWaking } from "./sending.js";

// A Feature's data on its record (shared/features.js: a slot, or a group by its id or name) changed by --change, its
// JSON; the user's for any record its Feature lets them, an agent's as its Feature's writers say. Anyone but the
// record's owner changing it may be told to that owner, as the Feature says: a slot's agent, or the user, of a group
// an agent changed. Prints the Feature's data after it. With --action, one of its hub side's actions
// (hub/features.js) run for the record instead, its input JSON on stdin, printing what it did.
async function feature(args) {
  const f = flags(args);
  const [name, ref = me().slot] = f.rest;
  if (!name || !ref) fail("coord feature <name> <repo@group | group> --change <json> | --action <action>", 2);
  // A Feature's data on the record `at` names changed by `by` (an agent's slot, or null for the user), told as the
  // Feature says when anyone but its record's owner changed it: its data after.
  const changed = async (feature, change, by, at = ref) => told(feature, change, by, changeFeature(at, feature, change, by));
  // What follows a Feature's change made (changeFeature's answer): told, and its hub side's `changed` run.
  const told = async (feature, change, by, { before, after, key, owner, changed: done }) => {
    if (!done) return after;
    const records = recordsOf(featureOf(feature));
    const to = records === "slots" ? (by === owner ? null : key) : by ? "user" : null;
    const said = to && featureOf(feature).tell?.(change, before, after, { key, record: hubLog().state()[STORE[records]][key], by });
    if (said) await attempt("send", { from: by ? me() : { name: "coordinator" }, to, message: said });
    const heard = changedOf(feature);
    if (heard) await heard(key, change, before, after, { state: hubLog().state(), by, change: (feature, change, at = ref) => changed(feature, change, by, at), send: (to, message, { step, given } = {}) => attempt("send", { from: by ? me() : { name: "the user" }, to, message, step, given }), message: (to, message, { step, given } = {}) => sendWaking({ from: by ? me() : { name: "the user" }, to, message, step, given }), tell: (to, message) => attempt("send", { from: { name: "coordinator" }, to, message }) });
    // As it is once its hub side has run, which may have changed it again.
    return hubLog().state()[STORE[records]]?.[key]?.plugins?.[feature] ?? after;
  };
  if (f.action) {
    try {
      const action = actionOf(name, f.action);
      if (!action) fail(`There's no action ${f.action} of the Feature ${name}.`, 2);
      const { key, owner, records } = recordOf(recordsOfHub(name, f.action), ref);
      const no = refusedFor(action.writers, io().as(), owner, `run ${name}'s ${f.action}`, records);
      if (no) fail(no, 2);
      // What it changes of Features' data (its record's, or another's `at` names) goes the way --change does, as
      // whoever runs it; `bus` runs a bus type as a slot, as that slot's agent would, answering { code, stdout, stderr }.
      const ctx = {
        change: (feature, change, at = ref) => changed(feature, change, io().as(), at),
        // Several changes ({ feature, change, at? }), each on a record of its own, made together or none: each checked
        // against State before any is written, with no other process's change between; then each told as one is.
        changes: async (list) => {
          const made = hubLog().locked(() => {
            for (const c of list) changeFeature(c.at ?? ref, c.feature, c.change, io().as(), { dry: true });
            return list.map((c) => changeFeature(c.at ?? ref, c.feature, c.change, io().as()));
          });
          const out = [];
          for (const [i, c] of list.entries()) out.push(await told(c.feature, c.change, io().as(), made[i]));
          return out;
        },
        send: (to, message) => attempt("send", { from: io().as() ? me() : { name: "the user" }, to, message }),
        message: (to, message) => sendWaking({ from: io().as() ? me() : { name: "the user" }, to, message }),
        tell: (to, message, { step, given } = {}) => sendWaking({ from: { name: "coordinator" }, to, message, step, given }),
        bus: (slot, type, body, issue) => bus.handle(slot, type, body, (a, env, input) => runHere(a, { as: env.COORD_AS_SLOT, input, methods: io().methods }), issue, { runbook: true }),
        by: io().as(),
      };
      print(JSON.stringify(await action.run(key, JSON.parse(io().input() || "{}"), ctx), null, 2));
    } catch (e) {
      failed(e);
    }
  } else {
    let change;
    try {
      change = JSON.parse(f.change ?? "{}");
    } catch {
      fail("--change is the change as JSON.", 2);
    }
    try {
      const f = featureOf(name);
      const key = f && recordOf(recordsOf(f), ref).key;
      const before = f && hubLog().state()[STORE[recordsOf(f)]]?.[key]?.plugins?.[name];
      const after = await changed(name, change, io().as());
      const state = hubLog().state();
      const answer = f.answer ? f.answer(after, { state, key, by: io().as(), change, before }) : after;
      print(typeof answer === "string" ? answer : JSON.stringify(answer, null, 2));
      answeredOf(name)?.(key, { state, by: io().as() });
    } catch (e) {
      failed(e);
    }
  }
}

// Every bus type as it is now (an agent's, or with --user the console's), or one's.
async function catalog(args) {
  const f = flags(args);
  // --runbook: an Action Step's, the agent's types and those only a Runbook runs (land).
  const all = bus.catalog(f.user ? bus.USER_TYPES : f.runbook ? { ...bus.TYPES, ...bus.RUNBOOK_TYPES } : bus.TYPES);
  const chosen = f.rest[0] ? all.filter((t) => t.type === f.rest[0]) : all;
  if (!chosen.length) fail(`There's no type ${f.rest[0]}; there are ${all.map((t) => t.type).join(", ")}.`, 2);
  // Led by the version running now, so an agent can tell whether what it was given at its start is older.
  print(f.json ? JSON.stringify(chosen, null, 2) : [`Coordinator version ${versionFile(liveRoot()).version}`, ...chosen.map(typeLine)].join("\n"));
}

export default { feature, catalog };
