from coordinator import herdr, system, watch

SNAPSHOT = {
    "workspaces": [
        {"workspace_id": "w3", "label": "s/dotfiles"},
        {"workspace_id": "w2D", "label": "s/coordinator"},
        {"workspace_id": "w9"},
    ],
    "tabs": [
        {"tab_id": "w3:tF", "label": "edit", "workspace_id": "w3"},
        {"tab_id": "w2D:tA", "label": "coord:platform-conversion", "workspace_id": "w2D"},
    ],
    "agents": [
        {"pane_id": "w3:p18", "workspace_id": "w3", "tab_id": "w3:tF", "agent_status": "done", "cwd": "/r/dot"},
        {"pane_id": "w2D:pD", "workspace_id": "w2D", "tab_id": "w2D:tA", "name": "coord-platform-conversion", "agent_status": "idle", "cwd": "/r/c"},
        {"pane_id": "w9:p1", "workspace_id": "w9", "tab_id": "w9:t1", "agent_status": "idle", "cwd": "/r/x"},
    ],
}


def test_panel_names_join_workspace_and_tab_labels():
    assert herdr.panel_names(SNAPSHOT) == {
        "w3:p18": "s/dotfiles · edit",
        "w2D:pD": "s/coordinator · coord:platform-conversion",
        "w9:p1": "",
    }


def test_panel_name_resolves_pane_or_agent_name(monkeypatch):
    monkeypatch.setattr(herdr, "snapshot", lambda: SNAPSHOT)
    assert herdr.panel_name("w3:p18") == "s/dotfiles · edit"
    assert herdr.panel_name("coord-platform-conversion") == "s/coordinator · coord:platform-conversion"
    assert herdr.panel_name("nobody") is None


def test_watch_lines_carry_panel_name():
    assert watch.describe(None, "demo-api", "w3:p18", "gone", "s/dotfiles · edit") == 'agent=demo-api panel="s/dotfiles · edit" status=gone'
    assert watch.describe(None, "demo-api", "w3:p18", "gone") == "agent=demo-api status=gone"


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
