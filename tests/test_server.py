import json
import os
import subprocess
import sys
import urllib.request

import pytest

from coordinator import paths
from coordinator.bus import token_hash
from coordinator.server import Config, LiveRefused, Server


@pytest.fixture
def server(tmp_path):
    s = Server(Config(tmp_path / "state", 0, 0, track=False, launches=False))
    s.start()
    yield s
    s.stop()


def api(server, path, body=None, token=None):
    url = f"http://127.0.0.1:{server.ports[0]}{path}"
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None,
                                 method="POST" if body is not None else "GET",
                                 headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {token}"} if token else {})})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def agent(server, name, token):
    server.system.bus.add_session(name, kind="agent", token=token_hash(token), herdr="idle")


def test_the_live_state_is_refused_without_live(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "live_state", lambda: tmp_path / "live")
    with pytest.raises(LiveRefused, match="--live"):
        Server(Config(tmp_path / "live", 0, 0, track=False))
    with pytest.raises(LiveRefused, match="only"):
        Server(Config(tmp_path / "other", 0, 0, live=True, track=False))


def test_the_bus_api_needs_a_known_token(server):
    assert api(server, "/api/send", {"type": "read", "body": {}})[0] == 401
    assert api(server, "/api/send", {"type": "status", "body": {"text": "x"}}, token="nope")[0] == 401


def test_send_and_receive_over_the_api(server):
    agent(server, "a", "ta")
    agent(server, "b", "tb")
    code, out = api(server, "/api/send", {"type": "message", "body": {"to": "b", "text": "hi"}}, "ta")
    assert code == 200 and out["to"] == "b"
    code, got = api(server, "/api/send", {"type": "read", "body": {}}, "tb")
    assert got["messages"][0]["from"] == "a"
    assert server.system.bus.snapshot()["messages"][0]["delivered"]


def test_a_bad_body_is_refused_with_why(server):
    agent(server, "a", "ta")
    code, out = api(server, "/api/send", {"type": "message", "body": {"to": "a"}}, "ta")
    assert code == 400 and "'text' is a required property" in out["error"]


class Port:
    def __init__(self, server, token):
        env = {**os.environ, "COORD_BUS": f"http://127.0.0.1:{server.ports[0]}", "COORD_TOKEN": token, "PYTHONPATH": str(paths.SRC)}
        self.proc = subprocess.Popen([sys.executable, "-m", "coordinator.port"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, text=True)
        self.id = 0

    def call(self, method, params=None):
        self.id += 1
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": self.id, "method": method, "params": params or {}}) + "\n")
        self.proc.stdin.flush()
        return json.loads(self.proc.stdout.readline())["result"]

    def close(self):
        self.proc.stdin.close()
        self.proc.kill()
        self.proc.wait()


def test_the_port_has_one_tool_and_does_everything_through_it(server):
    agent(server, "a", "ta")
    agent(server, "b", "tb")
    port = Port(server, "tb")
    try:
        init = port.call("initialize", {"protocolVersion": "2025-11-25"})
        assert init["capabilities"] == {"tools": {}}
        assert [t["name"] for t in port.call("tools/list")["tools"]] == ["send"]
        server.system.send("a", "message", {"to": "b", "text": "ping"})
        read = json.loads(port.call("tools/call", {"name": "send", "arguments": {"type": "read", "body": {}}})["content"][0]["text"])
        assert [(m["from"], m["body"]["text"]) for m in read["messages"]] == [("a", "ping")]
        out = port.call("tools/call", {"name": "send", "arguments": {"type": "message", "body": {"to": "a", "text": "pong"}}})
        assert not out["isError"]
        assert server.system.bus.snapshot()["messages"][-1]["from"] == "b"
        bad = port.call("tools/call", {"name": "send", "arguments": {"type": "start", "body": {"type": "nope", "task": "x"}}})
        assert bad["isError"] and "unknown Agent Type" in bad["content"][0]["text"]
    finally:
        port.close()


def test_wire_gives_sean_a_wired_session_command(server, tmp_path):
    code, out = api(server, "/api/wire", {"type": "free", "pane": "w1:p1", "workspace": "w1", "cwd": str(tmp_path)})
    assert code == 200 and out["argv"][0] == "claude"
    rec = server.system.bus.session("sean-1")
    assert (rec["kind"], rec["wired"], rec["pane"]) == ("user", True, "w1:p1")
