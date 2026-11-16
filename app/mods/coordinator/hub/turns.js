// When each agent's turns end and begin, from herdr-core's live events (hc events --json): a turn that begins at
// once after the one before ended was started by a message waiting in the agent's queue, never by someone typing
// then. herdr-core's `turn` for a terminal goes up each time its status leaves working, so a turn is known by the
// count it works under. Run by Node on the hub, never loaded by the mod.

export const AT_ONCE_MS = 1500;

export function turnTracker() {
  const seen = new Map();
  const atOnce = new Set();
  const isWorking = (status) => (status?.state ?? status) === "working";
  // A terminal as a snapshot shows it ({ address, turn, status, status_ms }): where it stands, nothing begun.
  function snapshot(t) {
    if (!t?.address || typeof t.turn !== "number") return;
    const working = isWorking(t.status);
    seen.set(t.address, { turn: t.turn, working, endedAt: working ? null : t.status_ms ?? null });
  }
  // Its status now, at `now`: working again within AT_ONCE_MS of its last turn ending began that turn at once.
  function status(address, state, now) {
    const was = seen.get(address);
    if (!was) return;
    const working = isWorking(state);
    if (working && !was.working && was.endedAt !== null && now - was.endedAt < AT_ONCE_MS) atOnce.add(`${address}#${was.turn}`);
    if (working !== was.working) seen.set(address, { ...was, working, endedAt: working ? null : now });
  }
  // One line of hc events --json: a snapshot (at first, and after `missed`), or an event; any other is skipped.
  function line(text, now = Date.now()) {
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      return;
    }
    for (const t of j.terminals ?? j.params?.terminals ?? []) snapshot(t);
    if (j.method !== "event") return;
    const { terminal, type, data } = j.params ?? {};
    if (type === "status") status(terminal, data?.status, now);
    else if (type === "turn" && typeof data?.turn === "number") {
      status(terminal, data.state, now);
      const was = seen.get(terminal);
      if (was) seen.set(terminal, { ...was, turn: data.turn });
    }
  }
  return { line, startedAtOnce: (address, turn) => atOnce.has(`${address}#${turn}`) };
}
