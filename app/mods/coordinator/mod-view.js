// What this computer's mod sees, reported to the hub (`coord view add`, kept per computer) so an agent can read it
// there: its copy of the hub's State in brief, and Herdr's own spaces, agents and machines here. Sent as State's
// replication steps, only when it changed, at most once a minute. Reporting never throws.

import { spaces, agents, machines } from "herdr";
import { coordAsIs } from "./install.js";
import { hub } from "./store.js";
import { ownVersion } from "./sync.js";
import { slotOfSpace } from "./slots.js";

const EVERY_MS = 60_000;
let last = { text: null, at: 0 };

// The view as plain data: `held` is State's copy ({ seq, state, behind, at }) and `status` how current it is.
export function viewOf(held, status) {
  const s = held?.state ?? null;
  return {
    hub: hub() ? { machine: hub().machine ?? null, online: hub().online ?? null } : null,
    status,
    state: s ? { seq: held.seq, behind: Boolean(held.behind), kept: Boolean(held.kept), slots: Object.keys(s.slots ?? {}).length, groups: Object.keys(s.groups ?? {}).length, agents: s.agents ?? {} } : null,
    spaces: (spaces() ?? []).map((x) => ({ id: x.id, name: x.name ?? null, machine: x.machine ?? null, folder: x.folder ?? null, status: x.status ?? null, slot: slotOfSpace(x) })),
    agents: (agents() ?? []).map((a) => ({ space: a.space ?? null, status: a.status ?? null, program: a.program ?? null })),
    machines: (machines() ?? []).map((m) => ({ name: m.name ?? null, layout: m.layout ?? null })),
  };
}

export function reportView(held, status) {
  try {
    if (!hub()) return;
    const view = viewOf(held, status);
    const text = JSON.stringify({ ...view, status: { ...view.status, at: null } });
    if (text === last.text || Date.now() - last.at < EVERY_MS) return;
    last = { text, at: Date.now() };
    ownVersion()
      .then((v) => coordAsIs(["view", "add"], { input: JSON.stringify({ ...view, version: v ? `${v.version}-${v.hashes?.mod ?? ""}` : null }) }))
      .catch(() => {});
  } catch {
    // Reporting what it sees never breaks what it shows.
  }
}
