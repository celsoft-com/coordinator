import argparse
import json
import os
import http.client
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path
from urllib.parse import urlencode

import pytest

import chrome
from conftest import inbox, register
from coordinator import agents, bus, busserver, cli, effort as effort_mod, herdr, messages, plans, system, web
from coordinator.effort import Effort

# The real check, taken before conftest's web_server_up stands in for it in every test.
RUNNING = web.running

HOST = "mac.example.ts.net:8443"
ORIGIN = "https://mac.example.ts.net:8443"


@pytest.fixture
def site(tmp_path, monkeypatch):
    (tmp_path / "archetypes" / "default").mkdir(parents=True)
    monkeypatch.setattr(effort_mod, "EFFORTS", tmp_path / "efforts")
    monkeypatch.setattr(effort_mod, "ARCHETYPES", tmp_path / "archetypes")
    monkeypatch.setattr(web, "WEB", tmp_path / "web")
    monkeypatch.setattr(herdr, "snapshot", lambda: {"agents": [], "workspaces": [], "tabs": []})
    delivered = []
    monkeypatch.setattr(system, "to_coordinator", lambda slug, text, sean=False: delivered.append((slug, text)) or {"told": text})
    monkeypatch.setattr(agents, "current_dialog", lambda pane: None)
    server = web.make_server(0, "mac.example.ts.net")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1], delivered
    server.shutdown()


def request(port, method, path, body=None, cookie=None, host=HOST, origin=ORIGIN, extra=None):
    conn = http.client.HTTPConnection("127.0.0.1", port)
    headers = {"Host": host}
    if cookie:
        headers["Cookie"] = cookie
    if origin and method == "POST":
        headers["Origin"] = origin
    headers.update(extra or {})
    if body is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        body = urlencode(body)
    conn.request(method, path, body=body, headers=headers)
    resp = conn.getresponse()
    return resp.status, dict(resp.getheaders()), resp.read().decode()


def pair(port):
    status, headers, _ = request(port, "POST", "/pair", {"code": web.new_pairing_code()})
    assert status == 303
    return headers["Set-Cookie"].split(";")[0]


def test_code_is_single_use_and_burns_after_tries(site):
    code = web.new_pairing_code()
    token = web.redeem(code.lower())
    assert token and web.session_valid(token)
    assert web.redeem(code) is None
    code = web.new_pairing_code()
    for _ in range(web.CODE_TRIES):
        assert web.redeem("WRONG000") is None
    assert web.redeem(code) is None


def test_code_and_session_expire(site, monkeypatch):
    code = web.new_pairing_code()
    real = time.time
    monkeypatch.setattr(web.time, "time", lambda: real() + web.CODE_MINUTES * 60 + 1)
    assert web.redeem(code) is None
    monkeypatch.setattr(web.time, "time", real)
    token = web.redeem(web.new_pairing_code())
    monkeypatch.setattr(web.time, "time", lambda: real() + web.SESSION_DAYS * 86400 + 1)
    assert not web.session_valid(token)
    monkeypatch.setattr(web.time, "time", real)
    web.revoke_sessions()
    assert not web.session_valid(token)


def test_server_rejects_without_cookie_or_wrong_host(site):
    port, _ = site
    assert request(port, "GET", "/")[0:2][0] == 303
    assert request(port, "GET", "/", cookie="coord_session=forged")[0] == 303
    assert request(port, "GET", "/pair", host="evil.example:8443")[0] == 400
    assert request(port, "POST", "/pair", {"code": "x"}, origin="https://evil.example")[0] == 403
    assert request(port, "POST", "/pair", {"code": "WRONG000"})[0] == 403


def test_pairing_sets_hardened_cookie(site):
    port, _ = site
    status, headers, _ = request(port, "POST", "/pair", {"code": web.new_pairing_code()})
    cookie = headers["Set-Cookie"]
    assert status == 303 and headers["Location"] == "/"
    for flag in ("HttpOnly", "Secure", "SameSite=Strict", f"Max-Age={30 * 86400}"):
        assert flag in cookie
    status, _, body = request(port, "GET", "/", cookie=cookie.split(";")[0])
    assert status == 200 and "No Efforts yet." in body


def test_decision_round_trip(site):
    port, delivered = site
    Effort.create("conv", "default").update_settings(coordinator_pane="w2:p1")
    Effort("conv").enlist("conv-pages", repo="/r/pages")
    cli.cmd_decide(decision(context="A command pauses to ask a yes/no question per table.", choice=["Create new tables", "Wait"]))
    cookie = pair(port)
    _, _, body = request(port, "GET", "/", cookie=cookie)
    assert "Waiting on you (1)" in body and "Create new tables" in body
    assert "q1 · pages · conv-pages: moving the pages tables to the new database" in body
    csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', body)[1]

    form = {"effort": "conv", "id": "q1", "text": "Create new tables"}
    assert request(port, "POST", "/answer", form, cookie=cookie)[0] == 403
    assert request(port, "POST", "/answer", {**form, "csrf": csrf})[0] == 401
    assert request(port, "POST", "/answer", {**form, "csrf": csrf}, cookie=cookie)[0] == 303
    assert delivered[0][0] == "conv" and delivered[0][1].startswith("WEB>COORD: q1: Create new tables")

    cli.cmd_note(argparse.Namespace(effort="conv", id="q1", text=["All", "three", "tables?"]))
    _, _, body = request(port, "GET", "/", cookie=cookie)
    assert "All three tables?" in body and "Create new tables" in body
    request(port, "POST", "/answer", {**form, "text": "Yes, all three", "csrf": csrf}, cookie=cookie)
    assert [m["from"] for m in Effort("conv").pending["q1"]["thread"]] == ["sean", "coordinator", "sean"]

    register(("coord-conv", "coordinator", "conv", "overwatch"), ("conv-pages", "repo", "conv", "coord-conv"))
    cli.cmd_resolve(argparse.Namespace(effort="conv", id="q1", answer="Create all three tables", agreed=False))
    assert inbox("conv-pages") == ["Create all three tables"]
    assert Effort("conv").pending == {}
    _, _, body = request(port, "GET", "/", cookie=cookie)
    assert "Settled q1: Create all three tables" in body


