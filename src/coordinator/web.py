"""The Web Page: one HTML shell whose script renders /state.json, and the pairing page."""

from html import escape

STYLE = """
:root{--bg:#fff;--fg:#1d1d1f;--mute:#6e6e73;--line:#e5e5ea;--card:#f7f7f9;--work:#0a7d32;--warn:#b25000;--idle:#6e6e73;--accent:#0057d9}
@media (prefers-color-scheme:dark){:root{--bg:#111;--fg:#f2f2f2;--mute:#9a9aa0;--line:#2c2c2e;--card:#1b1b1d;--work:#4cc36b;--warn:#ff9f43;--idle:#9a9aa0;--accent:#5ea2ff}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.4 -apple-system,system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:860px;margin:0 auto;padding:12px 16px 80px}
h1{font-size:20px;margin:4px 0 12px}h2{font-size:16px;margin:20px 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:8px 0}
.kids{margin-left:14px;border-left:2px solid var(--line);padding-left:8px}
.row{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.name{font-weight:600}.mute{color:var(--mute);font-size:13px}
.chip{font-size:12px;border-radius:999px;padding:1px 8px;border:1px solid currentColor}
.s-working{color:var(--work)}.s-blocked{color:var(--warn)}.s-idle,.s-done,.s-starting,.s-unknown{color:var(--idle)}.s-gone,.s-stopped,.s-failed{color:var(--mute)}
.ended{opacity:.6}
.msg{border-bottom:1px solid var(--line);padding:6px 0}
form{display:flex;flex-direction:column;gap:6px}
input,textarea,select,button{font:inherit;padding:8px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--fg);max-width:100%}
button{background:var(--accent);color:#fff;border:0;cursor:pointer}
button.quiet{background:transparent;color:var(--accent);border:1px solid var(--line)}
details summary{cursor:pointer;color:var(--accent)}
#note{min-height:1.2em;color:var(--warn)}
"""

