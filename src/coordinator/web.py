import hashlib
import re
import hmac
import json
import os
import secrets
import shlex
import signal
import socket
import subprocess
import threading
import time
from contextlib import contextmanager
from html import escape
from http.cookies import SimpleCookie
from http.server import ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote

from coordinator import activity, architect, architect_queue, bus, busserver, context, decisions, diagram, handoff, jobs, mainlock, mirror, heartbeat, herdr, issues, launch, limits, plans, quality, reporting, roles, routing, serving, status, system, throttle
from coordinator import agents as agents_mod
from coordinator.effort import ARCHITECT_AGENT, ARCHITECT_TOKEN, HARNESS_TOKEN, ROOT, Effort, headline, now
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
# A role file is far bigger than any answer (roles/coordinator.md is over 30 KB), and a form doubles it when encoded.
ROLE_BODY = 262144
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


def effort_link(slug: str, kind: str | None = None) -> str:
    return f"{public_url(PORT)}#b-{view_id({'kind': kind, 'slug': slug})}"


def doing(session: str | None, member: dict) -> str:
    seen = status.view(session)
    text = seen.get("line") or member.get("focus") or member.get("said", "")
    # Once the agent stopped, the line was redone from its last turn; the time says how current it is, nothing more.
    return f"{text} (as of {activity.stamp(seen['stopped_at'])})" if seen.get("stopped_at") and text else text


def _agent(name: str, member: dict, live: dict, sample: dict, record: dict | None = None) -> dict:
    pane = member.get("pane_id")
    agent = live.get(pane)
    session = ((agent or {}).get("agent_session") or {}).get("value") or member.get("session")
    cwd = (agent or {}).get("cwd") or member.get("cwd")
    used = sample.get(pane)
    return {
        "name": name, "space": member.get("space", ""), "status": agent["agent_status"] if agent else NO_AGENT,
        "doing": doing(session, member), "reported": member.get("reported"), **launch.state(session),
        **({"memory": f"{used['rss_mb'] / 1024:.1f} GB" if used["rss_mb"] >= 1024 else f"{used['rss_mb']:.0f} MB"} if used else {}),
        **{k: v for k, v in context.facts(record).items() if k in ("age", "rotate_due")},
        **({"silent": record["silent"]} if (record or {}).get("silent") else {}),
    }


def current_work(member: dict) -> str | None:
    # The Maintainer is shared by every Maintenance Effort, so its live state belongs only to the one its label names.
    focus = (member or {}).get("focus") or ""
    return next((slug for slug in Effort.maintenance_all() if re.search(rf"(?<![\w-]){re.escape(slug)}(?![\w-])", focus)), None)


# What differs between the kinds of page: its view anchor prefix, who leads it, its sidebar name and label, and for a
# permanent page its Effort token and the line under its title.
PAGES = {
    "effort": {"prefix": "e", "lead": "Coordinator", "label": "Efforts", "empty": "No Efforts yet."},
    "maintenance": {"prefix": "m", "lead": "Maintainer", "label": "Maintenance", "empty": "No system work yet.",
                    "meta": "Maintenance Effort: system work by the Maintainer"},
    "harness": {"prefix": "h", "lead": "Harness Agent", "label": "Harness", "name": "Harness", "token": HARNESS_TOKEN,
                "meta": "Skills and config, changed or audited by the Harness Agent the Overwatcher starts"},
    "architect": {"prefix": "a", "lead": "Architect", "label": "Architect", "name": "Architect", "token": ARCHITECT_TOKEN,
                  "meta": "The system's design: the Architect owns the Design Document and reviews every Plan against it"},
}


def queue_item(item: dict) -> str:
    return architect_queue.describe(item)


def _meeting_button(mode: str, csrf: str) -> str:
    # Off, it starts a meeting; on a review, it offers to interrupt it (the review waits in the queue again); in or starting a
    # meeting there is nothing to press, so a second never starts.
    label = {"off": "Start meeting", "review": "Interrupt the review and start a meeting"}.get(mode)
    if not label:
        return ""
    interrupt = '<input type="hidden" name="interrupt" value="1">' if mode == "review" else ""
    return (f'<form method="post" action="/architect/meeting"><input type="hidden" name="csrf" value="{csrf}">{interrupt}'
            f'<button class="primary">{label}</button></form>')


def _architect_queue(q: dict, csrf: str) -> str:
    # What the Architect is doing and the Architect Queue, from the bus alone (architect_queue.py).
    now_doing = {"starting": "Starting a meeting with Sean; open architect in the Claude app once it is on",
                 "meeting": (f"Asked Sean for a meeting during the review of {queue_item(q['running'])}: {q['running']['meeting']['issue']}; "
                             "open architect in the Claude app" if (q.get("running") or {}).get("meeting")
                             else "In a meeting with Sean: open architect in the Claude app; queued work waits until it ends"),
                 "review": f"Reviewing: {queue_item(q['running'])}" if q.get("running") else "",
                 "off": "Off; queued work starts a fresh Architect"}[q["mode"]]
    def rows(found: list[dict]) -> str:
        return "".join(f'<div class="row">{escape(queue_item(i))}' + (f' · since {escape(activity.stamp(i["at"]))}' if i.get("at") else "") + "</div>"
                       for i in found)
    # Filed messages started no run; they ride with the next one (DESIGN.md gap 15).
    filed = q.get("filed") or []
    return (f'<div class="card"><h3 class="dim">Architect</h3><div>{escape(now_doing)}</div>{_meeting_button(q["mode"], csrf)}'
            + (f'<h3 class="dim">Queue ({len(q["waiting"])})</h3>{rows(q["waiting"])}' if q["waiting"] else '<div class="dim">Nothing queued</div>')
            + (f'<h3 class="dim">Filed ({len(filed)}), read with the next run</h3>{rows(filed)}' if filed else "") + "</div>")


def _work(items: list[dict]) -> str:
    # The page's pieces in its lead's Work Queue, in queue order (workqueue.py), from the bus alone.
    def row(i: dict) -> str:
        state = {"held": f"Held: {i.get('reason', '')}", "running": f"Running: {i.get('worker', '')}"}.get(i["state"], i["state"].capitalize())
        return (f'<div class="row"><b>{i.get("position", "")}. {escape(i["piece"])}</b> · {escape(state)}'
                f'<div class="facts">{escape(i["id"])} · {escape(i["priority"])} priority · {escape(i["lead"])}\'s queue · added {escape(activity.stamp(i["added"]))}</div></div>')
    return f'<div class="card"><h3 class="dim">Work Queue ({len(items)})</h3>{"".join(row(i) for i in items)}</div>'


def page_lead(roster: dict, live: dict) -> str | None:
    # A permanent page has no lead pane of its own. The Architect page's chip is its long Session's pane while it is on the
    # Roster; otherwise, and on the Harness page, it is whichever of the page's agents Herdr shows running.
    if (roster.get(ARCHITECT_AGENT) or {}).get("pane_id") in live:
        return roster[ARCHITECT_AGENT]["pane_id"]
    return next((m.get("pane_id") for m in roster.values() if m.get("pane_id") in live), None)


