// What the hub's State says, worked out the one way the hub and the mod both use: an issue with each slot's status,
// the issues in order, a slot's record and messages, the user's inbox. Pure: loaded by Node on the hub and by the
// mod, which draws from its own copy of State with it.

import { onFor, PRIORITY, GITHUB_SCOPES } from "./shared.js";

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
    // Working while its agent runs (the hub reads it from herdr-core); stopped once started (the hub prepared it on a
    // machine, which its record names) with no agent running, or failed when its last start ended before Claude came
    // up there; else not started.
    const failed = !landed && r.machine && r.failed ? r.failed : null;
    const status = landed ? "landed" : state.agents?.[`${repo}@${slug}`] ? "working" : failed ? "failed" : r.machine ? "stopped" : "not started";
    return { repo, slot: `${repo}@${slug}`, status, ...(r.machine ? { machine: r.machine } : {}), ...(meta.lead === repo ? { lead: true } : {}), ...(landed ? { landed: { at: landed.at, note: landed.note } } : {}), ...(r.stage ? { stage: r.stage } : {}), ...(failed && status === "failed" ? { failed } : {}) };
  });
  // Held from its first slot's start until it closes; open while none has started.
  const st = meta.state === "closed" ? "closed" : slots.some((s) => s.status !== "not started") ? "held" : "open";
  const issue = { slug, title: meta.title, repos: meta.repos ?? [], links: meta.links ?? [], plans: [], leash: "gated", priority: PRIORITY, created: meta.created, updated: meta.updated, closed: meta.closed ?? null, ...meta, state: st, slots, body };
  return { ...issue, blocked: (meta.blocked_by ?? []).filter((d) => !landedIssue(state, d)) };
}

const landedIssue = (state, slug) => {
  const i = state.issues?.[slug];
  return i?.state === "closed" && i.closed?.how === "landed";
};

