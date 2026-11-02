"""The Web Page in real Chrome against a real server: every fact shown is checked against the bus, and every action end to end."""

import json

import pytest

from conftest import dev_root
from coordinator.bus import token_hash
from coordinator.model import SEAN, Session, SessionKind, SessionState
from coordinator.web.view import shown
from coordinator.web.server import Server, ServerConfig

A, U = SessionKind.AGENT, SessionKind.USER


@pytest.fixture
def server(tmp_path):
    s = Server(ServerConfig(tmp_path / "state", 0, 0, track=False, launches=False))
    s.system.config.change({"development_root": str(dev_root(tmp_path))})
    for session in (
        Session(id="u1", key="pages-backups", kind=U, title="pages: backups", state=SessionState.WORKING, cwd=str(dev_root(tmp_path) / "worktrees" / "pages-backups" / "acme" / "pages"), pane="w1:p1"),
        Session(id="s1", key="planning", kind=A, type="free", parent=SEAN, repo="acme/api", state=SessionState.IDLE, token=token_hash("t-sean"),
                cwd=str(tmp_path)),
        Session(id="r1", key="api/review", kind=A, type="free", parent="acme/api@planning", repo="acme/api", task="Review the <b>API</b> & fix it",
                state=SessionState.WORKING, status="reading routes", token=token_hash("t1"), cwd=str(tmp_path)),
        Session(id="r2", key="api/review", kind=A, type="free", parent="acme/api@api/review", repo="acme/web", task="Write tests",
                state=SessionState.BLOCKED, token=token_hash("t2")),
        Session(id="t1", key="api/tests", kind=A, type="free", parent="acme/api@planning", repo="acme/api", task="Test it", state=SessionState.IDLE),
        Session(id="x1", key="old", kind=A, type="free", parent="acme/api@planning", repo="acme/api", task="Old work", state=SessionState.STOPPED,
                ended="2099-01-01T00:00:00+00:00"),
    ):
        s.system.bus.add_session(session)
    s.system.messaging.send("acme/api@api/review", "message", {"to": "acme/web@api/review", "text": "please add tests for /users"})
    s.system.messaging.send("acme/web@api/review", "message", {"to": SEAN, "text": "Need a decision: keep v1 routes? " + "x" * 300})
    s.system.issues.open("acme/api@planning", "fix-login", "Fix the login redirect", "It loops.", None)
    s.system.issues.take("acme/api@api/review", "acme/api#fix-login")
    s.start()
    yield s
    s.stop()


@pytest.fixture
def page(browser_type, browser_type_launch_args):
    # Installed Google Chrome quits once its last context closes, so each test gets its own browser rather than one shared.
    browser = browser_type.launch(**browser_type_launch_args)
    try:
        yield browser.new_context().new_page()
    finally:
        browser.close()


class Tab:
    """Playwright's page behind the few calls these tests make."""

    def __init__(self, page, server):
        self.page, self.server = page, server

    def url(self, path=""):
        return f"http://127.0.0.1:{self.server.ports[1]}/{path}"

    def run(self, js):
        """Evaluate a script and give its last value."""
        return self.page.evaluate("js => eval(js)", js)

    def text(self, selector):
        return self.page.evaluate("s => document.querySelector(s)?.textContent ?? null", selector)

    def ids(self, selector, attr):
        return self.page.evaluate("([s, a]) => [...document.querySelectorAll(s)].map(e => e.dataset[a])", [selector, attr])

    def exists(self, selector):
        return self.page.evaluate("s => !!document.querySelector(s)", selector)

    def click(self, selector):
        self.page.evaluate("s => document.querySelector(s).click()", selector)

    def fill(self, **values):
        self.page.evaluate("v => Object.entries(v).forEach(([id, x]) => document.getElementById(id).value = x)", values)

    def submit(self, form_id):
        self.page.evaluate("id => document.getElementById(id).requestSubmit()", form_id)

    def wait(self, condition, seconds=8):
        try:
            self.page.wait_for_function(f"() => !!({condition})", timeout=seconds * 1000)
        except Exception as e:
            raise AssertionError(f"page never showed: {condition}") from e

    def wait_for(self, selector, gone=False):
        self.wait(f"{'!' if gone else '!!'}document.querySelector({json.dumps(selector)})")

    def sign_in(self):
        token = self.server.auth.redeem(self.server.auth.new_code())
        self.page.context.add_cookies([{"name": "coord_session", "value": token, "url": self.url(), "secure": True, "httpOnly": True}])
        self.page.goto(self.url())
        self.wait_for("nav [data-session]")

    def select(self, sid):
        self.run(f"location.hash = '#s=' + encodeURIComponent({json.dumps(sid)})")
        self.wait_for(f'[data-detail="{sid}"]')