def decision(**fields):
    base = dict(effort="conv", agent="conv-pages", repo="pages", about="moving the pages tables to the new database", change=None, choice=None, background="The pages tables still live in the old database.")
    return argparse.Namespace(**{**base, **fields})


def test_decide_names_repo_agent_and_the_change(site, capsys):
    Effort.create("conv", "default").enlist("conv-platform", repo="/r/cc/platform")
    with pytest.raises(SystemExit, match="pass --repo"):
        cli.cmd_decide(decision(agent="stranger", repo=None, context="Pick one."))
    with pytest.raises(SystemExit, match="pass --change"):
        cli.cmd_decide(decision(agent="conv-platform", repo=None, context="Open a PR for it?", choice=["Yes", "No"]))
    capsys.readouterr()
    cli.cmd_decide(decision(agent="conv-platform", repo=None, about="fixing the second problem pages hit", context="Open a PR for it?", change="one fix to the login redirect, from branch fix-redirect into main", choice=["Yes", "No"]))
    assert '"headline":"platform · conv-platform: fixing the second problem pages hit"' in capsys.readouterr().out
    item = Effort("conv").pending["q1"]
    assert (item["repo"], item["change"]) == ("platform", "one fix to the login redirect, from branch fix-redirect into main")
    assert web._context(item).endswith("The change: one fix to the login redirect, from branch fix-redirect into main")


def test_answers_need_known_decision_and_escape_html(site):
    port, delivered = site
    Effort.create("conv", "default")
    Effort("conv").add_pending(context="<script>alert(1)</script>", choices=[], thread=[], background="b")
    cookie = pair(port)
    _, _, body = request(port, "GET", "/", cookie=cookie)
    assert "<script>alert(1)</script>" not in body and "&lt;script&gt;" in body
    csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', body)[1]
    assert request(port, "POST", "/answer", {"effort": "conv", "id": "q9", "text": "x", "csrf": csrf}, cookie=cookie)[0] == 400
    assert request(port, "POST", "/answer", {"effort": "../x", "id": "q1", "text": "x", "csrf": csrf}, cookie=cookie)[0] == 400
    assert delivered == []


def free_port():
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_start_runs_the_server_in_its_own_pane_and_reopens_it_there(tmp_path, monkeypatch):
    import subprocess
    import sys

    monkeypatch.setattr(web, "WEB", tmp_path / "web")
    monkeypatch.setattr(web, "public_url", lambda port: f"http://127.0.0.1:{port}/")
    stub = "import http.server,sys; http.server.HTTPServer(('127.0.0.1', int(sys.argv[1])), http.server.BaseHTTPRequestHandler).serve_forever()"
    port, procs, tabs, shells = free_port(), [], [], set()

    def create_tab(workspace, cwd, label, env):
        tabs.append((workspace, label))
        return f"{workspace}:t{len(tabs)}", f"{workspace}:p{len(tabs)}"

    def bare_shell(pane):
        if pane not in shells:
            raise herdr.HerdrError(f"no pane {pane}")
        return True

    def run_in(pane, command):
        # The command the pane runs: the server in the foreground, its lines kept in events.log.
        assert f"web serve --port {port} --local" in command and "| tee -a" in command and "events.log" in command
        shells.discard(pane)
        procs.append(subprocess.Popen([sys.executable, "-c", stub, str(port), "coord", "web"]))

    def stopped():
        procs[-1].wait(10)
        shells.update(p["pane"] for p in [web.server()])

    monkeypatch.setattr(herdr, "create_tab", create_tab)
    monkeypatch.setattr(herdr, "bare_shell", bare_shell)
    monkeypatch.setattr(herdr, "run_in", run_in)
    monkeypatch.setenv("HERDR_WORKSPACE_ID", "w9")
    try:
        first = web.start(port, local=True)
        assert first["web"] == "started" and first["pane"] == "w9:p1" and web.listening(port)
        assert web.server() == {"pane": "w9:p1", "port": port, "local": True, "at": web.server()["at"]}
        assert web.start(port, local=True)["web"] == "already running" and len(procs) == 1
        assert web.stop(port) == {"web": "stopped", "pid": procs[0].pid, "pane": "w9:p1"}
        stopped()
        # Started again, it goes back into the pane it ran in, now a bare shell, and no new tab opens.
        assert web.start(port, local=True)["pane"] == "w9:p1" and len(tabs) == 1
        web.stop(port)
        stopped()
        # With that pane gone, it opens a new tab in the Overwatcher's workspace, found from its pane on the bus,
        # even when someone else (the Maintainer, in its own workspace) starts it.
        shells.clear()
        register(("overwatch", "overwatch", "overwatch", None, "w4:p1"))
        monkeypatch.setattr(herdr, "workspace_of", lambda pane: pane.split(":")[0])
        assert web.start(port, local=True)["pane"] == "w4:p2" and tabs[-1] == ("w4", "web") and web.server()["pane"] == "w4:p2"
        web.stop(port)
        procs[-1].wait(10)
    finally:
        for proc in procs:
            proc.kill()
    assert web.stop(port) == {"web": "not running"}

    import socket
    with socket.socket() as other:
        other.bind(("127.0.0.1", port))
        other.listen()
        with pytest.raises(SystemExit, match="held by another process"):
            web.start(port)
        assert web.stop(port) == {"web": "not running"}


