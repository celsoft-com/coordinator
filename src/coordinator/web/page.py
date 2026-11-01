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
.name{font-weight:600}.mute{color:var(--mute);font-size:13px}
.chip{font-size:12px;border-radius:999px;padding:1px 8px;border:1px solid currentColor;max-width:100%}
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
.actions{display:flex;gap:8px;justify-content:flex-end}
.field{display:flex;flex-direction:column;gap:4px;margin-bottom:12px}.field label{font-weight:600}
.field.check{flex-direction:row;flex-wrap:wrap;align-items:center}.field.check .mute{flex-basis:100%}
#note{min-height:1.2em;color:var(--warn)}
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
const selected = () => decodeURIComponent((location.hash.match(/^#s=(.+)$/) || [])[1] || "");
const stateOf = s => s.state || "unknown";
const chip = s => `<span class="chip s-${esc(stateOf(s))}" data-test="chip">${esc(stateOf(s))}${s.status ? " : " + esc(s.status) : ""}</span>`;
const waiting = s => !s.ended && s.state === "starting" && s.kind === "agent" && Date.now() - new Date(s.started) > 20000;
const repoOf = s => s.repo || (s.kind === "user" ? "your Session" : "no repo");

function entry(s, text) {
  return `<div data-session="${esc(s.id)}"><a class="item ${selected() === s.id ? "sel" : ""}" href="#s=${encodeURIComponent(s.id)}">
    <div class="row"><span class="name">${text}</span>${chip(s)}</div></a></div>`;
}
function keyNode(n) {
  const sessions = n.sessions.map(id => st.sessions[id]);
  const kids = n.children.map(keyNode).join("");
  if (sessions.length === 1 && !kids) {
    const s = sessions[0];
    return `<div data-key="${esc(n.path)}" data-session="${esc(s.id)}"><a class="item ${selected() === s.id ? "sel" : ""}" href="#s=${encodeURIComponent(s.id)}">
      <div class="row"><span class="name">${esc(n.name)}</span>${chip(s)}</div><div class="mute" data-test="repo">${esc(repoOf(s))}</div></a></div>`;
  }
  return `<div data-key="${esc(n.path)}"><div class="item"><span class="name">${esc(n.name)}</span></div>
    <div class="kids">${sessions.map(s => entry(s, esc(repoOf(s)))).join("")}${kids}</div></div>`;
}
function msgLine(m) {
  const pending = m.to !== st.bus && m.to !== "sean" && !m.delivered;
  return `<div class="msg" data-msg="${m.id}"><div class="row"><span class="name">${esc(m.from_label)} → ${esc(m.to_label)}</span>
    <span class="mute">${esc(m.type)} · ${when(m.at)}${pending ? " · not read yet" : ""}</span></div><div>${esc(m.text)}</div></div>`;
}
const link = id => st.sessions[id] ? `<a href="#s=${encodeURIComponent(id)}">${esc(st.sessions[id].key)}</a>` : esc(id);
function detail(s) {
  const kind = s.kind === "user" ? (s.wired ? "your Session, wired to the bus" : "your Session") : `agent · ${esc(s.type)}`;
  const thread = st.messages.filter(m => m.from === s.id || m.to === s.id).reverse();
  const msg = s.wired && !s.ended ? `<button class="quiet" data-to="${esc(s.id)}">Message</button>` : "";
  const stop = s.kind === "agent" && !s.ended ? `<button class="quiet" data-stop="${esc(s.id)}">Stop</button>` : "";
  const by = s.parent === "sean" ? "you" : s.parent ? link(s.parent) : "";
  return `<div data-detail="${esc(s.id)}">
    <div class="row"><h2 style="margin:8px 0" data-test="key">${esc(s.key)}</h2>${chip(s)}</div>
    <div class="mute" data-test="uuid" style="font-size:11px">${esc(s.id)}</div>
    <div class="mute" data-test="repo">${esc(repoOf(s))}</div>
    <div class="mute">${kind}${by ? " · started by " + by : ""}</div>
    <div class="mute">started ${when(s.started)}${s.pane ? " · pane " + esc(s.pane) : ""}</div>
    ${waiting(s) ? `<div class="card" data-test="waiting">Waiting in its Herdr tab${s.pane ? " (pane " + esc(s.pane) + ")" : ""}, likely on Claude's folder trust screen. Answer it there.</div>` : ""}
    <div class="row" style="margin:8px 0">${msg}${stop}</div>
    ${s.task ? `<h2>Task</h2><div class="card" data-test="task">${esc(s.task)}</div>` : ""}
    ${s.started_ids.length ? `<h2>Agents it started</h2>${s.started_ids.map(id => `<div>${link(id)} ${chip(st.sessions[id])}</div>`).join("")}` : ""}
    <h2>Messages</h2><div id="thread" class="card">${thread.map(msgLine).join("") || `<p class="mute">None yet.</p>`}</div>
  </div>`;
}
function home() {
  return `<h2>For you</h2><div id="inbox">${st.inbox.length ? st.inbox.slice(-20).reverse().map(msgLine).join("") : `<p class="mute">Nothing for you.</p>`}</div>
    <h2>All Messages</h2><div id="log" class="card">${st.messages.slice(-100).reverse().map(msgLine).join("") || `<p class="mute">No Messages yet.</p>`}</div>`;
}
function render() {
  if (!st) return;
  $("sessions").innerHTML = st.tree.length ? st.tree.map(keyNode).join("") : `<p class="mute">No Sessions in Herdr.</p>`;
  const s = st.sessions[selected()];
  $("view").innerHTML = s ? detail(s) : home();
  $("home").className = "item" + (s ? "" : " sel");
  if ($("type").options.length !== st.types.length) $("type").innerHTML = st.types.map(t => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join("");
  if ($("repo").dataset.list !== st.repos.join(",")) {
    const keep = $("repo").value;
    $("repo").innerHTML = `<option value="">Repo</option>` + st.repos.map(r => `<option>${esc(r)}</option>`).join("");
    if (st.repos.includes(keep)) $("repo").value = keep;
    $("repo").dataset.list = st.repos.join(",");
  }
  const desc = st.types.find(t => t.name === $("type").value);
  $("type-desc").textContent = desc ? desc.description : "";
  const live = Object.values(st.sessions).filter(s => s.wired).sort((a, b) => a.key.localeCompare(b.key));
  const want = live.map(s => s.id).join(",");
  if ($("to").dataset.live !== want) {
    const keep = $("to").value;
    $("to").innerHTML = live.map(s => `<option value="${esc(s.id)}">${esc(s.key)} · ${esc(repoOf(s))}</option>`).join("");
    if (live.some(s => s.id === keep)) $("to").value = keep;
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
  if (t.dataset.to) openSend(t.dataset.to);
  if (t.dataset.close) $(t.dataset.close).close();
  if (t.closest("nav a")) document.body.classList.remove("open");
});
$("open-send").onclick = () => openSend(st && st.sessions[selected()]?.wired ? selected() : "");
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
  $("task").value = ""; $("key").value = ""; $("start-dialog").close(); location.hash = "#s=" + encodeURIComponent(out.started);
});
poll(); setInterval(poll, 2000);
"""


def shell(body: str, title: str = "Coordinator", csrf: str = "", script: str = "") -> str:
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{escape(title)}</title><style>{STYLE}</style></head><body data-csrf="{escape(csrf)}">{body}'
            f'{f"<script>{script}</script>" if script else ""}</body></html>')


def page(csrf: str) -> str:
    body = """
<div class="app">
<nav aria-label="Sessions"><a id="home" class="item" href="#"><span class="name">Overview</span></a><h2>Sessions</h2><div id="sessions"></div></nav>
<main>
<header><button id="menu" class="quiet" aria-label="Sessions">☰</button><h1>Coordinator</h1>
<button id="open-send">Message</button><button id="open-start">Start agent</button><button id="open-settings" class="quiet" aria-label="Settings" title="Settings">⚙</button></header>
<div id="note" role="status"></div>
<div id="view"></div>
</main>
</div>
<dialog id="send-dialog"><h2>Message a Session</h2><div id="send-note" class="mute"></div>
<form id="send"><select id="to" aria-label="to"></select><textarea id="text" rows="4" required aria-label="message"></textarea>
<div class="actions"><button type="button" class="quiet" data-close="send-dialog">Cancel</button><button>Send</button></div></form></dialog>
<dialog id="settings-dialog"><h2>Server settings</h2><div id="settings-note" class="mute"></div>
<form id="settings"><div id="settings-fields"></div>
<div class="actions"><button type="button" class="quiet" data-close="settings-dialog">Cancel</button><button>Save</button></div></form></dialog>
<dialog id="start-dialog"><h2>Start an agent</h2><div id="start-note" class="mute"></div>
<form id="start"><input id="key" required placeholder="Key, such as fix-login or web/login" aria-label="key" autocapitalize="off" autocorrect="off" spellcheck="false"><select id="type" aria-label="agent type"></select><div id="type-desc" class="mute"></div>
<textarea id="task" rows="4" required placeholder="Task" aria-label="task"></textarea>
<select id="repo" aria-label="repo" required></select>
<div class="actions"><button type="button" class="quiet" data-close="start-dialog">Cancel</button><button>Start</button></div></form></dialog>
"""
    return shell(body, csrf=csrf, script=SCRIPT)


def pair_page(error: str = "") -> str:
    note = f'<p id="note">{escape(error)}</p>' if error else ""
    return shell(f"""<main><h1>Pair this browser</h1>{note}<p class="mute">Run <code>mise run pair</code> for a code.</p>
<form method="post" action="pair" class="card"><input name="code" autocomplete="one-time-code" aria-label="code" required><button>Pair</button></form></main>""")
