"""Serving the page on the tailnet: only while Tailscale is connected, never over a port proxied elsewhere, and given up only while ours."""

import json
import subprocess

from coordinator.web.tailnet import Tailnet

NAME = "mac.tail1.ts.net"


class FakeTailscale:
    """tailscale's status, serve status, and serve commands, kept in memory."""

    def __init__(self, running=True, web=None):
        self.running, self.web, self.calls = running, dict(web or {}), []

    def __call__(self, argv, **kw):
        args = argv[1:]
        self.calls.append(args)
        if args == ["status", "--json"]:
            out = {"BackendState": "Running" if self.running else "Stopped", "Self": {"DNSName": NAME + "."}}
        elif args == ["serve", "status", "--json"]:
            out = {"Web": {f"{NAME}:{port}": {"Handlers": {"/": {"Proxy": target}}} for port, target in self.web.items()}}
        elif args[:2] == ["serve", "--bg"]:
            self.web[int(args[2].split("=")[1])] = args[3]
            out = {}
        elif args[0] == "serve" and args[-1] == "off":
            self.web.pop(int(args[1].split("=")[1]))
            out = {}
        return subprocess.CompletedProcess(argv, 0, json.dumps(out), "")


def test_the_page_is_served_on_the_tailnet_while_tailscale_is_connected():
    fake = FakeTailscale()
    assert Tailnet(fake, "tailscale").serve(9001, 9001) == f"https://{NAME}:9001/"
    assert fake.web == {9001: "http://127.0.0.1:9001"}


def test_an_existing_mapping_to_the_page_is_kept_as_is():
    fake = FakeTailscale(web={8443: "http://127.0.0.1:8787"})
    assert Tailnet(fake, "tailscale").serve(8443, 8787) == f"https://{NAME}:8443/"
    assert not [c for c in fake.calls if "--bg" in c]


def test_a_port_proxied_elsewhere_is_never_taken_over():
    fake = FakeTailscale(web={8443: "http://127.0.0.1:8787"})
    assert Tailnet(fake, "tailscale").serve(8443, 9001) is None
    assert fake.web == {8443: "http://127.0.0.1:8787"}


def test_without_tailscale_connected_or_installed_the_page_stays_on_localhost():
    assert Tailnet(FakeTailscale(running=False), "tailscale").serve(9001, 9001) is None
    fake = FakeTailscale()
    tailnet = Tailnet(fake, "tailscale")
    tailnet.binary = None
    assert tailnet.serve(9001, 9001) is None and fake.calls == []


def test_unserve_gives_up_only_a_mapping_to_its_own_page():
    fake = FakeTailscale(web={9001: "http://127.0.0.1:9001", 8443: "http://127.0.0.1:8787"})
    tailnet = Tailnet(fake, "tailscale")
    tailnet.unserve(8443, 9001)
    tailnet.unserve(9001, 9001)
    assert fake.web == {8443: "http://127.0.0.1:8787"}