def overview() -> list[dict]:
    # Everything here is bus state: Herdr's view of the panes comes from the bus's mirror of it (mirror.py).
    seen = mirror.view()
    live = {a["pane_id"]: a for a in seen["agents"]}
    spaces = seen["spaces"]
    latest = throttle.latest() or {}
    sample = {a["pane"]: a for a in latest.get("agents", []) if a.get("pane")}
    records = bus.read(["agents"], {})
    found = []
    # The Harness and Architect pages are permanent: each is there before its agent has run.
    for kind, slugs in (("effort", Effort.all()), ("maintenance", Effort.maintenance_all()), ("harness", ["harness"]), ("architect", ["architect"])):
        for slug in slugs:
            effort = Effort(slug) if kind == "effort" else Effort.maintenance(slug) if kind == "maintenance" else Effort.current(PAGES[kind]["token"])
            said = {j["agent"]: j["said"] for j in effort.journal(300) if j.get("event") == "checkin" and j.get("said")}
            maintainer = Effort.overwatch().roster.get("maintainer", {})
            # A Maintenance Effort shows its own Maintenance Agents, and the shared Maintainer only while its label names this one.
            roster = effort.roster if kind != "maintenance" else {**({"maintainer": maintainer} if slug == current_work(maintainer) else {}), **effort.roster}
            members = [_agent(name, {**m, "space": spaces.get(m.get("pane_id"), ""), "said": said.get(name, "")}, live, sample, records.get(name)) for name, m in roster.items() if m]
            lead_pane = (effort.settings.get("coordinator_pane") if kind == "effort" else maintainer.get("pane_id") if kind == "maintenance"
                         else page_lead(roster, live))
            lead = live.get(lead_pane)
            found.append({
                "slug": slug, "kind": kind, "form": PAGES[kind].get("token", slug), "token": effort.token,
                "coordinator": (lead["agent_status"] if lead else NO_AGENT) if kind != "maintenance" or slug == current_work(maintainer) else None,
                "coordinator_launch": launch.state(effort.settings.get("session_id")) if kind == "effort" else {},
                "coordinator_facts": {k: v for k, v in _agent("lead", {"pane_id": lead_pane}, live, sample).items() if k in ("memory", "age")} if lead and kind == "effort" else {},
                "stopped": effort.settings.get("stopped"),
                "paused": (effort.settings.get("paused") or {}).get("at"),
                "hold": (effort.settings.get("hold") or {}).get("reason"),
                "hold_at": (effort.settings.get("hold") or {}).get("at"),
                "hold_stale": reporting.stale_hold(effort),
                "agents": members,
                "pending": effort.pending,
                "resolved": effort.resolved(3),
                "report": next(iter(effort.reports(1)), None),
                "activity": activity.lines(effort.journal(300), effort.resolved(20)),
                "failures": bus.call("failures", effort=effort.token),
                "diagram_debt": bus.call("diagram.debt") if kind == "architect" else [],
                "architect_queue": bus.call("architect.queue") if kind == "architect" else None,
                "work": bus.call("work.list", effort=effort.token),
                "plans": effort.settings.get("plans") or ([slug] if kind == "maintenance" and slug in plans.all_slugs() else []),
                "standing": reporting.standing(effort),
            })
    return found


def health() -> dict:
    seen = mirror.view()
    status = next((a["agent_status"] for a in seen["agents"] if a["pane_id"] == seen.get("overwatch_pane")), None)
    live = {a["pane_id"] for a in seen["agents"]}
    expected = ["overwatch", "web-follow", *(f"watch-{slug}" for slug in Effort.all() if Effort(slug).settings.get("coordinator_pane") in live)]
    m = (throttle.latest() or {}).get("machine")
    rules, level = limits.load(), limits.current()
    return {
        "overwatcher": status or NO_AGENT,
        "watchers": (sum(heartbeat.alive(n) for n in expected), len(expected)),
        **({"memory_used": 100 - m["free_percent"], "swap_gb": m.get("swap_used_mb", 0) / 1024, "load": m["load"][0], "pressure": m["pressure"]} if m else {}),
        **({"gauges": limits.gauges(m, rules)} if m else {}),
        "limits": limits.thresholds(rules, m), "level": "stale" if level.get("stale") else level["level"],
        "jobs": jobs.runs(),
    }


STYLE = """
:root{--bg:#f4f5f3;--side:#eaece8;--card:#fff;--ink:#1b1d1a;--dim:#5f625c;--line:#d9dcd5;--accent:#2f5bd3;--sel:#dfe6fb;--sean:#e9efff;--ok:#1f7a45;--ok-bg:#e1f2e7;--warn:#a1520c;--warn-bg:#fbeedd}
@media (prefers-color-scheme:dark){:root{--bg:#131512;--side:#1a1c19;--card:#20231f;--ink:#e9ebe6;--dim:#a2a69e;--line:#30332e;--accent:#86a0ff;--sel:#26304d;--sean:#24304f;--ok:#7fd3a0;--ok-bg:#1c3426;--warn:#f0b070;--warn-bg:#3a2a18}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 -apple-system,system-ui,sans-serif;overflow-anchor:none;overflow-wrap:anywhere}
button{max-width:100%;overflow-wrap:anywhere;text-align:left}pre,code{white-space:pre-wrap;overflow-wrap:anywhere}img,svg,video,iframe,table{max-width:100%}
main{max-width:640px;margin:0 auto;padding:12px 16px 48px}
h1{font-size:20px;margin:8px 0 16px}h2{font-size:17px;margin:0 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;margin:0 0 14px}
.dim{color:var(--dim);font-size:14px}.row{margin:6px 0}.who{font-weight:600}
.decision{border-color:var(--accent)}.purpose{font-weight:600;margin:4px 0}#s-next{margin:0 0 22px;padding:0 0 8px;border-bottom:1px solid var(--line)}.ctx{white-space:pre-wrap;margin:6px 0 10px}
.msg{padding:8px 10px;border-radius:8px;margin:6px 0;white-space:pre-wrap;background:var(--bg)}.msg.sean{background:var(--sean)}
form{margin:6px 0}button{font:inherit;padding:10px 14px;border-radius:10px;border:1px solid var(--accent);background:var(--card);color:var(--accent);margin:4px 6px 4px 0}
button.primary{background:var(--accent);color:#fff}
.head form.pause{margin:0}.head form.pause button{margin:0;padding:6px 14px;min-height:36px}
.status{border-left:3px solid var(--accent);padding:2px 0 2px 10px;margin:0 0 12px}.status.done{border-color:#2e9d5b}.status.blocked{border-color:#d9822b}.status.abandoned{border-color:#888}
.results{margin:6px 0;padding-left:20px}.results li{margin:4px 0;overflow-wrap:anywhere}a{color:var(--accent)}
textarea.role{font:13px/1.4 ui-monospace,Menlo,monospace}
textarea,input{font:inherit;width:100%;box-sizing:border-box;padding:10px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink)}
.app{display:flex;min-height:100vh}
aside{width:272px;flex:none;background:var(--side);border-right:1px solid var(--line);padding:16px 14px;position:sticky;top:0;height:100vh;box-sizing:border-box;overflow-y:auto}
.brand{font-weight:700;font-size:17px;padding:0 6px 12px}
.label{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--dim);padding:14px 6px 4px}
.item{color:var(--ink);text-decoration:none;border-radius:8px;display:flex;align-items:center;gap:10px;padding:8px;min-height:44px;box-sizing:border-box}
.item:hover{background:var(--card)}.item[aria-current="true"]{background:var(--sel);font-weight:600}
.item .grow{flex:1;min-width:0;display:flex;flex-direction:column}
.item .sub{font-size:12px;color:var(--dim);font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.count{font-size:12px;font-weight:700;border-radius:999px;padding:1px 8px;background:var(--accent);color:#fff}
.dot{width:9px;height:9px;border-radius:50%;flex:none;display:inline-block}
.dot.s-work{background:var(--accent)}.dot.s-warn{background:var(--warn)}.dot.s-idle{background:var(--dim)}.dot.s-none{background:var(--line)}
.pill.s-work{background:var(--sel);color:var(--accent)}.pill.s-warn{background:var(--warn-bg);color:var(--warn)}.pill.s-idle{background:var(--line);color:var(--ink)}.pill.s-none{background:none;border:1px solid var(--line);color:var(--dim)}
.mainwrap{flex:1;min-width:0}
.mobilebar{display:none}
.app main{max-width:860px;margin:0;padding:24px 28px 48px}
.app main>section{display:none}.app main>section.on{display:block}
#s-efforts>.block,#s-plans>.block{display:none}#s-efforts>.block.on,#s-plans>.block.on{display:block}
.head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0 0 16px}.head h1{margin:0;font-size:24px}
.pill{font-size:12px;font-weight:600;padding:3px 10px;border-radius:999px;background:var(--sel);color:var(--accent)}
.meta{color:var(--dim);font-size:13px;width:100%}
.panel h3{margin:0 0 6px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--dim)}
.agents{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;margin:0 0 14px}
.agent{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
.agent .top{display:flex;align-items:center;gap:8px}.agent .nm{font-weight:600;flex:1;overflow-wrap:anywhere}
.facts{font:12px ui-monospace,Menlo,monospace;color:var(--dim)}
.health{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-top:18px;font-size:13px}
.hrow{display:flex;justify-content:space-between;gap:8px;margin:3px 0}.hrow b{font:500 13px ui-monospace,Menlo,monospace}
.gauge{position:relative;height:10px;border-radius:3px;background:var(--line);margin:3px 0 2px}.gauge>i{display:block;height:100%;border-radius:3px}
.gauge i.s-ok{background:var(--ok)}.gauge i.s-warn{background:var(--warn)}
.gauge .mk{position:absolute;top:-3px;bottom:-3px;margin-left:-1px;border-left:2px dashed var(--ink)}.gauge .mk-hard{border-left:3px solid var(--ink);margin-left:-2px}
.glimits{font-size:12px;margin:0 0 6px}
.log{display:grid;grid-template-columns:64px minmax(0,1fr);gap:6px 12px;font-size:14px}.log .t{font:12px ui-monospace,Menlo,monospace;color:var(--dim);padding-top:2px}
@media (max-width:760px){
aside{position:fixed;left:0;top:0;bottom:0;z-index:20;transform:translateX(-100%);transition:transform .2s;box-shadow:0 0 40px rgba(0,0,0,.25)}
.app.open aside{transform:none}
.mobilebar{display:flex;align-items:center;gap:10px;position:sticky;top:0;z-index:10;background:var(--side);border-bottom:1px solid var(--line);padding:6px 16px 6px 8px}
.mobilebar button{background:none;border:0;margin:0;font-weight:600;min-height:44px}
.app main{padding:16px 16px 40px}}
"""

