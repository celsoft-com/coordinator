import hashlib
import hmac
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import threading
import time
from html import escape
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs

from coordinator import decisions, heartbeat, herdr, issues, launch, plans, quality, system
from coordinator.effort import ROOT, Effort, headline
from coordinator.watch import fmt

WEB = ROOT / "tmp" / "web"
PORT = 8787
SERVE_PORT = 8443
CODE_MINUTES = 10
CODE_TRIES = 5
SESSION_DAYS = 30
COOKIE = "coord_session"
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
MAX_BODY = 16384
LOCK = threading.Lock()


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _read(name: str, default):
    path = WEB / name
    return json.loads(path.read_text()) if path.exists() else default


def _write(name: str, data) -> None:
    WEB.mkdir(parents=True, exist_ok=True)
    path = WEB / name
    path.write_text(json.dumps(data))
    path.chmod(0o600)


def new_pairing_code() -> str:
    code = "".join(secrets.choice(ALPHABET) for _ in range(8))
    with LOCK:
        _write("pairing.json", {"hash": _hash(code), "expires": time.time() + CODE_MINUTES * 60, "tries": 0})
    return code


def redeem(code: str) -> str | None:
    with LOCK:
        pairing = _read("pairing.json", None)
        if not pairing or time.time() > pairing["expires"]:
            return None
        if not hmac.compare_digest(pairing["hash"], _hash(code.strip().upper())):
            pairing["tries"] += 1
            if pairing["tries"] >= CODE_TRIES:
                (WEB / "pairing.json").unlink()
            else:
                _write("pairing.json", pairing)
            return None
        (WEB / "pairing.json").unlink()
        token = secrets.token_urlsafe(32)
        sessions = {h: s for h, s in _read("sessions.json", {}).items() if s["expires"] > time.time()}
        sessions[_hash(token)] = {"expires": time.time() + SESSION_DAYS * 86400}
        _write("sessions.json", sessions)
        return token


def session_valid(token: str | None) -> bool:
    session = _read("sessions.json", {}).get(_hash(token)) if token else None
    return bool(session) and session["expires"] > time.time()


def revoke_sessions() -> None:
    with LOCK:
        _write("sessions.json", {})


def _secret() -> str:
    with LOCK:
        if not (WEB / "secret").exists():
            _write("secret", secrets.token_hex(32))
    return (WEB / "secret").read_text()


def csrf_token(token: str) -> str:
    return hmac.new(_secret().encode(), token.encode(), "sha256").hexdigest()


def tailscale_name() -> str | None:
    try:
        proc = subprocess.run(["tailscale", "status", "--self", "--json"], capture_output=True, text=True, timeout=10)
        return json.loads(proc.stdout)["Self"]["DNSName"].rstrip(".") or None
    except (OSError, ValueError, KeyError, subprocess.TimeoutExpired):
        return None


def public_url(port: int) -> str:
    name = tailscale_name()
    return f"https://{name}:{SERVE_PORT}/" if name else f"http://127.0.0.1:{port}/"


def plan_link(slug: str) -> str:
    return f"{public_url(PORT)}#b-p-{slug}"


def effort_link(slug: str) -> str:
    return f"{public_url(PORT)}#b-e-{slug}"


def overview() -> list[dict]:
    try:
        snap = herdr.snapshot()
    except herdr.HerdrError:
        snap = {"agents": [], "workspaces": [], "tabs": []}
    live = {a["pane_id"]: a["agent_status"] for a in snap["agents"]}
    spaces = herdr.space_names(snap)
    efforts = []
    for slug in Effort.all():
        effort = Effort(slug)
        said = {j["agent"]: j["said"] for j in effort.journal(300) if j.get("event") == "checkin" and j.get("said")}
        agents = [
            {"name": name, "space": spaces.get(e.get("pane_id"), ""), "status": live.get(e.get("pane_id"), "gone"), "doing": e.get("focus") or said.get(name, ""),
             **launch.state(e.get("session"))}
            for name, e in effort.roster.items()
        ]
        efforts.append({
            "slug": slug,
            "coordinator": live.get(effort.settings.get("coordinator_pane"), "stopped"),
            "coordinator_launch": launch.state(effort.settings.get("session_id")),
            "hold": (effort.settings.get("hold") or {}).get("reason"),
            "agents": agents,
            "pending": effort.pending,
            "resolved": effort.resolved(3),
            "report": next(iter(effort.reports(1)), None),
        })
    return efforts


