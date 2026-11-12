// Coordinator settings. This computer's own (the sidebar lists, Mod sync's source)
// are a file beside Herdr's settings.json (coordinator/settings.json); each hub's
// (its development folder) are on the hub (hub.js). Shared state carries both,
// and the hubs as last seen, so every mod (mod-sync included) sees a change at once.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { readTextFile, appHome, machines, run, shared, setShared, layout, closeOverlay, props, watchFolder } from "herdr";
import * as fs from "fs/promises";
import { sh } from "./machine.js";
import { checksOf, openCheck } from "./check.js";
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

const I = (name) => `frame/settings/${name}.svg`;
const SECTIONS = [
  { id: "hubs", title: "Hubs", icon: "server" },
  { id: "sidebar", title: "Sidebar", icon: "palette" },
  { id: "sync", title: "Mod sync", icon: "refresh" },
];

// Coordinator's settings, drawn and behaving as Herdr's own: sections on the left,
// every change written at once (no Save), Esc closes.
export class SettingsDialog {
  constructor(_view, cx) {
    this.handle = cx.focus_handle();
    this.section = SECTIONS.some((x) => x.id === props()?.section) ? props().section : "hubs";
    this.busy = {}; // by row id: what it's doing
    this.notes = {}; // by row id: { ok, message }
    this.devs = {}; // by hub: its development folder input
    this.focused = null;
    this.folder = this.input(settings().sync.folder, "~/path/to/app/mods", "sync", (cx) => this.saveSync(cx));
    // Inputs can't be made while drawing: one per machine now, and for a machine added later, when it's switched on.
    for (const m of machines()) this.dev(m.name ?? null);
    this.handle.focus();
  }

  close() {
    closeOverlay(props().overlay);
  }

