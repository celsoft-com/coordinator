// What the hub's State says, worked out the one way the hub and the mod both use: an issue with each slot's status,
// the issues in order, a slot's record and messages, the user's inbox. Pure: loaded by Node on the hub and by the
// mod, which draws from its own copy of State with it.

export const USER = "user";

// A slot's record: its machine, stage, landing, properties and badges ({} parts when there's none).
export const slotRecordOf = (state, slot) => ({ slot, stage: null, landing: null, properties: [], badges: [], ...(state.slots?.[slot] ?? {}) });

// The issue as it stands, or null: each repo's slot with its status (from its record) and the state they give it.
export function issueOf(state, slug) {
  const kept = state.issues?.[slug];
  if (!kept) return null;
  const { body = "", ...meta } = kept;
  const slots = (meta.repos ?? []).map((repo) => {
    const r = slotRecordOf(state, `${repo}@${slug}`);
    const landed = r.landing?.state === "landed" && !r.landing.more ? r.landing : null;
    // Started: the hub prepared it on a machine agents run on (its record names the machine).
    const status = landed ? "landed" : r.machine ? "working" : "not started";
    return { repo, slot: `${repo}@${slug}`, status, ...(r.machine ? { machine: r.machine } : {}), ...(meta.lead === repo ? { lead: true } : {}), ...(landed ? { landed: { at: landed.at, note: landed.note } } : {}), ...(r.stage ? { stage: r.stage } : {}) };
  });
  // Held from its first slot's start until it closes; open while none has started.
  const st = meta.state === "closed" ? "closed" : slots.some((s) => s.status !== "not started") ? "held" : "open";
  const issue = { slug, title: meta.title, repos: meta.repos ?? [], links: meta.links ?? [], plans: [], leash: "gated", created: meta.created, updated: meta.updated, closed: meta.closed ?? null, ...meta, state: st, slots, body };
  return { ...issue, blocked: (meta.blocked_by ?? []).filter((d) => !landedIssue(state, d)) };
}

const landedIssue = (state, slug) => {
  const i = state.issues?.[slug];
  return i?.state === "closed" && i.closed?.how === "landed";
};

// The open and held issues (all: closed ones too): held first, open ones in their order, then newest.
export function issuesOf(state, { all = false } = {}) {
  const rank = { held: 0, open: 1, closed: 2 };
  const byOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || (a.created ?? "").localeCompare(b.created ?? "");
  return Object.keys(state.issues ?? {})
    .map((slug) => issueOf(state, slug))
    .filter((i) => i && (all || i.state !== "closed"))
    .sort((a, b) => rank[a.state] - rank[b.state] || (a.state === "open" ? byOrder(a, b) : (b.updated ?? "").localeCompare(a.updated ?? "")));
}

// The last `limit` messages, or those to or from one slot. One kept for a slot's next agent that it has since been
// given (no longer waiting) says so: "given".
export function messagesOf(state, { limit = 20, slot = null } = {}) {
  const all = state.messages ?? [];
  const waits = (m) => (state.pending?.[m.to] ?? []).includes(m.at);
  return (slot ? all.filter((m) => m.to === slot || m.from?.slot === slot) : all).slice(-limit).map((m) => (m.state === "queued" && !waits(m) ? { ...m, state: "given" } : m));
}

// Slots with messages waiting for their next agent: { slot: count }.
export const waitingOf = (state) => Object.fromEntries(Object.entries(state.pending ?? {}).filter(([, ats]) => ats.length).map(([slot, ats]) => [slot, ats.length]));

// The user's messages, by the slot that sent them: { slot: { unread, last } } (unread: since the user last saw it).
export function inboxOf(state) {
  const seen = state.seen ?? {};
  const out = {};
  for (const m of (state.messages ?? []).filter((m) => m.to === USER)) {
    const slot = m.from?.slot ?? "";
    const e = (out[slot] ??= { unread: 0, last: null });
    e.last = m;
    if (m.at > (seen[slot] ?? "")) e.unread++;
  }
  return out;
}

// An issue's documents: each record with its name.
export const docsOf = (state, slug) => Object.entries(state.docs?.[slug] ?? {}).map(([name, d]) => ({ name, ...d }));

// The throttles as the hub reports them: the worst level, what's away, ready to come back and asked, overall and by
// machine ("" the hub's own computer).
export function throttleOf(state) {
  const saved = state.throttle ?? {};
  const machines = saved.machines ?? (Object.keys(saved).length ? { "": saved } : {});
  const RANKED = ["ok", "soft", "hard"];
  const each = Object.fromEntries(Object.entries(machines).map(([k, s]) => [k, { level: s.level ?? "ok", away: s.away ?? [], ready: s.ready ?? [], asked: Object.keys(s.asked ?? {}) }]));
  const list = Object.values(each);
  const level = list.reduce((w, x) => (RANKED.indexOf(x.level) > RANKED.indexOf(w) ? x.level : w), "ok");
  return { level, away: list.flatMap((x) => x.away), ready: list.flatMap((x) => x.ready), asked: list.flatMap((x) => x.asked), machines: each };
}