STYLE = """
:root{--bg:#f6f6f4;--card:#fff;--ink:#1d1d1b;--dim:#6b6b66;--line:#deded8;--accent:#2f5bd3;--sean:#e9efff}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--card:#1e1e1e;--ink:#ecece8;--dim:#9a9a94;--line:#333;--accent:#7f9cff;--sean:#24304f}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 -apple-system,system-ui,sans-serif;overflow-anchor:none}
main{max-width:640px;margin:0 auto;padding:12px 16px 48px}
h1{font-size:20px;margin:8px 0 16px}h2{font-size:17px;margin:0 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin:0 0 14px}
.dim{color:var(--dim);font-size:14px}.row{margin:6px 0}.who{font-weight:600}
.decision{border-color:var(--accent)}.ctx{white-space:pre-wrap;margin:6px 0 10px}
.msg{padding:8px 10px;border-radius:8px;margin:6px 0;white-space:pre-wrap;background:var(--bg)}.msg.sean{background:var(--sean)}
form{margin:6px 0}button{font:inherit;padding:10px 14px;border-radius:10px;border:1px solid var(--accent);background:var(--card);color:var(--accent);margin:4px 6px 4px 0}
button.primary{background:var(--accent);color:#fff}
.status{border-left:3px solid var(--accent);padding:2px 0 2px 10px;margin:0 0 12px}.status.done{border-color:#2e9d5b}.status.blocked{border-color:#d9822b}.status.abandoned{border-color:#888}
.results{margin:6px 0;padding-left:20px}.results li{margin:4px 0;overflow-wrap:anywhere}a{color:var(--accent)}
textarea,input{font:inherit;width:100%;box-sizing:border-box;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink)}
"""

# Polls /state and patches only changed blocks in place: never a reload, never touching a block Sean is typing in or focused on,
# and holding the first visible block still so content changing above it does not move the page.
UPDATE = """
(function(){
var version=document.body.dataset.version;
function busy(el){var a=document.activeElement;if(a&&a!==document.body&&el.contains(a))return true;
var t=el.querySelectorAll('textarea,input');for(var i=0;i<t.length;i++){if(t[i].value)return true}return false}
function anchor(){var bs=document.querySelectorAll('.block');for(var i=0;i<bs.length;i++){var r=bs[i].getBoundingClientRect();if(r.bottom>0)return{el:bs[i],top:r.top}}return null}
function apply(d){var held=false,a=anchor();
d.sections.forEach(function(s){var sec=document.getElementById('s-'+s.id);if(!sec)return;var want={};
s.blocks.forEach(function(b){want['b-'+b.id]=1});
Array.prototype.slice.call(sec.children).forEach(function(c){if(!want[c.id]){if(busy(c))held=true;else sec.removeChild(c)}});
var prev=null;s.blocks.forEach(function(b){var el=document.getElementById('b-'+b.id);
if(!el){el=document.createElement('div');el.id='b-'+b.id;el.className='block';el.dataset.hash='';}
var next=prev?prev.nextSibling:sec.firstChild;if(el!==next){if(el.parentNode&&busy(el))held=true;else sec.insertBefore(el,next)}
if(el.dataset.hash!==b.hash){if(busy(el))held=true;else{el.innerHTML=b.html;el.dataset.hash=b.hash}}prev=el})});
if(a&&a.el.isConnected){var dy=a.el.getBoundingClientRect().top-a.top;if(dy)window.scrollBy(0,dy)}
if(!held)version=d.version}
function poll(){fetch('/state',{credentials:'same-origin',cache:'no-store'}).then(function(r){return r.ok?r.json():null})
.then(function(d){if(d&&d.version!==version)apply(d)}).catch(function(){})}
setInterval(poll,10000);document.addEventListener('visibilitychange',function(){if(!document.hidden)poll()});
})();
"""