def test_a_planned_restart_is_marked_on_the_bus_so_no_outage_is_reported(tmp_path, monkeypatch):
    import signal
    import subprocess
    import sys

    monkeypatch.setattr(web, "WEB", tmp_path / "web")
    monkeypatch.setattr(web, "public_url", lambda port: f"http://127.0.0.1:{port}/")
    stub = "import http.server,sys; http.server.HTTPServer(('127.0.0.1', int(sys.argv[1])), http.server.BaseHTTPRequestHandler).serve_forever()"
    monkeypatch.setattr(web, "running", RUNNING)
    # The restart checks the new server's bus answers; this stub serves only the page.
    monkeypatch.setattr(busserver, "answers", lambda port=None: None)
    port, pids, shells, seen = free_port(), [], set(), []

    def run_in(pane, command):
        # Each step of the restart, as the Watchers and the Stop hook would see it: never down.
        seen.append((web.restarting() is not None, web.down()))
        shells.discard(pane)
        # Started by a shell that exits, as in a pane, so the server is never this test's own child left a zombie.
        out = subprocess.run(["sh", "-c", f'"{sys.executable}" -c "$0" {port} coord web >/dev/null 2>&1 & echo $!', stub],
                             capture_output=True, text=True, check=True)
        pids.append(int(out.stdout))

    def bare_shell(pane):
        return pane in shells or not any(bus.alive(p) for p in pids)

    monkeypatch.setattr(herdr, "create_tab", lambda workspace, cwd, label, env: ("w9:t1", "w9:p1"))
    monkeypatch.setattr(herdr, "bare_shell", bare_shell)
    monkeypatch.setattr(herdr, "run_in", run_in)
    monkeypatch.setenv("HERDR_WORKSPACE_ID", "w9")
    try:
        web.start(port, local=True)
        first = pids[0]
        result = web.restart()
        assert result["web"] == "restarted" and result["stopped"] == first and result["pane"] == "w9:p1"
        assert not bus.alive(first) and web.listening(port) and len(pids) == 2 and web.server()["pane"] == "w9:p1"
        # Marked on the bus while it ran, and cleared once the new server answers.
        assert seen == [(False, True), (True, False)] and web.restarting() is None and not web.down()
    finally:
        for pid in pids:
            if bus.alive(pid):
                os.kill(pid, signal.SIGKILL)
        for _ in range(40):
            if not web.listening(port):
                break
            time.sleep(0.25)
    assert web.down()


def test_a_restart_mark_lasts_only_while_its_process_lives_and_is_not_overdue(monkeypatch):
    monkeypatch.setattr(web, "running", lambda: None)
    bus.write(["server_restart"], {"pid": os.getpid(), "started": time.time()})
    assert web.restarting()["pid"] == os.getpid() and not web.down()
    bus.write(["server_restart"], {"pid": os.getpid(), "started": time.time() - web.RESTART_SECONDS - 1})
    assert web.restarting() is None and web.down()
    gone = subprocess.Popen(["true"])
    gone.wait()
    bus.write(["server_restart"], {"pid": gone.pid, "started": time.time()})
    assert web.restarting() is None and web.down()


def test_a_start_during_a_restart_waits_for_it_and_never_opens_a_second_server(tmp_path, monkeypatch):
    monkeypatch.setattr(web, "WEB", tmp_path / "web")
    monkeypatch.setattr(web, "LOCK_WAIT", 0.6)
    port, started = free_port(), []
    monkeypatch.setattr(web, "start_held", lambda port, local: started.append(port) or {"web": "started"})
    held, release = threading.Event(), threading.Event()

    def restarting():
        with web.starting("a web restart"):
            held.set()
            release.wait(5)

    other = threading.Thread(target=restarting)
    other.start()
    held.wait(5)
    try:
        with pytest.raises(SystemExit, match="held by a web restart since"):
            web.start(port, local=True)
        assert started == []
    finally:
        release.set()
        other.join(5)
    assert web.start(port, local=True) == {"web": "started"} and started == [port]


def test_running_is_decided_by_the_recorded_port(monkeypatch):
    monkeypatch.setattr(web, "running", RUNNING)
    port = free_port()
    bus.write(["server"], {"pane": "w9:p1", "port": port, "local": True})
    assert web.running() is None
    import socket
    with socket.socket() as s:
        s.bind(("127.0.0.1", port))
        s.listen()
        assert web.running() == {"pane": "w9:p1", "port": port, "local": True}


def test_tail_returns_only_complete_new_lines(tmp_path):
    log = tmp_path / "events.log"
    assert web.tail(log, 0) == ([], 0)
    log.write_text("web=serving\neffort=conv id=q1 sea")
    lines, offset = web.tail(log, 0)
    assert lines == ["web=serving"]
    with log.open("a") as f:
        f.write("n=yes\n")
    lines, offset = web.tail(log, offset)
    assert lines == ["effort=conv id=q1 sean=yes"]
    log.write_text("web=paired\n")
    assert web.tail(log, offset)[0] == ["web=paired"]


