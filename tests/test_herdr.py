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