# Polls /state and patches only changed blocks in place: never a reload, never touching a block Sean is typing in (a focused
# field, or one holding text; a tapped link keeps focus, so a focused link must not freeze the sidebar's chips),
# and holding the first visible block still so content changing above it does not move the page.
UPDATE = """
(function(){
var version=document.body.dataset.version;
function busy(el){var a=document.activeElement;if(a&&a.matches&&a.matches('textarea,input,select')&&el.contains(a))return true;
// Only what Sean typed holds a block: hidden inputs (the csrf token, the Decision id) always carry a value.
var t=el.querySelectorAll('textarea,input');for(var i=0;i<t.length;i++){if(t[i].type!=='hidden'&&t[i].value!==t[i].defaultValue)return true}return false}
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
if(!held)version=d.version;select()}
function poll(){fetch('/state',{credentials:'same-origin',cache:'no-store'}).then(function(r){return r.ok?r.json():null})
.then(function(d){if(d&&d.version!==version)apply(d)}).catch(function(){})}
// One view at a time, chosen by the link's anchor: #b-e-<effort>, #b-m-<maintenance>, #b-h-harness, #b-p-<plan>, #follow-ups, #quality.
// Your next step (#s-next) is not a view: it shows above whichever view is chosen.
var app=document.getElementById('app'),menu=document.getElementById('menu');
function view(){var h=location.hash.slice(1);
if(h.indexOf('b-e-')===0||h.indexOf('b-m-')===0||h.indexOf('b-h-')===0)return{sec:'efforts',block:h};if(h.indexOf('b-p-')===0)return{sec:'plans',block:h};
if(h==='quality'||h==='models'||h==='roles')return{sec:h};if(h==='follow-ups')return{sec:'issues'};
var e=document.querySelector('#s-efforts>.block');
return e?{sec:'efforts',block:e.id}:{sec:'plans'}}
function select(){if(!app)return;var v=view(),key=v.block?'#'+v.block:'#'+(v.sec==='issues'?'follow-ups':v.sec);
document.querySelectorAll('main>section').forEach(function(s){s.classList.toggle('on',s.id==='s-'+v.sec||s.id==='s-next')});
document.querySelectorAll('#s-efforts>.block,#s-plans>.block').forEach(function(b){b.classList.toggle('on',b.id===v.block)});
var title='';document.querySelectorAll('aside .item').forEach(function(a){var on=a.getAttribute('href')===key;
a.setAttribute('aria-current',on?'true':'false');if(on)title=a.dataset.title});
var t=document.getElementById('mtitle');if(t)t.textContent=title||''}
window.addEventListener('hashchange',function(){select();scrollTo(0,0);
if(app)app.classList.remove('open');if(menu)menu.setAttribute('aria-expanded','false')});
document.addEventListener('click',function(ev){if(!app)return;if(ev.target.closest('#menu')){var o=app.classList.toggle('open');menu.setAttribute('aria-expanded',String(o));return}
if(app.classList.contains('open')&&!ev.target.closest('aside'))app.classList.remove('open')});
select();
setInterval(poll,10000);document.addEventListener('visibilitychange',function(){if(!document.hidden)poll()});
})();
"""


def page(title: str, body: str, script: str = "", version: str = "", wrap: bool = True) -> str:
    tail = f"<script>{script}</script>" if script else ""
    data = f' data-version="{version}"' if version else ""
    return (
        f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{escape(title)}</title><style>{STYLE}</style></head><body{data}>{f'<main>{body}</main>' if wrap else body}{tail}</body></html>"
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


def _answers(slug: str, pid: str, item: dict, csrf: str, lead: str) -> str:
    # The thread so far, then the answer buttons and a reply box, so a Decision is answered where it is shown.
    hidden = f'<input type="hidden" name="csrf" value="{csrf}"><input type="hidden" name="effort" value="{escape(slug)}"><input type="hidden" name="id" value="{escape(pid)}">'
    choices = item.get("choices") or (["Send the draft"] if item.get("draft") else [])
    buttons = "".join(f'<form method="post" action="/answer">{hidden}<button name="text" value="{escape(c)}">{escape(c)}</button></form>' for c in choices)
    thread = "".join(f'<div class="msg {escape(m["from"])}"><span class="who">{"You" if m["from"] == "sean" else lead}:</span> {escape(m["text"])}</div>' for m in item.get("thread", []))
    return (
        f'{thread}{buttons}<form method="post" action="/answer">{hidden}<textarea name="text" rows="2" placeholder="Or write a reply"></textarea>'
        '<button class="primary">Send</button></form>'
    )


def _decision(slug: str, pid: str, item: dict, csrf: str, lead: str = "Coordinator") -> str:
    return (
        f'<div class="card decision"><div class="dim">{escape(pid)}{" · " + escape(headline(item)) if headline(item) else ""}</div>'
        f'<div class="ctx">{escape(_context(item))}</div>{_answers(slug, pid, item, csrf, lead)}</div>'
    )


def effort_name(e: dict) -> str:
    return f"Maintenance: {e['slug']}" if e.get("kind") == "maintenance" else kind_of(e).get("name", e["slug"])


def _next_step(e: dict, pid: str, item: dict, csrf: str) -> str:
    slug = e.get("form", e["slug"])
    background = decisions.background(item)
    return (
        f'<div class="card decision" id="{escape(slug)}-{escape(pid)}"><div class="dim"><a href="#b-{escape(view_id(e))}">{escape(effort_name(e))}</a> · {escape(pid)}'
        f' · asked {escape(activity.stamp(item["at"])) if item.get("at") else ""}</div>'
        f'<div class="purpose">{escape(item.get("about") or headline(item))}</div>'
        + (f'<div class="ctx"><span class="who">Background:</span> {escape(background)}</div>' if background else "")
        + f'<div class="ctx"><span class="who">Question:</span> {escape(decisions.question(item))}</div>'
        f'{_answers(slug, pid, item, csrf, lead_name(e))}</div>'
    )


def next_blocks(efforts: list[dict], csrf: str) -> list[tuple[str, str]]:
    steps = decisions.next_steps(efforts)
    head = f'<div class="head"><h1>Your next step</h1>{f"<span class={chr(34)}pill{chr(34)}>{len(steps)}</span>" if steps else ""}</div>'
    return [("next-head", head + ("" if steps else '<div class="card dim">Nothing needs you.</div>'))] + [
        (f"n-{e.get('form', e['slug'])}-{pid}", _next_step(e, pid, item, csrf)) for e, pid, item in steps
    ]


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
        f' <span class="dim">updated {escape(activity.stamp(report["at"]))}</span>'
        f'{results}<div class="ctx">{escape(report["summary"])}</div></div>'
    )


