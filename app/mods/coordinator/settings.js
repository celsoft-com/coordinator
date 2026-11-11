// Coordinator settings: the user's own file, beside Herdr's settings.json in
// the app home (coordinator/settings.json), edited by hand or in the dialog.
// Shared state mirrors it, so every mod (mod-sync included) sees a change at once.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, readTextFile, appHome, machines, run, shared, setShared, layout, closeOverlay, props, watchFolder } from "herdr";
import * as fs from "fs/promises";
import { findHubs, hubRead, hubThere, hubWrite, makeHub, retireHub } from "./hub.js";

const KEY = "coordinator.settings";
const DEFAULTS = { spaces: false, agents: false, development: "~/Development", sync: { machine: null, folder: "" } };
// mod-sync's own files, installed from the sync folder so it can update itself from then on.
const SYNC_FILES = ["main.js", "mod.json"];

export function settings() {
  const s = shared(KEY) ?? {};
  return { ...DEFAULTS, ...s, sync: { ...DEFAULTS.sync, ...(s.sync ?? {}) } };
}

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
  const r = await exec("sh", ["-c", 'd="$1"; case "$d" in "~"/*) d="$HOME/${d#"~/"}";; esac; cd "$d/mod-sync" && pwd', "sh", sync.folder], { on: sync.machine });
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
// What's the user's, kept on the hub; the rest (Mod sync's source) is this computer's.
const ON_HUB = ["spaces", "agents", "development"];
const HUB_EVERY_MS = 30_000;
const pick = (s, keys) => Object.fromEntries(Object.entries(s).filter(([k]) => keys.includes(k)));
const omit = (s, keys) => Object.fromEntries(Object.entries(s).filter(([k]) => !keys.includes(k)));
const parse = (text) => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

async function write(next) {
  const hub = next.hub;
  const local = hub ? omit(next, [...ON_HUB, "hub", "hubs"]) : omit(next, ["hub", "hubs"]);
  await fs.mkdir(folder(), { recursive: true });
  await fs.writeFile(file(), `${JSON.stringify(local, null, 2)}\n`);
  if (hub) await hubWrite(hub.machine, "settings.json", `${JSON.stringify(pick(next, ON_HUB), null, 2)}\n`);
  setShared(KEY, next);
}

// Shared state from this computer's file and the hub's: found by looking (once, then as shared state says),
// its settings moved there from this computer's file the first time.
async function load(look = false) {
  const local = parse(await readTextFile(file()).catch(() => null)) ?? omit(settings(), ["hub", "hubs"]);
  let hub = settings().hub ?? null;
  let hubs = settings().hubs ?? [];
  if (look || !hub || !(await hubThere(hub.machine).catch(() => false))) {
    hubs = await findHubs();
    hub = hubs.length === 1 ? { machine: hubs[0] } : null;
  }
  let next = { ...local, hub, hubs };
  if (hub) {
    const held = parse(await hubRead(hub.machine, "settings.json").catch(() => null));
    if (held) next = { ...next, ...held };
    else return write(next);
  }
  if (JSON.stringify(next) !== JSON.stringify(shared(KEY))) setShared(KEY, next);
}

// Keeps shared state and Herdr's lists in step with both files, hand edits included, while the copy lives.
export function followSettings(cx) {
  const again = async () => {
    await load().catch((e) => console.log(`settings: ${e?.message ?? e}`));
    applyPanels();
  };
  cx.spawn(async () => {
    await load(true).catch((e) => console.log(`settings: ${e?.message ?? e}`));
    applyPanels();
    for (;;) {
      if (!(await watchFolder(folder()).then(() => true, () => false))) return;
      await again();
    }
  });
  cx.timer.every(HUB_EVERY_MS, (cx) => cx.spawn(again));
}

export class SettingsDialog {
  constructor(_view, _cx) {
    this.s = settings();
    const others = machines().filter((m) => m.name);
    this.s.sync.machine ??= others.length === 1 ? others[0].name : null;
    this.hubChoice = this.s.hub ? this.s.hub.machine : undefined;
    this.error = null;
    this.saving = false;
    this.dev = InputState.new({ placeholder: "~/Development" });
    this.dev.set_value(this.s.development);
    this.folder = InputState.new({ placeholder: "~/path/to/app/mods" });
    this.folder.set_value(this.s.sync.folder);
  }

