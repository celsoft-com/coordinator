// Mod sync: mirrors mod folders from a folder on another machine into this
// app's mods/ (and layouts beside it into layouts/), so a save there reloads
// the mod here. Each folder directly under the watched folder is one mod, this
// one included, so it keeps itself current. Where to sync from is set in
// Coordinator's settings. Polls, since watchFolder is local only.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, readTextFile, appHome, theme, shared, setShared, openOverlay } from "herdr";
import * as fs from "fs/promises";

const SETTINGS = "coordinator.settings";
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
    if (m) files.set(m[3], `${m[1]}:${m[2]}`);
  }
  return { base, files };
}

const dir = (path) => path.slice(0, path.lastIndexOf("/"));
const modOf = (path) => path.split("/")[0];
// main.js last, so a reload sees every file it imports.
const order = (a, b) => (a.endsWith("/main.js") ? 1 : 0) - (b.endsWith("/main.js") ? 1 : 0) || a.localeCompare(b);
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
const openSettings = () => openOverlay({ mod: "coordinator", kind: "dialog", width: 860, height: 620, props: { dialog: "settings", section: "sync" } });

function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

// Where to sync from: Coordinator's settings; set there from this copy's own
// earlier setup the first time.
function source() {
  const s = shared(SETTINGS) ?? {};
  if (s.sync?.machine && s.sync?.folder) return s.sync;
  const machine = load("machine", null);
  const folder = load("folder", "");
  if (!machine || !folder) return null;
  setShared(SETTINGS, { ...s, sync: { machine, folder } });
  return { machine, folder };
}

export default class ModSync extends View {
  init(_props, cx) {
    this.from = null;
    this.sums = new Map(load("sums", []));
    this.mods = {};
    this.error = null;
    this.busy = false;
    this.synced = null;
    cx.timer.every(EVERY_MS, (cx) => this.tick(cx));
    this.tick(cx);
  }

  tick(cx) {
    const from = source();
    if (!from || this.busy) return;
    if (from.machine !== this.from?.machine || from.folder !== this.from?.folder) {
      if (this.from) this.sums = new Map();
      this.from = from;
      this.mods = {};
    }
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        await this.sync(from);
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  async sync({ machine, folder }) {
    const r = await exec("sh", ["-c", LIST, "sh", folder], { on: machine, timeout: 15000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `listing failed (${r.code})`);
    const { base, files } = parse(r.stdout);
    const changed = [...files.keys()].filter((p) => this.sums.get(p) !== files.get(p)).sort(order);
    const gone = [...this.sums.keys()].filter((p) => !files.has(p));
    for (const path of changed) {
      const text = await readTextFile(this.remote(base, path), { on: machine });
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

  link(t, id, label, onClick) {
    return div().id(id).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick).child(label);
  }

  dot(t, color) {
    return div().size(7).mx(3).flex_none().rounded(4).bg(color);
  }

  rows(t) {
    if (!this.from) return [div().px(8).text_size(12).text_color(t.dim).child("Not set up. Pick the machine and folder in Settings.")];
    return [
      div().px(8).pb(4).text_size(11.5).text_color(this.error ? t.blocked : t.dim).truncate().child(this.error ?? `${this.from.machine}:${this.from.folder}`),
      ...Object.entries(this.mods)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([mod, at]) =>
          h_flex()
            .px(8)
            .h(30)
            .flex_none()
            .items_center()
            .gap(9)
            .child(this.dot(t, at && Date.now() - at < 5000 ? t.working : t.idle))
            .child(div().flex_1().truncate().text_color(t.foreground).child(mod === LAYOUTS ? "layouts" : mod))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(at ? time(at) : ""))),
    ];
  }

  render(_cx) {
    const t = theme();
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
          .gap(10)
          .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Mod sync"))
          .when(Boolean(this.from && this.synced && !this.error), (el) => el.child(this.dot(t, t.idle)))
          .child(div().flex_1())
          .when(Boolean(this.from), (el) => el.child(this.link(t, "now", "Sync", (_e, cx) => this.tick(cx))))
          .child(this.link(t, "settings", "Settings", () => openSettings())),
      )
      .child(v_flex().id("ms-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(this.rows(t)));
  }
}
