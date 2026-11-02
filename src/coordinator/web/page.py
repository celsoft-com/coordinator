"""The Web Page: a sidebar of Sessions, the selected Session in the main panel, and dialogs to message and start; all rendered from /state.json."""

from html import escape

STYLE = """
:root{--bg:#fff;--fg:#1d1d1f;--mute:#6e6e73;--line:#e5e5ea;--card:#f7f7f9;--side:#f2f2f5;--sel:#e3ecfb;--work:#0a7d32;--warn:#b25000;--idle:#6e6e73;--accent:#0057d9}
@media (prefers-color-scheme:dark){:root{--bg:#111;--fg:#f2f2f2;--mute:#9a9aa0;--line:#2c2c2e;--card:#1b1b1d;--side:#161618;--sel:#1f2b3d;--work:#4cc36b;--warn:#ff9f43;--idle:#9a9aa0;--accent:#5ea2ff}}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.4 -apple-system,system-ui,sans-serif;overflow-wrap:anywhere}
.app{display:flex;min-height:100%}
nav{width:300px;flex:none;background:var(--side);border-right:1px solid var(--line);padding:12px;overflow-y:auto}
main{flex:1;min-width:0;padding:12px 16px 80px;max-width:900px}
header{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
header h1{font-size:20px;margin:0;flex:1;white-space:nowrap;overflow-wrap:normal}
h2{font-size:16px;margin:20px 0 8px}
.item{display:block;padding:6px 8px;border-radius:8px;color:inherit;text-decoration:none}
.item:hover{background:var(--card)}.item.sel{background:var(--sel)}
.kids{margin-left:12px;border-left:2px solid var(--line);padding-left:6px}
.row{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.label{display:flex;gap:8px;align-items:center;min-width:0}
.label + .mute{padding-left:16px}
.name{font-weight:600}.mute{color:var(--mute);font-size:13px}
.chip{font-size:12px;border-radius:999px;padding:1px 8px;border:1px solid currentColor;max-width:100%}
.dot{flex:none;width:8px;height:8px;border-radius:50%;background:currentColor;align-self:center}
.s-working{color:var(--work)}.s-blocked{color:var(--warn)}.s-idle,.s-done,.s-starting,.s-unknown{color:var(--idle)}.s-gone,.s-stopped,.s-failed{color:var(--mute)}
.ended{opacity:.6}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:8px 0}
.msg{border-bottom:1px solid var(--line);padding:6px 0}
form{display:flex;flex-direction:column;gap:8px}
input,textarea,select,button{font:inherit;padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--fg);max-width:100%}
button{background:var(--accent);color:#fff;border:0;cursor:pointer}
button.quiet{background:transparent;color:var(--accent);border:1px solid var(--line)}
dialog{border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--fg);width:min(520px,calc(100vw - 32px));padding:16px}
dialog::backdrop{background:rgba(0,0,0,.4)}
dialog h2{margin-top:0}
dialog pre{white-space:pre-wrap;font-size:12px;margin:4px 0 8px}
.actions{display:flex;gap:8px;justify-content:flex-end}
.field{display:flex;flex-direction:column;gap:4px;margin-bottom:12px}.field label{font-weight:600}
.field.check{flex-direction:row;flex-wrap:wrap;align-items:center}.field.check .mute{flex-basis:100%}
#note{min-height:1.2em;color:var(--warn)}
.moves{float:right;display:flex;gap:4px}.moves button{padding:0 8px;font-size:14px}
#menu{display:none}
@media (max-width:760px){
  nav{position:fixed;inset:0 auto 0 0;width:min(300px,85vw);transform:translateX(-100%);transition:transform .2s;z-index:10}
  body.open nav{transform:none;box-shadow:0 0 0 100vw rgba(0,0,0,.3)}
  #menu{display:inline-block}
  header{gap:6px}header h1{font-size:18px}header button{padding:6px 8px;font-size:14px}
}
"""

