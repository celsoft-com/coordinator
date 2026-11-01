import json
import subprocess
import sys

import pytest

from coordinator import bus, busserver, legacy
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401


def test_every_change_is_saved_and_a_new_bus_reloads_it(tmp_path):
    path = tmp_path / "b" / "state.json"
    first = bus.Local(path, seed=False)
    first.call("merge", path=["efforts", "conv", "settings"], changes={"slug": "conv"})
    first.call("append", path=["efforts", "conv", "journal"], entry={"event": "created"})
    assert json.loads(path.read_text())["efforts"]["conv"]["journal"] == [{"event": "created"}]
    again = bus.Local(path, seed=False)
    assert again.call("read", path=["efforts", "conv", "settings", "slug"]) == "conv"


def test_a_failed_op_leaves_no_half_change(tmp_path):
    b = bus.Local(tmp_path / "state.json", seed=False)
    b.call("write", path=["a"], value=1)
    with pytest.raises(bus.Refused):
        b.call("merge", path=["a", "b"], changes={"c": 1})
    with pytest.raises(bus.Refused):
        b.call("append", path=["x", "y", "thread"], entry={}, exists=True)
    assert b.call("read", path=[]) == {"version": 1, "a": 1}


def test_results_are_copies_so_callers_cannot_change_state(tmp_path):
    b = bus.Local(tmp_path / "state.json", seed=False)
    b.call("write", path=["roster"], value={"a": {"pane": "p1"}})
    got = b.call("read", path=["roster"])
    got["a"]["pane"] = "changed"
    assert b.call("read", path=["roster", "a", "pane"]) == "p1"


def test_two_processes_share_one_bus_under_its_lock(tmp_path):
    path = tmp_path / "state.json"
    bus.Local(path, seed=False).call("write", path=["n"], value=0)
    code = ("import sys; from pathlib import Path; from coordinator import bus\n"
            "b = bus.Local(Path(sys.argv[1]), seed=False)\n"
            "for _ in range(40): b.call('counter', path=['n'])\n")
    procs = [subprocess.Popen([sys.executable, "-c", code, str(path)]) for _ in range(3)]
    assert all(p.wait() == 0 for p in procs)
    assert bus.Local(path, seed=False).call("read", path=["n"]) == 120


def test_the_server_holds_the_bus_and_serves_it_to_other_processes(tmp_path, monkeypatch):
    path = tmp_path / "live" / "state.json"
    holder = bus.Local(path, seed=False)
    holder.hold()
    monkeypatch.setattr(bus, "_bus", holder)
    server = busserver.make(0)
    import threading
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        port = server.server_address[1]
        remote = bus.Remote(port)
        remote.call("write", path=["plans", "x", "session"], value={"pane_id": "w1:p1"})
        assert holder.call("read", path=["plans", "x", "session", "pane_id"]) == "w1:p1"
        with pytest.raises(bus.Refused, match="no op"):
            remote.call("nonsense")
        # While the server holds the lock, nobody else may write the file behind its back.
        assert bus.Local(path, seed=False)._acquire(0.1) is None
    finally:
        server.shutdown()


def test_effort_state_lives_in_the_bus_not_in_files(dirs):  # noqa: F811
    e = Effort.create("conv", "default")
    e.enlist("conv-api", pane_id="w1:p1")
    pid = e.add_pending(about="a", background="b")
    e.pop_pending(pid, "done")
    assert e.add_pending(about="b", background="b") == "q2"
    state = bus.read(["efforts", "conv"])
    assert state["roster"]["conv-api"]["pane_id"] == "w1:p1" and state["resolved"][0]["id"] == "q1"
    assert not any((e.dir / name).exists() for name in ("effort.json", "roster.json", "pending.json", "journal.jsonl"))


def test_the_first_start_imports_the_old_files_and_puts_them_aside(tmp_path, monkeypatch):
    main = tmp_path / "main"
    conv = main / "tmp" / "efforts" / "conv"
    conv.mkdir(parents=True)
    (conv / "effort.json").write_text(json.dumps({"slug": "conv"}))
    (conv / "roster.json").write_text(json.dumps({"conv-api": {"pane_id": "w1:p1"}}))
    (conv / "pending.json").write_text(json.dumps({"q3": {"about": "x"}}))
    (conv / "journal.jsonl").write_text('{"event": "a"}\n{"event": "b"}\n')
    (conv / "orders.md").write_text("Goal")
    plan = main / "tmp" / "plans" / "reaper"
    plan.mkdir(parents=True)
    (plan / "plan.json").write_text("{}")
    (plan / "session.json").write_text(json.dumps({"session_id": "s1"}))
    (main / "tmp" / "issues").mkdir()
    (main / "tmp" / "issues" / "platform.jsonl").write_text('{"id": "platform-1", "title": "t"}\n')
    monkeypatch.setattr(bus, "ROOT", main)
    b = bus.Local(main / "tmp" / "bus" / "state.json")
    state = b.call("read", path=[])
    assert state["efforts"]["conv"]["roster"] == {"conv-api": {"pane_id": "w1:p1"}} and state["efforts"]["conv"]["ids"] == 3
    assert [e["event"] for e in state["efforts"]["conv"]["journal"]] == ["a", "b"]
    assert state["plans"]["reaper"]["session"] == {"session_id": "s1"} and state["issue_ids"] == {"platform": 1}
    assert not (conv / "roster.json").exists() and (main / "tmp" / "bus" / "legacy" / "efforts" / "conv" / "roster.json").exists()
    assert (conv / "orders.md").exists() and (plan / "plan.json").exists()


