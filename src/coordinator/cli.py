"""Sean's commands on this Mac (`python -m coordinator`, or the mise tasks). The server itself is the TypeScript one in
src/server/main.ts; these talk to it through its pairing files and its bus API. Agents never use these."""

import argparse
import json
import sys
import urllib.request
from pathlib import Path

from coordinator import install, paths
from coordinator.auth import Auth

BUS_PORT = 8788


def state_of(args) -> Path:
    return Path(args.state).resolve() if args.state else paths.live_state()


def cmd_claude(args) -> int:
    """Ask the server to start an agent for Sean on a track, in the repo's slot, as the Web Page's Start agent does; it opens in
    its own Herdr tab."""
    start = {"type": args.type, "track": args.track, "repo": args.repo, "task": args.task}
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
    c = sub.add_parser("claude", help="have the server start an agent for you on a track: mise run claude <org/repo> <track>")
    c.add_argument("repo", help="org/repo")
    c.add_argument("track", help="the track, a git branch name such as web/login")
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