@pytest.fixture
def tab(page, server):
    return Tab(page, server)


@pytest.fixture
def signed(tab):
    tab.sign_in()
    return tab


def live(server):
    return {s.id: s for s in shown(server.system.bus.snapshot().sessions)}


def test_pairing_in_the_browser_signs_in_and_a_wrong_code_does_not(tab, server):
    tab.page.goto(tab.url())
    tab.wait("location.pathname.endsWith('/pair')")
    tab.run("document.querySelector('[name=code]').value = 'WRONGWRO'; document.querySelector('form').submit()")
    tab.wait("document.body.textContent.includes('did not work')")
    tab.run(f"document.querySelector('[name=code]').value = '{server.auth.new_code()}'; document.querySelector('form').submit()")
    tab.wait_for("nav [data-session]")


def test_every_open_session_is_shown_under_its_key_with_a_dot_for_its_state_and_no_chip(signed, server):
    sessions = live(server)
    assert sorted(signed.ids("nav [data-session]", "session")) == sorted(sessions)
    assert not signed.exists("nav [data-test=chip]")
    for sid, s in sessions.items():
        assert signed.ids(f'nav [data-session="{sid}"] [data-test=dot]', "state") == [s.state], sid
        assert signed.run(f"(() => {{ const d = document.querySelector('nav [data-session=\"{sid}\"] [data-test=dot]'); return d.nextElementSibling.classList.contains('name'); }})()"), sid
        assert signed.page.evaluate("s => document.querySelector(s).closest('[data-key]').dataset.key", f'nav [data-session="{sid}"]') == s.key


def test_keys_nest_by_slash_and_a_shared_key_lists_one_entry_per_repo(signed):
    assert signed.ids("#sessions > [data-key]", "key") == ["api", "old", "pages-backups", "planning"]
    assert signed.ids('[data-key="api"] [data-key]', "key") == ["api/review", "api/tests"]
    entries = signed.page.evaluate("""() => [...document.querySelectorAll('[data-key="api/review"] [data-session]')]
        .map(e => [e.dataset.session, e.querySelector('.name').textContent])""")
    assert entries == [["r1", "acme/api"], ["r2", "acme/web"]]
    assert signed.text('[data-key="api/tests"] .name') == "tests" and signed.text('[data-key="api/tests"] [data-test=repo]') == "acme/api"


def test_selecting_a_session_shows_its_key_uuid_repo_task_and_only_its_messages(signed, server):
    for sid, s in live(server).items():
        signed.select(sid)
        assert signed.text("[data-detail] [data-test=key]") == s.key
        assert signed.text("[data-detail] [data-test=uuid]") == sid
        assert signed.text("[data-detail] [data-test=repo]") == (s.repo or "your Session")
        assert signed.text("[data-detail] [data-test=address]") == s.address
        assert signed.text("[data-detail] [data-test=task]") == s.task
        want = [m.id for m in server.system.bus.snapshot().messages if s.address in (m.sender, m.to)][::-1]
        assert [int(i) for i in signed.ids("#thread [data-msg]", "msg")] == want, sid
        assert signed.page.evaluate("() => document.querySelector('nav .item.sel').closest('[data-session]').dataset.session") == sid