def test_origin_must_match_the_tailnet_url_exactly(site):
    port, _ = site
    forwarded = {"X-Forwarded-For": "100.101.102.103", "X-Forwarded-Proto": "https", "Tailscale-User-Login": "sean@example.com"}
    code = web.new_pairing_code()
    for bad in ("null", "", "https://mac.example.ts.net", "http://mac.example.ts.net:8443", "https://mac.example.ts.net:8443.evil.example", "https://evil.example"):
        assert request(port, "POST", "/pair", {"code": code}, origin=bad, extra=forwarded)[0] == 403, bad
    status, headers, _ = request(port, "POST", "/pair", {"code": code}, origin="https://mac.example.ts.net:8443", extra=forwarded)
    assert status == 303 and "coord_session=" in headers["Set-Cookie"]
    assert headers["Referrer-Policy"] == "same-origin"
    for host in ("mac.example.ts.net", "127.0.0.1:" + str(port)):
        assert request(port, "GET", "/pair", host=host)[0] == 200


def test_state_is_stable_and_changes_only_what_changed(site):
    port, _ = site
    Effort.create("conv", "default")
    cookie = pair(port)
    status, headers, first = request(port, "GET", "/state", cookie=cookie)
    assert status == 200 and headers["Content-Type"] == "application/json"
    assert "connect-src 'self'" in headers["Content-Security-Policy"]
    assert request(port, "GET", "/state", cookie=cookie)[2] == first
    before = json.loads(first)
    _, _, page_html = request(port, "GET", "/", cookie=cookie)
    assert f'data-version="{before["version"]}"' in page_html and "location.reload" not in page_html
    assert [s["id"] for s in before["sections"]] == ["nav", "next", "efforts", "plans", "models", "roles", "quality", "issues"]

    Effort("conv").add_pending(agent="conv-pages", repo="pages", about="x", context="Pick one.", choices=["A"], thread=[], background="b")
    after = json.loads(request(port, "GET", "/state", cookie=cookie)[2])
    assert after["version"] != before["version"]
    blocks = lambda d, sid: {b["id"]: b["hash"] for s in d["sections"] if s["id"] == sid for b in s["blocks"]}
    assert set(blocks(after, "next")) == {"next-head", "n-conv-q1"} and set(blocks(before, "next")) == {"next-head"}
    assert blocks(after, "nav") != blocks(before, "nav")
    assert set(blocks(after, "efforts")) == {"e-conv", "h-harness", "a-architect"}
    assert request(port, "GET", "/state")[0] == 303


def report(**fields):
    base = dict(effort="conv", state="working", summary="Moving the pages tables.", link=None, fact=None, drop=None)
    return argparse.Namespace(**{**base, **fields})


def test_report_keeps_history_carries_results_and_shows_first_on_the_page(site, capsys):
    port, _ = site
    Effort.create("conv", "default")
    cli.cmd_report_set(report(link=[["PR #12 merged", "https://github.com/o/pages/pull/12"]], fact=[["Package", "pages-db 1.4.0"]]))
    with pytest.raises(SystemExit, match="http or https"):
        cli.cmd_report_set(report(link=[["Bad", "javascript:alert(1)"]]))
    cli.cmd_report_set(report(state="done", summary="Tables moved; <b>all</b> pages read the new database.",
                              link=[["Site", "https://pages.example.com"], ["PR #12 merged", "https://github.com/o/pages/pull/13"]], drop=["Package"]))
    history = Effort("conv").reports(10)
    assert [r["state"] for r in history] == ["working", "done"]
    assert history[-1]["results"] == [{"label": "Site", "url": "https://pages.example.com"}, {"label": "PR #12 merged", "url": "https://github.com/o/pages/pull/13"}]
    capsys.readouterr()
    cli.cmd_report_show(argparse.Namespace(effort="conv", history=1))
    assert json.loads(capsys.readouterr().out)["state"] == "done"

    cookie = pair(port)
    _, _, body = request(port, "GET", "/", cookie=cookie)
    card = body[body.index('id="b-e-conv"'):]
    assert card.index("no agent: Complete") < card.index("Status Report by the Coordinator") < card.index("Status Report</h3>") < card.index('href="https://pages.example.com"') < card.index("Tables moved")
    assert "&lt;b&gt;all&lt;/b&gt;" in card and "updated " in card and "javascript:" not in body


def test_answered_decisions_leave_waiting_and_show_as_acting(site):
    port, _ = site
    Effort.create("conv", "default")
    Effort("conv").add_pending(agent="conv-pages", repo="pages", about="x", context="Push it?", choices=["Push and open PR", "Wait"], thread=[], background="b")
    cookie = pair(port)
    body = request(port, "GET", "/", cookie=cookie)[2]
    assert 'id="b-n-conv-q1"' in body and "Waiting on you (1)" in body
    Effort("conv").add_to_thread("q1", "sean", "Push and open PR")
    body = request(port, "GET", "/", cookie=cookie)[2]
    assert 'id="b-n-conv-q1"' not in body and "Nothing needs you." in body and "Answered q1: Push and open PR · Coordinator acting" in body