  // A text field that saves when it loses focus or on Enter.
  input(value, placeholder, id, save) {
    const state = InputState.new({ value: value ?? "", placeholder });
    state.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    state.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; save(cx); cx.notify(); });
    state.on("submit", (_e, cx) => save(cx));
    return state;
  }

  dev(machine) {
    const k = machine ?? "";
    this.devs[k] ??= this.input(hubOf(machine)?.development ?? "~/Development", "~/Development", `dev-${k}`, (cx) => this.saveDev(machine, cx));
    return this.devs[k];
  }

  // Runs one change, showing it as busy on its row and any refusal under it.
  act(cx, id, label, work, done) {
    if (this.busy[id]) return;
    this.busy[id] = label;
    delete this.notes[id];
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
        if (done) this.notes[id] = { ok: true, message: done };
      } catch (e) {
        this.notes[id] = { ok: false, message: String(e?.message ?? e) };
      }
      delete this.busy[id];
      cx.notify();
    });
  }

  async saveLocal(change) {
    const next = { ...settings(), ...change };
    await writeLocal(next);
    publish(next);
    applyPanels(next);
  }

  switchHub(machine, on, cx) {
    this.dev(machine);
    this.act(cx, `hub-${machine ?? ""}`, on ? "Making it a hub…" : "Switching it off…", async () => {
      await switchHub(machine, on);
      if (on && !hubOf(machine)) await writeHubSettings(machine, { development: this.dev(machine).value().trim() || "~/Development" });
      await load();
    });
  }

  saveDev(machine, cx) {
    const development = this.devs[machine ?? ""]?.value().trim() || "~/Development";
    if (!hubOf(machine) || development === hubOf(machine).development) return;
    this.act(cx, `hub-${machine ?? ""}`, "Saving…", async () => {
      await writeHubSettings(machine, { development });
      await load();
    }, "Saved.");
  }

  saveSync(cx) {
    const sync = { ...settings().sync, folder: this.folder.value().trim() };
    if (JSON.stringify(sync) === JSON.stringify(settings().sync)) return;
    this.act(cx, "sync", "Saving…", async () => {
      if (sync.machine && sync.folder) await installSync(sync);
      await this.saveLocal({ sync });
    }, sync.machine && sync.folder ? "Syncing from there." : null);
  }

  // Pieces, as Herdr's settings draws them --------------------------------

  heading(t, text) {
    return div().pt(6).pb(8).text_size(12).font_semibold().text_color(t.dim).child(text.toUpperCase());
  }

  about(t, text) {
    return div().pb(8).text_size(12.5).line_height("18px").text_color(t.dim).child(text);
  }

  row(t, title, about, control) {
    return h_flex().w_full().gap(16).py(12).items_center().border_b(1).border_color(t.border)
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(div().text_size(14).text_color(t.foreground).child(title))
        .when(Boolean(about), (el) => el.child(div().text_size(12.5).line_height("18px").text_color(t.dim).child(about))))
      .child(div().flex_none().child(control));
  }

  button(t, id, label, onClick) {
    return div().id(id).px(12).py(5).rounded(7).border_1().border_color(t.border).bg(t.raised).cursor_pointer()
      .text_size(13).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click(onClick).child(label);
  }

  toggle(t, id, on, onClick, enabled = true) {
    return div().id(id).w(36).h(20).rounded(10).p(2).flex().bg(on ? t.accent : t.hover)
      .when(enabled, (el) => el.cursor_pointer().on_click(onClick))
      .when(!enabled, (el) => el.opacity(0.5))
      .when(on, (el) => el.justify_end())
      .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));
  }

  field(t, state, id) {
    return Input.new(state).w(240).h(32).px(10).rounded(7).border_1().border_color(this.focused === id ? t.accent : t.input ?? t.border)
      .bg(t.background).text_size(13).text_color(t.foreground);
  }

  note(t, id) {
    const busy = this.busy[id];
    const note = this.notes[id];
    if (busy)
      return h_flex().gap(8).items_center()
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900))
        .child(div().text_size(12.5).text_color(t.muted).child(busy));
    if (note) return div().text_size(12.5).line_height("18px").text_color(note.ok ? t.ansi2 : t.blocked).child(note.message);
    return null;
  }

  // Hubs ------------------------------------------------------------------

  hubRow(t, m) {
    const machine = m.name ?? null;
    const id = `hub-${machine ?? ""}`;
    const hub = hubOf(machine);
    const ready = m.layout === "ready";
    const c = checksOf(machine);
    const errors = (c?.problems ?? []).filter((p) => p.level === "error");
    const gh = c?.problems?.find((p) => p.id === "gh");
    const ghMissing = gh && /installed/.test(gh.say);
    const state = !ready ? (hub ? "A hub, out of reach now" : "Out of reach") : !hub ? "Not a hub" : !c ? "A hub · checking…" : errors.length ? "A hub · needs setup" : "A hub · ready";
    const dot = !ready ? t.dim : !hub ? t.hover : errors.length ? t.blocked : c ? t.ansi2 : t.dim;
    const note = this.note(t, id);
    const row = v_flex().w_full().py(12).gap(10).border_b(1).border_color(t.border)
      .child(h_flex().gap(10).items_center()
        .child(div().w(7).h(7).flex_none().rounded(4).bg(dot))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(div().text_size(14).text_color(t.foreground).child(machineLabel(machine)))
          .child(div().text_size(12.5).text_color(t.dim).child(state)))
        .when(Boolean(hub) && ready && errors.length > 0, (el) => el.child(this.button(t, `st-setup-${id}`, "Set up", () => openCheck(machine))))
        .child(this.toggle(t, `st-h-${id}`, Boolean(hub), (_e, cx) => this.switchHub(machine, !hub, cx), ready && !this.busy[id])));
    if (hub && ready)
      row
        .child(h_flex().pl(17).gap(10).items_center()
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().text_size(13).text_color(t.foreground).child("Development folder"))
            .child(div().text_size(12).text_color(t.dim).child("Its repos are cloned into repos/<org>/<repo> here, as they're needed.")))
          .when(Boolean(this.devs[machine ?? ""]), (el) => el.child(this.field(t, this.devs[machine ?? ""], `dev-${machine ?? ""}`))))
        .child(h_flex().pl(17).gap(10).items_center()
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().text_size(13).text_color(t.foreground).child("GitHub"))
            .child(div().text_size(12).text_color(c?.github ? t.dim : t.muted).child(
              !c ? "Checking…" : c.github ? `Signed in as ${c.github}, through gh there.` : ghMissing ? "gh isn't installed there yet: Set up says how." : "Not connected: agents can't push or open pull requests from here.")))
          .when(Boolean(c) && !ghMissing, (el) => el.child(this.button(t, `st-gh-${id}`, c?.github ? "Reconnect" : "Connect", (_e, cx) =>
            connectGitHub(machine).then(() => {}, (e) => { this.notes[id] = { ok: false, message: String(e?.message ?? e) }; cx.notify(); })))));
    if (note) row.child(h_flex().pl(17).child(note));
    if (!hub && this.busy[id] === undefined && this.notes[id] === undefined && ready)
      row.child(div().pl(17).text_size(12).text_color(t.dim).child("Switch on to work here: its own agents, issues and settings."));
    return row;
  }

  hubs(t) {
    return v_flex().w_full()
      .child(this.heading(t, "Hubs"))
      .child(this.about(t, "The machines Coordinator works on. Each hub is its own world: its agents, issues and settings stay on it. Machines come from Herdr's Settings, Machines."))
      .children(machines().map((m) => this.hubRow(t, m)));
  }

  // Sidebar ---------------------------------------------------------------

  sidebar(t) {
    const s = settings();
    const flip = (key) => (_e, cx) => this.act(cx, `side-${key}`, "Saving…", () => this.saveLocal({ [key]: !s[key] }));
    return v_flex().w_full()
      .child(this.heading(t, "Sidebar"))
      .child(this.row(t, "Herdr's Spaces list", "Coordinator lists every hub's spaces; show Herdr's own list too.", this.toggle(t, "st-spaces", s.spaces, flip("spaces"))))
      .child(this.row(t, "Herdr's Agents list", "Coordinator shows each space's agent; show Herdr's own list too.", this.toggle(t, "st-agents", s.agents, flip("agents"))));
  }

  // Mod sync --------------------------------------------------------------

  sync(t) {
    const s = settings();
    const others = machines().filter((m) => m.name);
    const pickMachine = (name) => (_e, cx) => this.act(cx, "sync", "Saving…", async () => {
      const sync = { ...s.sync, machine: name };
      if (sync.folder) await installSync(sync);
      await this.saveLocal({ sync });
    });
    return v_flex().w_full()
      .child(this.heading(t, "Mod sync"))
      .child(this.about(t, "For developing these mods on another machine: every mod in that folder is copied here and reloads within seconds of a save there."))
      .child(this.row(t, "Machine", others.length ? null : "None yet; add one in Herdr's Settings, Machines.",
        h_flex().p(2).gap(2).rounded(8).border_1().border_color(t.border).bg(t.background)
          .children(others.map((m) =>
            div().id(`st-sm-${m.name}`).px(12).py(4).rounded(6).text_size(13).cursor_pointer()
              .when(s.sync.machine === m.name, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
              .when(s.sync.machine !== m.name, (el) => el.text_color(t.muted).hover((x) => x.text_color(t.foreground)))
              .on_click(pickMachine(m.name))
              .child(m.name)))))
      .child(this.row(t, "Folder of mods", "On that machine; ~/ allowed.", this.field(t, this.folder, "sync")))
      .when(Boolean(this.note(t, "sync")), (el) => el.child(div().pt(8).child(this.note(t, "sync"))));
  }

  render(t) {
    const nav = v_flex().flex_none().w(190).p(10).gap(2).border_r(1).border_color(t.border)
      .child(div().px(10).pt(6).pb(12).text_size(16).font_semibold().text_color(t.foreground).child("Coordinator"))
      .children(SECTIONS.map((x) => {
        const on = x.id === this.section;
        return h_flex().id(`st-s-${x.id}`).gap(10).px(10).py(7).items_center().rounded(7).cursor_pointer()
          .bg(on ? t.raised : "#00000000").hover((st) => st.bg(t.raised))
          .on_click((_e, cx) => { this.section = x.id; this.handle.focus(); cx.notify(); })
          .child(svg(I(x.icon)).size(15).text_color(on ? t.accent : t.dim))
          .child(div().flex_1().text_size(13.5).text_color(on ? t.foreground : t.muted).child(x.title));
      }));
    return h_flex().id("co-settings").track_focus(this.handle).size_full().min_h(0).items_start().bg(t.popover)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          cx.stop_propagation();
          this.close();
        }
      })
      .child(nav.h_full())
      .child(div().relative().flex_1().min_w(0).h_full()
        .child(div().id("co-st-body").size_full().overflow_y_scroll()
          .child(div().px(28).py(22).child(this.section === "hubs" ? this.hubs(t) : this.section === "sidebar" ? this.sidebar(t) : this.sync(t))))
        .child(Scrollbar.vertical("co-st-body").mode("always").absolute().inset_0()));
  }
}
