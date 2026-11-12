// Coordinator settings. This computer's own (the sidebar lists, Mod sync's source)
// are a file beside Herdr's settings.json (coordinator/settings.json); each hub's
// (its development folder) are on the hub (hub.js). Shared state carries both,
// and the hubs as last seen, so every mod (mod-sync included) sees a change at once.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { readTextFile, appHome, machines, run, shared, setShared, layout, closeOverlay, props, watchFolder } from "herdr";
import * as fs from "fs/promises";
import { sh } from "./machine.js";
import { checksOf } from "./check.js";
import { connectGitHub } from "./github.js";
import { probeMachines, writeHubSettings, switchHub, machineLabel } from "./hub.js";

const KEY = "coordinator.settings";
const DEFAULTS = { spaces: false, agents: false, sync: { machine: null, folder: "" }, hubs: [] };
const LOCAL = ["spaces", "agents", "sync"];
// mod-sync's own files, installed from the sync folder so it can update itself from then on.
const SYNC_FILES = ["main.js", "mod.json"];

// { spaces, agents, sync, hubs: [{ machine, development, online }] }
export function settings() {
  const s = shared(KEY) ?? {};
  return { ...DEFAULTS, ...s, sync: { ...DEFAULTS.sync, ...(s.sync ?? {}) }, hubs: Array.isArray(s.hubs) ? s.hubs.filter((h) => h && typeof h === "object") : [] };
}

export const hubs = () => settings().hubs;
const same = (a, b) => (a ?? null) === (b ?? null);
export const hubOf = (machine) => hubs().find((h) => same(h.machine, machine)) ?? null;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Show or hide Herdr's own Spaces and Agents lists to match the settings.
export function applyPanels(s = settings()) {
  for (const id of ["spaces", "agents"]) {
    const node = find(layout(), id);
    if (node && Boolean(node.hidden) === s[id]) run(s[id] ? "layout.show" : "layout.hide", { id });
  }
}

// Copies mod-sync from the sync folder into this app, where it then keeps itself current.
async function installSync(sync) {
  const r = await sh(sync.machine, 'd="$1"; case "$d" in "~"/*) d="$HOME/${d#"~/"}";; esac; cd "$d/mod-sync" && pwd', [sync.folder]);
  if (r.code !== 0) throw new Error(`no mod-sync folder in ${sync.folder} on ${sync.machine}`);
  const from = r.stdout.trim();
  const to = `${appHome()}/mods/mod-sync`;
  await fs.mkdir(to, { recursive: true });
  for (const f of SYNC_FILES) {
    const text = await readTextFile(`${from}/${f}`, { on: sync.machine });
    if (text !== null && (await readTextFile(`${to}/${f}`).catch(() => null)) !== text) await fs.writeFile(`${to}/${f}`, text);
  }
}

const folder = () => `${appHome()}/coordinator`;
const file = () => `${folder()}/settings.json`;
const HUBS_EVERY_MS = 30_000;
const pick = (s, keys) => Object.fromEntries(Object.entries(s).filter(([k]) => keys.includes(k)));
const parse = (text) => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

async function writeLocal(next) {
  await fs.mkdir(folder(), { recursive: true });
  await fs.writeFile(file(), `${JSON.stringify(pick(next, LOCAL), null, 2)}\n`);
}

function publish(next) {
  if (JSON.stringify(next) !== JSON.stringify(shared(KEY))) setShared(KEY, next);
}

// The hubs as the machines say now: a reachable machine is or isn't one; one out of reach keeps its last
// known entry, marked offline. Ordered as Herdr lists machines.
async function readHubs() {
  const probed = await probeMachines();
  const known = settings().hubs;
  const order = machines().map((m) => m.name ?? null);
  const out = [];
  for (const m of order) {
    const p = probed.find((x) => same(x.machine, m));
    if (p) {
      if (p.hub) out.push({ machine: m, ...p.hub, online: true });
    } else {
      const k = known.find((h) => same(h.machine, m));
      if (k) out.push({ ...k, online: false });
    }
  }
  return out;
}