# Herdr's state is shown only in Herdr's own lowercase words. Done in Herdr means a turn ended, not that work is complete,
# so it looks exactly like idle; completion, Holds, and blocking live in agent-written text beside it.
NO_AGENT = "no agent"
CHIPS = {"working": "s-work", "blocked": "s-warn", "idle": "s-idle", "done": "s-idle", NO_AGENT: "s-none"}


def herdr_state(state: str | None) -> tuple[str, str]:
    """The one way the page shows Herdr's state: its words exactly as Herdr reports them, and the colour class for them."""
    return state or "", CHIPS.get(state, "s-none")


# The words after the colon, from what the lead last reported and nothing else.
REPORTED = {"done": "Complete", "abandoned": "Abandoned", "blocked": "Waiting on Sean", "working": "In progress"}


def reported(e: dict) -> str | None:
    # An open Decision is the lead's own ask of Sean, so it is a report too, and the most current one.
    if any(pid not in decisions.answered(e["pending"]) for pid in e.get("pending", {})):
        return "Waiting on Sean"
    if e.get("hold"):
        return "Holding"
    report = e.get("report")
    if not report:
        return None
    return report.get("short") if report["state"] == "working" and report.get("short") else REPORTED.get(report["state"], report["state"])


def still_open(e: dict) -> str:
    # Beside a done or abandoned state in the sidebar: how much is still open, apart from the chip.
    n = len((e.get("standing") or {}).get("open") or [])
    return f" · {n} still open" if n else ""


def _standing(e: dict) -> str:
    # Beside a done or abandoned state: what it rests on and what is still open, from bus and Plan facts, never the chip.
    s = e.get("standing")
    if not s:
        return ""
    name = STATE_NAMES.get(s["state"], s["state"])
    return (f'<div class="meta">{escape(name)} because: {escape("; ".join(s["why"]) or "nothing landed or reported")}</div>'
            + (f'<div class="meta" style="color:var(--warn)">Still open: {escape("; ".join(s["open"]))}</div>' if s["open"] else ""))


def chip_text(state: str | None, note: str | None) -> str:
    # Herdr's half, exactly its state, then the agent's own half. A shared lead working elsewhere has no Herdr half here.
    return ": ".join(filter(None, [herdr_state(state)[0], note])) or "No report"


def chip(state: str | None, note: str | None = None) -> str:
    return f'<span class="pill {herdr_state(state)[1]}">{escape(chip_text(state, note))}</span>'


def kind_of(e: dict) -> dict:
    return PAGES.get(e.get("kind") or "effort", PAGES["effort"])


def lead_name(e: dict) -> str:
    return kind_of(e)["lead"]


def updates(e: dict) -> list[str]:
    # What agents wrote, each labeled with who wrote it and when.
    found = []
    if e.get("report"):
        found.append(f"Status Report by the {lead_name(e)}, {activity.stamp(e['report']['at'])}: {e['report']['state']}")
    if e.get("hold"):
        found.append(f"Hold by the {lead_name(e)}" + (f", {activity.stamp(e['hold_at'])}" if e.get("hold_at") else "") + f": {e['hold']}")
    return found


def view_id(e: dict) -> str:
    return f"{kind_of(e)['prefix']}-{e['slug']}"


LEVELS = {"ok": "ok, under every limit", "soft": "Soft Limit reached", "hard": "Hard Limit reached", "stale": "no fresh sample"}


def _num(unit: str, v: float) -> str:
    return f"{v:.1f} GB" if unit == "gb" else f"{v:.1f}"


def _gauge(g: dict) -> str:
    # The bar fills to the current value; the Soft Limit is a dashed mark, the Hard Limit a solid one, and the text says both.
    unit, at = g["unit"], lambda v: f"{min(100, 100 * v / g['max']):.1f}%" if g["max"] else "0%"
    side = "at or below" if g["floor"] else "at or above"
    limits_text = [f"{name.title()} {side} {_num(unit, g[name])}" for name in ("soft", "hard") if g[name] is not None]
    state = {"ok": "under its limits", "soft": "past Soft", "hard": "past Hard"}[g["past"]]
    marks = "".join(f'<span class="mk mk-{name}" style="left:{at(g[name])}"></span>' for name in ("soft", "hard") if g[name] is not None)
    label = f"{g['label'].capitalize()} {_num(unit, g['now'])} of {_num(unit, g['max'])}; " + ("; ".join(limits_text) or "no limit") + f"; {state}"
    return (f'<div class="hrow"><span>{escape(g["label"].capitalize())}</span><b>{_num(unit, g["now"])}'
            f'{" · " + state if g["past"] != "ok" else ""}</b></div>'
            f'<div class="gauge" role="img" aria-label="{escape(label)}"><i class="{"s-ok" if g["past"] == "ok" else "s-warn"}" style="width:{at(g["now"])}"></i>{marks}</div>'
            f'<div class="dim glimits">{escape(" · ".join(limits_text) or "No limit set")}</div>')


def _health(h: dict) -> str:
    rows = [
        '<div class="hrow"><span><span class="dot {1}"></span> Overwatcher</span><span>{0}</span></div>'.format(*map(escape, herdr_state(h["overwatcher"]))),
        f'<div class="hrow"><span>Watchers</span><b>{h["watchers"][0]}/{h["watchers"][1]}</b></div>',
    ]
    if "level" in h:
        rows.append(f'<div class="hrow"><span>Throttle level</span><b>{escape(LEVELS.get(h["level"], h["level"]))}</b></div>')
    if "memory_used" in h:
        pressure = ", ".join(f'{name.title()} at {h["limits"][name]["pressure"]}' for name in ("soft", "hard") if "limits" in h)
        rows += [
            f'<div class="hrow"><span>Memory</span><b>{h["memory_used"]}% · {escape(h["pressure"])}</b></div>',
            *([f'<div class="dim glimits">Pressure: {escape(pressure)}</div>'] if pressure else []),
            *(_gauge(g) for g in h.get("gauges", [])),
        ]
    else:
        rows.append('<div class="dim">No Throttle History yet.</div>')
    rows += [_job(name, run) for name, run in sorted(h.get("jobs", {}).items())]
    return f'<div class="health" aria-label="System health">{"".join(rows)}</div>'


def _job(name: str, run: dict) -> str:
    # Each server job's last run, exactly as the bus holds it.
    failed = run.get("state") == "running" and run.get("ok") is False
    state = "failing" if failed else run.get("state", "")
    last = f" · last {activity.stamp(run['last'])}" if run.get("last") else ""
    detail = run.get("error") if failed else run.get("why")
    return (f'<div class="hrow"><span><span class="dot {"s-warn" if failed else "s-work" if state == "running" else "s-idle"}"></span> {escape(name.title())} job</span>'
            f'<span>{escape(state + last)}</span></div>' + (f'<div class="dim">{escape(detail)}</div>' if detail else ""))


