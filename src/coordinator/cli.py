"""Sean's own command on this Mac (`python -m coordinator install`, or mise run install): the Install Manifest placing his
Claude config. Everything a coordinator user runs is the TypeScript coordinator command; this is not part of it."""

import argparse
import json
import sys

from coordinator import install


def cmd_install(args) -> int:
    print(json.dumps(install.run(check=args.check), indent=1))
    return 0


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="coordinator")
    sub = p.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("install", help="apply the Install Manifest")
    i.add_argument("--check", action="store_true")
    i.set_defaults(fn=cmd_install)
    return p


def main(argv=None) -> int:
    args = parser().parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