async function load() {
  const local = parse(await readTextFile(file()).catch(() => null)) ?? pick(settings(), LOCAL);
  publish({ ...settings(), ...pick(local, LOCAL), hubs: await readHubs() });
}

// Keeps shared state and Herdr's lists in step with this computer's file (hand edits included) and the hubs.
export function followSettings(cx) {
  const again = async () => {
    await load().catch((e) => console.log(`settings: ${e?.message ?? e}`));
    applyPanels();
  };
  cx.spawn(async () => {
    await again();
    for (;;) {
      if (!(await watchFolder(folder()).then(() => true, () => false))) return;
      await again();
    }
  });
  cx.timer.every(HUBS_EVERY_MS, (cx) => cx.spawn(again));
}

export class SettingsDialog {
  constructor(_view, _cx) {
    this.s = settings();
    const others = machines().filter((m) => m.name);
    this.s.sync.machine ??= others.length === 1 ? others[0].name : null;
    // Every machine Herdr knows, with whether it's a hub and its development folder.
    this.rows = machines().map((m) => {
      const h = hubOf(m.name);
      const dev = InputState.new({ placeholder: "~/Development" });
      dev.set_value(h?.development ?? "~/Development");
      return { machine: m.name ?? null, ready: m.layout === "ready", was: Boolean(h), on: Boolean(h), dev, online: h ? h.online : m.layout === "ready" };
    });
    this.error = null;
    this.saving = false;
    this.folder = InputState.new({ placeholder: "~/path/to/app/mods" });
    this.folder.set_value(this.s.sync.folder);
  }