def test_design_a_has_a_sidebar_and_one_view_per_link(site):
    port, _ = site
    Effort.create("conv", "default")
    Effort.create("ops", "default")
    Effort("conv").update_settings(hold={"reason": "waiting for the Throttle", "at": "x"})
    Effort("ops").add_pending(agent="ops-api", repo="api", about="x", context="Ship it?", choices=["Ship"], thread=[], background="b")
    cookie = pair(port)
    body = request(port, "GET", "/", cookie=cookie)[2]
    side = body[body.index('<aside'):body.index('</aside>')]
    assert side.index('href="#b-e-conv"') < side.index('href="#follow-ups"') < side.index('href="#quality"') and 'href="#plans"' not in side
    assert side.count('class="dot s-none"') == 5 and "no agent: Holding" in side and 'id="menu"' in body
    ops = body[body.index('id="b-e-ops"'):]
    assert "Waiting on you (1)" in ops and "Ship it?" in ops and 'name="text" value="Ship"' in ops
    assert body.count('id="ops-q1"') == 1
    assert 'location.hash' in body and "location.reload" not in body
    csrf = re.search(r'name="csrf" value="([^"]+)"', body).group(1)
    status, headers, _ = request(port, "POST", "/answer", {"csrf": csrf, "effort": "ops", "id": "q1", "text": "Ship"}, cookie=cookie)
    assert status == 303 and headers["Location"] == "/#b-e-ops"


def test_a_coordinator_owned_decision_needs_no_agent_and_its_answer_goes_to_the_coordinator(site, capsys, monkeypatch):
    port, delivered = site
    Effort.create("conv", "default").update_settings(coordinator_pane="w2:p1")
    monkeypatch.setattr("sys.argv", ["coord", "--effort", "conv", "decide", "--context", "Pick one.", "--choice", "A"])
    with pytest.raises(SystemExit):
        cli.main()
    assert "--about" in capsys.readouterr().err and Effort("conv").pending == {}
    monkeypatch.setattr("sys.argv", ["coord", "--effort", "conv", "decide", "--about", "a", "--context", "Pick one.", "--choice", "A"])
    with pytest.raises(SystemExit):
        cli.main()
    assert "--background" in capsys.readouterr().err and Effort("conv").pending == {}
    with pytest.raises(SystemExit, match="a Decision needs its background"):
        cli.cmd_decide(decision(agent=None, repo=None, about="a", context="Pick one.", background="  "))
    assert Effort("conv").pending == {}
    cli.cmd_decide(decision(agent=None, repo=None, about="choosing how commits are attributed", context="Keep or drop the trailer?", choice=["Keep", "Drop"]))
    assert '"headline":"choosing how commits are attributed"' in capsys.readouterr().out
    assert "agent" not in Effort("conv").pending["q1"]
    cookie = pair(port)
    _, _, body = request(port, "GET", "/", cookie=cookie)
    assert "Waiting on you (1)" in body and "q1 · choosing how commits are attributed" in body
    csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', body)[1]
    request(port, "POST", "/answer", {"effort": "conv", "id": "q1", "text": "Drop", "csrf": csrf}, cookie=cookie)
    assert delivered == [("conv", delivered[0][1])] and delivered[0][1].startswith("WEB>COORD: q1: Drop")


@pytest.mark.parametrize("agent", [None, "self"])
def test_resolve_records_and_closes_a_decision_no_roster_agent_waits_on(site, monkeypatch, capsys, agent):
    effort = Effort.create("conv", "default")
    effort.add_pending(**({"agent": agent} if agent else {}), about="attribution", context="Keep or drop?", choices=["Keep", "Drop"], thread=[], background="b")
    monkeypatch.setattr(messages, "answer", lambda target, pane, text: pytest.fail(f"delivered to {target}"))
    cli.cmd_resolve(argparse.Namespace(effort="conv", id="q1", answer="Drop", agreed=False))
    assert json.loads(capsys.readouterr().out) == {"resolved": "q1", "sent": None}
    assert Effort("conv").pending == {} and Effort("conv").resolved(1)[0]["outcome"] == "Drop"


@pytest.mark.parametrize("slug,agent", [("claude-attribution", "self"), ("harness", "harness")])
def test_the_overwatcher_force_closes_a_stuck_decision_in_any_effort(site, monkeypatch, capsys, slug, agent):
    monkeypatch.delenv("COORD_EFFORT", raising=False)
    effort = Effort.create(slug, "default")
    effort.add_pending(agent=agent, about="attribution", context="Keep or drop?", choices=["Keep", "Drop"], thread=[], background="b")
    effort.add_pending(about="another", context="Still open?", choices=["Yes"], thread=[], background="b")
    monkeypatch.setattr(messages, "answer", lambda target, pane, text: pytest.fail(f"delivered to {target}"))
    cli.cmd_force_close(argparse.Namespace(slug=slug, id="q1", reason="Settled in chat; posted with a stand-in agent"))
    assert json.loads(capsys.readouterr().out)["closed"] == "q1"
    assert list(Effort(slug).pending) == ["q2"]
    assert Effort(slug).resolved(1)[0]["outcome"] == "Closed by the Overwatcher: Settled in chat; posted with a stand-in agent"
    entry = Effort(slug).journal(1)[0]
    assert (entry["event"], entry["id"], entry["agent"]) == ("force-closed", "q1", agent)
    with pytest.raises(SystemExit, match="no pending question q1"):
        cli.cmd_force_close(argparse.Namespace(slug=slug, id="q1", reason="again"))


def test_a_coordinator_cannot_force_close(site, monkeypatch):
    Effort.create("conv", "default").add_pending(about="x", context="y", choices=[], thread=[], background="b")
    monkeypatch.setenv("COORD_EFFORT", "conv")
    with pytest.raises(SystemExit, match="resolve"):
        cli.cmd_force_close(argparse.Namespace(slug="conv", id="q1", reason="r"))
    assert "q1" in Effort("conv").pending