  save(cx) {
    if (this.saving) return;
    const next = { ...this.s, development: this.dev.value().trim() || DEFAULTS.development, sync: { ...this.s.sync, folder: this.folder.value().trim() } };
    this.saving = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (next.sync.machine && next.sync.folder) await installSync(next.sync);
        if (this.hubChoice !== undefined && this.hubChoice !== next.hub?.machine) {
          await makeHub(this.hubChoice, next.hub ? next.hub.machine : undefined);
          for (const other of next.hubs ?? []) if (other !== this.hubChoice && other !== next.hub?.machine) await retireHub(other);
          next.hub = { machine: this.hubChoice };
          next.hubs = [this.hubChoice];
        }
        await write(next);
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

  toggle(t, id, key) {
    const on = this.s[key];
    return div()
      .id(id)
      .w(36)
      .h(20)
      .rounded(10)
      .p(2)
      .cursor_pointer()
      .bg(on ? t.accent : t.hover)
      .flex()
      .when(on, (el) => el.justify_end())
      .on_click((_e, cx) => {
        this.s[key] = !on;
        cx.notify();
      })
      .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));
  }

  field(t, state, width = 220) {
    return div().w(width).h(30).px(8).flex().items_center().rounded(7).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(state));
  }

  chip(t, id, label, on, pick) {
    return div().id(id).px(10).h(26).flex().items_center().rounded(7).cursor_pointer().text_size(12.5)
      .bg(on ? t.selected : t.raised)
      .text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { pick(); cx.notify(); })
      .child(label);
  }

  hubAbout() {
    const hubs = this.s.hubs ?? [];
    if (hubs.length > 1) return `More than one machine has a hub folder (${hubs.map((m) => m ?? "this computer").join(", ")}); pick the one to keep and save.`;
    if (this.hubChoice === undefined) return "No hub yet. Pick the machine that keeps your settings, and later your issues, so any computer with Herdr gets them back.";
    if (this.hubChoice !== (this.s.hub ? this.s.hub.machine : undefined)) return "Saving moves your settings there; the old hub's folder is kept, renamed.";
    return "Keeps your settings, and later your issues; any computer with Herdr finds it on your machines.";
  }

  render(t) {
    const others = machines().filter((m) => m.name);
    const all = machines().filter((m) => m.layout === "ready").map((m) => m.name);
    return v_flex()
      .size_full()
      .p(20)
      .bg(t.popover)
      .text_size(13)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Coordinator settings"))
      .child(
        v_flex().id("st-body").flex_1().min_h(0).overflow_y_scrollbar()
          .child(this.heading(t, "Hub"))
          .child(this.row(t, "Machine", this.hubAbout(), null))
          .child(h_flex().pb(10).gap(6).flex_wrap().border_b(1).border_color(t.border)
            .children(all.map((m) => this.chip(t, `st-h-${m ?? "local"}`, m ?? "This computer", this.hubChoice === m, () => (this.hubChoice = m)))))
          .child(this.heading(t, "Sidebar"))
          .child(this.row(t, "Herdr's Spaces list", "Coordinator lists every space; show Herdr's own list too.", this.toggle(t, "st-spaces", "spaces")))
          .child(this.row(t, "Herdr's Agents list", "Coordinator shows each space's agent; show Herdr's own list too.", this.toggle(t, "st-agents", "agents")))
          .child(this.heading(t, "Agents"))
          .child(this.row(t, "Development folder", "On the agents' machine, where New agent finds repos: repos/<org>/<repo>. Worktrees go where Herdr puts them, ~/.herdr/worktrees/<repo>/<track>.", this.field(t, this.dev)))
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
          .when(Boolean(this.error), (el) => el.child(div().flex_1().text_size(12).text_color(t.blocked).child(this.error))),
      );
  }
}
