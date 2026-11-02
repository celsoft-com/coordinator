"""Commands for Sean and the system (`python -m coordinator`, or the mise tasks). Agents never use these."""

import argparse
import json
import signal
import sys
import threading
import urllib.request
from pathlib import Path

from coordinator import install, paths, sandbox
from coordinator.web.auth import Auth
from coordinator.web.tailnet import LIVE_HTTPS, Tailnet
from coordinator.web.server import BUS_PORT, WEB_PORT, LiveRefused, Server, ServerConfig


def state_of(args) -> Path:
    return Path(args.state).resolve() if args.state else paths.live_state()


def cmd_serve(args) -> int:
    return serve(lambda: ServerConfig(state_of(args), args.web_port, args.bus_port, herdr_socket(args), live=args.live))


def cmd_sandbox(args) -> int:
    return serve(lambda: sandbox.config(Path(args.state) if args.state else None, Path(args.dev) if args.dev else None,
                                        args.web_port, args.bus_port, herdr_socket(args)), sandboxed=True)


def herdr_socket(args) -> Path | None:
    return Path(args.herdr_socket) if args.herdr_socket else None


def serve(make, sandboxed: bool = False) -> int:
    """Run a server until C-c or SIGTERM; a Sandbox also prints a pairing code and how to start an agent on it."""
    try:
        config = make()
        server = Server(config)
    except LiveRefused as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2
    server.start()
    bus_port, web_port = server.ports
    # The live page keeps its tailnet port across restarts; a Sandbox's is its own web port, given up when it stops.
    https = LIVE_HTTPS if config.live else web_port if sandboxed else None
    tailnet = Tailnet()
    on_tailnet = tailnet.serve(https, web_port) if https else None
    local = f"http://127.0.0.1:{web_port}/"
    out = {"serving": True, "state": str(config.state), "web": on_tailnet or local, "local": local, "bus": f"http://127.0.0.1:{bus_port}/"}
    if sandboxed:
        out |= {"development": str(config.development_root), "pair": server.auth.new_code(),
                "start_agent": f"mise run claude <org/repo> <lane> --bus-port {bus_port}"}
        out["instructions"] = sandbox.instructions(out["web"], out["pair"], web_port, bus_port)
    print(json.dumps(out, indent=1 if sandboxed else None), flush=True)
    done = threading.Event()
    signal.signal(signal.SIGTERM, lambda *a: done.set())
    try:
        done.wait()
    except KeyboardInterrupt:
        pass
    if on_tailnet and sandboxed:
        tailnet.unserve(https, web_port)
    server.stop()
    print(json.dumps({"serving": False}), flush=True)
    return 0


def cmd_claude(args) -> int:
    """Ask the server to start an agent for Sean in a lane, as the Web Page's Start agent does; it opens in its own Herdr tab."""
    start = {"type": args.type, "key": args.lane, "repo": args.repo, "task": args.task}
    req = urllib.request.Request(f"http://127.0.0.1:{args.bus_port}/api/sean", data=json.dumps({"type": "start", "body": start}).encode(),
                                 method="POST", headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            print(json.dumps(json.loads(resp.read())))
    except urllib.error.HTTPError as e:
        print(f"refused: {json.loads(e.read()).get('error')}", file=sys.stderr)
        return 1
    except OSError as e:
        print(f"the bus server is not reachable on port {args.bus_port}: {e}. Start it with mise run serve.", file=sys.stderr)
        return 2
    return 0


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
    b = sub.add_parser("sandbox", help="run this checkout's server on a Sandbox bus of its own (state: this checkout's tmp/sandbox)")
    b.add_argument("--dev", help="its development folder (default: the live bus's)")
    b.add_argument("--web-port", type=int, default=0, help="default: any free port")
    b.add_argument("--bus-port", type=int, default=0, help="default: any free port")
    b.add_argument("--herdr-socket", help="the socket of a separate Herdr session for its agents")
    b.set_defaults(fn=cmd_sandbox)
    c = sub.add_parser("claude", help="have the server start an agent for you in a lane: mise run claude <org/repo> <lane>")
    c.add_argument("repo", help="org/repo")
    c.add_argument("lane", help="the lane, a git branch name such as web/login")
    c.add_argument("--type", default="free", help="its Agent Type")
    c.add_argument("--task", default="Sean started you. Tell him with a message that you are ready, then wait for his instructions.")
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