def page(title: str, body: str, script: str = "", version: str = "") -> str:
    tail = f"<script>{script}</script>" if script else ""
    data = f' data-version="{version}"' if version else ""
    return (
        f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{escape(title)}</title><style>{STYLE}</style></head><body{data}><main>{body}</main>{tail}</body></html>"
    )


def pair_page(error: str = "") -> str:
    note = f'<p class="dim">{escape(error)}</p>' if error else ""
    return page("Pair", (
        '<h1>Pair this phone</h1><div class="card"><p>Enter the code the Overwatcher sent you.</p>'
        f'{note}<form method="post" action="/pair"><input name="code" autocomplete="one-time-code" autocapitalize="characters" required>'
        '<button class="primary">Pair</button></form></div>'
    ))


def _context(item: dict) -> str:
    if item.get("context"):
        return item["context"] + (f"\nThe change: {item['change']}" if item.get("change") else "")
    return f"{item.get('agent')} asks: {item.get('request')}\nDraft reply: {item.get('draft')}\nWhy it came to you: {item.get('reason', '')}"


def _decision(slug: str, pid: str, item: dict, csrf: str) -> str:
    hidden = f'<input type="hidden" name="csrf" value="{csrf}"><input type="hidden" name="effort" value="{escape(slug)}"><input type="hidden" name="id" value="{escape(pid)}">'
    choices = item.get("choices") or (["Send the draft"] if item.get("draft") else [])
    buttons = "".join(f'<form method="post" action="/answer">{hidden}<button name="text" value="{escape(c)}">{escape(c)}</button></form>' for c in choices)
    thread = "".join(f'<div class="msg {escape(m["from"])}"><span class="who">{"You" if m["from"] == "sean" else "Coordinator"}:</span> {escape(m["text"])}</div>' for m in item.get("thread", []))
    return (
        f'<div class="card decision" id="{escape(slug)}-{escape(pid)}"><div class="dim">{escape(pid)}'
        f'{" · " + escape(headline(item)) if headline(item) else ""}</div><div class="ctx">{escape(_context(item))}</div>{thread}{buttons}'
        f'<form method="post" action="/answer">{hidden}<textarea name="text" rows="2" placeholder="Or write a reply"></textarea>'
        '<button class="primary">Send</button></form></div>'
    )


STATE_NAMES = {"working": "Working", "blocked": "Blocked on Sean", "done": "Done", "abandoned": "Abandoned"}


def _report(report: dict | None) -> str:
    if not report:
        return ""
    results = "".join(
        f'<li><a href="{escape(r["url"])}" rel="noopener noreferrer">{escape(r["label"])}</a></li>' if r.get("url")
        else f'<li><span class="who">{escape(r["label"])}:</span> {escape(r["value"])}</li>'
        for r in report["results"]
    )
    results = f'<ul class="results">{results}</ul>' if results else ""
    return (
        f'<div class="status {escape(report["state"])}"><span class="who">{escape(STATE_NAMES.get(report["state"], report["state"]))}</span>'
        f' <span class="dim">updated {escape(report["at"][:16].replace("T", " "))} UTC</span>'
        f'{results}<div class="ctx">{escape(report["summary"])}</div></div>'
    )