def test_a_restored_session_is_found_by_the_bus(dirs):  # noqa: F811
    Effort.create("conv", "default").update_settings(session_id="s-coord")
    assert bus.call("owner", session="s-coord") == {"effort": "conv"}
    assert bus.call("owner", session="s-none") == {}


def test_a_worktree_finds_the_main_checkout(tmp_path):
    main = tmp_path / "main"
    (main / ".git" / "worktrees" / "w1").mkdir(parents=True)
    work = tmp_path / "work"
    work.mkdir()
    (work / ".git").write_text(f"gitdir: {main / '.git' / 'worktrees' / 'w1'}\n")
    assert bus.main_checkout(work) == main.resolve() and bus.main_checkout(main) == main


def live_main(tmp_path):
    main = tmp_path / "main"
    (main / ".git" / "worktrees" / "w1").mkdir(parents=True)
    conv = main / "tmp" / "efforts" / "conv"
    conv.mkdir(parents=True)
    (conv / "effort.json").write_text(json.dumps({"slug": "conv"}))
    (conv / "journal.jsonl").write_text('{"event": "a"}\n')
    work = tmp_path / "work"
    work.mkdir()
    (work / ".git").write_text(f"gitdir: {main / '.git' / 'worktrees' / 'w1'}\n")
    return main, work


def test_a_worktrees_bus_never_touches_the_main_checkouts_tmp(tmp_path, monkeypatch):
    main, work = live_main(tmp_path)
    before = sorted(p.relative_to(main) for p in (main / "tmp").rglob("*"))
    monkeypatch.setattr(bus, "ROOT", work)
    with pytest.raises(bus.Refused, match="only landed code"):
        bus.Local(main / "tmp" / "bus" / "state.json").call("read", path=["efforts"])
    assert sorted(p.relative_to(main) for p in (main / "tmp").rglob("*")) == before


def test_only_the_checkout_whose_tmp_it_is_creates_the_bus(tmp_path, monkeypatch):
    main, _ = live_main(tmp_path)
    monkeypatch.setattr(bus, "ROOT", main)
    b = bus.Local(main / "tmp" / "bus" / "state.json")
    assert b.call("read", path=["efforts", "conv", "settings"]) == {"slug": "conv"}
    assert (main / "tmp" / "bus" / "legacy" / "efforts" / "conv" / "journal.jsonl").exists()


def test_the_dry_run_reads_only_and_names_what_it_would_not_import(tmp_path):
    main, _ = live_main(tmp_path)
    (main / "tmp" / "efforts" / "conv" / "orders.md").write_text("Goal")
    (main / "tmp" / "efforts" / "conv" / "surprise.json").write_text("{}")
    before = sorted(p.relative_to(main) for p in (main / "tmp").rglob("*"))
    report = legacy.dry_run(main / "tmp")
    assert report["efforts"]["efforts/conv"]["journal"] == 1 and report["would_move"] == 2
    assert report["left_alone_unknown"] == ["efforts/conv/surprise.json"] and not report["state_exists"]
    assert sorted(p.relative_to(main) for p in (main / "tmp").rglob("*")) == before


@pytest.fixture
def restarting(tmp_path, monkeypatch):
    """A client process's view of a server restart: the bus file and server record under tmp_path, and the new server's
    own bus, which holds the lock for life."""
    import os
    import threading
    monkeypatch.setattr(bus, "STATE", tmp_path / "state.json")
    monkeypatch.setattr(bus, "SERVER", tmp_path / "server.json")
    monkeypatch.setattr(bus, "_local", None)
    held = bus.Local(tmp_path / "state.json", seed=False)
    held.call("write", path=["x"], value=1)

    def serve():
        # The new server: it takes the lock at once and publishes its port only once it serves.
        monkeypatch.setattr(bus, "_bus", held)
        server = busserver.make(0)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return server

    def publish(port, after):
        threading.Timer(after, lambda: (tmp_path / "server.json").write_text(json.dumps({"pid": os.getpid(), "port": port}))).start()

    return held, serve, publish


def test_a_client_waiting_on_the_lock_finds_the_restarted_server(restarting):
    # 05:02: a Watcher waited 10 seconds on the lock the starting server took for life, and exited with the bus busy.
    import time
    held, serve, publish = restarting
    held.hold()
    server = serve()
    publish(server.server_address[1], 1.5)
    started = time.monotonic()
    try:
        assert bus.Client(wait=10).call("read", path=["x"]) == 1
        assert time.monotonic() - started >= 1.5
    finally:
        server.shutdown()
        held.held.close()


def test_a_client_refused_by_a_stopping_server_falls_back_to_the_file(restarting, tmp_path):
    import os
    import socket
    import threading
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    # The old server's record names a live pid, but nothing listens any more; then its record goes.
    (tmp_path / "server.json").write_text(json.dumps({"pid": os.getpid(), "port": port}))
    threading.Timer(1, (tmp_path / "server.json").unlink).start()
    assert bus.Client(wait=10).call("read", path=["x"]) == 1


def test_a_client_gives_up_once_the_bus_stays_busy(restarting):
    held, serve, publish = restarting
    held.hold()
    try:
        with pytest.raises(bus.Busy, match="its lock was not free within 1 seconds, for 1.5 seconds"):
            bus.Client(wait=1.5).call("read", path=["x"])
    finally:
        held.held.close()
