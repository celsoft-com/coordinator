// Mod sync: mirrors mod folders from a folder on another machine into this
// app's mods/, so a save there hot-reloads the mod here. Each folder directly
// under the watched folder is one mod. Polls, since watchFolder is local only.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, readTextFile, appHome, machines, theme } from "herdr";
import * as fs from "fs/promises";

const SELF = "mod-sync";
const EVERY_MS = 2000;
const KINDS = ["js", "json", "svg", "md"];

// Prints the folder's real path, then "crc size ./mod/file" for every mod file.
const LIST = `d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#"~/"}";; esac
cd "$d" 2>/dev/null || { echo "no folder $d" >&2; exit 3; }
pwd
find . -mindepth 2 -type f \\( ${KINDS.map((k) => `-name '*.${k}'`).join(" -o ")} \\) -exec cksum {} +`;

function parse(stdout) {
  const [base, ...rows] = stdout.split("\n").filter(Boolean);
  const files = new Map();
  for (const row of rows) {
    const m = row.match(/^(\d+) (\d+) \.\/(.+)$/);
    if (m && m[3].split("/")[0] !== SELF) files.set(m[3], `${m[1]}:${m[2]}`);
  }
  return { base, files };
}

const dir = (path) => path.slice(0, path.lastIndexOf("/"));
const modOf = (path) => path.split("/")[0];
// main.js last, so a reload sees every file it imports.
const order = (a, b) => (a.endsWith("/main.js") ? 1 : 0) - (b.endsWith("/main.js") ? 1 : 0) || a.localeCompare(b);

function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

export default class ModSync extends View {
  init(_props, cx) {
    this.machine = load("machine", null);
    this.folder = load("folder", "");
    this.sums = new Map(load("sums", []));
    this.mods = {};
    this.error = null;
    this.busy = false;
    this.synced = null;
    this.paused = !this.machine || !this.folder;
    this.input = InputState.new({ placeholder: "~/path/to/mods" });
    this.input.set_value(this.folder);
    this.input.on("submit", (_e, cx) => this.start(cx));
    cx.timer.every(EVERY_MS, (cx) => this.tick(cx));
    this.tick(cx);
  }

  start(cx) {
    this.folder = this.input.value().trim();
    if (!this.machine || !this.folder) return;
    localStorage.setItem("machine", JSON.stringify(this.machine));
    localStorage.setItem("folder", JSON.stringify(this.folder));
    this.sums = new Map();
    this.paused = false;
    this.error = null;
    this.tick(cx);
    cx.notify();
  }

  tick(cx) {
    if (this.paused || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await this.sync();
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  async sync() {
    const r = await exec("sh", ["-c", LIST, "sh", this.folder], { on: this.machine, timeout: 15000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `listing failed (${r.code})`);
    const { base, files } = parse(r.stdout);
    const changed = [...files.keys()].filter((p) => this.sums.get(p) !== files.get(p)).sort(order);
    const gone = [...this.sums.keys()].filter((p) => !files.has(p));
    const local = `${appHome()}/mods`;
    for (const path of changed) {
      
      const text = await readTextFile(`${base}/${path}`, { on: this.machine });
      if (text === null) continue;
      const target = `${local}/${path}`;
      const now = await readTextFile(target).catch(() => null);
      if (now !== text) {
        await fs.mkdir(dir(target), { recursive: true });
        await fs.writeFile(target, text);
        this.mods[modOf(path)] = Date.now();
      }
      this.sums.set(path, files.get(path));
    }
    for (const path of gone) {
      await fs.rm(`${local}/${path}`, { force: true });
      this.sums.delete(path);
      this.mods[modOf(path)] = Date.now();
    }
    for (const path of files.keys()) this.mods[modOf(path)] ??= null;
    for (const mod of Object.keys(this.mods)) if (![...files.keys()].some((p) => modOf(p) === mod)) delete this.mods[mod];
    if (changed.length || gone.length) localStorage.setItem("sums", JSON.stringify([...this.sums]));
    this.synced = Date.now();
  }

  button(id, label, onClick, t, primary = false) {
    return div()
      .id(id)
      .h(26)
      .px(10)
      .flex()
      .items_center()
      .rounded(6)
      .text_size(12)
      .cursor_pointer()
      .bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => s.opacity(0.88))
      .on_click(onClick)
      .child(label);
  }

  setup(t) {
    const others = machines().filter((m) => m.name);
    return v_flex()
      .gap(8)
      .child(div().text_size(12).text_color(t.muted).child("Machine"))
      .children(
        others.length
          ? others.map((m) =>
              div()
                .id(`m-${m.name}`)
                .px(8)
                .py(4)
                .rounded(6)
                .text_size(13)
                .cursor_pointer()
                .bg(this.machine === m.name ? t.selected : t.surface)
                .text_color(m.layout === "unavailable" ? t.dim : t.foreground)
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  this.machine = m.name;
                  cx.notify();
                })
                .child(m.name))
          : [div().text_size(12).text_color(t.dim).child("No other machines. Add one in Settings, Machines.")],
      )
      .child(div().text_size(12).text_color(t.muted).child("Folder of mods there"))
      .child(div().rounded(6).border_1().border_color(t.input).child(Input.new(this.input)))
      .child(h_flex().gap(6).child(this.button("start", "Start syncing", (_e, cx) => this.start(cx), t, true)));
  }

  status(t) {
    const when = (ms) => (ms ? new Date(ms).toLocaleTimeString() : "unchanged");
    return v_flex()
      .gap(6)
      .child(div().text_size(12).text_color(t.muted).truncate().child(`${this.machine}:${this.folder}`))
      .child(
        div()
          .text_size(12)
          .text_color(this.error ? t.blocked : t.dim)
          .child(this.error ?? (this.synced ? `Checked ${new Date(this.synced).toLocaleTimeString()}` : "Checking…")),
      )
      .children(
        Object.entries(this.mods).sort(([a], [b]) => a.localeCompare(b)).map(([mod, at]) =>
          h_flex()
            .justify_between()
            .text_size(13)
            .child(div().text_color(t.foreground).child(mod))
            .child(div().text_color(t.dim).text_size(12).child(when(at)))),
      )
      .child(
        h_flex()
          .gap(6)
          .child(this.button("now", "Sync now", (_e, cx) => this.tick(cx), t))
          .child(this.button("change", "Change", (_e, cx) => {
            this.paused = true;
            cx.notify();
          }, t)),
      );
  }

  render(_cx) {
    const t = theme();
    return v_flex()
      .size_full()
      .bg(t.chrome)
      .p(12)
      .gap(10)
      .overflow_y_scrollbar()
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Mod sync"))
      .child(this.paused ? this.setup(t) : this.status(t));
  }
}