def sections(efforts: list[dict], csrf: str) -> list[dict]:
    waiting = [(e["slug"], pid, item) for e in efforts for pid, item in e["pending"].items() if pid not in decisions.answered(e["pending"])]
    decided = [("waiting", f"<h2>Waiting on you ({len(waiting)})</h2>")] if waiting else []
    decided += [(f"d-{slug}-{pid}", _decision(slug, pid, item, csrf)) for slug, pid, item in waiting]
    cards = []
    for e in efforts:
        rows = "".join(
            f'<div class="row"><span class="who">{escape(a["space"] or a["name"])}</span> <span class="dim">{escape(a["status"])}'
            + (f' · {escape(a["model"])} · Remote Control {escape(a["remote_control"])}' if a.get("model") else "") + '</span>'
            f'<div class="dim">{escape(a["doing"][:240])}</div></div>'
            for a in e["agents"]
        ) or '<div class="dim">No agents yet.</div>'
        acting = "".join(f'<div class="dim">Answered {escape(pid)}: {escape(text[:160])} · Coordinator acting</div>' for pid, text in decisions.answered(e["pending"]).items())
        done = acting + "".join(f'<div class="dim">Settled {escape(r["id"])}: {escape(str(r.get("outcome") or ""))[:160]}</div>' for r in reversed(e["resolved"]))
        cards.append((f"e-{e['slug']}", (
            f'<div class="card"><h2>{escape(e["slug"])}</h2>{_report(e.get("report"))}<div class="dim">Coordinator: {escape(e["coordinator"])}'
            + (f' · {escape(e["coordinator_launch"]["model"])} · Remote Control {escape(e["coordinator_launch"]["remote_control"])}' if e.get("coordinator_launch", {}).get("model") else "")
            + f' · {len(e["pending"]) - len(decisions.answered(e["pending"]))} waiting on you</div>'
            + (f'<div class="dim">Holding: {escape(e["hold"])}</div>' if e.get("hold") else "") + f'{rows}{done}</div>'
        )))
    if not efforts:
        cards.append(("no-efforts", '<div class="card dim">No Efforts yet.</div>'))
    quality_html = _quality_section()
    issue_blocks = _issues([i for i in issues.issues() if i["status"] == "open"])
    found = [("decisions", decided), ("efforts", cards), ("plans", _plans()), ("quality", [("quality", quality_html)] if quality_html else []), ("issues", issue_blocks)]
    return [{"id": sid, "blocks": [{"id": bid, "html": html, "hash": digest(html)} for bid, html in blocks]} for sid, blocks in found]


def digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def state(efforts: list[dict], csrf: str) -> dict:
    found = sections(efforts, csrf)
    return {"version": digest(json.dumps(found, sort_keys=True)), "sections": found}


def render(efforts: list[dict], csrf: str) -> str:
    data = state(efforts, csrf)
    body = "<h1>Coordinators</h1>" + "".join(
        f'<section id="s-{escape(s["id"])}">' + "".join(f'<div class="block" id="b-{escape(b["id"])}" data-hash="{b["hash"]}">{b["html"]}</div>' for b in s["blocks"]) + "</section>"
        for s in data["sections"]
    )
    return page("Coordinators", body, UPDATE, data["version"])


def _plan(plan: dict) -> str:
    def items(values: list, render) -> str:
        return "<ul>" + "".join(f"<li>{render(v)}</li>" for v in values) + "</ul>" if values else ""

    def piece(p: dict) -> str:
        where = f'{p["kind"]}' + (f' · {p["repo"]}' if p.get("repo") else "") + (f' · routed to {p["routed_to"]}' if p.get("routed_to") else "")
        return f'<span class="who">{escape(p["id"])}: {escape(p["title"])}</span> <span class="dim">{escape(where)}</span><div class="ctx">{escape(p["delivers"])}</div>'

    def question(q: dict) -> str:
        return f'{escape(q["id"])}: {escape(q["text"])}' + (f'<div class="dim">{escape(q["answer"])}</div>' if q.get("answer") else ' <span class="dim">open</span>')

    def text(value: str) -> str:
        return f'<div class="ctx">{escape(value)}</div>' if value else ""

    parts = [
        ("Problem", text(plan["problem"])),
        ("How Sean wants it to work", text(plan["behavior"])),
        ("Approach", text(plan["approach"])),
        ("Current limitations", items(plan["limitations"], escape)),
        ("Key details and constraints", items(plan["details"], escape)),
        ("Designs", items(plan["designs"], lambda d: f'<a href="{escape(d["url"])}" target="_blank" rel="noopener">{escape(d["title"])}</a>')),
        ("Pieces", items(plan["pieces"], piece)),
        ("Questions", items(plan["questions"], question)),
        ("Lessons", items(plan["lessons"], lambda lesson: escape(lesson["text"]))),
    ]
    body = "".join(f"<h3>{name}</h3>{html}" for name, html in parts if html)
    return f'<div class="card"><h2>{escape(plan["title"])}</h2><div class="dim">Plan {escape(plan["slug"])} · {escape(plan["status"])}</div>{body}</div>'