def _item(href: str, title: str, sub: str = "", dot: str = "", count: int = 0) -> str:
    return (
        f'<a class="item" href="{escape(href)}" data-title="{escape(title)}">{f"<span class={chr(34)}dot {dot}{chr(34)}></span>" if dot else ""}'
        f'<span class="grow">{escape(title)}{f"<span class={chr(34)}sub{chr(34)}>{escape(sub)}</span>" if sub else ""}</span>'
        f'{f"<span class={chr(34)}count{chr(34)}>{count}</span>" if count else ""}</a>'
    )


def _nav(efforts: list[dict], designing: list[dict], issue_count: int, quality_count: int) -> str:
    def rows(kind: str, empty: str) -> str:
        return "".join(
            _item(f"#b-{view_id(e)}", e["slug"], chip_text(e["coordinator"], reported(e)) + still_open(e), herdr_state(e["coordinator"])[1])
            for e in efforts if e.get("kind", "effort") == kind
        ) or f'<div class="dim" style="padding:0 6px">{empty}</div>'

    return (
        "".join(f'<div class="label">{p["label"]}</div>{rows(kind, p.get("empty", ""))}' for kind, p in PAGES.items())
        + ('<div class="label">In design</div>' + "".join(_item(f"#b-p-{p['slug']}", p["title"], f"Plan {p['slug']}", "s-idle") for p in designing) if designing else "")
        + '<div class="label">More</div>'
        + _item("#follow-ups", "Follow-Ups", f"{issue_count} open")
        + _item("#quality", "Quality Reviews", f"{quality_count} repos")
        + _item("#models", "Models", "one per role")
        + _item("#roles", "Roles", "one file per role")
    )


def _pause_button(e: dict, csrf: str) -> str:
    # Sean's Pause and Unpause run the bus `pause` op through the web server, the same op as `coord pause <slug>`.
    on, label = ("0", "Unpause") if e.get("paused") else ("1", "Pause")
    return (f'<form method="post" action="/pause" class="pause"><input type="hidden" name="csrf" value="{csrf}">'
            f'<input type="hidden" name="effort" value="{escape(e["token"])}"><input type="hidden" name="on" value="{on}">'
            f'<button>{label}</button></form>') if e.get("token") else ""


def _effort_view(e: dict, csrf: str, titles: dict[str, str] | None = None) -> str:
    launch_state = e.get("coordinator_launch") or {}
    facts = e.get("coordinator_facts") or {}
    meta = kind_of(e).get("meta") or " · ".join(filter(None, [
        launch_state.get("model"), launch_state.get("model") and f"Remote Control {launch_state.get('remote_control')}",
        facts.get("memory"), facts.get("age") and f"{facts['age']} old",
    ]))
    open_items = [(pid, item) for pid, item in e["pending"].items() if pid not in decisions.answered(e["pending"])]
    asks = "".join(_decision(e.get("form", e["slug"]), pid, item, csrf, lead=lead_name(e)) for pid, item in open_items)
    agents = "".join(
        f'<div class="agent"><div class="top"><span class="nm">{escape(a["name"])}</span>{chip(a["status"], a.get("reported"))}</div><div>{escape(a["doing"][:240]) or "<span class=dim>No status yet</span>"}</div>'
        f'<div class="facts">{escape(" · ".join(filter(None, [a.get("space"), a.get("model"), a.get("memory"), a.get("age") and a["age"] + " old", a.get("rotate_due") and "Rotation due"])))}</div>'
        + (f'<div class="dim" style="color:var(--warn)">Silent since {escape(activity.stamp(a["silent"]))}: no bus call or transcript change</div>' if a.get("silent") else "")
        + f'<div class="dim"><a href="/receipts/{quote(a["name"])}">Message receipts</a></div></div>'
        for a in e["agents"]
    )
    acting = "".join(f'<div class="dim">Answered {escape(pid)}: {escape(text[:160])} · {lead_name(e)} acting</div>' for pid, text in decisions.answered(e["pending"]).items())
    log = "".join(f'<span class="t">{escape(t)}</span><span>{escape(text)}</span>' for t, text in e.get("activity") or [])
    return (
        f'<div class="head"><h1>{escape(e["slug"])}</h1><span class="dim">{lead_name(e)}</span>{chip(e["coordinator"], reported(e))}<div class="meta">{escape(meta)}</div>{_pause_button(e, csrf)}'
        + _standing(e) + "".join(f'<div class="meta">{escape(u)}</div>' for u in updates(e)) + "</div>"
        + (f'<div class="card"><h3 class="dim">From Plan</h3>' + " · ".join(f'<a href="#b-p-{escape(p)}">{escape((titles or {}).get(p, p))}</a>' for p in e["plans"]) + "</div>" if e.get("plans") else "")
        + (f'<div class="card"><h3 class="dim">Paused by Sean</h3>Since {escape(activity.stamp(e["paused"]))}: its agents get no Wake-Ups or messages until it is resumed.</div>' if e.get("paused") else "")
        + (f'<div class="card"><h3 class="dim">Holding</h3>{escape(e["hold"])}' + (f'<div class="dim" style="color:var(--warn)">Stale: {escape(e["hold_stale"])}</div>' if e.get("hold_stale") else "") + "</div>" if e.get("hold") else "")
        + (f'<div class="card"><h3 class="dim" style="color:var(--warn)">Diagram behind ({len(e["diagram_debt"])})</h3>' + "".join(
            f'<div class="row"><b>{escape(d["id"])}</b> Landed {escape(activity.stamp(d["at"]))}: {escape(diagram.landing(d))}</div>'
            for d in e["diagram_debt"]) + '<div class="dim">DESIGN.md does not show these bus changes yet; architect save or the Architect confirming no change clears them.</div></div>'
           if e.get("diagram_debt") else "")
        + (_architect_queue(e["architect_queue"], csrf) if e.get("architect_queue") else "")
        + (_work(e["work"]) if e.get("work") else "")
        + (f'<div class="card panel"><h3>Status Report</h3>{_report(e["report"])}</div>' if e.get("report") else "")
        + (f'<div class="card panel"><h3>Open Failures ({len(e["failures"])})</h3>' + "".join(
            f'<div class="row"><b>{escape(f["id"])}</b> {escape(f["text"])}<div class="facts">to {escape(f["to"])} · {escape(activity.stamp(f["at"]))}</div></div>'
            for f in e["failures"]) + "</div>" if e.get("failures") else "")
        + (f'<h3 class="dim">Waiting on you ({len(open_items)})</h3>{asks}' if open_items else "")
        + f'<h3 class="dim">Agents ({len(e["agents"])})</h3>' + (f'<div class="agents">{agents}</div>' if agents else '<div class="card dim">No agents yet.</div>')
        + (f'<div class="card panel"><h3>Activity</h3>{acting}<div class="log">{log}</div></div>' if acting or log else "")
    )


def _models(csrf: str) -> str:
    """The model each role launches with: Sean's choice from the bus, else the Agent Table's; changing one switches running agents."""
    rows = []
    for role, row in launch.table().items():
        current = launch.model_for(role)
        chosen = (bus.read(["models", role]) or {})
        buttons = "".join(
            f'<form method="post" action="/model" style="display:inline"><input type="hidden" name="csrf" value="{csrf}"><input type="hidden" name="role" value="{escape(role)}">'
            f'<input type="hidden" name="model" value="{m}"><button class="{"primary" if m == current else ""}">{m}</button></form>'
            for m in launch.MODELS)
        note = f'set by {escape(chosen["by"])} {escape(activity.stamp(chosen["at"]))}' if chosen else "from the Agent Table"
        rows.append(f'<div class="card"><h2>{escape(role)}</h2><div class="dim">{current} · {note}</div>{buttons}</div>')
    return '<div class="head"><h1>Models</h1><div class="meta">The model each kind of agent launches with; a change also switches the running ones.</div></div>' + "".join(rows)


def rereads(name: str) -> tuple[str, ...]:
    """The roles told to reread a role file when it is saved: its rule in routing.FILE_RULES, the one place that says so."""
    return next((found for pattern, found in routing.FILE_RULES if routing.matches(f"roles/{name}", pattern)), ())