SCRIPT = r"""
const csrf = document.body.dataset.csrf;
let st = null, last = "";
const $ = id => document.getElementById(id);
const esc = s => (s == null ? "" : String(s)).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const when = t => t ? new Date(t).toLocaleTimeString([], {hour: "numeric", minute: "2-digit"}) : "";
const hashOf = kind => decodeURIComponent((location.hash.match(new RegExp("^#" + kind + "=(.+)$")) || [])[1] || "");
const selected = () => hashOf("s");
const issueHash = i => "#i=" + encodeURIComponent(i);
const stateOf = s => s.state || "unknown";
const chip = s => `<span class="chip s-${esc(stateOf(s))}" data-test="chip">${esc(stateOf(s))}</span>`;
const dot = s => `<span class="dot s-${esc(stateOf(s))}" data-test="dot" data-state="${esc(stateOf(s))}" title="${esc(stateOf(s))}" role="img" aria-label="${esc(stateOf(s))}"></span>`;
const waiting = s => !s.ended && s.state === "starting" && s.kind === "agent" && Date.now() - new Date(s.started) > 20000;
const repoOf = s => s.repo || (s.kind === "user" ? "your Session" : "no repo");

function entry(s, text) {
  return `<div data-session="${esc(s.id)}"><a class="item ${selected() === s.id ? "sel" : ""} ${s.ended ? "ended" : ""}" href="#s=${encodeURIComponent(s.id)}">
    <div class="label">${dot(s)}<span class="name">${text}</span></div></a></div>`;
}
function keyNode(n) {
  const sessions = n.sessions.map(id => st.sessions[id]);
  const kids = n.children.map(keyNode).join("");
  if (sessions.length === 1 && !kids) {
    const s = sessions[0];
    return `<div data-key="${esc(n.path)}" data-session="${esc(s.id)}"><a class="item ${selected() === s.id ? "sel" : ""} ${s.ended ? "ended" : ""}" href="#s=${encodeURIComponent(s.id)}">
      <div class="label">${dot(s)}<span class="name">${esc(n.name)}</span></div><div class="mute" data-test="repo">${esc(repoOf(s))}</div></a></div>`;
  }
  return `<div data-key="${esc(n.path)}"><div class="item"><span class="name">${esc(n.name)}</span></div>
    <div class="kids">${sessions.map(s => entry(s, esc(repoOf(s)))).join("")}${kids}</div></div>`;
}
function msgLine(m) {
  const pending = m.to !== st.bus && m.to !== "sean" && !m.delivered;
  const about = m.about ? ` · <a href="${issueHash(m.about)}" data-test="about">${esc(m.about)}</a>` : "";
  return `<div class="msg" data-msg="${m.id}"><div class="row"><span class="name">${esc(m.from)} → ${esc(m.to)}</span>
    <span class="mute">${esc(m.type)} · ${when(m.at)}${about}${pending ? " · not read yet" : ""}</span></div><div>${esc(m.text)}</div></div>`;
}
const link = id => st.sessions[id] ? `<a href="#s=${encodeURIComponent(id)}">${esc(st.sessions[id].address || st.sessions[id].key)}</a>` : esc(id);
const laneLink = a => st.addresses[a] ? link(st.addresses[a]) : esc(a);
function detail(s) {
  const kind = s.kind === "user" ? (s.wired ? "your Session, wired to the bus" : "your Session") : `agent · ${esc(s.type)}`;
  const thread = s.address ? st.messages.filter(m => m.from === s.address || m.to === s.address).reverse() : [];
  const msg = s.address ? `<button class="quiet" data-to="${esc(s.address)}">Message</button>` : "";
  const stop = s.kind === "agent" && !s.ended ? `<button class="quiet" data-stop="${esc(s.address)}">Stop</button>` : "";
  const by = s.parent === "sean" ? "you" : s.parent ? laneLink(s.parent) : "";
  const held = st.issues.filter(i => i.holder && i.holder === s.address && i.state === "open");
  return `<div data-detail="${esc(s.id)}">
    <div class="row"><h2 style="margin:8px 0" data-test="key">${esc(s.key)}</h2>${chip(s)}</div>
    <div class="mute" data-test="uuid" style="font-size:11px">${esc(s.id)}</div>
    <div class="mute" data-test="repo">${esc(repoOf(s))}</div>
    ${s.address ? `<div class="mute" data-test="address">${esc(s.address)}</div>` : ""}
    <div class="mute">${kind}${by ? " · started by " + by : ""}</div>
    <div class="mute">started ${when(s.started)}${s.pane ? " · pane " + esc(s.pane) : ""}</div>
    ${waiting(s) ? `<div class="card" data-test="waiting">Waiting in its Herdr tab${s.pane ? " (pane " + esc(s.pane) + ")" : ""}, likely on Claude's folder trust screen. Answer it there.</div>` : ""}
    <div class="row" style="margin:8px 0">${msg}${stop}<button class="quiet" data-trash="${esc(s.id)}" aria-label="Clean up" title="Clean up">🗑 Clean up</button></div>
    ${s.status ? `<h2>Status</h2><div class="card" data-test="status">${esc(s.status)}${s.status_at ? ` <span class="mute">${when(s.status_at)}</span>` : ""}</div>` : ""}
    ${s.task ? `<h2>Task</h2><div class="card" data-test="task">${esc(s.task)}</div>` : ""}
    ${s.started_ids.length ? `<h2>Agents it started</h2>${s.started_ids.map(id => `<div>${link(id)} ${chip(st.sessions[id])}</div>`).join("")}` : ""}
    ${held.length ? `<h2>Issues it holds</h2>${held.map(i => `<div><a href="${issueHash(i.address)}">${esc(i.address)}</a> ${esc(i.title)}</div>`).join("")}` : ""}
    <h2>Messages</h2><div id="thread" class="card">${thread.map(msgLine).join("") || `<p class="mute">None yet.</p>`}</div>
  </div>`;
}
function home() {
  return `<h2>For you</h2><div id="inbox">${st.inbox.length ? st.inbox.slice(-20).reverse().map(msgLine).join("") : `<p class="mute">Nothing for you.</p>`}</div>
    <h2>All Messages</h2><div id="log" class="card">${st.messages.slice(-100).reverse().map(msgLine).join("") || `<p class="mute">No Messages yet.</p>`}</div>`;
}
function issueLine(i) {
  const move = i.state === "open" ? `<span class="moves">${[["top", "⤒", "Move to top"], ["up", "↑", "Move up"], ["down", "↓", "Move down"]].map(([to, sign, label]) =>
    `<button class="quiet" data-move="${to}" data-issue-move="${esc(i.address)}" aria-label="${label}" title="${label}">${sign}</button>`).join("")}</span>` : "";
  return `<div class="msg" data-issue="${esc(i.address)}">${move}<a href="${issueHash(i.address)}"><span class="name">${esc(i.slug)}</span></a>
    <span class="chip s-${i.state === "open" ? "working" : "gone"}">${esc(i.state)}</span> ${esc(i.title)}
    <div class="mute">${i.holder ? "held by " + laneLink(i.holder) : "not held"}${i.request ? " · " + esc(i.request.by) + " asked for it" : ""}</div></div>`;
}
function issuesView() {
  const show = $("issue-filter")?.value || "open";
  const shown = st.issues.filter(i => show === "all" || i.state === show);
  const repos = [...new Set(shown.map(i => i.repo))];
  return `<div data-view="issues"><div class="row"><h2 style="margin:8px 0">Issues</h2>
      <select id="issue-filter" aria-label="which issues">${["open", "closed", "all"].map(v => `<option ${v === show ? "selected" : ""}>${v}</option>`).join("")}</select>
      <button class="quiet" id="open-issue">Open an issue</button></div>
    ${repos.map(r => `<h2 data-repo="${esc(r)}">${esc(r)}</h2><div class="card">${shown.filter(i => i.repo === r).map(issueLine).join("")}</div>`).join("")
      || `<p class="mute">No ${show === "all" ? "" : show + " "}issues.</p>`}</div>`;
}
function issueDetail(i) {
  const thread = st.messages.filter(m => m.about === i.address).reverse();
  const actions = i.state === "open" ? `<button class="quiet" data-comment="${esc(i.address)}">Comment</button><button class="quiet" data-close-issue="${esc(i.address)}">Close</button>`
    : `<button class="quiet" data-comment="${esc(i.address)}">Comment</button>`;
  return `<div data-issue-detail="${esc(i.address)}">
    <div class="row"><h2 style="margin:8px 0" data-test="issue-title">${esc(i.title)}</h2><span class="chip s-${i.state === "open" ? "working" : "gone"}" data-test="issue-state">${esc(i.state)}</span></div>
    <div class="mute" data-test="issue-address">${esc(i.address)}</div>
    <div class="mute">opened by ${esc(i.opened_by)} · ${when(i.opened_at)}</div>
    <div class="mute" data-test="holder">${i.holder ? "held by " + laneLink(i.holder) : "not held"}</div>
    ${i.request ? `<div class="card" data-test="request">${esc(i.request.by)} asked for it: ${esc(i.request.reason)}</div>` : ""}
    ${i.state === "closed" ? `<div class="card" data-test="closed">Closed by ${esc(i.closed_by)}: ${esc(i.closing_note)}</div>` : ""}
    <div class="row" style="margin:8px 0">${actions}</div>
    ${i.description ? `<h2>Description</h2><div class="card" data-test="description">${esc(i.description)}</div>` : ""}
    <h2>Comments</h2><div class="card" id="comments">${i.comments.map(c => `<div class="msg"><span class="name">${esc(c.by)}</span> <span class="mute">${when(c.at)}</span><div>${esc(c.text)}</div></div>`).join("") || `<p class="mute">None yet.</p>`}</div>
    ${thread.length ? `<h2>Messages about it</h2><div class="card">${thread.map(msgLine).join("")}</div>` : ""}
  </div>`;
}
function render() {
  if (!st) return;
  $("sessions").innerHTML = st.tree.length ? st.tree.map(keyNode).join("") : `<p class="mute">No Sessions in Herdr.</p>`;
  const s = st.sessions[selected()];
  const issue = st.issues.find(i => i.address === hashOf("i"));
  const listing = location.hash === "#issues";
  const keepFilter = $("issue-filter")?.value;
  $("view").innerHTML = s ? detail(s) : issue ? issueDetail(issue) : listing ? issuesView() : home();
  if (listing && keepFilter && $("issue-filter")) { $("issue-filter").value = keepFilter; $("view").innerHTML = issuesView(); }
  $("home").className = "item" + (s || issue || listing ? "" : " sel");
  $("issues-link").className = "item" + (issue || listing ? " sel" : "");
  $("issue-count").textContent = st.issues.filter(i => i.state === "open").length || "";
  if ($("issue-repo").dataset.list !== st.repos.join(",")) {
    $("issue-repo").innerHTML = `<option value="">Repo</option>` + st.repos.map(r => `<option>${esc(r)}</option>`).join("");
    $("issue-repo").dataset.list = st.repos.join(",");
  }
  if ($("type").options.length !== st.types.length) $("type").innerHTML = st.types.map(t => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join("");
  if ($("repo").dataset.list !== st.repos.join(",")) {
    const keep = $("repo").value;
    $("repo").innerHTML = `<option value="">Repo</option>` + st.repos.map(r => `<option>${esc(r)}</option>`).join("");
    if (st.repos.includes(keep)) $("repo").value = keep;
    $("repo").dataset.list = st.repos.join(",");
  }
  const desc = st.types.find(t => t.name === $("type").value);
  $("type-desc").textContent = desc ? desc.description : "";
  const live = Object.keys(st.addresses).sort();
  const want = live.join(",");
  if ($("to").dataset.live !== want) {
    const keep = $("to").value;
    $("to").innerHTML = live.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join("");
    if (live.includes(keep)) $("to").value = keep;
    $("to").dataset.live = want;
  }
}
async function poll() {
  try {
    const r = await fetch("state.json", {cache: "no-store"});
    if (r.status === 401) { location.href = "pair"; return; }
    const text = await r.text();
    if (text !== last) { last = text; st = JSON.parse(text); render(); }
  } catch (e) {}
}
async function act(body) {
  const r = await fetch("act", {method: "POST", headers: {"Content-Type": "application/json", "X-CSRF": csrf}, body: JSON.stringify(body)});
  const out = await r.json();
  $("note").textContent = out.error || "";
  await poll();
  return out;
}
function openSend(to) { if (to) $("to").value = to; $("send-note").textContent = ""; $("send-dialog").showModal(); $("text").focus(); }
function openStart() { $("start-note").textContent = ""; $("start-dialog").showModal(); $("key").focus(); }
document.addEventListener("click", e => {
  const t = e.target.closest("button, a") || e.target;
  if (t.dataset.stop) act({type: "stop", body: {to: t.dataset.stop}});
  if (t.dataset.issueMove) act({type: "issue_move", body: {issue: t.dataset.issueMove, to: t.dataset.move}});
  if (t.dataset.to) openSend(t.dataset.to);
  if (t.dataset.trash) openCleanup(t.dataset.trash);
  if (t.id === "open-issue") { $("issue-note").textContent = ""; $("issue-dialog").showModal(); $("issue-slug").focus(); }
  if (t.dataset.comment) { $("comment-issue").value = t.dataset.comment; $("comment-note").textContent = ""; $("comment-dialog").showModal(); $("comment-text").focus(); }
  if (t.dataset.closeIssue) { $("close-issue").value = t.dataset.closeIssue; $("close-note").textContent = ""; $("close-dialog").showModal(); $("close-text").focus(); }
  if (t.dataset.close) $(t.dataset.close).close();
  if (t.closest("nav a")) document.body.classList.remove("open");
});
$("open-send").onclick = () => openSend(st && st.sessions[selected()]?.address || "");
document.addEventListener("change", e => { if (e.target.id === "issue-filter") $("view").innerHTML = issuesView(); });
async function openCleanup(sid) {
  const r = await fetch("cleanup.json?s=" + encodeURIComponent(sid), {cache: "no-store"});
  const p = await r.json();
  if (p.error) { $("note").textContent = p.error; return; }
  $("cleanup-session").value = p.session;
  $("cleanup-label").textContent = p.label;
  $("cleanup-steps").innerHTML = p.steps.map(s => `<div class="field check"><input type="checkbox" id="step-${s.step}" data-step="${s.step}" ${s.ticked ? "checked" : ""}>
    <label for="step-${s.step}">${esc(s.label)}</label></div>`).join("");
  const warn = [];
  if (p.changes.length) warn.push(`<div data-test="changes"><b>Uncommitted changes in its worktree</b>, lost if the worktree is deleted:<pre>${esc(p.changes.join("\n"))}</pre></div>`);
  if (p.unpushed.length) warn.push(`<div data-test="unpushed"><b>Commits on no remote</b>, lost if the branch is deleted:<pre>${esc(p.unpushed.join("\n"))}</pre></div>`);
  $("cleanup-warnings").innerHTML = warn.join("");
  $("cleanup-note").textContent = "";
  $("cleanup-dialog").showModal();
}
$("cleanup").addEventListener("submit", async e => {
  e.preventDefault();
  const steps = [...document.querySelectorAll("[data-step]")].filter(i => i.checked).map(i => i.dataset.step);
  const r = await fetch("cleanup", {method: "POST", headers: {"Content-Type": "application/json", "X-CSRF": csrf},
    body: JSON.stringify({session: $("cleanup-session").value, steps})});
  const out = await r.json();
  if (out.error) { $("cleanup-note").textContent = out.error; return; }
  $("cleanup-dialog").close(); location.hash = ""; await poll();
});
function dialogForm(form, note, dialog, build) {
  $(form).addEventListener("submit", async e => {
    e.preventDefault();
    const out = await act(build());
    if (out.error) { $(note).textContent = out.error; return; }
    $(dialog).close(); $(form).reset();
    if (out.issue && form === "issue") location.hash = issueHash(out.issue);
  });
}
dialogForm("issue", "issue-note", "issue-dialog", () => ({type: "issue_open", body: Object.fromEntries(Object.entries({
  slug: $("issue-slug").value.trim(), title: $("issue-title").value, description: $("issue-description").value, repo: $("issue-repo").value}).filter(([k, v]) => v))}));
dialogForm("comment", "comment-note", "comment-dialog", () => ({type: "issue_comment", body: {issue: $("comment-issue").value, text: $("comment-text").value}}));
dialogForm("close", "close-note", "close-dialog", () => ({type: "issue_close", body: {issue: $("close-issue").value, note: $("close-text").value}}));
$("open-start").onclick = openStart;
function field(f) {
  const id = "set-" + f.name, note = `<div class="mute">${esc(f.description)}</div>`;
  if (f.type === "boolean")
    return `<div class="field check"><input type="checkbox" id="${id}" data-setting="${esc(f.name)}" data-type="boolean" ${f.value ? "checked" : ""}><label for="${id}">${esc(f.label)}</label>${note}</div>`;
  return `<div class="field"><label for="${id}">${esc(f.label)}</label><input id="${id}" data-setting="${esc(f.name)}" data-type="${esc(f.type)}"
    ${f.type === "integer" ? 'type="number" step="1"' : ""} value="${esc(f.value)}">${note}</div>`;
}
function openSettings() { $("settings-fields").innerHTML = st.settings.map(field).join(""); $("settings-note").textContent = ""; $("settings-dialog").showModal(); }
$("open-settings").onclick = openSettings;
$("settings").addEventListener("submit", async e => {
  e.preventDefault();
  const values = {};
  document.querySelectorAll("[data-setting]").forEach(i => {
    values[i.dataset.setting] = i.dataset.type === "boolean" ? i.checked : i.dataset.type === "integer" ? Number(i.value) : i.value;
  });
  const r = await fetch("settings", {method: "POST", headers: {"Content-Type": "application/json", "X-CSRF": csrf}, body: JSON.stringify(values)});
  const out = await r.json();
  if (out.error) { $("settings-note").textContent = out.error; return; }
  $("settings-dialog").close(); await poll();
});
$("menu").onclick = () => document.body.classList.toggle("open");
$("type").onchange = render;
window.addEventListener("hashchange", render);
$("send").addEventListener("submit", async e => {
  e.preventDefault();
  const out = await act({type: "message", body: {to: $("to").value, text: $("text").value}});
  if (out.error) { $("send-note").textContent = out.error; return; }
  $("text").value = ""; $("send-dialog").close();
});
$("start").addEventListener("submit", async e => {
  e.preventDefault();
  const body = {type: $("type").value, key: $("key").value.trim(), task: $("task").value};
  body.repo = $("repo").value;
  const out = await act({type: "start", body});
  if (out.error) { $("start-note").textContent = out.error; return; }
  $("task").value = ""; $("key").value = ""; $("start-dialog").close(); location.hash = "#s=" + encodeURIComponent(out.session);
});
poll(); setInterval(poll, 2000);
"""