def run_poll(tmp_path, before, after, typed=(), focused=None):
    node = shutil.which("node")
    assert node, "node is pinned in mise.toml; run the tests with mise run test"
    states = tmp_path / "states.json"
    states.write_text(json.dumps({"before": before, "after": after, "typed": list(typed), "focused": focused}))
    script = tmp_path / "update.js"
    script.write_text(web.UPDATE)
    done = subprocess.run([node, str(Path(__file__).parent / "poll_dom.js"), str(script), str(states)], capture_output=True, text=True, check=True)
    return json.loads(done.stdout)


def test_a_closed_decision_leaves_the_live_page_without_a_reload(site, tmp_path):
    port, _ = site
    effort = Effort.create("conv", "default")
    effort.add_pending(agent="conv-pages", repo="pages", about="x", context="Push it?", choices=["Push", "Wait"], thread=[], background="b")
    effort.add_pending(agent="conv-pages", repo="pages", about="y", context="Tag it?", choices=["Tag"], thread=[], background="b")
    cookie = pair(port)
    state = lambda: json.loads(request(port, "GET", "/state", cookie=cookie)[2])
    before = state()
    effort.pop_pending("q1", outcome="closed")
    after = state()
    held = lambda d: [b for s in d.values() for b in s]
    left = run_poll(tmp_path, before, after)
    assert not [b for b in held(left) if "q1" in b] and [b for b in held(left) if "q2" in b]
    # A block Sean is typing in stays until he is done with it.
    typing = next(b for b in held(left) if b.endswith("-q2"))
    effort.pop_pending("q2", outcome="closed")
    assert typing in held(run_poll(tmp_path, after, state(), typed=[typing]))
    assert typing not in held(run_poll(tmp_path, after, state()))
    # A focused field holds its block; a tapped link keeps focus too, but must never freeze the block it sits in.
    assert typing in held(run_poll(tmp_path, after, state(), focused={"block": typing, "tag": "textarea"}))
    assert typing not in held(run_poll(tmp_path, after, state(), focused={"block": typing, "tag": "a"}))


def test_your_next_step_lists_only_what_truly_needs_sean_oldest_first_above_every_view(site):
    port, _ = site
    cookie = pair(port)
    body = request(port, "GET", "/", cookie=cookie)[2]
    assert "Your next step" in body and "Nothing needs you." in body

    conv, ops, gone = Effort.create("conv", "default"), Effort.create("ops", "default"), Effort.create("gone", "default")
    effort_mod.now, real_now = (lambda: "2026-10-31T10:00:00+00:00"), effort_mod.now
    try:
        ops.add_pending(agent="ops-api", repo="api", about="shipping the api", context="Ship it?", change="Deploys api 2.1", choices=["Ship", "Wait"], thread=[], background="api 2.1 passed staging overnight.")
        effort_mod.now = lambda: "2026-10-31T11:00:00+00:00"
        conv.add_pending(agent="conv-pages", repo="pages", about="moving the tables", context="Old ask?", choices=["A"], thread=[], background="b")
        conv.add_pending(agent="conv-pages", repo="pages", about="Moving the  tables", context="Create new tables?", choices=["Create", "Wait"], thread=[], background="b")
        conv.add_pending(agent="conv-pages", repo="pages", about="pushing", context="Push?", choices=["Push"], thread=[], background="b")
        conv.add_to_thread("q3", "sean", "Push")
        gone.add_pending(agent="gone-x", repo="x", about="anything", context="Still there?", choices=["Yes"], thread=[], background="b")
        gone.update_settings(stopped="2026-10-31T09:00:00+00:00")
        conv.add_pending(agent=None, repo=None, about="my own ask", context="Which order?", choices=["Mine"], thread=[], background="Two pieces are ready.")
    finally:
        effort_mod.now = real_now

    state = json.loads(request(port, "GET", "/state", cookie=cookie)[2])
    assert state["sections"][1]["id"] == "next"
    ids = [b["id"] for b in state["sections"][1]["blocks"]]
    # q1 is superseded by q2 (same asker, same purpose), q3 is answered, and gone is stopped.
    assert ids == ["next-head", "n-ops-q1", "n-conv-q2", "n-conv-q4"]

    body = request(port, "GET", "/", cookie=cookie)[2]
    main = body[body.index("<main>"):]
    assert main.index('id="s-next"') < main.index('id="s-efforts"') < main.index('id="s-plans"')
    assert "s.id==='s-next'" in body
    step = main[main.index('id="b-n-ops-q1"'):main.index('id="b-n-conv-q2"')]
    assert 'href="#b-e-ops">ops</a>' in step and "shipping the api" in step
    assert "Background:</span> api 2.1 passed staging overnight." in step and "Question:</span> Ship it?" in step
    assert 'name="text" value="Ship"' in step and 'name="text" value="Wait"' in step and "<textarea" in step
    own = main[main.index('id="b-n-conv-q4"'):]
    assert "Background:</span> Two pieces are ready." in own and "Question:</span> Which order?" in own
    assert "Nothing needs you." not in body


