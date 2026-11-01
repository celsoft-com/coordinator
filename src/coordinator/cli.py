"""Commands for Sean and the system (`python -m coordinator`, or the mise tasks). Agents never use these."""

import argparse
import json
import os
import signal
import sys
import threading
import urllib.request
from pathlib import Path

from coordinator import install
from coordinator.web.auth import Auth
from coordinator.herdr import here
from coordinator import paths
from coordinator.web.server import BUS_PORT, WEB_PORT, LiveRefused, Server, ServerConfig


def state_of(args) -> Path:
    return Path(args.state).resolve() if args.state else paths.live_state()


def cmd_serve(args) -> int:
    config = ServerConfig(state_of(args), args.web_port, args.bus_port, Path(args.herdr_socket) if args.herdr_socket else None, live=args.live)
    try:
        server = Server(config)
    except LiveRefused as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2
    server.start()
    bus_port, web_port = server.ports
    print(json.dumps({"serving": True, "state": str(config.state), "web": f"http://127.0.0.1:{web_port}/", "bus": f"http://127.0.0.1:{bus_port}/"}), flush=True)
    done = threading.Event()
    signal.signal(signal.SIGTERM, lambda *a: done.set())
    try:
        done.wait()
    except KeyboardInterrupt:
        pass
    server.stop()
    print(json.dumps({"serving": False}), flush=True)
    return 0


def cmd_claude(args) -> int:
    pane, workspace = here()
    body = json.dumps({"type": args.type, "key": args.key, "pane": pane, "workspace": workspace, "cwd": os.getcwd()}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{args.bus_port}/api/wire", data=body, method="POST", headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            argv = json.loads(resp.read())["argv"]
    except OSError as e:
        print(f"the bus server is not reachable on port {args.bus_port}: {e}. Start it with mise run serve.", file=sys.stderr)
        return 2
    os.execvp(argv[0], argv)


def cmd_pair(args) -> int:
    print(Auth(state_of(args) / "web").new_code())
    return 0


def cmd_revoke(args) -> int:
    Auth(state_of(args) / "web").revoke()
    print("every paired browser is signed out")
    return 0


def cmd_install(args) -> int:
    print(json.dumps(install.run(check=args.check), indent=1))
    return 0


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="coordinator")
    p.add_argument("--state", help="state folder (default: the live one, tmp/v1 in the main checkout)")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve", help="run the server")
    s.add_argument("--live", action="store_true", help="serve the live state folder")
    s.add_argument("--web-port", type=int, default=WEB_PORT)
    s.add_argument("--bus-port", type=int, default=BUS_PORT)
    s.add_argument("--herdr-socket", help="the socket of a separate Herdr session, for a sandbox's agents")
    s.set_defaults(fn=cmd_serve)
    c = sub.add_parser("claude", help="start a Claude Session wired to the bus in this pane")
    c.add_argument("type", nargs="?", default="free")
    c.add_argument("--key", help="its key, a git branch name (default: this folder's name)")
    c.add_argument("--bus-port", type=int, default=BUS_PORT)
    c.set_defaults(fn=cmd_claude)
    sub.add_parser("pair", help="a one-time code for pairing a browser").set_defaults(fn=cmd_pair)
    sub.add_parser("revoke", help="sign out every paired browser").set_defaults(fn=cmd_revoke)
    i = sub.add_parser("install", help="apply the Install Manifest")
    i.add_argument("--check", action="store_true")
    i.set_defaults(fn=cmd_install)
    return p


def main(argv=None) -> int:
    args = parser().parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