def _plans() -> list[tuple[str, str]]:
    found = []
    for slug in plans.all_slugs():
        try:
            plan = plans.read(slug)
        except ValueError:
            continue
        # The Planner writes plan.json by hand, so render only what validates rather than break the page.
        found.append((f"p-{slug}", _plan(plan) if not plans.problems(plan) else f'<div class="card"><h2>{escape(slug)}</h2><div class="dim">Plan data is being edited.</div></div>'))
    return [("plans-head", f"<h1>Plans ({len(found)})</h1>"), *found] if found else []


def _issues(found: list[dict]) -> list[tuple[str, str]]:
    if not found:
        return []
    cards = [("issues-head", f"<h1>Follow-ups ({len(found)} open)</h1>")]
    for repo in sorted({i["repo"] for i in found}):
        rows = "".join(
            f'<div class="row"><span class="who">{escape(i["title"])}</span><div class="ctx">{escape(i["details"])}</div>'
            f'<div class="dim">{escape(" · ".join(filter(None, [i["id"], i["at"][:10], i.get("effort"), i.get("agent"), i.get("branch"), i.get("pr") and "PR " + i["pr"]])))}</div></div>'
            for i in found if i["repo"] == repo
        )
        cards.append((f"i-{repo}", f'<div class="card"><h2>{escape(repo)}</h2>{rows}</div>'))
    return cards


def answer(slug: str, pid: str, text: str) -> dict | str:
    Effort(slug).add_to_thread(pid, "sean", text)
    return system.answer_decision(slug, pid, text)


PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'"
# The architecture report is HTML a reviewer agent wrote: sandboxed to an opaque origin, so its scripts can never act as Sean on this site.
REPORT_CSP = (
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' https://cdn.tailwindcss.com https://cdn.jsdelivr.net https://unpkg.com; "
    "style-src 'unsafe-inline' https:; img-src data: https:; font-src https: data:; frame-ancestors 'none'"
)


def _quality_section() -> str:
    rows = "".join(
        f'<div class="row"><a class="who" href="/quality/{escape(r["slug"])}/{escape(r["repo"])}">{escape(r["repo"])}</a> '
        f'<span class="dim">{escape(r["reviewed_at"][:10])} · {r.get("count", 0)} recommendations'
        f'{" · <a href=" + chr(34) + "/quality/" + escape(r["slug"]) + "/" + escape(r["repo"]) + "/architecture" + chr(34) + ">architecture report</a>" if r["html"] else ""}</span></div>'
        for r in quality.reports()
    )
    return f'<h1>Quality</h1><div class="card">{rows}</div>' if rows else ""


def quality_page(slug: str, key: str, review: dict, has_html: bool) -> str:
    baseline = review.get("baseline_tests") or {}
    head = " · ".join(filter(None, [review.get("commit") and f"commit {review['commit']}", baseline.get("result") and f"tests: {baseline['result']}"]))
    link = f'<p><a href="/quality/{escape(slug)}/{escape(key)}/architecture">Architecture report</a></p>' if has_html else ""
    cards = "".join(
        f'<div class="card"><div class="dim">{escape(r["id"])} · {escape(r["rating"])}</div><h2>{escape(r["title"])}</h2>'
        f'<div class="ctx">Example: {escape(r["example"])}\nRefactor: {escape(r["refactor"])}\nFiles: {escape(", ".join(r["files"]) if isinstance(r["files"], list) else r["files"])}'
        f'{chr(10) + "Why: " + escape(r["why"]) if r.get("why") else ""}</div></div>'
        for r in review["recommendations"]
    )
    return page(f"Quality: {key}", f'<p><a href="/">Back</a></p><h1>Quality review: {escape(key)}</h1><div class="dim">{escape(head)}</div>{link}{cards}')