def _roles() -> str:
    """Every role file, each opening its own editor page, so the polled page never carries the files' text."""
    rows = "".join(
        f'<a class="item" href="/roles/{quote(name)}"><span class="grow"><span>{escape(name)}</span>'
        f'<span class="sub">Reread by {escape(", ".join(rereads(name)) or "no running role")}</span></span></a>'
        for name in roles.names())
    return ('<div class="head"><h1>Roles</h1><div class="meta">Each kind of agent\'s role file; a save lands on main at once and '
            'tells every running agent of that role to reread it.</div></div>' + f'<div class="card">{rows or "No role files."}</div>')


def role_page(name: str, csrf: str, text: str | None = None, base: str | None = None, note: str = "") -> str:
    """The editor for one role file: its text as on main, or Sean's own text kept after a refused save, so nothing is lost."""
    current = (roles.ROLES / name).read_text()
    shown = current if text is None else text
    # The HTML parser drops one newline right after <textarea>, so one is given for it to drop.
    body = (f'<p><a href="/#roles">Back to Roles</a></p><h1>roles/{escape(name)}</h1>'
            f'<div class="dim">Reread by {escape(", ".join(rereads(name)) or "no running role")} once saved.</div>'
            + (f'<div class="card">{escape(note)}</div>' if note else "")
            + f'<form method="post" action="/roles/{quote(name)}"><input type="hidden" name="csrf" value="{csrf}">'
            f'<input type="hidden" name="base" value="{escape(base or roles.digest(current))}">'
            f'<textarea name="text" rows="30" class="role">\n{escape(shown)}</textarea>'
            '<input name="message" placeholder="What changed (optional)">'
            '<button class="primary">Save</button></form>')
    return page(f"Role: {name}", body)


def sections(efforts: list[dict], csrf: str) -> list[dict]:
    quality_html = _quality_section()
    open_issues = [i for i in issues.issues() if i["status"] == "open"]
    all_plans = plan_data()
    plan_blocks = [(f"p-{slug}", _plan(plan) if plan else f'<div class="card"><h2>{escape(slug)}</h2><div class="dim">Plan data is being edited.</div></div>') for slug, plan in all_plans]
    designing = [plan for _, plan in all_plans if plan and not plans.targets(plan)]
    nav = _nav(efforts, designing, len(open_issues), len(quality.reports()))
    titles = {slug: (plan or {}).get("title", slug) for slug, plan in all_plans}
    views = [(view_id(e), _effort_view(e, csrf, titles)) for e in efforts]
    found = [
        ("nav", [("nav", nav), ("health", _health(health()))]),
        ("next", next_blocks(efforts, csrf)),
        ("efforts", views),
        ("plans", plan_blocks),
        ("models", [("models", _models(csrf))]),
        ("roles", [("roles", _roles())]),
        ("quality", [("quality", quality_html or '<div class="head"><h1>Quality Reviews</h1></div><div class="card dim">No Quality Reviews yet.</div>')]),
        ("issues", _issues(open_issues) or [("issues-head", '<div class="head"><h1>Follow-Ups</h1></div><div class="card dim">No open Follow-Ups.</div>')]),
    ]
    return [{"id": sid, "blocks": [{"id": bid, "html": html, "hash": digest(html)} for bid, html in blocks]} for sid, blocks in found]


def digest(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def state(efforts: list[dict], csrf: str) -> dict:
    found = sections(efforts, csrf)
    return {"version": digest(json.dumps(found, sort_keys=True)), "sections": found}


def render(efforts: list[dict], csrf: str) -> str:
    data = state(efforts, csrf)

    def section(s: dict) -> str:
        blocks = "".join(f'<div class="block" id="b-{escape(b["id"])}" data-hash="{b["hash"]}">{b["html"]}</div>' for b in s["blocks"])
        return f'<section id="s-{escape(s["id"])}">{blocks}</section>'

    nav, *views = data["sections"]
    body = (
        f'<div class="app" id="app"><aside id="side" aria-label="Efforts"><div class="brand">Coordinators</div>{section(nav)}</aside>'
        '<div class="mainwrap"><div class="mobilebar"><button id="menu" aria-controls="side" aria-expanded="false">&#9776; Efforts</button>'
        f'<span id="mtitle" style="font-weight:600"></span></div><main>{"".join(section(v) for v in views)}</main></div></div>'
    )
    return page("Coordinators", body, UPDATE, data["version"], wrap=False)


# Where a Plan stands with the Architect (plangate.py), and each review's verdict, in words.
GATE_WORDS = {"accepted": "Accepted", "changes": "Changes asked", "changed": "Changed since accepted",
              "unreviewed": "Not reviewed yet", "grandfathered": "Handed off before the Plan gate"}
REVIEW_WORDS = {"accepted": "accepted", "changes": "changes asked"}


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
        *((heading, text(value) if isinstance(value, str) else items(value, escape)) for heading, value in plans.sections(plan)),
        ("Designs", items(plan["designs"], lambda d: f'<a href="{escape(d["url"])}" target="_blank" rel="noopener">{escape(d["title"])}</a>')),
        ("Pieces", items(plan["pieces"], piece)),
        ("Questions", items(plan["questions"], question)),
        ("Lessons", items(plan["lessons"], lambda lesson: escape(lesson["text"]))),
    ]
    standing = plans.gate(plan["slug"], plan)
    parts.append(("Architect reviews", items(standing["reviews"][::-1], lambda r: (
        f'<span class="who">{escape(r["id"])}: {escape(REVIEW_WORDS[r["verdict"]])}</span> <span class="dim">{escape(activity.stamp(r["at"]))}</span>'
        f'<div class="ctx">{escape(r["note"])}</div>'))))
    body = "".join(f"<h3>{name}</h3>{html}" for name, html in parts if html)
    went = " · ".join(f'<a href="#b-{"m" if kind == "maintenance" else "e"}-{escape(slug)}">{escape(slug)}</a>' for kind, slug in plans.targets(plan))
    return (
        f'<div class="head"><h1>{escape(plan["title"])}</h1><span class="pill">{escape(plan["status"])}</span><div class="meta">Plan {escape(plan["slug"])}</div></div>'
        + (f'<div class="card"><h3 class="dim">Being built in</h3>{went}</div>' if went else '<div class="card dim">In design: not routed to any Effort yet.</div>')
        + f'<div class="card"><h3 class="dim">Architect</h3>{escape(GATE_WORDS[standing["state"]])}<div class="dim">{escape(standing["why"])}</div></div>'
        + "".join(f'<div class="dim" style="color:var(--warn)">Too long: {escape(w)}</div>' for w in plans.too_long(plan))
        + f'<div class="card">{body}</div>'
    )


def plan_data() -> list[tuple[str, dict | None]]:
    found = []
    for slug in plans.all_slugs():
        try:
            plan = plans.read(slug)
        except ValueError:
            plan = None
        # The Planner writes plan.json by hand, so only a Plan that validates is rendered rather than break the page.
        found.append((slug, plan if plan and not plans.problems(plan) else None))
    return found


def _issues(found: list[dict]) -> list[tuple[str, str]]:
    if not found:
        return []
    cards = [("issues-head", f'<div class="head"><h1>Follow-Ups</h1><span class="pill">{len(found)} open</span></div>')]
    for repo in sorted({i["repo"] for i in found}):
        rows = "".join(
            f'<div class="row"><span class="who">{escape(i["title"])}</span><div class="ctx">{escape(i["details"])}</div>'
            f'<div class="dim">{escape(" · ".join(filter(None, [i["id"], activity.stamp(i["at"]), i.get("effort"), i.get("agent"), i.get("branch"), i.get("pr") and "PR " + i["pr"]])))}</div></div>'
            for i in found if i["repo"] == repo
        )
        cards.append((f"i-{repo}", f'<div class="card"><h2>{escape(repo)}</h2>{rows}</div>'))
    return cards


