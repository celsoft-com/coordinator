"""The Web Page in real Chrome against a real server: every fact shown is checked against the bus, and every action end to end."""

import contextlib
import json

import pytest

from coordinator.bus import token_hash
from conftest import dev_root
from coordinator.model import SEAN, Session, SessionKind, SessionState
from coordinator.web.server import Server, ServerConfig as Config


@pytest.fixture
def server(tmp_path):
    s = Server(Config(tmp_path / "state", 0, 0, track=False, launches=False))
    bus = s.system.bus
    s.system.config.change({"development_root": str(dev_root(tmp_path))})
    A, U = SessionKind.AGENT, SessionKind.USER
    for session in (
        Session(id="user-aaaa1111", kind=U, title="pages: backups", state=SessionState.WORKING, claude_session="aaaa1111-x", cwd=str(tmp_path), pane="w1:p1"),
        Session(id="sean-1", kind=U, type="free", title="planning", state=SessionState.IDLE, wired=True, token=token_hash("t-sean"), cwd=str(tmp_path)),
        Session(id="free-1", kind=A, type="free", parent="sean-1", task="Review the <b>API</b> & fix it", state=SessionState.WORKING,
                status="reading routes", token=token_hash("t1"), cwd=str(tmp_path)),
        Session(id="free-2", kind=A, type="free", parent="free-1", task="Write tests", state=SessionState.BLOCKED, token=token_hash("t2")),
        Session(id="free-3", kind=A, type="free", parent="sean-1", task="Old work", state=SessionState.STOPPED, ended="2099-01-01T00:00:00+00:00"),
    ):
        bus.add_session(session)
    s.system.messaging.send("free-1", "message", {"to": "free-2", "text": "please add tests for /users"})
    s.system.messaging.send("free-2", "message", {"to": SEAN, "text": "Need a decision: keep v1 routes? " + "x" * 300})
    s.start()
    yield s
    s.stop()


def url(server, path=""):
    return f"http://127.0.0.1:{server.ports[1]}/{path}"


class Tab:
    """Playwright's page behind the few calls these tests make; run evaluates a script and gives its last value."""

    def __init__(self, page):
        self.page = page

    def run(self, js):
        return self.page.evaluate("js => eval(js)", js)

    def open(self, address):
        self.page.goto(address)
        return True

    def viewport(self, width, height=900):
        self.page.set_viewport_size({"width": width, "height": height})


@contextlib.contextmanager
def opened(page):
    yield Tab(page)


@pytest.fixture
def page(browser_type, browser_type_launch_args):
    # Installed Google Chrome quits once its last context closes, so each test gets its own browser rather than one shared.
    browser = browser_type.launch(**browser_type_launch_args)
    try:
        yield browser.new_context().new_page()
    finally:
        browser.close()


def signed_in(tab, server):
    token = server.auth.redeem(server.auth.new_code())
    tab.page.context.add_cookies([{"name": "coord_session", "value": token, "url": url(server), "secure": True, "httpOnly": True}])
    tab.open(url(server))
    wait(tab, "document.querySelectorAll('nav [data-session]').length > 0")


def wait(tab, condition, seconds=8):
    try:
        tab.page.wait_for_function(f"() => !!({condition})", timeout=seconds * 1000)
    except Exception as e:
        raise AssertionError(f"page never showed: {condition}") from e


def cards(tab):
    return tab.run("""[...document.querySelectorAll('nav [data-session]')].map(c => ({id: c.dataset.session,
        chip: c.querySelector('[data-test=chip]').textContent,
        parent: c.parentElement.closest('[data-session]')?.dataset.session || null}))""")


def select(tab, sid):
    tab.run(f"location.hash = '#s=' + encodeURIComponent({json.dumps(sid)})")
    wait(tab, f"document.querySelector('[data-detail=\"{sid}\"]')")


def test_pairing_in_the_browser_signs_in_and_a_wrong_code_does_not(server, tmp_path, page):
    with opened(page) as tab:
        assert tab.open(url(server))
        wait(tab, "location.pathname.endsWith('/pair')")
        tab.run("document.querySelector('[name=code]').value = 'WRONGWRO'; document.querySelector('form').submit()")
        wait(tab, "document.body.textContent.includes('did not work')")
        code = server.auth.new_code()
        tab.run(f"document.querySelector('[name=code]').value = '{code}'; document.querySelector('form').submit()")
        wait(tab, "document.querySelectorAll('nav [data-session]').length > 0")


