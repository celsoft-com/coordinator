// When each agent's turns end and begin, from herdr-core's live events (hc events): a turn that begins at once
// after the one before ended was started by a message waiting in the agent's queue, never by someone typing then.
// Run by Node on the hub, never loaded by the mod.

export const AT_ONCE_MS = 1500;

export function turnTracker() {
  const seen = new Map();
  const atOnce = new Set();
  // One terminal as an event shows it ({ address, turn, status, status_ms }), at `now` when it has no status time.
  function update(t, now = Date.now()) {
    if (!t?.address || typeof t.turn !== "number") return;
    const working = (t.status?.state ?? t.status) === "working";
    const at = t.status_ms ?? now;
    const was = seen.get(t.address);
    if (was && working && t.turn > was.turn && (was.working || (was.endedAt !== null && at - was.endedAt < AT_ONCE_MS))) atOnce.add(`${t.address}#${t.turn}`);
    seen.set(t.address, { turn: t.turn, working, endedAt: working ? null : was?.working ? at : was?.endedAt ?? at });
  }
  return { update, startedAtOnce: (address, turn) => atOnce.has(`${address}#${turn}`) };
}