def page_effort(slug: str) -> Effort | None:
    # Which Effort a posted answer belongs to: an Effort by slug, or a permanent page by its token.
    if slug in (HARNESS_TOKEN, ARCHITECT_TOKEN):
        return Effort.current(slug)
    return Effort(slug) if slug in Effort.all() else None


# An Effort's bus key names its kind of page: efforts, maintenance, harness, architect.
PAGE_KINDS = {"efforts": "effort", "maintenance": "maintenance", "harness": "harness", "architect": "architect"}


def pause_page(token: str) -> Effort | None:
    # Which page a posted Pause or Unpause is for, by its bus token; the Overwatcher's own page is never paused from here.
    return next((e for e in Effort.every() if e.key[0] in PAGE_KINDS and e.token == token), None) if token else None


def answer(slug: str, pid: str, text: str) -> dict | str:
    Effort.current(slug).add_to_thread(pid, "sean", text)
    if slug in (HARNESS_TOKEN, ARCHITECT_TOKEN):
        return system.answer_page(Effort.current(slug), pid, text)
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
        f'<span class="dim">{escape(activity.stamp(r["reviewed_at"]))} · {r.get("count", 0)} recommendations'
        f'{" · <a href=" + chr(34) + "/quality/" + escape(r["slug"]) + "/" + escape(r["repo"]) + "/architecture" + chr(34) + ">architecture report</a>" if r["html"] else ""}</span></div>'
        for r in quality.reports()
    )
    return f'<h1>Quality</h1><div class="card">{rows}</div>' if rows else ""


def receipts_page(agent: str) -> str:
    """Shown only when Sean asks: every message to and from one agent, with when each was sent and read."""
    found = bus.call("receipts", id=agent)

    def rows(items: list[dict], other: str) -> str:
        return "".join(
            f'<div class="row"><span class="dim">{escape(activity.stamp(m["at"]))}</span> {escape(m.get(other, ""))} · {escape(m.get("type", ""))}: '
            f'{escape(m["text"][:300])}<div class="facts">{"read " + escape(activity.stamp(m["read"])) if m.get("read") else "not read yet"}</div></div>'
            for m in reversed(items)) or '<div class="dim">None.</div>'
    wake = found.get("wake") or {}
    woke = " · ".join(filter(None, [wake.get("id"), wake.get("typed") and f"typed {activity.stamp(wake['typed'])}",
                                    wake.get("acked") and f"acknowledged {activity.stamp(wake['acked'])}", wake.get("missed") and f"missed {activity.stamp(wake['missed'])}"]))
    failures = "".join(f'<div class="row">{escape(f["id"])}: {escape(f["text"])}</div>' for f in found["failures"])
    body = (f'<p><a href="/">Back</a></p><h1>Messages: {escape(agent)}</h1>'
            f'<div class="card"><h2>Last Wake-Up</h2><div>{escape(woke) or "None yet."}</div>{failures}</div>'
            f'<div class="card"><h2>To {escape(agent)}</h2>{rows(found["to"], "from")}</div>'
            f'<div class="card"><h2>From {escape(agent)}</h2>{rows(found["from"], "to")}</div>')
    return page(f"Messages: {agent}", body)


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


class Handler(serving.Handler):
    server_version = "coord"
    kind = "web"

    def caller(self) -> str:
        # Every request reaches this server through tailscale serve on 127.0.0.1: a phone with a valid cookie is Sean's.
        return "sean" if session_valid(self._token()) else "unpaired"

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
        if length > (ROLE_BODY if self.path.startswith("/roles/") else MAX_BODY):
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
        if parts[0] == "roles" and len(parts) == 2 and unquote(parts[1]) in roles.names():
            return self._send(200, role_page(unquote(parts[1]), csrf_token(token)))
        if parts[0] == "receipts" and len(parts) == 2:
            return self._send(200, receipts_page(unquote(parts[1])))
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
        if path == "/model":
            try:
                result = launch.set_model(form.get("role", ""), form.get("model", ""))
            except SystemExit as e:
                return self._send(400, str(e))
            print(fmt(web="model", role=result["role"], model=result["model"]), flush=True)
            return self._send(303, "", (("Location", "/#models"),))
        if path.startswith("/roles/"):
            name = unquote(path[len("/roles/"):])
            if name not in roles.names():
                return self._send(404, "not found")
            try:
                saved = roles.save(name, form.get("text", ""), form.get("base", ""), form.get("message", ""))
            except roles.SaveError as e:
                print(fmt(web="role-refused", role=name, why=str(e)), flush=True)
                return self._send(409, role_page(name, csrf_token(token), form.get("text", ""), form.get("base", ""), f"Not saved: {e}"))
            print(fmt(web="role-saved", role=name, commit=saved["commit"], told=",".join(saved["told"])), flush=True)
            told = ", ".join(saved["told"]) or "no running agent of that role"
            return self._send(200, role_page(name, csrf_token(token), note=f"Saved as {saved['commit']} on main; told {told} to reread it."
                                             + (f" Push failed: {saved['push_failed']}" if saved.get("push_failed") else "")))
        if path == "/architect/meeting":
            try:
                result = architect.meet(interrupt=form.get("interrupt") == "1")
            except bus.Refused as e:
                return self._send(409, str(e))
            print(fmt(web="meeting", **{k: v for k, v in result.items() if isinstance(v, str)}), flush=True)
            return self._send(303, "", (("Location", f"/#b-{view_id({'kind': 'architect', 'slug': 'architect'})}"),))
        if path == "/pause":
            effort = pause_page(form.get("effort", ""))
            if not effort:
                return self._send(400, "unknown Effort")
            try:
                result = effort.pause(on=form.get("on") != "0")
            except bus.Refused as e:
                return self._send(409, str(e))
            print(fmt(web="pause", effort=effort.token, paused=result["paused"]), flush=True)
            return self._send(303, "", (("Location", f"/#b-{view_id({'kind': PAGE_KINDS[effort.key[0]], 'slug': effort.slug})}"),))
        if path != "/answer":
            return self._send(404, "not found")
        slug, pid, text = form.get("effort", ""), form.get("id", ""), form.get("text", "").strip()
        effort = page_effort(slug)
        if not effort or pid not in effort.pending or not text:
            return self._send(400, "unknown Decision or empty reply")
        delivered = answer(slug, pid, text)
        print(fmt(effort=slug, id=pid, sean=text, delivered=system.received(delivered)), flush=True)
        self._send(303, "", (("Location", f"/#b-{view_id({'kind': effort.settings.get('kind'), 'slug': effort.slug})}"),))


