import json
from concurrent.futures import ThreadPoolExecutor
import os
import sys
import urllib.request

import pytest

from coordinator import paths
from coordinator.bus import token_hash
from coordinator.model import Session, SessionState
from coordinator.web.server import LiveRefused, Server, ServerConfig as Config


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


def agent(server, lane, token):
    """An agent in lane `lane` of acme/api, whose Port calls with token."""
    server.system.bus.add_session(Session(id=f"id-{lane}", repo="acme/api", key=lane, token=token_hash(token),
                                          state=SessionState.IDLE))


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
    code, out = api(server, "/api/send", {"type": "message", "body": {"to": "acme/api@b", "text": "hi"}}, "ta")
    assert code == 200 and out["to"] == "acme/api@b"
    code, got = api(server, "/api/send", {"type": "read", "body": {}}, "tb")
    assert got["messages"][0]["from"] == "acme/api@a"
    assert server.system.bus.snapshot().messages[0].delivered


def test_a_bad_body_is_refused_with_why(server):
    agent(server, "a", "ta")
    code, out = api(server, "/api/send", {"type": "message", "body": {"to": "a"}}, "ta")
    assert code == 400 and "text: Field required" in out["error"]


async def port_session(server, token, fn):
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client
    params = StdioServerParameters(command=sys.executable, args=["-m", "coordinator.port"],
                                   env={**os.environ, "COORD_BUS": f"http://127.0.0.1:{server.ports[0]}", "COORD_TOKEN": token,
                                        "PYTHONPATH": str(paths.SRC)})
    async with stdio_client(params) as (read, write), ClientSession(read, write) as session:
        await session.initialize()
        return await fn(session)


def test_the_port_has_one_tool_and_does_everything_through_it(server):
    import asyncio
    agent(server, "a", "ta")
    agent(server, "b", "tb")
    server.system.messaging.send("acme/api@a", "message", {"to": "acme/api@b", "text": "ping"})

    async def use(session):
        tools = [t.name for t in (await session.list_tools()).tools]
        read = await session.call_tool("send", {"type": "read", "body": {}})
        sent = await session.call_tool("send", {"type": "message", "body": {"to": "acme/api@a", "text": "pong"}})
        bad = await session.call_tool("send", {"type": "start", "body": {"type": "nope", "key": "k", "task": "x"}})
        return tools, read, sent, bad

    # Playwright keeps an event loop running in the test thread, so the client gets a thread of its own.
    with ThreadPoolExecutor(1) as pool:
        tools, read, sent, bad = pool.submit(asyncio.run, port_session(server, "tb", use)).result()
    assert tools == ["send"]
    assert [(m["from"], m["body"]["text"]) for m in json.loads(read.content[0].text)["messages"]] == [("acme/api@a", "ping")]
    assert not sent.is_error and server.system.bus.snapshot().messages[-1].sender == "acme/api@b"
    assert bad.is_error and "unknown Agent Type" in bad.content[0].text


def test_seans_own_commands_start_an_agent_in_a_lane_through_the_server(server, tmp_path):
    from conftest import dev_root
    server.system.config.change({"development_root": str(dev_root(tmp_path))})
    code, out = api(server, "/api/sean", {"type": "start", "body": {"type": "free", "key": "planning", "repo": "acme/api", "task": "wait"}})
    assert code == 200 and out["started"] == "acme/api@planning"
    rec = server.system.bus.live_at("acme/api@planning")
    assert rec.parent == "sean"
    assert api(server, "/api/wire", {})[0] == 404


def test_a_session_with_no_lane_address_cannot_use_the_bus(server):
    server.system.bus.add_session(Session(id="mine", token=token_hash("tm")))
    code, out = api(server, "/api/send", {"type": "read", "body": {}}, "tm")
    assert code == 403 and "no lane address" in out["error"]


def test_refusals_and_failed_requests_go_to_the_servers_log(server):
    agent(server, "a", "ta")
    api(server, "/api/send", {"type": "message", "body": {"to": "acme/api@nobody", "text": "x"}}, "ta")
    for handler in __import__("logging").getLogger("coordinator").handlers:
        handler.flush()
    text = (server.config.state / "server.log").read_text()
    assert "WARNING coordinator.http: refused POST /api/send: the bus has no record of the lane acme/api@nobody" in text


def test_each_server_names_its_cookie_by_its_port_so_pairing_one_keeps_the_others(tmp_path):
    servers = [Server(Config(tmp_path / f"state{n}", 0, 0, track=False, launches=False)) for n in (1, 2)]
    for s in servers:
        s.start()
    try:
        tokens = [s.auth.redeem(s.auth.new_code()) for s in servers]
        both = "; ".join(f"coord_session_{s.ports[1]}={t}" for s, t in zip(servers, tokens))
        for s in servers:
            req = urllib.request.Request(f"http://127.0.0.1:{s.ports[1]}/state.json", headers={"Cookie": both})
            with urllib.request.urlopen(req, timeout=10) as r:
                assert r.status == 200
        req = urllib.request.Request(f"http://127.0.0.1:{servers[0].ports[1]}/pair", data=f"code={servers[0].auth.new_code()}".encode(), method="POST")
        opener = urllib.request.build_opener(type("NoRedirect", (urllib.request.HTTPRedirectHandler,), {"redirect_request": lambda *a: None}))
        with pytest.raises(urllib.error.HTTPError) as redirect:
            opener.open(req, timeout=10)
        assert redirect.value.code == 303 and redirect.value.headers["Set-Cookie"].startswith(f"coord_session_{servers[0].ports[1]}=")
    finally:
        for s in servers:
            s.stop()
