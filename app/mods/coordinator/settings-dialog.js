// Coordinator's Settings, drawn and behaving as Herdr's own: sections on the left,
// every change written at once (no Save), Esc closes. Data and saving are store.js's.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { machines, closeOverlay, props, settings as appSettings } from "herdr";
import { settings, hubs, hubOf, load, writeLocal, publish, applyPanels } from "./store.js";
import { syncer, syncStatus } from "./sync.js";
import { SecretsEditor } from "./secrets-view.js";
import { checksOf } from "./check.js";
import { openCheck } from "./check-view.js";
import { accountSync, githubStatus, homeHub, startSignIn, checkSignIn, signOut, DEVICE } from "./github.js";
import { writeHubSettings, switchHub, shutDownHub } from "./hub.js";
import { machineLabel, machineKey, openLink, sameMachine } from "./machine.js";
import { sectionHeading, about, settingRow, toggle, smallButton, field, progress, segmented, listRow, note, link } from "./ui.js";
import { listRepos } from "./repos.js";
import { machinesStatus, upkeep } from "./upkeep.js";
import { release } from "./hub-machines.js";
import { repoSettingsOf, setRepoSetting, changesOf, githubOf, setGithubOrg } from "./hub-repos.js";
import { listProfiles, saveProfile, deleteProfile, skillFolders, TEMPLATE } from "./hub-profiles.js";
import { ProfileForm } from "./profile-form.js";