def listening(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


# The exact command that starts the web server again in its own Herdr pane; the Watcher and the Stop hook name it.
RESTART = "mise run coord -- web start"
START_SECONDS = 30
# A planned restart stops then starts, each within START_SECONDS; a start made meanwhile waits for it on the start lock.
RESTART_SECONDS = 2 * START_SECONDS + 15
LOCK_WAIT = RESTART_SECONDS


def server() -> dict:
    """Where the web server runs: its Herdr pane, port, and whether it is local, recorded on the bus by `start`."""
    return bus.read(["server"]) or {}


def running() -> dict | None:
    """The web server's record while something serves its port, else None; down is decided here, never by an agent."""
    record = server()
    port = record.get("port", PORT)
    return {**record, "port": port} if listening(port) else None


def server_command(port: int, local: bool = False) -> str:
    serve = f"mise run -q coord -- web serve --port {port}" + (" --local" if local else "")
    # The pane shows the server's lines, and events.log keeps them for `web follow`.
    return f"cd {shlex.quote(str(ROOT))} && {serve} 2>&1 | tee -a {shlex.quote(str(WEB / 'events.log'))}"


def server_pane() -> str:
    """The pane the server last ran in, while it is back at a bare shell; else a new tab beside the Overwatcher."""
    pane = server().get("pane")
    try:
        if pane and herdr.bare_shell(pane):
            return pane
    except herdr.HerdrError:
        pass
    # Beside the Overwatcher whoever starts it (the Maintainer runs bring-ups), else in the caller's own workspace.
    overwatcher = (bus.call("agent.get", id="overwatch") or {}).get("pane")
    try:
        workspace = herdr.workspace_of(overwatcher) if overwatcher else None
    except herdr.HerdrError:
        workspace = None
    workspace = workspace or os.environ.get("HERDR_WORKSPACE_ID")
    if not workspace:
        raise SystemExit("no Herdr workspace to open the web server in: the Overwatcher's pane is unknown, so run this from a Herdr pane")
    return herdr.create_tab(workspace, str(ROOT), "web", {})[1]


@contextmanager
def starting(who: str):
    """Hold the web server's start: `start` and `restart` take it, so two at once never both open a server, and a start
    made during a restart waits for it and finds the server up."""
    try:
        with mainlock.held(WEB / "start.lock", "the web server's start", who, LOCK_WAIT):
            yield
    except mainlock.Busy as busy:
        raise SystemExit(f"{busy}; run it again once that ends") from None


def planned(mark: dict | None) -> bool:
    """A restart mark whose restart is under way: not ended, its process alive, and not overdue."""
    if not mark or mark.get("ended") or time.time() - mark.get("started", 0) > RESTART_SECONDS:
        return False
    return bus.alive(mark["pid"])


def restarting() -> dict | None:
    """The planned restart in progress, as `restart` marked it on the bus."""
    mark = bus.read(["server_restart"])
    return mark if planned(mark) else None


def down() -> bool:
    """The web server is down and no planned restart is bringing it back: the one test every report of an outage makes.
    A read mid-restart can wait seconds for the next server, so the port is read between two reads of the mark, and a
    closed port counts only when no restart began or ended across it (a restart keeps its mark, marked ended)."""
    before = bus.read(["server_restart"])
    if planned(before) or running():
        return False
    return bus.read(["server_restart"]) == before


def start(port: int, local: bool = False) -> dict:
    with starting("a web start"):
        return start_held(port, local)


def start_held(port: int, local: bool) -> dict:
    if listening(port):
        if not holder(port):
            raise SystemExit(f"port {port} is held by another process (an older foreground `coord web`?); stop it first")
        return {"web": "already running", **server(), "port": port, "url": url(port, server().get("local", local))}
    WEB.mkdir(parents=True, exist_ok=True)
    pane = server_pane()
    bus.write(["server"], {"pane": pane, "port": port, "local": local, "at": now()})
    herdr.run_in(pane, server_command(port, local))
    for _ in range(int(START_SECONDS / 0.25)):
        if listening(port):
            return {"web": "started", "pane": pane, "port": port, "url": url(port, local)}
        time.sleep(0.25)
    raise SystemExit(f"web server did not start within {START_SECONDS}s; read Herdr pane {pane}")


def settle(pane: str | None, wait: float = 5) -> None:
    """Give the server's pane a moment to come back to a bare shell once its port is free, so the start reuses it."""
    for _ in range(int(wait / 0.25)):
        try:
            if not pane or herdr.bare_shell(pane):
                return
        except herdr.HerdrError:
            return
        time.sleep(0.25)


def restart(port: int | None = None, local: bool | None = None) -> dict:
    """Stop the web server and start it again in its pane, marked on the bus as a planned restart for the whole time, so
    no Watcher or Stop hook reports the outage and no other start races it. Restarted only once the new server answers a
    bus op; else it says why and leaves its mark unended, so the outage shows once this process is gone."""
    record = server()
    port = port or record.get("port", PORT)
    local = record.get("local", False) if local is None else local
    with starting("a web restart"), handoff.hold():
        mark = {"pid": os.getpid(), "started": time.time(), "at": now()}
        bus.write(["server_restart"], mark)
        answering = True
        try:
            stopped = stop(port)
            for _ in range(int(START_SECONDS / 0.25)):
                if not listening(port):
                    break
                time.sleep(0.25)
            else:
                raise SystemExit(f"the web server on port {port} did not stop within {START_SECONDS}s")
            # Until the old process is gone its server.json still routes bus calls to the port this restart holds, where
            # only the next server answers: this process's own reads and writes below would wait on themselves.
            if not exited(stopped.get("pid")):
                raise SystemExit(f"the web server process {stopped.get('pid')} did not exit within {START_SECONDS}s")
            settle(record.get("pane"))
            started = start_held(port, local)
            if why := busserver.answers():
                answering = False
                raise SystemExit(f"the new web server serves its page but its bus does not answer ({why}); "
                                 f"the restart mark is left unended; stop it and start it again: {RESTART}")
        finally:
            if answering:
                # Kept, marked ended, so a reader whose reads straddled the restart sees that one ran (down()).
                bus.write(["server_restart"], {**mark, "ended": now()})
    return {**started, "web": "restarted", "stopped": stopped.get("pid")}


def exited(pid: int | None) -> bool:
    for _ in range(int(START_SECONDS / 0.25)):
        if not pid or not bus.alive(pid):
            return True
        time.sleep(0.25)
    return False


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
    # The pane stays recorded on the bus, so the next start reopens the server in it.
    pid = holder(port)
    if not pid:
        return {"web": "not running"}
    # Read before the kill: the server holds the bus, so once it is dying nothing answers and its lock is still held.
    pane = server().get("pane")
    os.kill(pid, signal.SIGTERM)
    return {"web": "stopped", "pid": pid, "pane": pane}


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


def follow(interval: float = 1, seconds: float | None = None) -> None:
    """Print events.log lines and web=down/up as they happen; with seconds, stop once they have passed, so a check of the
    follow ends by itself and never needs a kill (FAILURES.md, 2026-11-01: a pattern kill took the Overwatcher's own)."""
    path = WEB / "events.log"
    offset = path.stat().st_size if path.exists() else 0
    until = None if seconds is None else time.monotonic() + seconds
    # Named so, never `down`, which would hide web.down() and crash the loop on its first pass.
    reported_down = False
    while True:
        if until is not None and time.monotonic() >= until:
            return
        try:
            heartbeat.beat("web-follow")
            lines, offset = tail(path, offset)
            for line in lines:
                print(line, flush=True)
            up = not down()
        except (bus.Busy, OSError) as e:
            # The bus unreachable past its client's own wait (a long restart): say so, back off, and keep following.
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        if up == reported_down:
            reported_down = not up
            print(fmt(web="up") if up else fmt(web="down", hint=RESTART), flush=True)
        time.sleep(interval * (5 if reported_down else 1))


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
    # The web server is the bus: it holds the state in memory and serves it to every other process. The bus is up before
    # the page's port, so `start`, which waits on that port, never restores an agent before the server can start it.
    bus_server = busserver.start(bus.PORT if port == PORT else 0)
    server = make_server(port, name)
    # Agent status lines are written in the background, so a page poll only ever reads them.
    threading.Thread(target=status.loop, daemon=True).start()
    print(fmt(web="serving", url=public_url(port)), flush=True)
    serve_until_stopped(server, bus_server.hand_off)


class Stopped(Exception):
    """SIGTERM, which `web stop` sends: a clean stop, not a crash."""


def _stopped(signum, frame):
    raise Stopped


def serve_until_stopped(server: ThreadingHTTPServer, then=None) -> None:
    """Serve until `web stop`'s SIGTERM, then return so the process exits 0: its pane and events.log then show no task
    error beside the stop, which only a real crash (a nonzero exit) still prints. `then` runs before this port closes,
    so a restart, which waits for it to close, starts the next server only once the bus port is handed off."""
    previous = signal.signal(signal.SIGTERM, _stopped)
    try:
        server.serve_forever()
    except Stopped:
        if then:
            then()
        print(fmt(web="stopped"), flush=True)
    finally:
        signal.signal(signal.SIGTERM, previous)
        server.server_close()