def test_messages_to_sean_and_the_log_match_the_bus_and_name_sessions_by_key(signed, server):
    msgs = server.system.bus.snapshot().messages
    assert [int(i) for i in signed.ids("#inbox [data-msg]", "msg")] == [m.id for m in msgs if m.to == SEAN][::-1]
    assert [int(i) for i in signed.ids("#log [data-msg]", "msg")] == [m.id for m in msgs][::-1]
    assert "keep v1 routes?" in signed.text("#inbox")
    assert signed.text(f'#log [data-msg="{msgs[0].id}"] .name') == "acme/api@api/review → acme/web@api/review"


def test_task_text_is_shown_as_text_never_html(signed):
    signed.select("r1")
    assert not signed.exists("[data-detail] b")
    assert "<b>API</b>" in signed.text("[data-test=task]")


def test_sean_sends_a_message_from_the_page(signed, server):
    signed.select("r1")
    signed.click('[data-to="acme/api@api/review"]')
    assert signed.run("document.getElementById('send-dialog').open") is True
    assert signed.run("document.getElementById('to').value") == "acme/api@api/review"
    signed.fill(text="carry on")
    signed.submit("send")
    signed.wait("!document.getElementById('send-dialog').open")
    last = server.system.bus.snapshot().messages[-1]
    assert (last.sender, last.to, last.body["text"]) == (SEAN, "acme/api@api/review", "carry on")
    signed.wait("document.querySelector('#thread').textContent.includes('carry on')")


def test_sean_starts_and_stops_an_agent_from_the_page(signed, server):
    signed.click("#open-start")
    assert signed.run("document.getElementById('start-dialog').open") is True
    assert signed.run("[...document.getElementById('repo').options].map(o => o.value)") == ["", "acme/api"]
    signed.fill(key="survey/api", task="survey the repo", repo="acme/api")
    signed.submit("start")
    signed.wait("document.querySelector('[data-detail] [data-test=key]')?.textContent === 'survey/api'")
    rec = server.system.bus.live_at("acme/api@survey/api")
    assert (rec.parent, rec.task, rec.repo) == (SEAN, "survey the repo", "acme/api")
    assert signed.text('[data-key="survey/api"] [data-test=repo]') == "acme/api"
    signed.click(f'[data-stop="{rec.address}"]')
    signed.wait(f"document.querySelector('nav [data-session=\"{rec.id}\"] a.ended')")
    assert not server.system.bus.session(rec.id).is_live


@pytest.mark.parametrize("key, repo, why", [("k", "acme/gone", "no repo acme/gone"), ("a..b", "acme/api", "git branch name"),
                                            ("api/tests", "acme/api", "acme/api@api/tests already has an agent running")])
def test_a_refused_start_says_why_and_stays_open(signed, key, repo, why):
    signed.click("#open-start")
    signed.run("document.getElementById('repo').add(new Option('acme/gone'))")
    signed.fill(key=key, task="x", repo=repo)
    signed.submit("start")
    signed.wait(f"document.getElementById('start-note').textContent.includes({json.dumps(why)})")
    assert signed.run("document.getElementById('start-dialog').open") is True


def test_the_page_follows_the_bus_as_it_changes(signed, server):
    server.system.bus.update_session("r1", state=SessionState.IDLE, status="done reading")
    server.system.messaging.send("r1", "message", {"to": SEAN, "text": "all done"})
    signed.wait("document.querySelector('nav [data-session=\"r1\"] [data-test=dot]').dataset.state === 'idle'")
    signed.wait("document.querySelector('#inbox').textContent.includes('all done')")
    signed.select("r1")
    signed.wait("document.querySelector('[data-detail] [data-test=status]')?.textContent.includes('done reading')")


def test_a_session_whose_pane_closes_stays_in_the_sidebar_dimmed_until_forgotten(signed, server):
    assert signed.exists('nav [data-session="u1"] a:not(.ended)')
    server.system.tracker.sync([])
    signed.wait("document.querySelector('nav [data-session=\"u1\"] a.ended')")


