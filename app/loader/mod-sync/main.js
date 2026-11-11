// Mod sync: mirrors mod folders from a folder on another machine into this
// app's mods/ (and layouts beside it into layouts/), so a save there hot-reloads the mod here. Each folder directly
// under the watched folder is one mod. Polls, since watchFolder is local only.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, readTextFile, appHome, machines, theme } from "herdr";
import * as fs from "fs/promises";

const SELF = "mod-sync";
const EVERY_MS = 2000;
const KINDS = ["js", "json", "svg", "md"];
// Layouts beside the mods folder (../layouts/*.json) go to the app's layouts/.
const LAYOUTS = "=layouts";

// Prints the folder's real path, then "crc size ./mod/file" for every mod file.
const LIST = `d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#"~/"}";; esac
cd "$d" 2>/dev/null || { echo "no folder $d" >&2; exit 3; }
pwd
find . -mindepth 2 -type f \\( ${KINDS.map((k) => `-name '*.${k}'`).join(" -o ")} \\) -exec cksum {} +
[ -d ../layouts ] && cd ../layouts && find . -maxdepth 1 -type f -name '*.json' -exec cksum {} + | sed 's|\\./|./${LAYOUTS}/|'
exit 0`;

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
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });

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
    this.note = null;
    this.busy = false;
    this.synced = null;
    this.paused = !this.machine || !this.folder;
    this.input = InputState.new({ placeholder: "~/path/to/mods" });
    this.input.set_value(this.folder);
    this.input.on("submit", (_e, cx) => this.start(cx));
    cx.timer.every(EVERY_MS, (cx) => this.tick(cx));
    this.tick(cx);
  }

  others() {
    return machines().filter((m) => m.name);
  }

  start(cx) {
    const others = this.others();
    if (!this.machine && others.length === 1) this.machine = others[0].name;
    this.folder = this.input.value().trim();
    this.note = !this.machine ? "Pick a machine first." : !this.folder ? "Type the folder of mods on it." : null;
    if (!this.note) {
      localStorage.setItem("machine", JSON.stringify(this.machine));
      localStorage.setItem("folder", JSON.stringify(this.folder));
      this.sums = new Map();
      this.mods = {};
      this.paused = false;
      this.error = null;
      this.tick(cx);
    }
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
    for (const path of changed) {
      const text = await readTextFile(this.remote(base, path), { on: this.machine });
      if (text === null) continue;
      const target = this.local(path);
      if ((await readTextFile(target).catch(() => null)) !== text) {
        await fs.mkdir(dir(target), { recursive: true });
        await fs.writeFile(target, text);
        this.mods[modOf(path)] = Date.now();
      }
      this.sums.set(path, files.get(path));
    }
    for (const path of gone) {
      await fs.rm(this.local(path), { force: true });
      this.sums.delete(path);
      this.mods[modOf(path)] = Date.now();
    }
    const present = new Set([...files.keys()].map(modOf));
    for (const mod of present) this.mods[mod] ??= null;
    for (const mod of Object.keys(this.mods)) if (!present.has(mod)) delete this.mods[mod];
    if (changed.length || gone.length) localStorage.setItem("sums", JSON.stringify([...this.sums]));
    this.synced = Date.now();
  }

  remote(base, path) {
    return path.startsWith(`${LAYOUTS}/`) ? `${base}/../layouts/${path.slice(LAYOUTS.length + 1)}` : `${base}/${path}`;
  }

  local(path) {
    return path.startsWith(`${LAYOUTS}/`) ? `${appHome()}/layouts/${path.slice(LAYOUTS.length + 1)}` : `${appHome()}/mods/${path}`;
  }

  row(t, id, onClick, ...children) {
    return h_flex()
      .id(id)
      .px(8)
      .h(30)
      .flex_none()
      .rounded(8)
      .items_center()
      .gap(9)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(onClick)
      .children(children);
  }

  link(t, id, label, onClick) {
    return div().id(id).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick).child(label);
  }

  dot(t, color) {
    return div().size(7).mx(3).flex_none().rounded(4).bg(color);
  }

  setup(t) {
    const others = this.others();
    const picked = this.machine ?? (others.length === 1 ? others[0].name : null);
    return [
      ...(others.length
        ? others.map((m) =>
            this.row(t, `m-${m.name}`, (_e, cx) => {
              this.machine = m.name;
              this.note = null;
              cx.notify();
            },
            this.dot(t, m.layout === "ready" ? t.idle : t.dim),
            div().flex_1().truncate().text_color(picked === m.name ? t.foreground : t.muted).child(m.name))
              .when(picked === m.name, (el) => el.bg(t.selected)))
        : [div().px(8).text_size(12).text_color(t.dim).child("No other machines. Add one in Settings, Machines.")]),
      div().px(8).pt(6).child(
        div().px(8).h(30).flex().items_center().rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(this.input)),
      ),
      h_flex()
        .px(8)
        .pt(6)
        .gap(8)
        .items_center()
        .child(
          div()
            .id("start")
            .h(26)
            .px(10)
            .flex()
            .items_center()
            .rounded(7)
            .bg(t.solid)
            .text_color(t.solid_foreground)
            .text_size(12)
            .font_medium()
            .cursor_pointer()
            .hover((s) => s.opacity(0.88))
            .on_click((_e, cx) => this.start(cx))
            .child("Start syncing"),
        )
        .when(Boolean(this.note), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(this.note))),
    ];
  }

  status(t) {
    const mods = Object.entries(this.mods).sort(([a], [b]) => a.localeCompare(b));
    return [
      div().px(8).pb(4).text_size(11.5).text_color(this.error ? t.blocked : t.dim).truncate()
        .child(this.error ?? `${this.machine}:${this.folder}`),
      ...mods.map(([mod, at]) =>
        this.row(t, `mod-${mod}`, () => {},
          this.dot(t, at && Date.now() - at < 5000 ? t.working : t.idle),
          div().flex_1().truncate().text_color(t.foreground).child(mod === LAYOUTS ? "layouts" : mod),
          div().flex_none().text_size(11).text_color(t.dim).child(at ? time(at) : ""))),
    ];
  }

  render(_cx) {
    const t = theme();
    const live = !this.paused && !this.error && this.synced;
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .child(
        h_flex()
          .px(16)
          .h(41)
          .pt(14)
          .pb(5)
          .flex_none()
          .items_center()
          .gap(6)
          .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Mod sync"))
          .when(Boolean(live), (el) => el.child(this.dot(t, t.idle)))
          .child(div().flex_1())
          .when(!this.paused, (el) =>
            el
              .child(this.link(t, "now", "Sync", (_e, cx) => this.tick(cx)))
              .child(this.link(t, "change", "Change", (_e, cx) => {
                this.paused = true;
                cx.notify();
              }))),
      )
      .child(v_flex().id("ms-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(this.paused ? this.setup(t) : this.status(t)));
  }
}