SCRIPT = r"""
const csrf = document.body.dataset.csrf;
let last = "";
const esc = s => (s == null ? "" : String(s)).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const when = t => t ? new Date(t).toLocaleTimeString([], {hour: "numeric", minute: "2-digit"}) : "";
function chip(s) {
  const state = s.ended ? (s.herdr === "stopped" ? "stopped" : "gone") : (s.herdr || "unknown");
  return `<span class="chip s-${esc(state)}" data-test="chip">${esc(state)}${s.status ? " : " + esc(s.status) : ""}</span>`;
}
function node(s) {
  const label = s.kind === "user" ? (s.title || s.id) : s.id;
  const kind = s.kind === "user" ? (s.wired ? "your Session, wired" : "your Session") : `agent · ${esc(s.type)}`;
  const stop = s.kind === "agent" && !s.ended ? `<button class="quiet" data-stop="${esc(s.id)}">Stop</button>` : "";
  const msg = (s.wired && !s.ended) ? `<button class="quiet" data-to="${esc(s.id)}">Message</button>` : "";
  return `<div class="card ${s.ended ? "ended" : ""}" data-session="${esc(s.id)}">
    <div class="row"><span class="name">${esc(label)}</span>${chip(s)}<span class="mute">${kind} · ${esc(s.id)}</span></div>
    ${s.task ? `<details><summary>Task</summary><div data-test="task">${esc(s.task)}</div></details>` : ""}
    <div class="row mute">started ${when(s.started)}${s.ended ? " · ended " + when(s.ended) : ""}${s.pane ? " · pane " + esc(s.pane) : ""}</div>
    <div class="row">${msg}${stop}</div>
    ${s.children.length ? `<div class="kids">${s.children.map(node).join("")}</div>` : ""}
  </div>`;
}
function msgLine(m) {
  return `<div class="msg" data-msg="${m.id}"><div class="row"><span class="name">${esc(m.from)} → ${esc(m.to)}</span>
    <span class="mute">${esc(m.type)} · ${when(m.at)}${m.to !== "bus" && m.to !== "sean" && !m.delivered ? " · not delivered yet" : ""}</span></div>
    <div>${esc(m.text)}</div></div>`;
}
function render(st) {
  document.getElementById("sessions").innerHTML = st.roots.length ? st.roots.map(node).join("") : `<p class="mute">No Sessions in Herdr.</p>`;
  document.getElementById("inbox").innerHTML = st.inbox.length ? st.inbox.slice(-20).reverse().map(msgLine).join("") : `<p class="mute">Nothing for you.</p>`;
  document.getElementById("log").innerHTML = st.messages.slice(-100).reverse().map(msgLine).join("") || `<p class="mute">No Messages yet.</p>`;
  const sel = document.getElementById("type");
  if (sel.options.length !== st.types.length) sel.innerHTML = st.types.map(t => `<option value="${esc(t.name)}" title="${esc(t.description)}">${esc(t.name)}</option>`).join("");
  const to = document.getElementById("to");
  const want = st.live.join(",");
  if (to.dataset.live !== want) { const keep = to.value; to.innerHTML = st.live.map(n => `<option>${esc(n)}</option>`).join(""); if (st.live.includes(keep)) to.value = keep; to.dataset.live = want; }
}
async function poll() {
  try {
    const r = await fetch("state.json", {cache: "no-store"});
    if (r.status === 401) { location.href = "pair"; return; }
    const text = await r.text();
    if (text !== last) { last = text; render(JSON.parse(text)); }
  } catch (e) {}
}
async function act(body) {
  const r = await fetch("act", {method: "POST", headers: {"Content-Type": "application/json", "X-CSRF": csrf}, body: JSON.stringify(body)});
  const out = await r.json();
  document.getElementById("note").textContent = out.error ? out.error : "";
  await poll();
  return out;
}
document.addEventListener("click", e => {
  const t = e.target;
  if (t.dataset.stop) act({type: "stop", body: {to: t.dataset.stop}});
  if (t.dataset.to) { document.getElementById("to").value = t.dataset.to; document.getElementById("text").focus(); }
});
document.getElementById("send").addEventListener("submit", async e => {
  e.preventDefault();
  const out = await act({type: "message", body: {to: document.getElementById("to").value, text: document.getElementById("text").value}});
  if (!out.error) document.getElementById("text").value = "";
});
document.getElementById("start").addEventListener("submit", async e => {
  e.preventDefault();
  const body = {type: document.getElementById("type").value, task: document.getElementById("task").value};
  const cwd = document.getElementById("cwd").value.trim();
  if (cwd) body.cwd = cwd;
  const out = await act({type: "start", body});
  if (!out.error) document.getElementById("task").value = "";
});
poll(); setInterval(poll, 2000);
"""


def shell(body: str, title: str = "Coordinator", csrf: str = "", script: str = "") -> str:
    return (f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{escape(title)}</title><style>{STYLE}</style></head><body data-csrf="{escape(csrf)}"><main>{body}</main>'
            f'{f"<script>{script}</script>" if script else ""}</body></html>')


def page(csrf: str) -> str:
    body = """
<h1>Coordinator</h1>
<div id="note" role="status"></div>
<h2>For you</h2><div id="inbox"></div>
<h2>Sessions</h2><div id="sessions"></div>
<h2>Message a Session</h2>
<form id="send" class="card"><select id="to" aria-label="to"></select><textarea id="text" rows="3" required aria-label="message"></textarea><button>Send</button></form>
<h2>Start an agent</h2>
<form id="start" class="card"><select id="type" aria-label="agent type"></select>
<textarea id="task" rows="3" required placeholder="Task" aria-label="task"></textarea>
<input id="cwd" placeholder="Folder (default: your home)" aria-label="folder"><button>Start</button></form>
<h2>All Messages</h2><div id="log" class="card"></div>
"""
    return shell(body, csrf=csrf, script=SCRIPT)


def pair_page(error: str = "") -> str:
    note = f'<p id="note">{escape(error)}</p>' if error else ""
    return shell(f"""<h1>Pair this browser</h1>{note}<p class="mute">Run <code>mise run pair</code> for a code.</p>
<form method="post" action="pair" class="card"><input name="code" autocomplete="one-time-code" aria-label="code" required><button>Pair</button></form>""")