def test_a_lane_shows_once_as_its_live_agent_else_its_latest_and_an_ended_lane_can_be_messaged(signed, server):
    assert signed.exists('nav [data-session="x1"] a.ended')
    signed.select("x1")
    assert signed.exists('[data-detail] [data-to="acme/api@old"]') and not signed.exists('[data-detail] [data-stop]')
    server.system.bus.add_session(server.system.bus.session("x1").model_copy(update={"id": "x2", "ended": None, "state": SessionState.IDLE,
                                                                                     "started": "2099-02-01T00:00:00+00:00"}))
    signed.wait_for('nav [data-session="x2"]')
    assert not signed.exists('nav [data-session="x1"]')


def test_posts_need_the_csrf_token(signed):
    assert signed.run("fetch('act', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'}).then(r => r.status)") == 403


def test_nothing_overflows_at_phone_width(tab):
    tab.page.set_viewport_size({"width": 390, "height": 900})
    tab.sign_in()
    for view in ("", "r1", "u1"):
        if view:
            tab.select(view)
        wide = tab.run("[...document.querySelectorAll('main *')].filter(e => e.getBoundingClientRect().right > 391).map(e => e.tagName + '#' + e.id)")
        assert wide == [], view
    assert tab.run("document.querySelector('header h1').getBoundingClientRect().height") < 40
    assert tab.run("document.getElementById('open-settings').getBoundingClientRect().top") < 30
    tab.click("#menu")
    tab.wait("document.querySelector('nav').getBoundingClientRect().left >= 0")
    tab.click('nav [data-session="r2"] a')
    tab.wait("document.querySelector('[data-detail=\"r2\"]') && !document.body.classList.contains('open')")


def test_the_status_is_shown_in_the_main_area_beside_the_state_chip_and_never_in_the_sidebar(signed, server):
    assert "reading routes" not in signed.text("nav")
    signed.select("r1")
    assert signed.text("[data-detail] [data-test=chip]") == "working"
    assert signed.text("[data-detail] [data-test=status]").startswith("reading routes")
    signed.select("t1")
    assert not signed.exists("[data-detail] [data-test=status]")


def test_an_agent_stuck_before_claude_says_where_to_answer(tab, server):
    server.system.bus.add_session(Session(id="z9", key="stuck", kind=A, type="free", parent=SEAN, task="x", pane="w1:p7",
                                          started="2020-01-01T00:00:00+00:00"))
    tab.sign_in()
    tab.select("z9")
    assert "pane w1:p7" in tab.text("[data-test=waiting]")
    tab.select("r1")
    assert not tab.exists("[data-test=waiting]")


def test_settings_are_changed_in_a_popup(signed, server, tmp_path):
    signed.click("#open-settings")
    assert signed.run("document.getElementById('settings-dialog').open") is True
    assert signed.run("document.getElementById('set-wake_retry_seconds').value") == "60"
    signed.fill(**{"set-development_root": "/no/such"})
    signed.submit("settings")
    signed.wait("document.getElementById('settings-note').textContent.includes('no repos folder')")
    signed.fill(**{"set-development_root": str(tmp_path / "Development"), "set-wake_retry_seconds": "30"})
    signed.run("document.getElementById('set-remote_control_for_sean').checked = false")
    signed.submit("settings")
    signed.wait("!document.getElementById('settings-dialog').open")
    assert server.system.bus.stored_settings() == {"development_root": str(tmp_path / "Development"), "wake_retry_seconds": 30,
                                                   "remote_control_for_sean": False}
    signed.click("#open-settings")
    assert signed.run("document.getElementById('set-wake_retry_seconds').value") == "30"