def test_an_edited_plans_details_all_show_after_a_poll_and_after_a_reload(site, tmp_path, monkeypatch):
    port, _ = site
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    plans.create("message-bus", "Message bus")
    old = ["Every agent is on the bus, including Repo Agents in other repos.", "Messages to stopped or reaped agents wait on the bus."]
    plans.write("message-bus", {**plans.read("message-bus"), "details": old})
    cookie = pair(port)
    state = lambda: request(port, "GET", "/state", cookie=cookie)[2]
    before, first = state(), web.render(web.overview(), "c" * 64)
    terms = ["Bus: one shared message store every agent sends to and reads from.", "MCP tools: functions a Claude Session calls on a server.",
             "Channels: a Claude Code preview feature letting a server push a message into an idle Session."]
    plans.write("message-bus", {**plans.read("message-bus"), "details": terms + old})
    after, reloaded = state(), web.render(web.overview(), "c" * 64)
    assert json.loads(after)["version"] != json.loads(before)["version"]

    shown = "(function(){var b=document.getElementById('b-p-message-bus');return b.checkVisibility()?b.innerText:''})()"
    (tmp_path / "first.html").write_text(first)
    (tmp_path / "reloaded.html").write_text(reloaded)
    with chrome.page(tmp_path) as tab:
        tab.call("Page.addScriptToEvaluateOnNewDocument", source="window.fetch=function(){return Promise.resolve({ok:true,json:function(){return window.next}})}")
        assert tab.open((tmp_path / "first.html").as_uri() + "#b-p-message-bus")
        assert all(d in tab.run(shown) for d in old) and not any(t in tab.run(shown) for t in terms)
        polled = tab.run(f"window.next={after};document.dispatchEvent(new Event('visibilitychange'));"
                         f"new Promise(function(r){{setTimeout(function(){{r({shown})}},300)}})")
        assert all(d in polled for d in terms + old), polled
        assert tab.open((tmp_path / "reloaded.html").as_uri() + "#b-p-message-bus")
        assert all(d in tab.run(shown) for d in terms + old)


@pytest.mark.parametrize("item", [
    "Bus: one shared message store every agent sends to and reads from.", "MCP tools: functions a Claude Session calls.",
    "Term:", ": leading colon", "- a dash bullet", "1. numbered", "a <b>tag</b> & an ampersand", "line one\nline two", "",
])
def test_every_plan_details_item_renders_whatever_its_shape(item, tmp_path, monkeypatch):
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    plans.create("message-bus", "Message bus")
    plans.write("message-bus", {**plans.read("message-bus"), "details": [item, "the last item"]})
    plan = dict(web.plan_data())["message-bus"]
    assert plan is not None
    html = web._plan(plan)
    assert f"<li>{web.escape(item)}</li><li>the last item</li>" in html


def test_stop_reads_the_servers_record_before_killing_the_server_that_holds_the_bus(monkeypatch):
    bus.write(["server"], {"pane": "w9:p1", "port": 1, "local": True})
    killed = []
    monkeypatch.setattr(web, "holder", lambda port: 4242)

    def kill(pid, sig):
        killed.append(pid)

        def down(*a, **k):
            raise bus.Refused("the bus is busy: its lock was not free within 10 seconds")

        monkeypatch.setattr(bus, "read", down)

    monkeypatch.setattr(web.os, "kill", kill)
    assert web.stop(1) == {"web": "stopped", "pid": 4242, "pane": "w9:p1"} and killed == [4242]


def test_web_stop_is_a_clean_exit_that_logs_no_error(capsys):
    # `web stop` sends SIGTERM; the server returns instead of dying by the signal, so its process exits 0 and mise prints no task error.
    import signal as sig
    server = web.make_server(0, None)
    threading.Timer(0.3, os.kill, (os.getpid(), sig.SIGTERM)).start()
    before = sig.getsignal(sig.SIGTERM)
    handed = []
    # The bus port is handed off while this port still listens, so a restart, which waits for it to close, starts after.
    web.serve_until_stopped(server, lambda: handed.append(web.listening(server.server_address[1])))
    assert "web=stopped" in capsys.readouterr().out and sig.getsignal(sig.SIGTERM) is before and handed == [True]


def test_web_follow_runs_and_reports_only_a_real_outage(tmp_path, monkeypatch, capsys):
    # 07:39: restart-quiet landed with a local `down` hiding web.down(), so every web follow crashed on its first pass.
    monkeypatch.setattr(web, "WEB", tmp_path / "web")
    restart = {"pid": os.getpid(), "started": time.time()}
    # Up, then a planned restart (port closed, marked), then up again, then a real outage, then up.
    marks = iter([(True, None), (False, restart), (True, None), (False, None), (False, None), (True, None)])
    state = {}

    def step(seconds):
        try:
            state["up"], mark = next(marks)
        except StopIteration:
            raise KeyboardInterrupt
        bus.write(["server_restart"], mark)

    state["up"] = True
    monkeypatch.setattr(web, "running", lambda: {"port": web.PORT} if state["up"] else None)
    monkeypatch.setattr(web.time, "sleep", step)
    with pytest.raises(KeyboardInterrupt):
        web.follow()
    lines = capsys.readouterr().out.splitlines()
    assert [line for line in lines if "web=" in line] == [web.fmt(web="down", hint=web.RESTART), web.fmt(web="up")]
    assert not any("error=" in line for line in lines)


def test_web_follow_with_seconds_stops_by_itself(tmp_path, monkeypatch, capsys):
    # 07:50: the Maintainer checked a follow by killing every "coord web follow" by pattern, the Overwatcher's own included.
    monkeypatch.setattr(web, "WEB", tmp_path / "web")
    monkeypatch.setattr(web, "running", lambda: {"port": web.PORT})
    clock = [0.0]
    monkeypatch.setattr(web.time, "sleep", lambda s: clock.__setitem__(0, clock[0] + s))
    monkeypatch.setattr(web.time, "monotonic", lambda: clock[0])
    web.follow(seconds=5)
    assert 5 <= clock[0] < 7 and "error=" not in capsys.readouterr().out
    args = cli.parser().parse_args(["web", "follow", "--seconds", "2"])
    assert args.seconds == 2


