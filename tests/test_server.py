import json
import os
import subprocess
import sys
import time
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
    assert api(server, "/api/next?wait=0")[0] == 401
    assert api(server, "/api/send", {"type": "status", "body": {"text": "x"}}, token="nope")[0] == 401


def test_send_and_receive_over_the_api(server):
    agent(server, "a", "ta")
    agent(server, "b", "tb")
    code, out = api(server, "/api/send", {"type": "message", "body": {"to": "b", "text": "hi"}}, "ta")
    assert code == 200 and out["to"] == "b"
    code, got = api(server, "/api/next?wait=1", token="tb")
    msgs = [e for e in got["events"] if e["kind"] == "message"]
    assert msgs[0]["from"] == "a"
    api(server, "/api/ack", {"ids": [msgs[0]["id"]], "catalog": True}, "tb")
    assert server.system.bus.snapshot()["messages"][-1]["delivered"]


def test_a_bad_body_is_refused_with_why(server):
    agent(server, "a", "ta")
    code, out = api(server, "/api/send", {"type": "message", "body": {"to": "a"}}, "ta")
    assert code == 400 and "missing text" in out["error"]


class Channel:
    def __init__(self, server, token):
        env = {**os.environ, "COORD_BUS": f"http://127.0.0.1:{server.ports[0]}", "COORD_TOKEN": token, "PYTHONPATH": str(paths.SRC)}
        self.proc = subprocess.Popen([sys.executable, "-m", "coordinator.channel"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, text=True)
        self.id = 0

    def send(self, method, params=None, notify=False):
        msg = {"jsonrpc": "2.0", "method": method, "params": params or {}}
        if not notify:
            self.id += 1
            msg["id"] = self.id
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()

    def read(self):
        return json.loads(self.proc.stdout.readline())

    def close(self):
        self.proc.stdin.close()
        self.proc.kill()
        self.proc.wait()


def test_the_channel_pushes_the_catalog_then_messages_and_sends_with_its_one_tool(server):
    agent(server, "a", "ta")
    agent(server, "b", "tb")
    ch = Channel(server, "tb")
    try:
        ch.send("initialize", {"protocolVersion": "2025-11-25"})
        init = ch.read()["result"]
        assert init["capabilities"]["experimental"] == {"claude/channel": {}}
        ch.send("notifications/initialized", notify=True)
        catalog = ch.read()
        assert catalog["method"] == "notifications/claude/channel" and catalog["params"]["meta"]["kind"] == "catalog"
        assert "free:" in catalog["params"]["content"] and "start (type, task, cwd?)" in catalog["params"]["content"]
        server.system.send("a", "message", {"to": "b", "text": "ping"})
        pushed = ch.read()["params"]
        assert pushed["content"] == "From a: ping" and pushed["meta"]["sender"] == "a"
        ch.send("tools/list")
        assert [t["name"] for t in ch.read()["result"]["tools"]] == ["send"]
        ch.send("tools/call", {"name": "send", "arguments": {"type": "message", "body": {"to": "a", "text": "pong"}}})
        result = ch.read()["result"]
        assert not result["isError"]
        end = time.time() + 5
        while time.time() < end and not server.system.bus.snapshot()["messages"][0]["delivered"]:
            time.sleep(0.1)
        msgs = server.system.bus.snapshot()["messages"]
        assert msgs[0]["delivered"] and msgs[-1]["body"]["text"] == "pong" and msgs[-1]["from"] == "b"
    finally:
        ch.close()


def test_a_refused_send_comes_back_as_a_tool_error(server):
    agent(server, "b", "tb")
    ch = Channel(server, "tb")
    try:
        ch.send("initialize", {"protocolVersion": "2025-11-25"})
        ch.read()
        ch.send("tools/call", {"name": "send", "arguments": {"type": "start", "body": {"type": "nope", "task": "x"}}})
        result = ch.read()["result"]
        assert result["isError"] and "unknown Agent Type" in result["content"][0]["text"]
    finally:
        ch.close()


def test_wire_gives_sean_a_wired_session_command(server, tmp_path):
    code, out = api(server, "/api/wire", {"type": "free", "pane": "w1:p1", "workspace": "w1", "cwd": str(tmp_path)})
    assert code == 200 and out["argv"][0] == "claude"
    rec = server.system.bus.session("sean-1")
    assert (rec["kind"], rec["wired"], rec["pane"]) == ("user", True, "w1:p1")