// The open and held issues (all: closed ones too, last and newest first): by priority, held before open within one,
// held ones newest first and open ones in their order.
export function issuesOf(state, { all = false } = {}) {
  const rank = { held: 0, open: 1, closed: 2 };
  const byOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || (a.created ?? "").localeCompare(b.created ?? "");
  const newest = (a, b) => (b.updated ?? "").localeCompare(a.updated ?? "");
  return Object.keys(state.issues ?? {})
    .map((slug) => issueOf(state, slug))
    .filter((i) => i && (all || i.state !== "closed"))
    .sort((a, b) => (a.state === "closed") - (b.state === "closed") || (a.state === "closed" ? newest(a, b) : a.priority - b.priority || rank[a.state] - rank[b.state] || (a.state === "open" ? byOrder(a, b) : newest(a, b))));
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

// Where a slot stands in its repo's Landing Queue: { step } while it holds the Turn, { place, behind } while it
// waits, else null.
export function queueOf(state, slot) {
  const q = state?.queues?.[slot.split("@")[0]];
  if (q?.turn?.slot === slot) return { step: q.turn.step };
  const n = (q?.waiting ?? []).findIndex((w) => w.slot === slot);
  return n < 0 ? null : { place: n + 1, behind: q.turn?.slot ?? null };
}

// How a plan's approval reads: where it was given (an agent's session, else Herdr or its page) and its version.
export const approvalOf = (plan) => (plan.approved ? `Approved${plan.approved.session ? " in the session" : ""}${plan.approved.version ? ` · v${plan.approved.version}` : ""}` : null);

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

// A repo's settings: each one's default and what it takes (repo-settings.js on the hub checks with the same).
export const REPO_SETTINGS = {
  land: { default: "pr", check: (v) => ["push", "pr"].includes(v) || 'land is "push" or "pr"' },
  pre_land: { default: null, check: (v) => v === null || typeof v === "string" || "pre_land is a script's path in the repo" },
  post_land: { default: null, check: (v) => v === null || typeof v === "string" || "post_land is a script's path in the repo" },
  during_land: { default: null, check: (v) => v === null || typeof v === "string" || "during_land is a script's path in the repo" },
  defaults: { default: true, check: (v) => typeof v === "boolean" || "defaults is true or false" },
  during_every: { default: 2, check: (v) => (Number.isInteger(v) && v >= 1 && v <= 60) || "during_every is minutes, 1 to 60" },
};

// What applies of a repo's settings: the user's own (`mine`) over the repo's (`theirs`) over the defaults, each with
// where it's from ("yours", "repo", "default"); an error names the first that's wrong.
export function settingsOver(repo, mine, theirs) {
  const out = { from: {} };
  for (const [k, s] of Object.entries(REPO_SETTINGS)) {
    const [v, from] = k in mine ? [mine[k], "yours"] : k in theirs ? [theirs[k], "repo"] : [s.default, "default"];
    const ok = s.check(v);
    if (ok !== true) return { error: `${from === "yours" ? `Your settings for ${repo}` : ".coordinator/settings.json"}: ${ok}.` };
    out[k] = v;
    out.from[k] = from;
  }
  return out;
}

// A repo as the hub's list names it (org/repo), from either that or its short name.
export const repoNameOf = (state, repo) => (state.repos ?? []).find((r) => r === repo || r.split("/")[1] === repo) ?? repo;

// A repo's settings as State has them: { ...settings, from }, or { error } (its own settings broken).
export function repoSettingsOf(state, repo) {
  const full = repoNameOf(state, repo);
  const own = state.repoOwn?.[full];
  if (own?.error) return { error: own.error };
  return settingsOver(repo, state.repoSettings?.[repo] ?? state.repoSettings?.[full] ?? {}, own?.settings ?? {});
}

// The profiles on for a repo, as State has them: the repo's own (on for itself unless they say otherwise), then the
// user's on for it, each kind by name.
export function profilesOf(state, repo) {
  const full = repoNameOf(state, repo);
  const theirs = (state.repoOwn?.[full]?.profiles ?? []).map((p) => ({ ...p, from: "repo" }));
  const mine = Object.keys(state.profiles ?? {}).sort().map((name) => ({ name, from: "yours", ...state.profiles[name] })).filter((p) => onFor(p.on_for, full));
  return [...theirs.sort((a, b) => a.name.localeCompare(b.name)), ...mine];
}

// What the profiles give an agent together: { skills: { folder: "all" | [names] }, agent: { setup }, handlers:
// { event: [texts] }, actions: [{ label, task, profile }], reminders: [{ every, text, profile }] }. Later profiles'
// setup wins; the rest add up.
export function combine(profiles, { defaults = true } = {}) {
  const out = { skills: defaults ? { default: "all" } : {}, agent: {}, handlers: {}, actions: [], reminders: [] };
  for (const p of profiles) {
    for (const [folder, pick] of Object.entries(p.skills ?? {})) {
      const was = out.skills[folder];
      out.skills[folder] = was === "all" || pick === "all" ? "all" : [...new Set([...(was ?? []), ...pick])];
    }
    Object.assign(out.agent, p.agent ?? {});
    for (const [e, texts] of Object.entries(p.handlers ?? {})) out.handlers[e] = [...(out.handlers[e] ?? []), ...texts];
    for (const a of p.actions ?? []) out.actions.push({ ...a, profile: p.name });
    out.reminders.push(...(p.reminders ?? []).map((r) => ({ ...r, profile: p.name })));
  }
  return out;
}

// The actions the profiles on for some repos give them, one per label.
export function actionsOf(state, repos) {
  const out = new Map();
  for (const repo of repos) for (const a of combine(profilesOf(state, repo)).actions) if (!out.has(a.label)) out.set(a.label, a);
  return [...out.values()];
}

// GitHub on the hub as it last read it: { accounts: [login], signedIn: [{ login, fp, active }], orgs: { org: { login,
// name, email, ssh, from } } }; null before it has.
export const githubOf = (state) => (state.github ? { accounts: state.github.accounts.map((a) => a.login), signedIn: state.github.accounts, orgs: state.github.orgs ?? {} } : null);

// The hub's GitHub accounts that lack a scope Coordinator needs (GITHUB_SCOPES), as gh last reported them: [{ login,
// missing: [scope] }]. An account whose scopes gh couldn't say is left out.
export const githubMissing = (state) => (state?.github?.accounts ?? [])
  .filter((a) => Array.isArray(a.scopes))
  .map((a) => ({ login: a.login, missing: GITHUB_SCOPES.filter((x) => !a.scopes.includes(x)) }))
  .filter((a) => a.missing.length);

// Where the user's Mod sync syncs from (hub.mod_sync, as their app tells the hub) and the repo that folder is in, worked
// out from where the hub keeps its repos on that machine: a main checkout (<development>/repos/<org>/<repo>), a slot's
// worktree (~/.herdr/worktrees/<repo>/<track>), or another worktree the hub read there. { machine, folder, repo
// (org/repo) }, or null when it isn't set or its folder is in none of the hub's repos. That repo's slots run only on
// that machine, so its work reaches the user's Herdr.
export function modSyncOf(state) {
  const { machine, folder } = state.hub?.mod_sync ?? {};
  if (!machine || !folder) return null;
  const rel = (p) => String(p).replace(/^~\/?/, "").replace(/\/+$/, "");
  const at = `/${rel(folder)}/`;
  const dev = rel(state.hub?.development ?? "~/Development");
  const repo = (state.repos ?? []).find((full) => at.includes(`/${dev}/repos/${full}/`) || at.includes(`/.herdr/worktrees/${full.split("/").pop()}/`))
    ?? (state.worktrees?.[machine] ?? []).find((w) => at.includes(`/${rel(w.path)}/`))?.repo;
  return repo ? { machine, folder, repo } : null;
}

// Mod sync's machine when `repo` (short or org/repo) is the repo it syncs from, else null.
export function modSyncMachine(state, repo) {
  const m = modSyncOf(state);
  return m && (repo === m.repo || repo === m.repo.split("/").pop()) ? m.machine : null;
}

// How the code a place runs (its version.json, `{ version, hashes }`) reads against this app's mod's: the same number
// and hashes is this app's; else its number beside this app's. Null when it isn't known.
export function codeLine(code, mine) {
  if (!code) return null;
  if (!mine) return `Runs version ${code.version}.`;
  if (code.version === mine.version && JSON.stringify(code.hashes) === JSON.stringify(mine.hashes)) return `Runs version ${code.version}, this app's.`;
  return `Runs version ${code.version}; this app has ${mine.version}${code.version < mine.version ? ", not there yet" : ""}.`;
}