class Handler(BaseHTTPRequestHandler):
    server_version = "coord"
    sys_version = ""

    def log_message(self, *args) -> None:
        pass

    def _send(self, code: int, body: str = "", headers: tuple = (), csp: str = PAGE_CSP, ctype: str = "text/html; charset=utf-8") -> None:
        data = body.encode()
        self.send_response(code)
        for key, value in [
            ("Content-Type", ctype), ("Content-Length", str(len(data))), ("Cache-Control", "no-store"),
            ("X-Frame-Options", "DENY"), ("Referrer-Policy", "same-origin"), ("X-Content-Type-Options", "nosniff"),
            ("Content-Security-Policy", csp),
            *headers,
        ]:
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def _token(self) -> str | None:
        morsel = SimpleCookie(self.headers.get("Cookie", "")).get(COOKIE)
        return morsel.value if morsel else None

    def _form(self) -> dict | None:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            return None
        return {k: v[0] for k, v in parse_qs(self.rfile.read(length).decode()).items()}

    def _host_ok(self) -> bool:
        return self.headers.get("Host", "") in self.server.hosts

    def do_GET(self) -> None:
        if not self._host_ok():
            print(fmt(web="rejected", reason="host", host=self.headers.get("Host", "")), flush=True)
            return self._send(400, "bad host")
        path = self.path.split("?")[0]
        if path == "/pair":
            return self._send(200, pair_page())
        token = self._token()
        if not session_valid(token):
            return self._send(303, "", (("Location", "/pair"),))
        if path == "/":
            return self._send(200, render(overview(), csrf_token(token)))
        if path == "/state":
            return self._send(200, json.dumps(state(overview(), csrf_token(token))), ctype="application/json")
        parts = path.strip("/").split("/")
        if parts[0] == "quality" and len(parts) in (3, 4) and (found := quality.report(parts[1], parts[2])):
            review, html = found
            if len(parts) == 3:
                return self._send(200, quality_page(parts[1], parts[2], review, html.exists()))
            if parts[3] == "architecture" and html.exists():
                return self._send(200, html.read_text(), csp=REPORT_CSP)
        self._send(404, "not found")

    def do_POST(self) -> None:
        if not self._host_ok():
            print(fmt(web="rejected", reason="host", host=self.headers.get("Host", "")), flush=True)
            return self._send(400, "bad host")
        # Browsers send Origin on every form post; "null" (or none) is never the page Sean opened.
        origin = self.headers.get("Origin", "")
        if origin not in self.server.origins:
            print(fmt(web="rejected", reason="origin", origin=origin, host=self.headers.get("Host", "")), flush=True)
            return self._send(403, "bad origin")
        form = self._form()
        if form is None:
            return self._send(413, "too large")
        path = self.path.split("?")[0]
        if path == "/pair":
            token = redeem(form.get("code", ""))
            if not token:
                print(fmt(web="pair-failed"), flush=True)
                return self._send(403, pair_page("That code did not work. Ask for a new one."))
            print(fmt(web="paired"), flush=True)
            cookie = f"{COOKIE}={token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age={SESSION_DAYS * 86400}"
            return self._send(303, "", (("Location", "/"), ("Set-Cookie", cookie)))
        token = self._token()
        if not session_valid(token):
            return self._send(401, "pair this phone again")
        if not hmac.compare_digest(form.get("csrf", ""), csrf_token(token)):
            return self._send(403, "bad form token")
        if path != "/answer":
            return self._send(404, "not found")
        slug, pid, text = form.get("effort", ""), form.get("id", ""), form.get("text", "").strip()
        if slug not in Effort.all() or pid not in Effort(slug).pending or not text:
            return self._send(400, "unknown Decision or empty reply")
        delivered = answer(slug, pid, text)
        print(fmt(effort=slug, id=pid, sean=text, delivered=system.received(delivered)), flush=True)
        self._send(303, "", (("Location", f"/#{slug}-{pid}"),))


