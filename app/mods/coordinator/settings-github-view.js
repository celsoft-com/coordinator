// Settings, GitHub: gh's accounts on the hub (sign in, grant a missing scope, sign out), how each machine has them,
// and who acts for each org.

import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { hub as chosenHub } from "./store.js";
import { githubStatus, startSignIn, signOut, missingSays, DEVICE } from "./github.js";
import { machineLabel, openLink } from "./machine.js";
import { setGithubOrg } from "./hub-repos.js";
import { githubOf } from "./shared/derive.js";
import { hubState } from "./hub-state.js";
import { SettingsSection } from "./settings-section.js";
import { words, button, link, field, segmented, surface } from "./ui-controls.js";
import { listRow, sectionHeading, about, progress, note, warning } from "./ui.js";

// The hub's GitHub accounts, in a line.
export function ghLine() {
  const g = githubStatus();
  if (!g?.accounts?.length) return "Not signed in yet: sign in in Settings, GitHub.";
  const lacking = g.accounts.filter((a) => a.missing.length);
  return `Signed in: ${g.accounts.map((a) => a.login).join(", ")}.${lacking.length ? ` ${lacking.map((a) => `${a.login} lacks ${a.missing.join(" and ")}`).join("; ")}: grant it in GitHub settings.` : ""}`;
}

export class GithubSettings extends SettingsSection {
  constructor() {
    super();
    this.signIn = githubStatus().signIn;
  }

  // State changed: a GitHub sign-in this dialog saw waiting said done or failed.
  onState() {
    const signIn = githubStatus().signIn;
    if (this.signIn?.state === "waiting" && signIn?.state === "done") this.notes.github = { ok: true, message: signIn.for ? `${signIn.for} has every scope it needs now; every machine gets its new token.` : `Signed in${signIn.login ? ` as ${signIn.login}` : ""}.` };
    if (this.signIn?.state === "waiting" && signIn?.state === "failed") this.notes.github = { ok: false, message: signIn.error ?? "GitHub's sign-in didn't finish." };
    this.signIn = signIn;
  }

  // Who acts for each org on the hub, and gh's accounts there, as the hub's State has them.
  get orgInfo() {
    return hubState() ? githubOf(hubState()) : null;
  }

  // An org opened to who acts for it: gh's account, the commit name and email; fields made now, never while drawing.
  pickOrg(cx, org) {
    if (this.openOrg?.org === org) {
      this.openOrg = null;
      return cx.notify();
    }
    const o = this.orgInfo?.orgs?.[org] ?? {};
    this.openOrg = { org, login: o.login ?? null, name: this.input(o.name ?? "", "Your Name", "org-name", () => {}, `org-name:${org}`), email: this.input(o.email ?? "", "you@example.com", "org-email", () => {}, `org-email:${org}`) };
    cx.notify();
  }

  saveOrg(cx) {
    const o = this.openOrg;
    this.act(cx, "github", "Saving…", async () => {
      await setGithubOrg(o.org, { login: o.login, name: o.name.value().trim(), email: o.email.value().trim() });
      this.openOrg = null;
    }, `${o.org}'s repos act as ${o.login ?? "gh's active account"} from now on.`);
  }

  orgDetail(t, o) {
    const accounts = this.orgInfo?.accounts ?? [];
    const row = (title, control) => h_flex().gap(12).items_center()
      .child(words(t, title, { width: 130, fixed: true, size: "body" }))
      .child(control);
    return v_flex().pl(17).pb(12).gap(8)
      .child(row("Account", accounts.length ? segmented(t, "st-org-login", accounts.map((a) => [a, a]), o.login, (v, cx) => { o.login = v; cx.notify(); }) : words(t, "gh has no account there yet: sign in in Settings, GitHub.", { size: "small", tone: "dim" })))
      .child(row("Commit name", field(t, Input.new(o.name), this.focused === "org-name").flex_1()))
      .child(row("Commit email", field(t, Input.new(o.email), this.focused === "org-email").flex_1()))
      .child(h_flex().pl(142).child(button(t, "st-org-save", "Save", (cx) => this.saveOrg(cx), { kind: "primary" })));
  }

  // Who acts for each org: learned from its repos, or the user's choice; one opened to change it.
  orgs(t) {
    const orgs = Object.entries(this.orgInfo?.orgs ?? {});
    if (!orgs.length) return null;
    return v_flex().w_full().pt(18)
      .child(sectionHeading(t, "GitHub by org"))
      .children(orgs.map(([org, o]) => surface(v_flex(), t, "line")
        .child(listRow(t, `st-org-${org}`, { icon: "mods/workspace-chrome/branch.svg", name: org, detail: [o.login ?? "gh's active account", o.email, o.from === "yours" ? "yours" : "from its repos"].filter(Boolean).join(" · "), selected: this.openOrg?.org === org, onClick: (cx) => this.pickOrg(cx, org) }))
        .when(this.openOrg?.org === org, (el) => el.child(this.orgDetail(t, this.openOrg)))));
  }