def shell(body: str, title: str = "Coordinator", csrf: str = "", script: str = "") -> str:
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{escape(title)}</title><style>{STYLE}</style></head><body data-csrf="{escape(csrf)}">{body}'
            f'{f"<script>{script}</script>" if script else ""}</body></html>')


def page(csrf: str, title: str = "Coordinator") -> str:
    body = """
<div class="app">
<nav aria-label="Sessions"><a id="home" class="item" href="#"><span class="name">Overview</span></a>
<a id="issues-link" class="item" href="#issues"><span class="name">Issues</span> <span class="mute" id="issue-count"></span></a><h2>Sessions</h2><div id="sessions"></div></nav>
<main>
<header><button id="menu" class="quiet" aria-label="Sessions">☰</button><h1 data-test="title">{title}</h1>
<button id="open-send">Message</button><button id="open-start">Start agent</button><button id="open-settings" class="quiet" aria-label="Settings" title="Settings">⚙</button></header>
<div id="note" role="status"></div>
<div id="view"></div>
</main>
</div>
<dialog id="send-dialog"><h2>Message a lane</h2><div id="send-note" class="mute"></div>
<form id="send"><select id="to" aria-label="to"></select><textarea id="text" rows="4" required aria-label="message"></textarea>
<div class="actions"><button type="button" class="quiet" data-close="send-dialog">Cancel</button><button>Send</button></div></form></dialog>
<dialog id="issue-dialog"><h2>Open an issue</h2><div id="issue-note" class="mute"></div>
<form id="issue"><select id="issue-repo" aria-label="repo" required></select>
<input id="issue-slug" required placeholder="Slug, such as fix-login" aria-label="slug" autocapitalize="off" autocorrect="off" spellcheck="false">
<input id="issue-title" required placeholder="Title" aria-label="title"><textarea id="issue-description" rows="4" placeholder="Description" aria-label="description"></textarea>
<div class="actions"><button type="button" class="quiet" data-close="issue-dialog">Cancel</button><button>Open</button></div></form></dialog>
<dialog id="comment-dialog"><h2>Comment</h2><div id="comment-note" class="mute"></div>
<form id="comment"><input type="hidden" id="comment-issue"><textarea id="comment-text" rows="4" required aria-label="comment"></textarea>
<div class="actions"><button type="button" class="quiet" data-close="comment-dialog">Cancel</button><button>Comment</button></div></form></dialog>
<dialog id="close-dialog"><h2>Close the issue</h2><div id="close-note" class="mute"></div>
<form id="close"><input type="hidden" id="close-issue"><textarea id="close-text" rows="3" required placeholder="What was done, or why it is closed" aria-label="closing note"></textarea>
<div class="actions"><button type="button" class="quiet" data-close="close-dialog">Cancel</button><button>Close it</button></div></form></dialog>
<dialog id="cleanup-dialog"><h2>Clean up <span id="cleanup-label"></span></h2><div id="cleanup-note" class="mute"></div>
<form id="cleanup"><input type="hidden" id="cleanup-session"><div id="cleanup-steps"></div><div id="cleanup-warnings" class="mute"></div>
<p class="mute">Steps run in this order. Forget tells every lane it messaged, then removes it and its messages.</p>
<div class="actions"><button type="button" class="quiet" data-close="cleanup-dialog">Cancel</button><button>Clean up</button></div></form></dialog>
<dialog id="settings-dialog"><h2>Server settings</h2><div id="settings-note" class="mute"></div>
<form id="settings"><div id="settings-fields"></div>
<div class="actions"><button type="button" class="quiet" data-close="settings-dialog">Cancel</button><button>Save</button></div></form></dialog>
<dialog id="start-dialog"><h2>Start an agent</h2><div id="start-note" class="mute"></div>
<form id="start"><input id="key" required placeholder="Lane, such as fix-login or web/login" aria-label="lane" autocapitalize="off" autocorrect="off" spellcheck="false"><select id="type" aria-label="agent type"></select><div id="type-desc" class="mute"></div>
<textarea id="task" rows="4" required placeholder="Task" aria-label="task"></textarea>
<select id="repo" aria-label="repo" required></select>
<div class="actions"><button type="button" class="quiet" data-close="start-dialog">Cancel</button><button>Start</button></div></form></dialog>
"""
    return shell(body.replace("{title}", escape(title)), title=title, csrf=csrf, script=SCRIPT)


def pair_page(error: str = "") -> str:
    note = f'<p id="note">{escape(error)}</p>' if error else ""
    return shell(f"""<main><h1>Pair this browser</h1>{note}<p class="mute">Run <code>mise run pair</code> for a code.</p>
<form method="post" action="pair" class="card"><input name="code" autocomplete="one-time-code" aria-label="code" required><button>Pair</button></form></main>""")