const I = (name) => `frame/settings/${name}.svg`;
const SECTIONS = [
  { id: "hubs", title: "Hub", icon: I("server") },
  { id: "repos", title: "Repos", icon: "mods/workspace-chrome/branch.svg" },
  { id: "github", title: "GitHub", icon: "mods/coordinator/github.svg" },
  { id: "profiles", title: "Profiles", icon: I("shield") },
  { id: "sidebar", title: "Sidebar", icon: I("palette") },
  { id: "sync", title: "Mod sync", icon: I("refresh") },
];
const SCRIPTS = [
  ["pre_land", "Before landing", "Runs in the slot's worktree once its checks pass; a failure refuses the landing."],
  ["during_land", "During landing", "Runs in the main checkout every few minutes while its PR is open."],
  ["post_land", "After landing", "Runs in the main checkout once the work is on the default branch."],
];
const FROM = { yours: "Yours", repo: "The repo's", default: "Default" };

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
    // GitHub's sign-in finishes on its hub when the user approves it there: asked every 2 seconds while it waits.
    cx.timer.every(2000, (cx) => this.pollSignIn(cx));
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
        await work(cx);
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

  // A machine picked as the hub: nothing changes until the prompt below the choice is answered.
  pickHub(machine, cx) {
    const hub = hubs()[0] ?? null;
    this.pending = hub && sameMachine(hub.machine, machine) ? null : { machine };
    if (this.pending) this.dev(machine);
    cx.notify();
  }

  // The picked machine made the hub (a hub it was before comes back whole); the old one shut down, or left running.
  setUpHub(cx, machine, { shutDown = false } = {}) {
    const was = hubs()[0] ?? null;
    this.act(cx, "hub", "Setting up the hub…", async () => {
      if (!(await switchHub(machine, true))) await writeHubSettings(machine, { development: this.dev(machine).value().trim() || "~/Development" });
      if (was && shutDown) await shutDownHub(was.machine);
      await this.saveLocal({ hub: machineKey(machine) });
      await load();
      this.pending = null;
    }, `${machineLabel(machine)} is the hub.${was ? shutDown ? ` ${machineLabel(was.machine)} is shut down; its issues and settings are kept there.` : ` ${machineLabel(was.machine)} is still running a hub.` : ""}`);
  }

  // The prompt for a machine picked as the hub: set it up, and say what becomes of the one before.
  hubPrompt(t, machine) {
    const was = hubs()[0] ?? null;
    const back = settings().running.some((m) => sameMachine(m, machine));
    const key = machineKey(machine);
    const cancel = smallButton(t, "st-hub-cancel", "Cancel", (cx) => { this.pending = null; cx.notify(); });
    return v_flex().w_full().gap(10).mt(10).p(14).rounded(8).border_1().border_color(t.border).bg(t.raised)
      .child(div().text_size(14).text_color(t.foreground).child(was ? `Move the hub to ${machineLabel(machine)}?` : `Set up ${machineLabel(machine)} as the hub?`))
      .child(div().text_size(12.5).line_height("18px").text_color(t.dim).child(back
        ? `It's running a hub already: its issues, plans and settings become Coordinator's.`
        : `It keeps your issues, plans, settings and logins, and runs every agent. It starts empty, or as it was if it was a hub before.`))
      .when(!back && Boolean(this.devs[key]), (el) => el.child(h_flex().gap(12).items_center()
        .child(div().w(130).flex_none().text_size(13).text_color(t.foreground).child("Development folder"))
        .child(field(t, Input.new(this.devs[key]), this.focused === `dev-${key}`).flex_1())))
      .when(Boolean(was), (el) => el.child(div().text_size(12.5).line_height("18px").text_color(t.dim).child(
        `${machineLabel(was.machine)} is the hub now. Shut it down to keep one hub: its server stops and its issues and settings are kept there, switched off. Left running, it carries on apart from Coordinator.`)))
      .child(h_flex().gap(8).pt(4)
        .when(!was, (el) => el.child(smallButton(t, "st-hub-setup", "Set up", (cx) => this.setUpHub(cx, machine), { strong: true })))
        .when(Boolean(was), (el) => el
          .child(smallButton(t, "st-hub-move", `Shut down ${machineLabel(was?.machine)}`, (cx) => this.setUpHub(cx, machine, { shutDown: true }), { strong: true }))
          .child(smallButton(t, "st-hub-leave", "Leave it running", (cx) => this.setUpHub(cx, machine))))
        .child(cancel));
  }

  // Machines still running a hub that isn't the chosen one, each with Shut down.
  runningHubs(t) {
    const running = settings().running;
    if (!running.length) return null;
    return v_flex().w_full().pt(6)
      .children(running.map((m) => settingRow(t, machineLabel(m), "Still running a hub, apart from Coordinator.",
        smallButton(t, `st-hub-down-${machineKey(m)}`, "Shut down", (cx) => this.act(cx, "hub", "Shutting it down…", async () => {
          await shutDownHub(m);
          await load();
        }, `${machineLabel(m)} is shut down; its issues and settings are kept there.`)))));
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
      await this.saveLocal({ sync });
    }, sync.machine && sync.folder ? "Syncing from there." : null);
  }

  // Pieces, as Herdr's settings draws them --------------------------------

  // Hubs ------------------------------------------------------------------

  // The hub's own settings: how it is, its development folder, throttle and GitHub.
  hubSettings(t, hub) {
    const machine = hub.machine;
    const id = `hub-${machineKey(machine)}`;
    const c = checksOf(machine);
    const errors = (c?.problems ?? []).filter((p) => p.level === "error");
    const gh = c?.problems?.find((p) => p.id === "gh");
    const ghMissing = gh && /installed/.test(gh.say);
    const state = !hub.online ? "Out of reach now." : !c ? "Checking…" : errors.length ? "Needs setup." : "Ready.";
    return v_flex().w_full()
      .child(settingRow(t, "Status", state, hub.online && errors.length ? smallButton(t, `st-setup-${id}`, "Set up", () => openCheck(machine)) : null))
      .when(hub.online, (el) => el
        .child(settingRow(t, "Development folder", "Its repos are cloned into repos/<org>/<repo> there, as they're needed.",
          this.devs[machineKey(machine)] ? field(t, Input.new(this.devs[machineKey(machine)]), this.focused === `dev-${machineKey(machine)}`).w(240) : null))
        .child(settingRow(t, "Throttle", "When memory runs short on a machine: hold new starts and close idle agents; when it nearly runs out, ask working ones to stop. All come back once it's clear.",
          toggle(t, `st-throttle-${id}`, hub.throttle !== false, (_e, cx) => this.act(cx, "hub", "Saving…", async () => {
            await writeHubSettings(machine, { throttle: hub.throttle === false });
            await load();
          }))))
        .child(settingRow(t, "GitHub", ghMissing ? "gh isn't installed there yet: Set up says how." : this.ghLine(machine),
          link(t, `st-gh-${id}`, "GitHub settings", (_e, cx) => { this.section = "github"; cx.notify(); }, { size: 12 }))));
  }

  // Every other machine in the user's Herdr, each switched on for the hub to run agents there, with how it was
  // when the panel last brought it under the hub.
  machinesUnder(t, hub) {
    const others = machines().filter((m) => m.name && !sameMachine(m.name, hub.machine));
    const on = new Set(hub.machines ?? []);
    const st = machinesStatus()?.machines ?? {};
    const line = (m) => {
      if (!on.has(m.name)) return "Not used.";
      if (m.layout !== "ready") return "Out of reach now.";
      const v = st[m.name];
      return !v ? "Getting ready…" : v.error ? v.error : "Ready.";
    };
    const flip = (name) => (_e, cx) => this.act(cx, "machines", on.has(name) ? "Releasing…" : "Getting it ready…", async () => {
      const next = on.has(name) ? [...on].filter((n) => n !== name) : [...on, name];
      if (on.has(name)) await release(hub.machine, name);
      await writeHubSettings(hub.machine, { machines: next });
      await load();
      if (!on.has(name)) await upkeep(hubOf(hub.machine));
    });
    return v_flex().w_full().pt(18)
      .child(sectionHeading(t, "Machines"))
      .child(about(t, others.length ? `Where the hub runs agents, besides ${machineLabel(hub.machine)} itself. Machines come from Herdr's Settings, Machines.` : "Only the hub's own: machines added in Herdr's Settings, Machines, can be switched on here."))
      .children(others.map((m) => settingRow(t, m.name, line(m), toggle(t, `st-m-${m.name}`, on.has(m.name), flip(m.name), hub.online && !this.busy.machines))))
      .when(Boolean(progress(t, this.busy.machines, this.notes.machines)), (el) => el.child(div().pt(8).child(progress(t, this.busy.machines, this.notes.machines))));
  }

  hubs(t) {
    const hub = hubs()[0] ?? null;
    const choices = machines().filter((m) => m.layout === "ready" || (hub && sameMachine(m.name ?? null, hub.machine))).map((m) => [machineKey(m.name ?? null), machineLabel(m.name ?? null)]);
    const note = progress(t, this.busy.hub, this.notes.hub);
    return v_flex().w_full()
      .child(sectionHeading(t, "Hub"))
      .child(about(t, "Coordinator's one central place: it keeps your issues, plans, settings and logins, and runs every agent. Machines come from Herdr's Settings, Machines."))
      .child(settingRow(t, "Hub", hub ? null : "None yet: pick the machine that keeps everything.",
        segmented(t, "st-hub", choices, this.pending ? machineKey(this.pending.machine) : hub ? machineKey(hub.machine) : null, (key, cx) => this.pickHub(key || null, cx))))
      .when(Boolean(this.pending), (el) => el.child(this.hubPrompt(t, this.pending?.machine ?? null)))
      .when(Boolean(note), (el) => el.child(div().pt(8).child(note)))
      .when(Boolean(this.runningHubs(t)), (el) => el.child(this.runningHubs(t)))
      .when(Boolean(hub), (el) => el.child(this.hubSettings(t, hub)).child(this.machinesUnder(t, hub)));
  }

  // Repos ----------------------------------------------------------------

  // The repos on the chosen hub, read when Repos opens or the hub changes.
  readRepos(cx, machine) {
    this.github = null;
    this.openOrg = null;
    cx.spawn(async (cx) => {
      this.github = await githubOf(machine).catch(() => null);
      cx.notify();
    });
    this.reposHub = machine;
    this.repoList = null;
    this.openRepo = null;
    cx.spawn(async (cx) => {
      const hub = hubOf(machine);
      try {
        this.repoList = (await listRepos(machine, hub?.development ?? "~/Development")).repos;
      } catch (e) {
        this.repoList = [];
        this.notes.repos = { ok: false, message: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  // An org opened to who acts for it: gh's account, the commit name and email; fields made now, never while drawing.
  pickOrg(cx, org) {
    if (this.openOrg?.org === org) {
      this.openOrg = null;
      return cx.notify();
    }
    const o = this.github?.orgs?.[org] ?? {};
    this.openOrg = { org, login: o.login ?? null, name: this.input(o.name ?? "", "Your Name", "org-name", () => {}), email: this.input(o.email ?? "", "you@example.com", "org-email", () => {}) };
    cx.notify();
  }

  saveOrg(cx) {
    const o = this.openOrg;
    this.act(cx, "repos", "Saving…", async () => {
      await setGithubOrg(this.reposHub, o.org, { login: o.login, name: o.name.value().trim(), email: o.email.value().trim() });
      this.github = await githubOf(this.reposHub);
      this.openOrg = null;
    }, `${o.org}'s repos act as ${o.login ?? "gh's active account"} from now on.`);
  }

  orgDetail(t, o) {
    const accounts = this.github?.accounts ?? [];
    const row = (title, control) => h_flex().gap(12).items_center()
      .child(div().w(130).flex_none().text_size(13).text_color(t.foreground).child(title))
      .child(control);
    return v_flex().pl(17).pb(12).gap(8)
      .child(row("Account", accounts.length ? segmented(t, "st-org-login", accounts.map((a) => [a, a]), o.login, (v, cx) => { o.login = v; cx.notify(); }) : div().text_size(12).text_color(t.dim).child("gh has no account there yet: sign in in Settings, GitHub.")))
      .child(row("Commit name", field(t, Input.new(o.name), this.focused === "org-name").flex_1()))
      .child(row("Commit email", field(t, Input.new(o.email), this.focused === "org-email").flex_1()))
      .child(h_flex().pl(142).child(smallButton(t, "st-org-save", "Save", (cx) => this.saveOrg(cx), { strong: true })));
  }

  // A repo's settings, opened: read, with a field for each script made now (never while drawing).
  pickRepo(cx, repo) {
    if (this.openRepo?.repo === repo) {
      this.openRepo = null;
      return cx.notify();
    }
    const machine = this.reposHub;
    const name = repo.split("/").pop();
    this.openRepo = { repo, name, settings: null, inputs: {}, secrets: new SecretsEditor("st-secrets") };
    this.openRepo.secrets.load(cx, machine, name);
    for (const [key] of [...SCRIPTS, ["during_every"]])
      this.openRepo.inputs[key] = this.input("", key === "during_every" ? "2" : "path/in/the/repo", `repo-${key}`, (cx) => this.saveRepo(cx, key));
    cx.spawn(async (cx) => {
      try {
        const [settings, changes] = await Promise.all([repoSettingsOf(machine, name), changesOf(machine, name).catch(() => [])]);
        if (this.openRepo?.repo !== repo) return;
        this.openRepo.settings = settings;
        this.openRepo.changes = changes;
        for (const [key, input] of Object.entries(this.openRepo.inputs)) input.set_value(settings.from[key] === "default" ? "" : String(settings[key] ?? ""));
      } catch (e) {
        this.notes.repos = { ok: false, message: String(e?.message ?? e) };
      }
      cx.notify();
    });
    cx.notify();
  }

  saveRepo(cx, key, value) {
    const r = this.openRepo;
    if (!r?.settings) return;
    const v = value !== undefined ? value : r.inputs[key].value().trim() || null;
    const now = r.settings.from[key] === "yours" ? r.settings[key] : null;
    if (value === undefined && String(v ?? "") === String(now ?? "")) return;
    this.act(cx, "repos", "Saving…", async () => {
      await setRepoSetting(this.reposHub, r.name, key, key === "during_every" && v !== null ? Number(v) : v);
      const fresh = await repoSettingsOf(this.reposHub, r.name);
      if (this.openRepo === r) r.settings = fresh;
    }, "Saved.");
  }

  repoDetail(t, r) {
    const s = r.settings;
    if (!s) return div().pl(17).pb(10).child(note(t, "Reading…"));
    const land = s.from.land === "yours" ? s.land : "repo";
    return v_flex().pl(17).pb(12).gap(8)
      .child(h_flex().gap(12).items_center()
        .child(div().w(130).flex_none().text_size(13).text_color(t.foreground).child("Lands by"))
        .child(segmented(t, "st-land", [["repo", `Repo's (${s.from.land === "yours" ? "" : s.land})`.replace(" ()", "")], ["push", "Push"], ["pr", "PR"]], land,
          (v, cx) => this.saveRepo(cx, "land", v === "repo" ? null : v))))
      .child(div().text_size(12).text_color(t.dim).child(s.land === "push" ? "Its work is pushed to the default branch." : "Its work opens a pull request, watched until it merges."))
      .children(SCRIPTS.map(([key, title, about]) => v_flex().gap(4)
        .child(h_flex().gap(12).items_center()
          .child(div().w(130).flex_none().text_size(13).text_color(t.foreground).child(title))
          .child(field(t, Input.new(r.inputs[key]), this.focused === `repo-${key}`).flex_1())
          .child(div().w(80).flex_none().text_size(11.5).text_color(t.dim).child(s[key] ? FROM[s.from[key]] : "")))
        .child(div().pl(142).text_size(12).text_color(t.dim).child(about))))
      .child(h_flex().gap(12).items_center()
        .child(div().w(130).flex_none().text_size(13).text_color(t.foreground).child("Every (minutes)"))
        .child(field(t, Input.new(r.inputs.during_every), this.focused === "repo-during_every").w(80))
        .child(div().text_size(11.5).text_color(t.dim).child(`While its PR is open: ${s.during_every} minutes, ${FROM[s.from.during_every].toLowerCase()}`)))
      .child(div().pt(10).child(r.secrets.render(t)))
      .child(div().pt(10).child(sectionHeading(t, "Landed")))
      .when(!(r.changes ?? []).length, (el) => el.child(note(t, "Nothing has landed here through Coordinator yet.")))
      .children((r.changes ?? []).slice(0, 12).map((c) => listRow(t, `st-change-${c.n}`, {
        icon: I("check"),
        name: c.title,
        detail: [c.at.slice(0, 10), c.slot.split("@")[1], c.summary].filter(Boolean).join(" · "),
        onClick: c.link ? () => openLink(c.link) : undefined,
      })));
  }

  repos(t) {
    const online = hubs().filter((h) => h.online);
    const machine = this.reposHub !== undefined ? this.reposHub : online[0]?.machine;
    return v_flex().w_full()
      .child(sectionHeading(t, "Repos"))
      .child(about(t, "How each repo on a hub lands for you. Your choices are kept on the hub, over the repo's own .coordinator/settings.json, so nothing is committed to a team's repo. Scripts are paths in the repo, run from its default branch."))
      .when(online.length > 1, (el) => el.child(settingRow(t, "Hub", null, segmented(t, "st-rh", online.map((h) => [h.machine ?? "", machineLabel(h.machine)]), machine ?? "", (v, cx) => this.readRepos(cx, v || null)))))
      .when(online.length === 0, (el) => el.child(note(t, "No hub is in reach.")))
      // Who acts for each org: learned from its repos, or the user's choice.
      .when(Object.keys(this.github?.orgs ?? {}).length > 0, (el) => el
        .child(div().pt(4).child(sectionHeading(t, "GitHub by org")))
        .children(Object.entries(this.github.orgs).map(([org, o]) => v_flex().border_b(1).border_color(t.border)
          .child(listRow(t, `st-org-${org}`, { icon: "mods/workspace-chrome/branch.svg", name: org, detail: [o.login ?? "gh's active account", o.email, o.from === "yours" ? "yours" : "from its repos"].filter(Boolean).join(" · "), selected: this.openOrg?.org === org, onClick: (cx) => this.pickOrg(cx, org) }))
          .when(this.openOrg?.org === org, (el) => el.child(this.orgDetail(t, this.openOrg)))))
        .child(div().pt(14).child(sectionHeading(t, "How each lands"))))
      .when(Boolean(this.repoList?.length === 0), (el) => el.child(note(t, "No repos on this hub yet: they're cloned as issues need them.")))
      .children((this.repoList ?? []).map((repo) => v_flex().border_b(1).border_color(t.border)
        .child(listRow(t, `st-repo-${repo}`, { icon: "mods/workspace-chrome/branch.svg", name: repo.split("/").pop(), detail: repo, selected: this.openRepo?.repo === repo, onClick: (cx) => this.pickRepo(cx, repo) }))
        .when(this.openRepo?.repo === repo, (el) => el.child(this.repoDetail(t, this.openRepo)))))
      .when(Boolean(progress(t, this.busy.repos, this.notes.repos)), (el) => el.child(div().pt(8).child(progress(t, this.busy.repos, this.notes.repos))));
  }

  // Profiles -------------------------------------------------------------

  readProfiles(cx, machine) {
    this.profilesHub = machine;
    this.profileList = null;
    this.openProfile = null;
    cx.spawn(async (cx) => {
      try {
        [this.profileList, this.folders] = await Promise.all([listProfiles(machine), skillFolders(machine)]);
      } catch (e) {
        this.profileList = [];
        this.notes.profiles = { ok: false, message: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  // A profile opened in an editor (made now, never while drawing); a new one starts from the template.
  pickProfile(cx, p) {
    if (p && this.openProfile?.name === p.name) {
      this.openProfile = null;
      return cx.notify();
    }
    const { name, from, ...body } = p ?? { name: "", ...TEMPLATE };
    this.openProfile = { name, isNew: !p, form: new ProfileForm(body, this.folders) };
    if (!p) this.profileName = this.input("", "profile-name", "profile-name", () => {});
    cx.notify();
  }

  saveProfile(cx) {
    const o = this.openProfile;
    const name = o.isNew ? this.profileName.value().trim() : o.name;
    let body;
    try {
      body = o.form.value();
    } catch {
      this.notes.profiles = { ok: false, message: "That isn't valid JSON." };
      return cx.notify();
    }
    this.act(cx, "profiles", "Saving…", async () => {
      this.profileList = await saveProfile(this.profilesHub, name, body);
      if (o.isNew) this.openProfile = null;
    }, "Saved: agents started from now on get it.");
  }

  deleteProfile(cx) {
    const o = this.openProfile;
    this.act(cx, "profiles", "Deleting…", async () => {
      this.profileList = await deleteProfile(this.profilesHub, o.name);
      this.openProfile = null;
    }, `Deleted ${o.name}.`);
  }

  profileEditor(t) {
    const o = this.openProfile;
    return v_flex().pl(17).pb(12).gap(8)
      .when(o.isNew, (el) => el.child(h_flex().gap(12).items_center()
        .child(div().w(90).flex_none().text_size(13).text_color(t.foreground).child("Name"))
        .child(field(t, Input.new(this.profileName), this.focused === "profile-name").w(240))))
      .child(o.form.render(t, "st-pf"))
      .child(h_flex().gap(8)
        .child(smallButton(t, "st-profile-save", "Save", (cx) => this.saveProfile(cx), { strong: true }))
        .when(!o.isNew, (el) => el.child(smallButton(t, "st-profile-delete", "Delete", (cx) => this.deleteProfile(cx)))));
  }

  profiles(t) {
    const online = hubs().filter((h) => h.online);
    const machine = this.profilesHub !== undefined ? this.profilesHub : online[0]?.machine;
    const what = (p) => [p.on_for?.includes("*") ? "every repo" : (p.on_for ?? []).join(", ") || "no repo", Object.keys(p.skills ?? {}).length ? `skills from ${Object.keys(p.skills).length} folder${Object.keys(p.skills).length > 1 ? "s" : ""}` : null, Object.keys(p.handlers ?? {}).length ? "handlers" : null, (p.actions ?? []).length ? `${p.actions.length} action${p.actions.length > 1 ? "s" : ""}` : null, (p.reminders ?? []).length ? "reminders" : null].filter(Boolean).join(" · ");
    return v_flex().w_full()
      .child(sectionHeading(t, "Profiles"))
      .child(about(t, "What agents get on a hub: skills, their setup (model, permission mode, effort), what they're told at each event (agent_started, plan_approved, land_refused, pr_feedback, landed), actions that start work, and reminders every so many turns. Yours live on the hub; a team's live in its repo's .coordinator/profiles/. Agents started from now on get changes."))
      .when(online.length > 1, (el) => el.child(settingRow(t, "Hub", null, segmented(t, "st-ph", online.map((h) => [h.machine ?? "", machineLabel(h.machine)]), machine ?? "", (v, cx) => this.readProfiles(cx, v || null)))))
      .children((this.profileList ?? []).map((p) => v_flex().border_b(1).border_color(t.border)
        .child(listRow(t, `st-profile-${p.name}`, { icon: I("shield"), name: p.name, detail: what(p), selected: this.openProfile?.name === p.name, onClick: (cx) => this.pickProfile(cx, p) }))
        .when(this.openProfile?.name === p.name && !this.openProfile.isNew, (el) => el.child(this.profileEditor(t)))))
      .when(this.profileList?.length === 0, (el) => el.child(note(t, "No profiles of yours on this hub yet.")))
      .child(h_flex().pt(10).child(smallButton(t, "st-profile-new", "New profile", (cx) => this.pickProfile(cx, null))))
      .when(Boolean(this.openProfile?.isNew), (el) => el.child(div().pt(8).child(this.profileEditor(t))))
      .when((this.folders ?? []).length > 0, (el) => el.child(div().pt(14).child(sectionHeading(t, "Skill folders here")))
        .children(this.folders.map((f) => settingRow(t, f.folder, f.skills.join(", ") || "none yet", null))))
      .when(Boolean(progress(t, this.busy.profiles, this.notes.profiles)), (el) => el.child(div().pt(8).child(progress(t, this.busy.profiles, this.notes.profiles))));
  }

  // GitHub ----------------------------------------------------------------

  // What a hub has of the accounts signed in on the GitHub hub.
  ghLine(machine) {
    const g = githubStatus();
    const home = homeHub();
    if (home === undefined || !g?.accounts?.length) return "Not signed in yet: sign in once in Settings, GitHub, and every hub gets it.";
    const h = g.hubs?.[machineKey(machine)];
    if (machineKey(machine) === machineKey(home)) return `Signed in here: ${g.accounts.map((a) => a.login).join(", ")}; every other hub gets them from here.`;
    if (!h) return "Getting your accounts…";
    if (h.error) return `Couldn't reach it: ${h.error}`;
    const failed = Object.entries(h.accounts).filter(([, v]) => v.state === "failed");
    return failed.length ? failed.map(([l, v]) => `${l}: ${v.error}`).join("; ") : `Has ${Object.keys(h.accounts).join(", ")}, from ${machineLabel(home)}.`;
  }

  pollSignIn(cx) {
    const s = githubStatus()?.signIn;
    if (s?.state !== "waiting" || this.polling) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        const r = await checkSignIn(s.machine || null, hubs());
        if (r?.state === "done") this.notes.github = { ok: true, message: `Signed in${r.login ? ` as ${r.login}` : ""}: every hub gets it now.` };
      } catch (e) {
        this.notes.github = { ok: false, message: String(e?.message ?? e) };
      }
      this.polling = false;
      cx.notify();
    });
  }

  github(t) {
    const g = githubStatus();
    const online = hubs().filter((h) => h.online);
    const home = homeHub();
    const where = home !== undefined ? home : (this.signInHub !== undefined ? this.signInHub : online[0]?.machine ?? null);
    const wait = g?.signIn?.state === "waiting" ? g.signIn.code : null;
    const holders = (login) => {
      const have = hubs().filter((h) => g?.hubs?.[machineKey(h.machine)]?.accounts?.[login]?.state === "ok").map((h) => machineLabel(h.machine));
      const failed = hubs().filter((h) => g?.hubs?.[machineKey(h.machine)]?.accounts?.[login]?.state === "failed").map((h) => machineLabel(h.machine));
      return [have.length ? `on ${have.join(", ")}` : "reaching your hubs…", failed.length ? `couldn't reach ${failed.join(", ")}` : null].filter(Boolean).join(" · ");
    };
    const start = (cx) => this.act(cx, "github", "Starting GitHub's sign-in…", async (cx) => {
      const r = await startSignIn(where);
      cx.write_to_clipboard(r.code);
      await openLink(r.url ?? DEVICE);
    });
    return v_flex().w_full()
      .child(sectionHeading(t, "GitHub"))
      .child(about(t, "Sign in once: every hub gets your accounts and keeps them current, so agents there can clone, push and open pull requests, each org's repos as the account GitHub by org picks. gh keeps them on the hub you sign in on; the others get them from it, straight from gh to gh, never shown or kept by Coordinator."))
      .when(home === undefined && online.length > 1, (el) => el.child(settingRow(t, "Sign in on", "The hub gh keeps your accounts on; the others get them from it.",
        segmented(t, "st-gh-where", online.map((h) => [machineKey(h.machine), machineLabel(h.machine)]), machineKey(where), (v, cx) => { this.signInHub = v || null; cx.notify(); }))))
      .when(home !== undefined, (el) => el.child(div().pb(8).text_size(12.5).text_color(t.muted).child(`Signed in on ${machineLabel(home)}.${g?.error ? ` ${g.error}` : ""}`)))
      .when(Boolean(wait), (el) => el.child(v_flex().w_full().mb(12).p(12).gap(8).rounded(8).bg(t.accent + "1a").border_1().border_color(t.accent + "55")
        .child(div().text_size(13).text_color(t.foreground).child("Paste this code on GitHub's page, then approve:"))
        .child(h_flex().gap(12).items_center()
          .child(div().font_family(appSettings().font_family ?? "JetBrains Mono").text_size(20).font_semibold().text_color(t.foreground).child(wait ?? ""))
          .child(smallButton(t, "st-gh-copy", "Copy", (cx) => cx.write_to_clipboard(wait)))
          .child(smallButton(t, "st-gh-open", "Open GitHub", () => openLink(DEVICE))))
        .child(div().text_size(12).text_color(t.muted).child("It's on your clipboard, and GitHub's page is open in your browser. This finishes by itself once you approve."))))
      .children((g?.accounts ?? []).map((a) => listRow(t, `st-gh-acct-${a.login}`, {
        icon: "mods/coordinator/github.svg",
        name: a.login,
        detail: holders(a.login),
        right: link(t, `st-gh-out-${a.login}`, "Sign out", (_e, cx) => this.act(cx, "github", `Signing out ${a.login}…`, async () => {
          await signOut(a.login);
          await accountSync.tick(hubs());
        }, `Signed out ${a.login} on every hub.`), { size: 12 }),
      })))
      .when(!online.length, (el) => el.child(note(t, "No hub is online: GitHub is signed in on a hub.")))
      .when(online.length > 0 && !(g?.accounts ?? []).length && !wait, (el) => el.child(note(t, "Not signed in yet.")))
      .when(online.length > 0, (el) => el.child(h_flex().pt(10).gap(8)
        .child(smallButton(t, "st-gh-signin", (g?.accounts ?? []).length ? "Add another account" : "Sign in to GitHub", start, { strong: !(g?.accounts ?? []).length }))
        .when((g?.accounts ?? []).length > 0, (el) => el.child(smallButton(t, "st-gh-sync", "Send to hubs now", (cx) => this.act(cx, "github", "Sending…", async () => {
          const r = await accountSync.tick(hubs());
          const bad = Object.entries(r?.hubs ?? {}).flatMap(([k, h]) => (h.error ? [`${k}: ${h.error}`] : Object.entries(h.accounts).filter(([, v]) => v.state === "failed").map(([l, v]) => `${k}, ${l}: ${v.error}`)));
          if (bad.length) throw new Error(bad.join("; "));
        }, "Every hub is up to date."))))))
      .when(Boolean(progress(t, this.busy.github, this.notes.github)), (el) => el.child(div().pt(8).child(progress(t, this.busy.github, this.notes.github))));
  }

  // Sidebar ---------------------------------------------------------------

  sidebar(t) {
    const s = settings();
    const flip = (key) => (_e, cx) => this.act(cx, `side-${key}`, "Saving…", () => this.saveLocal({ [key]: !s[key] }));
    return v_flex().w_full()
      .child(sectionHeading(t, "Sidebar"))
      .child(settingRow(t, "Herdr's Spaces list", "Coordinator lists every hub's spaces; show Herdr's own list too.", toggle(t, "st-spaces", s.spaces, flip("spaces"))))
      .child(settingRow(t, "Herdr's Agents list", "Coordinator shows each space's agent; show Herdr's own list too.", toggle(t, "st-agents", s.agents, flip("agents"))));
  }

  // Mod sync --------------------------------------------------------------

  sync(t) {
    const s = settings();
    const others = machines().filter((m) => m.name);
    const pickMachine = (name) => (_e, cx) => this.act(cx, "sync", "Saving…", async () => {
      await this.saveLocal({ sync: { ...s.sync, machine: name } });
    });
    return v_flex().w_full()
      .child(sectionHeading(t, "Mod sync"))
      .child(about(t, "For developing these mods on another machine: every mod in that folder is copied here and reloads within seconds of a save there."))
      .child(settingRow(t, "Machine", others.length ? null : "None yet; add one in Herdr's Settings, Machines.",
        segmented(t, "st-sm", others.map((m) => [m.name, m.name]), s.sync.machine, (name, cx) => pickMachine(name)(null, cx))))
      .child(settingRow(t, "Folder of mods", "On that machine; ~/ allowed.", field(t, Input.new(this.folder), this.focused === "sync").w(240)))
      .when(Boolean(s.sync.machine && s.sync.folder), (el) => el.child(this.syncState(t, syncStatus())))
      .when(Boolean(progress(t, this.busy.sync, this.notes.sync)), (el) => el.child(div().pt(8).child(progress(t, this.busy.sync, this.notes.sync))));
  }

  // Each mod there, and when it last changed here; the last sync's error, if it failed.
  syncState(t, st) {
    const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    const mods = Object.entries(st?.mods ?? {}).sort(([a], [b]) => a.localeCompare(b));
    return v_flex().w_full().pt(14)
      .child(sectionHeading(t, "Synced"))
      .when(Boolean(st?.error), (el) => el.child(note(t, st.error, t.blocked)))
      .children(mods.map(([mod, at]) => settingRow(t, mod === "=layouts" ? "layouts" : mod, at ? `changed ${time(at)}` : "unchanged since this app started syncing", null)))
      .child(h_flex().pt(8).gap(12).items_center()
        .child(smallButton(t, "st-sync-now", "Sync now", (cx) => this.act(cx, "sync", "Syncing…", async () => {
          const r = await syncer.tick(settings().sync);
          if (r?.error) throw new Error(r.error);
        }, "Synced.")))
        .when(Boolean(st?.at), (el) => el.child(div().text_size(12).text_color(t.dim).child(`Last synced ${time(st.at)}`))));
  }

  render(t) {
    const nav = v_flex().flex_none().w(190).p(10).gap(2).border_r(1).border_color(t.border)
      .child(div().px(10).pt(6).pb(12).text_size(16).font_semibold().text_color(t.foreground).child("Coordinator"))
      .children(SECTIONS.map((x) => {
        const on = x.id === this.section;
        return h_flex().id(`st-s-${x.id}`).gap(10).px(10).py(7).items_center().rounded(7).cursor_pointer()
          .bg(on ? t.raised : "#00000000").hover((st) => st.bg(t.raised))
          .on_click((_e, cx) => {
            this.section = x.id;
            if (x.id === "repos" && this.repoList === undefined) this.readRepos(cx, hubs().find((h) => h.online)?.machine ?? null);
            if (x.id === "profiles" && this.profileList === undefined) this.readProfiles(cx, hubs().find((h) => h.online)?.machine ?? null);
            this.handle.focus();
            cx.notify();
          })
          .child(svg(x.icon).size(15).text_color(on ? t.accent : t.dim))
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
          .child(div().px(28).py(22).child(this.section === "hubs" ? this.hubs(t) : this.section === "repos" ? this.repos(t) : this.section === "github" ? this.github(t) : this.section === "profiles" ? this.profiles(t) : this.section === "sidebar" ? this.sidebar(t) : this.sync(t))))
        .child(Scrollbar.vertical("co-st-body").mode("always").absolute().inset_0()));
  }
}
