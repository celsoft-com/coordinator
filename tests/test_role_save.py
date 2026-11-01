import re

import pytest

import chrome
from coordinator import bus, committer, identity, roles, web
from test_committer import git
from test_phone_width import CHECK, LONG
from test_web import pair, request, site  # noqa: F401

TEXT = "# Coordinator\n\nLead the Effort.\n"


@pytest.fixture
def main(tmp_path, monkeypatch):
    root = tmp_path / "main"
    git(tmp_path, "init", "-q", "-b", "main", str(root))
    git(root, "config", "user.email", "a@b")
    git(root, "config", "user.name", "a")
    (root / "roles").mkdir()
    (root / "roles" / "coordinator.md").write_text(TEXT)
    (root / "roles" / "planner.md").write_text("# Planner\n")
    git(root, "add", "roles")
    git(root, "commit", "-q", "-m", "base")
    monkeypatch.setattr(committer, "ROOT", root)
    monkeypatch.setattr(roles, "ROLES", root / "roles")
    for agent_id, role, effort, lead in (("overwatch", "overwatch", "", None), ("coord-conv", "coordinator", "conv", "overwatch"),
                                         ("planner-x", "planner", "plan:x", "overwatch")):
        identity.launch(agent_id, role, effort, lead)
        identity.claim(agent_id, f"s-{agent_id}")
    return root


def test_a_save_lands_on_main_and_tells_only_that_roles_running_agents(main):
    saved = roles.save("coordinator.md", TEXT.replace("Lead", "Run").replace("\n", "\r\n"), roles.digest(TEXT), "  tighten   the lead  ")
    assert (main / "roles" / "coordinator.md").read_text() == "# Coordinator\n\nRun the Effort.\n"
    assert git(main, "log", "-1", "--format=%s") == "docs(roles): coordinator.md: tighten the lead"
    assert git(main, "show", "--name-only", "--format=", "HEAD") == "roles/coordinator.md"
    assert saved["commit"] == git(main, "rev-parse", "--short", "HEAD") and saved["told"] == ["coord-conv"]
    told = bus.call("inbox", id="coord-conv")[0]["text"]
    assert "Your role was updated." in told and "Re-read now: roles/coordinator.md." in told
    assert bus.call("inbox", id="planner-x") == []


def test_a_save_is_refused_and_main_untouched_when_the_file_moved_or_nothing_changed(main):
    head = git(main, "rev-parse", "HEAD")
    with pytest.raises(roles.SaveError, match="changed on main since you opened it"):
        roles.save("coordinator.md", "# New\n", roles.digest("# Older\n"))
    with pytest.raises(roles.SaveError, match="no changes to save"):
        roles.save("coordinator.md", TEXT, roles.digest(TEXT))
    with pytest.raises(roles.SaveError, match="never saved empty"):
        roles.save("coordinator.md", " \n", roles.digest(TEXT))
    with pytest.raises(roles.SaveError, match="no role file roles/../CLAUDE.md"):
        roles.save("../CLAUDE.md", "x", "")
    (main / "roles" / "coordinator.md").write_text("someone's edit\n")
    with pytest.raises(roles.SaveError, match="uncommitted edits on main"):
        roles.save("coordinator.md", "# New\n", roles.digest("someone's edit\n"))
    assert git(main, "rev-parse", "HEAD") == head and bus.call("inbox", id="coord-conv") == []


def test_a_save_waits_its_turn_on_main_through_the_committer(main, monkeypatch):
    from coordinator import mainlock
    monkeypatch.setitem(committer.CHANGES, "role-save", (committer.CHANGES["role-save"][0], 0, committer.CHANGES["role-save"][2]))
    with mainlock.hold(main, "the Landing of maint/x", 0):
        with pytest.raises(roles.SaveError, match="main is held by the Landing of maint/x .*nothing was saved"):
            roles.save("coordinator.md", "# New\n", roles.digest(TEXT))
    assert (main / "roles" / "coordinator.md").read_text() == TEXT


def test_the_roles_view_edits_and_saves_a_role_file_only_for_sean(site, main):  # noqa: F811
    port, _ = site
    cookie = pair(port)
    body = request(port, "GET", "/", cookie=cookie)[2]
    assert 'href="#roles"' in body and 'href="/roles/coordinator.md"' in body and "Reread by coordinator" in body and "Lead the Effort" not in body
    editor = request(port, "GET", "/roles/coordinator.md", cookie=cookie)[2]
    csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', editor)[1]
    base = re.search(r'name="base" value="([0-9a-f]+)"', editor)[1]
    assert "<textarea name=\"text\" rows=\"30\" class=\"role\">\n# Coordinator" in editor and base == roles.digest(TEXT)
    assert request(port, "GET", "/roles/coordinator.md")[0] == 303
    assert request(port, "GET", "/roles/nope.md", cookie=cookie)[0] == 404
    form = {"text": "# Coordinator\n\nRun it.\n", "base": base, "message": "from the phone"}
    assert request(port, "POST", "/roles/coordinator.md", form, cookie=cookie)[0] == 403
    assert request(port, "POST", "/roles/coordinator.md", {**form, "csrf": csrf})[0] == 401
    assert request(port, "POST", "/roles/coordinator.md", {**form, "csrf": csrf}, cookie=cookie, origin="null")[0] == 403
    assert request(port, "POST", "/roles/nope.md", {**form, "csrf": csrf}, cookie=cookie)[0] == 404
    assert (main / "roles" / "coordinator.md").read_text() == TEXT
    status, _, page = request(port, "POST", "/roles/coordinator.md", {**form, "csrf": csrf}, cookie=cookie)
    assert status == 200 and "Saved as" in page and "told coord-conv to reread it" in page
    assert (main / "roles" / "coordinator.md").read_text() == "# Coordinator\n\nRun it.\n"
    # The same form again finds the file moved, and keeps Sean's text on the page so nothing he typed is lost.
    status, _, page = request(port, "POST", "/roles/coordinator.md", {**form, "text": "# Mine\n", "csrf": csrf}, cookie=cookie)
    assert status == 409 and "Not saved:" in page and "changed on main since you opened it" in page and "\n# Mine\n</textarea>" in page


def test_a_whole_role_file_fits_the_form(site, main):  # noqa: F811
    port, _ = site
    cookie = pair(port)
    editor = request(port, "GET", "/roles/coordinator.md", cookie=cookie)[2]
    csrf = re.search(r'name="csrf" value="([0-9a-f]+)"', editor)[1]
    big = "# Coordinator\n\n" + "A rule & more.\n" * 4000
    status, _, page = request(port, "POST", "/roles/coordinator.md", {"text": big, "base": roles.digest(TEXT), "csrf": csrf}, cookie=cookie)
    assert status == 200 and (main / "roles" / "coordinator.md").read_text() == big


def test_the_role_editor_fits_a_390px_phone(main, tmp_path):
    (main / "roles" / "coordinator.md").write_text(f"# {LONG}\n\n{LONG}\n")
    page = tmp_path / "role.html"
    page.write_text(web.role_page("coordinator.md", "c" * 64, note=LONG))
    with chrome.page(tmp_path) as tab:
        tab.viewport(390)
        assert tab.open(page.as_uri())
        found = tab.run(CHECK)
    assert found["bad"] == [], "\n".join(found["bad"])