# Taken at import, before conftest's autouse fixture puts a server that is always up in its place.
REAL_RUNNING = web.running

# What a real `web restart` shows a reader, phase by phase: (page port listening, restart mark on the bus).
RESTART_PHASES = [
    (True, "none"),    # before it
    (True, "on"),      # mark written
    (True, "on"),      # old server draining, page port still open
    (False, "on"),     # page port closed, bus between servers
    (False, "on"),     # new server holds the bus, page port not bound yet
    (True, "on"),      # page port bound, mark not yet ended
    (True, "ended"),   # mark ended
]


def readings(phases, count):
    """Every way down()'s reads can land on phases: each read lands in the same phase as the one before it or a later
    one, since a read made mid-restart may wait (for the bus lock, or the held port) until the restart has moved on."""
    if count == 0:
        yield ()
        return
    for start in range(len(phases)):
        for rest in readings(phases[start:], count - 1):
            yield (phases[start], *rest)


def down_landing(monkeypatch, landing):
    landing = iter(landing)
    now = {}
    # The restart's mark in each state, started now, since a whole test run can outlast RESTART_SECONDS.
    on = {"pid": os.getpid(), "started": time.time()}
    marks = {"none": None, "on": on, "ended": {**on, "ended": "t"}}

    def land():
        now["phase"] = next(landing)

    def read(path, default=None):
        land()
        return marks[now["phase"][1]] if path == ["server_restart"] else {"port": web.PORT}

    def listening(port):
        land()
        return now["phase"][0]

    monkeypatch.setattr(bus, "read", read)
    monkeypatch.setattr(web, "listening", listening)
    monkeypatch.setattr(web, "running", REAL_RUNNING)
    return web.down()


def test_a_planned_restart_is_never_down_however_the_reads_land(monkeypatch):
    # 07:56: web follow read the page port closed, then its read of the mark waited for the new server, which answered
    # after the restart had cleared it, so a stale "port closed" met "no restart" and follow printed web=down.
    # down() makes at most four reads: the mark, the server's record, the page port, the mark again.
    for landing in readings(RESTART_PHASES, 4):
        assert down_landing(monkeypatch, landing) is False, landing


def test_a_real_outage_is_down_however_the_reads_land(monkeypatch):
    # Down with no restart, and down after a restart that ended without bringing the server back.
    for mark in ("none", "ended"):
        for landing in readings([(False, mark)] * 4, 4):
            assert down_landing(monkeypatch, landing) is True


def test_pause_and_unpause_an_effort_from_its_page_through_the_bus_op(site):
    port, _ = site
    Effort.create("conv", "default")
    cookie = pair(port)
    body = request(port, "GET", "/", cookie=cookie)[2]
    csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', body)[1]
    view = body[body.index('id="b-e-conv"'):]
    assert 'action="/pause"' in view and 'name="effort" value="conv"' in view and ">Pause<" in view and "Paused by Sean" not in view
    form = {"effort": "conv", "on": "1"}
    assert request(port, "POST", "/pause", form, cookie=cookie)[0] == 403
    assert request(port, "POST", "/pause", {**form, "csrf": csrf})[0] == 401
    assert request(port, "POST", "/pause", {**form, "csrf": csrf}, cookie=cookie, origin="null")[0] == 403
    assert request(port, "POST", "/pause", {"effort": "nope", "on": "1", "csrf": csrf}, cookie=cookie)[0] == 400
    assert request(port, "POST", "/pause", {"effort": "", "on": "1", "csrf": csrf}, cookie=cookie)[0] == 400
    assert bus.call("paused", effort="conv") is None
    status, headers, _ = request(port, "POST", "/pause", {**form, "csrf": csrf}, cookie=cookie)
    assert status == 303 and headers["Location"] == "/#b-e-conv"
    assert bus.call("paused", effort="conv")["by"] == "sean"
    view = request(port, "GET", "/", cookie=cookie)[2]
    view = view[view.index('id="b-e-conv"'):]
    assert "Paused by Sean" in view and ">Unpause<" in view and 'name="on" value="0"' in view
    status, headers, _ = request(port, "POST", "/pause", {"effort": "conv", "on": "0", "csrf": csrf}, cookie=cookie)
    assert status == 303 and bus.call("paused", effort="conv") is None
    assert [j["event"] for j in Effort("conv").journal(10) if j["event"] in ("paused", "resumed")] == ["paused", "resumed"]


def test_every_kind_of_page_pauses_by_its_bus_token_and_the_overwatchers_never(site):
    port, _ = site
    Effort.create("conv", "default")
    Effort.open_maintenance("bus")
    cookie = pair(port)
    body = request(port, "GET", "/", cookie=cookie)[2]
    csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', body)[1]
    for token, anchor in (("maintenance:bus", "m-bus"), ("harness:", "h-harness"), ("architect:", "a-architect")):
        assert f'name="effort" value="{token}"' in body
        status, headers, _ = request(port, "POST", "/pause", {"effort": token, "on": "1", "csrf": csrf}, cookie=cookie)
        assert status == 303 and headers["Location"] == f"/#b-{anchor}" and bus.call("paused", effort=token)["by"] == "sean"
    assert request(port, "POST", "/pause", {"effort": Effort.overwatch().token or "overwatch", "on": "1", "csrf": csrf}, cookie=cookie)[0] == 400
    assert web.pause_page("") is None and web.pause_page("maintenance:none") is None
