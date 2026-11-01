import pytest

from coordinator import herdr, system, watch

PAGES = "/r/pages/.git"
SNAPSHOT = {
    "workspaces": [
        {"workspace_id": "wZ", "label": "cc/pages", "worktree": {"repo_key": PAGES, "repo_name": "pages", "is_linked_worktree": False}},
        {"workspace_id": "w21", "label": "backups", "worktree": {"repo_key": PAGES, "repo_name": "pages", "is_linked_worktree": True}},
        {"workspace_id": "w1Y", "label": "features", "worktree": {"repo_key": "/r/draw/.git", "repo_name": "draw", "is_linked_worktree": True}},
        {"workspace_id": "w2A", "label": "cc/platform", "worktree": None},
    ],
    "tabs": [],
    "agents": [
        {"pane_id": "wZ:pC", "workspace_id": "wZ", "tab_id": "wZ:t5"},
        {"pane_id": "w21:p3", "workspace_id": "w21", "tab_id": "w21:t2", "name": "conv-pages"},
        {"pane_id": "w1Y:p3", "workspace_id": "w1Y", "tab_id": "w1Y:t2"},
        {"pane_id": "w2A:p3", "workspace_id": "w2A", "tab_id": "w2A:t2"},
    ],
}


def test_space_names_add_worktree_to_its_repo_space():
    assert herdr.space_names(SNAPSHOT) == {
        "wZ:pC": "cc/pages",
        "w21:p3": "cc/pages · backups",
        "w1Y:p3": "draw · features",
        "w2A:p3": "cc/platform",
    }


def test_space_name_resolves_pane_or_agent_name(monkeypatch):
    monkeypatch.setattr(herdr, "snapshot", lambda: SNAPSHOT)
    assert herdr.space_name("wZ:pC") == "cc/pages"
    assert herdr.space_name("conv-pages") == "cc/pages · backups"
    assert herdr.space_name("nobody") is None


def test_watch_lines_carry_space_name():
    assert watch.describe(None, "demo-api", "w21:p3", "gone", "cc/pages · backups") == 'agent=demo-api space="cc/pages · backups" status=gone'
    assert watch.describe(None, "demo-api", "w21:p3", "gone") == "agent=demo-api status=gone"


def test_overwatch_pane_prefers_recorded_role(tmp_path):
    (tmp_path / "old.role").write_text("overwatch\n")
    (tmp_path / "coord.role").write_text("coordinator\n")
    snap = {
        "tabs": [{"tab_id": "t1", "label": "overwatch · coordinators"}, {"tab_id": "t2", "label": "edit"}],
        "agents": [
            {"pane_id": "p1", "tab_id": "t1", "agent_session": {"value": "stale"}},
            {"pane_id": "p2", "tab_id": "t2", "agent_session": {"value": "old"}},
            {"pane_id": "p3", "tab_id": "t2", "agent_session": {"value": "coord"}},
        ],
    }
    assert system.overwatch_pane(snap, tmp_path) == "p2"
    (tmp_path / "old.role").unlink()
    assert system.overwatch_pane(snap, tmp_path) == "p1"
    snap["tabs"][0]["label"] = "overwatch-maint"
    assert system.overwatch_pane(snap, tmp_path / "missing") is None


def fake_herdr(monkeypatch, pane_count, fail_move_back=False):
    calls = []

    def call(*args):
        calls.append(args)
        if args[:2] == ("pane", "get"):
            return {"pane": {"pane_id": args[2], "tab_id": "w2B:t2", "workspace_id": "w2B"}}
        if args[:2] == ("tab", "get"):
            return {"tab": {"tab_id": "w2B:t2", "label": "cc/pages", "pane_count": pane_count}}
        if args[:2] == ("pane", "move"):
            if "--tab" in args and fail_move_back:
                raise herdr.HerdrError("tab not found")
            return {"move_result": {"pane": {"pane_id": "w2B:p9"}}}
        return {}

    monkeypatch.setattr(herdr, "call", call)
    return calls


def test_isolate_alone_renames_and_restore_renames_back(monkeypatch):
    calls = fake_herdr(monkeypatch, pane_count=1)
    pane, origin = herdr.isolate("w2B:p3", "conv-pages")
    assert (pane, origin) == ("w2B:p3", {"tab_id": "w2B:t2", "label": "cc/pages", "moved": False})
    calls.clear()
    assert herdr.restore(pane, origin) == "w2B:p3"
    assert ("tab", "rename", "w2B:t2", "cc/pages") in calls
    assert not any(c[:2] == ("pane", "move") for c in calls)


def test_isolate_shared_moves_and_restore_moves_back(monkeypatch):
    calls = fake_herdr(monkeypatch, pane_count=2)
    pane, origin = herdr.isolate("w2B:p3", "conv-pages")
    assert (pane, origin["moved"]) == ("w2B:p9", True)
    calls.clear()
    assert herdr.restore(pane, origin) == "w2B:p9"
    assert calls == [("pane", "move", "w2B:p9", "--tab", "w2B:t2", "--split", "down", "--no-focus")]


def test_restore_renames_when_original_tab_is_gone(monkeypatch):
    calls = fake_herdr(monkeypatch, pane_count=2, fail_move_back=True)
    herdr.restore("w2B:p9", {"tab_id": "w2B:t2", "label": "cc/pages", "moved": True})
    assert ("tab", "rename", "w2B:t2", "cc/pages") in calls


def test_a_read_of_a_working_agent_shows_its_visible_screen_and_never_errors(monkeypatch):
    calls = []

    def run(*args):
        calls.append(args[-1] if "visible" in args else "recent")
        if "recent-unwrapped" in args:
            raise herdr.HerdrError("agent_not_idle, cannot read 200 lines while w2K:p1 is working")
        return "the screen"

    monkeypatch.setattr(herdr, "run", run)
    assert herdr.read("w2K:p1", 200) == "the screen" and calls == ["recent", "visible"]


def test_a_read_still_raises_any_other_herdr_error(monkeypatch):
    def run(*args):
        raise herdr.HerdrError("pane w9:p9 not found")

    monkeypatch.setattr(herdr, "run", run)
    with pytest.raises(herdr.HerdrError, match="not found"):
        herdr.read("w9:p9", 80)


def test_coord_screen_shows_the_visible_screen_and_state_whatever_the_state(monkeypatch, capsys):
    import json
    from coordinator import agents, cli
    monkeypatch.setattr(agents, "status", lambda target: "working")
    monkeypatch.setattr(herdr, "visible", lambda target: "⏺ Building the tool")
    args = cli.parser().parse_args(["screen", "conv-api"])
    args.fn(args)
    assert json.loads(capsys.readouterr().out) == {"agent": "conv-api", "status": "working", "screen": "⏺ Building the tool"}