def test_every_session_shown_matches_the_bus(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        shown = {c["id"]: c for c in cards(tab)}
        bus = {s.id: s for s in server.system.bus.sessions()}
        assert set(shown) == {sid for sid, s in bus.items() if s.is_live}
        for sid in shown:
            s = bus[sid]
            assert shown[sid]["chip"] == s.state + (f" : {s.status}" if s.status else ""), sid
            assert shown[sid]["parent"] == s.parent, sid


def test_selecting_a_session_shows_its_task_and_only_its_messages(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        for s in server.system.bus.sessions():
            if not s.is_live:
                continue
            select(tab, s.id)
            task = tab.run("document.querySelector('[data-detail] [data-test=task]')?.textContent ?? null")
            assert task == s.task, s.id
            shown = tab.run("[...document.querySelectorAll('#thread [data-msg]')].map(m => +m.dataset.msg)")
            want = [m.id for m in server.system.bus.snapshot().messages if s.id in (m.sender, m.to)][::-1]
            assert shown == want, s.id
            assert tab.run("document.querySelector('nav .item.sel').textContent").strip().startswith(s.title or s.id)


def test_messages_to_sean_and_the_log_match_the_bus(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        inbox = tab.run("[...document.querySelectorAll('#inbox [data-msg]')].map(m => +m.dataset.msg)")
        log = tab.run("[...document.querySelectorAll('#log [data-msg]')].map(m => +m.dataset.msg)")
        msgs = server.system.bus.snapshot().messages
        assert inbox == [m.id for m in msgs if m.to == SEAN][::-1]
        assert log == [m.id for m in msgs][::-1]
        assert "keep v1 routes?" in tab.run("document.querySelector('#inbox').textContent")


def test_task_text_is_shown_as_text_never_html(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        select(tab, "free-1")
        assert tab.run("document.querySelectorAll('[data-detail] b').length") == 0
        assert "<b>API</b>" in tab.run("document.querySelector('[data-test=task]').textContent")


def test_sean_sends_a_message_from_the_page(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        select(tab, "free-1")
        tab.run("document.querySelector('[data-to=\"free-1\"]').click()")
        assert tab.run("document.getElementById('send-dialog').open") is True
        assert tab.run("document.getElementById('to').value") == "free-1"
        tab.run("document.getElementById('text').value = 'carry on'; document.getElementById('send').requestSubmit()")
        wait(tab, "!document.getElementById('send-dialog').open")
        last = server.system.bus.snapshot().messages[-1]
        assert (last.sender, last.to, last.body["text"]) == (SEAN, "free-1", "carry on")
        wait(tab, "document.querySelector('#thread').textContent.includes('carry on')")


def test_sean_starts_and_stops_an_agent_from_the_page(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        tab.run("document.getElementById('open-start').click()")
        assert tab.run("document.getElementById('start-dialog').open") is True
        assert tab.run("[...document.getElementById('repo').options].map(o => o.value)") == ["", "acme/api"]
        tab.run("document.getElementById('task').value = 'survey the repo'; document.getElementById('repo').value = 'acme/api';"
                "document.getElementById('start').requestSubmit()")
        wait(tab, "document.querySelector('[data-detail=\"free-4\"]')")
        rec = server.system.bus.session("free-4")
        assert (rec.parent, rec.task, rec.repo) == (SEAN, "survey the repo", "acme/api")
        assert "repo acme/api" in tab.run("document.querySelector('[data-test=repo]').textContent")
        tab.run("document.querySelector('[data-stop=\"free-4\"]').click()")
        wait(tab, "!document.querySelector('nav [data-session=\"free-4\"]')")
        assert not server.system.bus.session("free-4").is_live


def test_a_refused_action_says_why(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        tab.run("document.getElementById('open-start').click()")
        tab.run("document.getElementById('repo').add(new Option('acme/gone')); document.getElementById('repo').value = 'acme/gone';"
                "document.getElementById('task').value = 'x';"
                "document.getElementById('start').requestSubmit()")
        wait(tab, "document.getElementById('start-note').textContent.includes('no repo acme/gone')")
        assert tab.run("document.getElementById('start-dialog').open") is True


def test_the_page_follows_the_bus_as_it_changes(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        server.system.bus.update_session("free-1", state=SessionState.IDLE, status="done reading")
        server.system.messaging.send("free-1", "message", {"to": SEAN, "text": "all done"})
        wait(tab, "document.querySelector('nav [data-session=\"free-1\"] [data-test=chip]').textContent === 'idle : done reading'")
        wait(tab, "document.querySelector('#inbox').textContent.includes('all done')")


def test_posts_need_the_csrf_token(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        status = tab.run("fetch('act', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'}).then(r => r.status)")
        assert status == 403


def test_nothing_overflows_at_phone_width(server, tmp_path, page):
    with opened(page) as tab:
        tab.viewport(390)
        signed_in(tab, server)
        for view in ("", "free-1", "user-aaaa1111"):
            if view:
                select(tab, view)
            wide = tab.run("[...document.querySelectorAll('main *')].filter(e => e.getBoundingClientRect().right > 391).map(e => e.tagName + '#' + e.id)")
            assert wide == [], view
        assert tab.run("document.querySelector('header h1').getBoundingClientRect().height") < 40
        assert tab.run("document.getElementById('open-settings').getBoundingClientRect().top") < 30
        tab.run("document.getElementById('menu').click()")
        wait(tab, "document.querySelector('nav').getBoundingClientRect().left >= 0")
        tab.run("document.querySelector('nav [data-session=\"free-2\"] a').click()")
        wait(tab, "document.querySelector('[data-detail=\"free-2\"]') && !document.body.classList.contains('open')")


def test_a_long_status_wraps_inside_the_sidebar(server, tmp_path, page):
    server.system.bus.update_session("free-1", status="did not get past Claude's start screens; see its pane " * 2)
    with opened(page) as tab:
        tab.viewport(1200)
        signed_in(tab, server)
        wide = tab.run("""(() => { const right = document.querySelector('nav').getBoundingClientRect().right;
            return [...document.querySelectorAll('nav *')].filter(e => e.getBoundingClientRect().right > right + 1).map(e => e.className); })()""")
        assert wide == []


def test_an_agent_stuck_before_claude_says_where_to_answer(server, tmp_path, page):
    server.system.bus.add_session(Session(id="free-9", kind=SessionKind.AGENT, type="free", parent=SEAN, task="x", pane="w1:p7",
                                          started="2020-01-01T00:00:00+00:00"))
    with opened(page) as tab:
        signed_in(tab, server)
        select(tab, "free-9")
        assert "pane w1:p7" in tab.run("document.querySelector('[data-test=waiting]').textContent")
        select(tab, "free-1")
        assert tab.run("document.querySelector('[data-test=waiting]')") is None


def test_a_session_whose_pane_closes_leaves_the_sidebar(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        assert tab.run("!!document.querySelector('nav [data-session=\"user-aaaa1111\"]')")
        server.system.tracker.sync([])
        wait(tab, "!document.querySelector('nav [data-session=\"user-aaaa1111\"]')")


def test_settings_are_changed_in_a_popup(server, tmp_path, page):
    with opened(page) as tab:
        signed_in(tab, server)
        tab.run("document.getElementById('open-settings').click()")
        assert tab.run("document.getElementById('settings-dialog').open") is True
        assert tab.run("document.getElementById('set-wake_retry_seconds').value") == "60"
        tab.run("document.getElementById('set-development_root').value = '/no/such'; document.getElementById('settings').requestSubmit()")
        wait(tab, "document.getElementById('settings-note').textContent.includes('no repos folder')")
        tab.run(f"document.getElementById('set-development_root').value = {json.dumps(str(tmp_path / 'Development'))};"
                "document.getElementById('set-wake_retry_seconds').value = '30';"
                "document.getElementById('set-remote_control_for_sean').checked = false;"
                "document.getElementById('settings').requestSubmit()")
        wait(tab, "!document.getElementById('settings-dialog').open")
        assert server.system.bus.stored_settings() == {"development_root": str(tmp_path / "Development"), "wake_retry_seconds": 30,
                                                       "remote_control_for_sean": False}
        tab.run("document.getElementById('open-settings').click()")
        assert tab.run("document.getElementById('set-wake_retry_seconds').value") == "30"