def listening(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


def alive(pid: int) -> bool:
    try:
        if os.waitpid(pid, os.WNOHANG)[0] == pid:
            return False
    except ChildProcessError:
        pass
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def running() -> dict | None:
    state = _read("server.json", None)
    return state if state and alive(state["pid"]) and listening(state["port"]) else None


def server_command(port: int, local: bool = False) -> list[str]:
    return [sys.executable, "-u", "-c", "from coordinator.cli import main; main()", "web", "serve", "--port", str(port), *(["--local"] if local else [])]


def start(port: int, local: bool = False) -> dict:
    if state := running():
        return {"web": "already running", **state, "url": url(state["port"], state.get("local", False))}
    if listening(port):
        raise SystemExit(f"port {port} is held by another process (an older foreground `coord web`?); stop it first")
    WEB.mkdir(parents=True, exist_ok=True)
    with (WEB / "events.log").open("a") as log:
        # A new session keeps the server alive when the shell or Monitor that started it is killed.
        proc = subprocess.Popen(server_command(port, local), cwd=ROOT, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    _write("server.json", {"pid": proc.pid, "port": port, "local": local})
    for _ in range(40):
        if proc.poll() is not None:
            break
        if listening(port):
            return {"web": "started", "pid": proc.pid, "port": port, "url": url(port, local)}
        time.sleep(0.25)
    raise SystemExit(f"web server did not start; see {WEB / 'events.log'}")


def url(port: int, local: bool) -> str:
    return f"http://127.0.0.1:{port}/" if local else public_url(port)


def holder(port: int) -> int | None:
    proc = subprocess.run(["lsof", "-nP", "-t", f"-iTCP:{port}", "-sTCP:LISTEN"], capture_output=True, text=True)
    pids = [int(p) for p in proc.stdout.split()]
    if not pids:
        return None
    command = subprocess.run(["ps", "-o", "command=", "-p", str(pids[0])], capture_output=True, text=True).stdout
    return pids[0] if "coord" in command and " web" in command else None


def stop(port: int = PORT) -> dict:
    state = _read("server.json", None)
    pid = state["pid"] if state and alive(state["pid"]) else holder(port)
    if not pid:
        return {"web": "not running"}
    os.kill(pid, signal.SIGTERM)
    return {"web": "stopped", "pid": pid}


def tail(path, offset: int) -> tuple[list[str], int]:
    if not path.exists():
        return [], 0
    size = path.stat().st_size
    if size < offset:
        offset = 0
    with path.open() as f:
        f.seek(offset)
        chunk = f.read()
    complete = chunk[: chunk.rfind("\n") + 1]
    return complete.splitlines(), offset + len(complete.encode())


def follow(interval: float = 1) -> None:
    path = WEB / "events.log"
    offset = path.stat().st_size if path.exists() else 0
    while True:
        heartbeat.beat("web-follow")
        lines, offset = tail(path, offset)
        for line in lines:
            print(line, flush=True)
        if not running():
            print(fmt(web="down", hint="run web start"), flush=True)
            while not running():
                heartbeat.beat("web-follow")
                time.sleep(interval * 5)
            print(fmt(web="up"), flush=True)
        time.sleep(interval)


def make_server(port: int, name: str | None) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    bound = server.server_address[1]
    server.hosts = {f"127.0.0.1:{bound}", f"localhost:{bound}", *([name, f"{name}:{SERVE_PORT}"] if name else [])}
    server.origins = {f"http://127.0.0.1:{bound}", f"http://localhost:{bound}", *([f"https://{name}:{SERVE_PORT}"] if name else [])}
    return server


def serve(port: int, local: bool = False) -> None:
    name = None if local else tailscale_name()
    if name:
        proc = subprocess.run(["tailscale", "serve", "--bg", f"--https={SERVE_PORT}", f"http://127.0.0.1:{port}"], capture_output=True, text=True)
        if proc.returncode != 0:
            print(fmt(web="tailscale-serve-failed", error=(proc.stderr or proc.stdout).strip()[:200]), flush=True)
    server = make_server(port, name)
    print(fmt(web="serving", url=public_url(port)), flush=True)
    server.serve_forever()