  save(cx) {
    if (this.saving) return;
    const next = { ...this.s, sync: { ...this.s.sync, folder: this.folder.value().trim() } };
    this.saving = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (next.sync.machine && next.sync.folder) await installSync(next.sync);
        for (const r of this.rows) {
          if (r.on !== r.was) await switchHub(r.machine, r.on);
          if (r.on) {
            const development = r.dev.value().trim() || "~/Development";
            if (!r.was || development !== hubOf(r.machine)?.development) await writeHubSettings(r.machine, { development });
          }
        }
        await writeLocal(next);
        await load();
        applyPanels(next);
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.saving = false;
        cx.notify();
      }
    });
  }

  heading(t, text) {
    return div().pt(14).pb(4).text_size(12).font_semibold().text_color(t.dim).child(text.toUpperCase());
  }

  row(t, title, about, control) {
    return h_flex()
      .w_full()
      .gap(16)
      .py(10)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(3)
          .child(div().text_size(13.5).text_color(t.foreground).child(title))
          .when(Boolean(about), (el) => el.child(div().text_size(12).line_height("17px").text_color(t.dim).child(about))),
      )
      .when(Boolean(control), (el) => el.child(div().flex_none().child(control)));
  }

  switch(t, id, on, flip, enabled = true) {
    return div()
      .id(id)
      .w(36)
      .h(20)
      .rounded(10)
      .p(2)
      .flex()
      .bg(on ? t.accent : t.hover)
      .when(!enabled, (el) => el.opacity(0.5))
      .when(enabled, (el) => el.cursor_pointer().on_click((_e, cx) => { flip(); cx.notify(); }))
      .when(on, (el) => el.justify_end())
      .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));
  }

  toggle(t, id, key) {
    return this.switch(t, id, this.s[key], () => (this.s[key] = !this.s[key]));
  }

  field(t, state, width = 220) {
    return div().w(width).h(30).px(8).flex().items_center().rounded(7).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(state));
  }

  // The hub's GitHub connection (through gh there), with Connect or Reconnect.
  githubRow(t, machine) {
    const c = checksOf(machine);
    const gh = c?.problems?.find((p) => p.id === "gh");
    const state = !c ? "not checked yet" : c.github ? `signed in as ${c.github}` : gh && /installed/.test(gh.say) ? "gh isn't installed there (see its Needs setup)" : "not connected";
    return h_flex().pb(10).gap(10).items_center()
      .child(div().flex_1().min_w(0).text_size(12).text_color(c?.github ? t.dim : t.muted).child(`GitHub: ${state}`))
      .when(Boolean(c) && !(gh && /installed/.test(gh.say)), (el) => el.child(div().id(`st-gh-${machine ?? "local"}`).text_size(12).text_color(t.muted).cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click(() => connectGitHub(machine).catch((e) => { this.error = String(e?.message ?? e); }))
        .child(c?.github ? "Reconnect" : "Connect")));
  }

  hubRow(t, r) {
    const about = !r.ready
      ? r.was ? "A hub, out of reach now: its agents and issues show again when it's back." : "Out of reach now."
      : r.on && !r.was ? "Becomes a hub when you save: its own agents, issues and settings."
      : !r.on && r.was ? "Stops being a hub when you save; its issues are kept on it and come back if you switch it on again."
      : r.on ? "A hub: agents start here, in worktrees of the repos in its development folder." : null;
    return v_flex().border_b(1).border_color(t.border)
      .child(h_flex().w_full().gap(16).pt(10).pb(r.on ? 4 : 10).items_center()
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(13.5).text_color(t.foreground).child(machineLabel(r.machine)))
          .when(Boolean(about), (el) => el.child(div().text_size(12).line_height("17px").text_color(t.dim).child(about))))
        .child(this.switch(t, `st-h-${r.machine ?? "local"}`, r.on, () => (r.on = !r.on), r.ready)))
      .when(r.on && r.ready, (el) => el.child(h_flex().pb(6).gap(10).items_center()
        .child(div().flex_1().text_size(12).text_color(t.dim).child("Development folder, with repos/<org>/<repo>"))
        .child(this.field(t, r.dev))))
      .when(r.was && r.ready, (el) => el.child(this.githubRow(t, r.machine)));
  }

  render(t) {
    const others = machines().filter((m) => m.name);
    return v_flex()
      .size_full()
      .p(20)
      .bg(t.popover)
      .text_size(13)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Coordinator settings"))
      .child(
        v_flex().id("st-body").flex_1().min_h(0).overflow_y_scrollbar()
          .child(this.heading(t, "Hubs"))
          .child(div().pt(4).text_size(12).line_height("17px").text_color(t.dim).child("The machines Coordinator works on. Each hub is its own world: its agents, issues and settings stay on it."))
          .children(this.rows.map((r) => this.hubRow(t, r)))
          .child(this.heading(t, "Sidebar"))
          .child(this.row(t, "Herdr's Spaces list", "Coordinator lists every hub's spaces; show Herdr's own list too.", this.toggle(t, "st-spaces", "spaces")))
          .child(this.row(t, "Herdr's Agents list", "Coordinator shows each space's agent; show Herdr's own list too.", this.toggle(t, "st-agents", "agents")))
          .child(this.heading(t, "Mod sync"))
          .child(div().pt(4).text_size(12).line_height("17px").text_color(t.dim).child("For developing these mods on another machine: every mod in that folder is copied here and reloads within seconds of a save there."))
          .child(this.row(t, "Machine", null,
            h_flex().gap(6).children(others.length
              ? others.map((m) =>
                  div().id(`st-m-${m.name}`).px(10).h(26).flex().items_center().rounded(7).cursor_pointer().text_size(12.5)
                    .bg(this.s.sync.machine === m.name ? t.selected : t.raised)
                    .text_color(this.s.sync.machine === m.name ? t.foreground : t.muted)
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => { this.s.sync.machine = m.name; cx.notify(); })
                    .child(m.name))
              : [div().text_size(12).text_color(t.dim).child("None; add one in Herdr's Settings, Machines.")])))
          .child(this.row(t, "Folder of mods", null, this.field(t, this.folder))),
      )
      .child(
        h_flex().pt(14).gap(10).items_center()
          .child(
            div().id("st-save").h(28).px(14).flex().items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground)
              .text_size(12.5).font_medium().cursor_pointer().hover((s) => s.opacity(0.88))
              .on_click((_e, cx) => this.save(cx))
              .child(this.saving ? "Saving…" : "Save"))
          .when(Boolean(this.error), (el) => el.child(div().flex_1().min_w(0).text_size(12).text_color(t.blocked).child(this.error))),
      );
  }
}