def test_the_issues_view_lists_open_issues_by_repo_and_an_issue_shows_its_holder_and_comments(signed, server):
    signed.click("#issues-link")
    signed.wait_for('[data-view="issues"] [data-issue="acme/api#fix-login"]')
    assert signed.text("#issue-count") == "1"
    assert "held by acme/api@api/review" in signed.text('[data-issue="acme/api#fix-login"]')
    signed.click('[data-issue="acme/api#fix-login"] a')
    signed.wait_for('[data-issue-detail="acme/api#fix-login"]')
    assert signed.text("[data-test=issue-title]") == "Fix the login redirect" and signed.text("[data-test=description]") == "It loops."
    signed.click('[data-comment="acme/api#fix-login"]')
    signed.fill(**{"comment-text": "try the new cookie path"})
    signed.submit("comment")
    signed.wait("document.querySelector('#comments').textContent.includes('try the new cookie path')")
    assert server.system.bus.issue("acme/api#fix-login").comments[-1].by == SEAN
    signed.click('[data-close-issue="acme/api#fix-login"]')
    signed.fill(**{"close-text": "fixed"})
    signed.submit("close")
    signed.wait("document.querySelector('[data-test=issue-state]').textContent === 'closed'")
    assert server.system.bus.issue("acme/api#fix-login").state == "closed"


def test_sean_opens_an_issue_from_the_page_and_a_taken_slug_is_refused(signed, server):
    signed.page.goto(signed.url("#issues"))
    signed.wait_for("#open-issue")
    for slug, expect in (("fix-login", "already exists"), ("new-thing", None)):
        signed.click("#open-issue")
        signed.fill(**{"issue-repo": "acme/api", "issue-slug": slug, "issue-title": "A thing", "issue-description": "d"})
        signed.submit("issue")
        if expect:
            signed.wait(f"document.getElementById('issue-note').textContent.includes({json.dumps(expect)})")
            signed.click('[data-close="issue-dialog"]')
    signed.wait_for('[data-issue-detail="acme/api#new-thing"]')
    assert server.system.bus.issue("acme/api#new-thing").opened_by == SEAN


def test_a_session_shows_the_issues_its_lane_holds(signed):
    signed.select("r1")
    assert "acme/api#fix-login" in signed.text("[data-detail]")


def test_the_trash_can_cleans_up_a_session_with_all_but_the_branch_ticked_and_forgets_it(signed, server):
    signed.select("r1")
    signed.wait_for('[data-trash="r1"]')
    signed.click('[data-trash="r1"]')
    signed.wait("document.getElementById('cleanup-dialog').open")
    assert signed.text("#cleanup-label") == "acme/api@api/review"
    assert signed.run("[...document.querySelectorAll('[data-step]')].map(c => [c.dataset.step, c.checked])") == [
        ["stop", True], ["close", True], ["worktree", True], ["branch", False], ["forget", True]]
    signed.submit("cleanup")
    signed.wait_for('nav [data-session="r1"]', gone=True)
    signed.wait("!document.getElementById('cleanup-dialog').open")
    assert server.system.bus.find(id="r1") is None and server.system.bus.issue("acme/api#fix-login").holder is None
    told = [m for m in server.system.bus.snapshot().messages if m.to == "acme/web@api/review" and m.sender == "bus"]
    assert "cleaned up the lane acme/api@api/review" in told[0].body["text"]


def test_sean_orders_open_issues_with_top_up_and_down(signed, server):
    server.system.issues.open(SEAN, "second", "Second", "", "acme/api")
    server.system.issues.open(SEAN, "third", "Third", "", "acme/api")
    signed.click("#issues-link")
    shown = "[...document.querySelectorAll('[data-view=issues] [data-issue]')].map(e => e.dataset.issue).join()"
    signed.wait(f"{shown} === 'acme/api#fix-login,acme/api#second,acme/api#third'")
    signed.click('[data-issue-move="acme/api#third"][data-move="top"]')
    signed.wait(f"{shown} === 'acme/api#third,acme/api#fix-login,acme/api#second'")
    signed.click('[data-issue-move="acme/api#third"][data-move="down"]')
    signed.wait(f"{shown} === 'acme/api#fix-login,acme/api#third,acme/api#second'")
    signed.click('[data-issue-move="acme/api#second"][data-move="up"]')
    signed.wait(f"{shown} === 'acme/api#fix-login,acme/api#second,acme/api#third'")
    assert [i.slug for i in server.system.issues.find("acme/api")] == ["fix-login", "second", "third"]