  render(t) {
    const g = githubStatus();
    const hub = chosenHub();
    const wait = g?.signIn?.state === "waiting" ? g.signIn.code : null;
    const accounts = g?.accounts ?? [];
    const start = (cx, login = null) => this.act(cx, "github", login ? `Starting GitHub's sign-in for ${login}…` : "Starting GitHub's sign-in…", async (cx) => {
      const r = await startSignIn(login);
      cx.write_to_clipboard(r.code);
      await openLink(r.url ?? DEVICE);
    });
    return v_flex().w_full()
      .child(sectionHeading(t, "GitHub"))
      .child(about(t, `Your GitHub accounts, kept by gh on the hub${hub ? `, ${machineLabel(hub.machine)}` : ""}, so agents can clone, push and open pull requests, each org's repos as the account GitHub by org picks. Coordinator never sees or keeps them.`))
      .when(Boolean(g?.error), (el) => el.child(div().pb(8).child(words(t, g.error, { tone: "blocked" }))))
      .when(Boolean(wait), (el) => el.child(surface(v_flex().w_full().mb(12).p(12).gap(8), t, "info")
        .child(words(t, g.signIn.for ? `Paste this code on GitHub's page, signed in there as ${g.signIn.for}, then approve:` : "Paste this code on GitHub's page, then approve:", { size: "body" }))
        .child(h_flex().gap(12).items_center()
          .child(words(t, wait ?? "", { mono: true, size: "display", weight: "bold" }))
          .child(button(t, "st-gh-copy", "Copy", (cx) => cx.write_to_clipboard(wait)))
          .child(button(t, "st-gh-open", "Open GitHub", () => openLink(DEVICE))))
        .child(words(t, "It's on your clipboard, and GitHub's page is open in your browser. This finishes by itself once you approve.", { size: "small", tone: "muted" }))))
      // Each account with its token's scopes; one lacking a scope Coordinator needs says what that stops, and Grant
      // signs it in again asking for them.
      .children(accounts.map((a) => v_flex().w_full()
        .child(listRow(t, `st-gh-acct-${a.login}`, {
          icon: "mods/coordinator/github.svg",
          name: a.login,
          detail: a.scopes ? a.scopes.join(", ") : "",
          right: h_flex().gap(12)
            .when(a.missing.length > 0, (el) => el.child(link(t, `st-gh-grant-${a.login}`, "Grant", (_e, cx) => start(cx, a.login))))
            .child(link(t, `st-gh-out-${a.login}`, "Sign out", (_e, cx) => this.act(cx, "github", `Signing out ${a.login}…`, () => signOut(a.login), `Signed out ${a.login}.`))),
        }))
        .when(a.missing.length > 0, (el) => el.child(div().px(10).pb(6).child(warning(t, missingSays(a.missing)))))))
      // Each machine agents run on, given these accounts by the hub.
      .when(accounts.length > 0, (el) => el.children(Object.entries(g?.machines ?? {}).map(([m, x]) => {
        const failed = Object.entries(x.accounts ?? {}).filter(([, a]) => a.state === "failed");
        return note(t, x.error ? `${m}: couldn't give it your accounts: ${x.error}` : failed.length ? `${m}: ${failed.map(([l, a]) => `${l} failed: ${a.error}`).join("; ")}` : `${m} has your accounts.`, x.error || failed.length ? "blocked" : "dim");
      })))
      .when(!hub?.online, (el) => el.child(note(t, hub ? "The hub is out of reach." : "No hub yet: pick one in Settings, Hub.")))
      .when(Boolean(hub?.online) && !accounts.length && !wait, (el) => el.child(note(t, "Not signed in yet.")))
      .when(Boolean(hub?.online), (el) => el.child(h_flex().pt(10).gap(8)
        .child(button(t, "st-gh-signin", accounts.length ? "Add another account" : "Sign in to GitHub", start, { kind: !accounts.length ? "primary" : "secondary" }))))
      .when(Boolean(progress(t, this.busy.github, this.notes.github)), (el) => el.child(div().pt(8).child(progress(t, this.busy.github, this.notes.github))))
      .when(Boolean(this.orgs(t)), (el) => el.child(this.orgs(t)));
  }
}
