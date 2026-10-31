# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Write a .code-workspace covering the given folders and open it in VS Code.
Files listed after -- open as tabs. A per-workspace title-bar color is
generated once and preserved across re-runs so each workspace stays visually
distinct. Also ensures *.code-workspace is in git's global excludes file, so
these files are never gitignored per repo."""

import colorsys
import json
import pathlib
import random
import shutil
import subprocess
import sys


USAGE = "usage: workspace-open.py [--no-open] <ws-file> <folder>... [-- <extra-file>...]"


def ensure_globally_ignored():
    global_ignore = subprocess.run(
        ["git", "config", "--global", "--get", "core.excludesFile"],
        capture_output=True, text=True,
    ).stdout.strip()
    if not global_ignore:
        global_ignore = str(pathlib.Path.home() / ".config" / "git" / "ignore")
        subprocess.run(
            ["git", "config", "--global", "core.excludesFile", global_ignore],
            check=True,
        )
    path = pathlib.Path(global_ignore).expanduser()
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = path.read_text().splitlines() if path.exists() else []
    if "*.code-workspace" not in lines:
        with path.open("a") as f:
            f.write("*.code-workspace\n")


def main():
    args = sys.argv[1:]
    if not args:
        sys.exit(USAGE)

    no_open = args[0] == "--no-open"
    if no_open:
        args = args[1:]
    if not args:
        sys.exit(USAGE)

    ensure_globally_ignored()

    ws_file = pathlib.Path(args[0]).resolve()
    rest = args[1:]
    if "--" in rest:
        sep = rest.index("--")
        folder_args, extra_args = rest[:sep], rest[sep + 1 :]
    else:
        folder_args, extra_args = rest, []

    if not folder_args:
        sys.exit(USAGE)

    folders = [str(pathlib.Path(f).resolve()) for f in folder_args]
    extra_files = [str(pathlib.Path(f).resolve()) for f in extra_args]

    ws_file.parent.mkdir(parents=True, exist_ok=True)

    colors = {}
    if ws_file.exists():
        try:
            colors = json.loads(ws_file.read_text())["settings"][
                "workbench.colorCustomizations"
            ]
        except (json.JSONDecodeError, KeyError):
            colors = {}

    if not colors:
        r, g, b = colorsys.hsv_to_rgb(random.random(), 0.75, 0.55)
        ri, gi, bi = int(r * 255), int(g * 255), int(b * 255)
        base = f"#{ri:02x}{gi:02x}{bi:02x}"
        inactive = f"#{int(ri*0.85):02x}{int(gi*0.85):02x}{int(bi*0.85):02x}"
        colors = {
            "titleBar.activeBackground": base,
            "titleBar.activeForeground": "#ffffff",
            "titleBar.inactiveBackground": inactive,
            "titleBar.inactiveForeground": "#ffffff",
            "commandCenter.foreground": "#ffffff",
            "commandCenter.inactiveForeground": "#ffffff",
        }

    workspace = {
        "folders": [{"path": p} for p in folders],
        "settings": {
            "window.titleBarStyle": "custom",
            "workbench.colorCustomizations": colors,
        },
    }
    ws_file.write_text(json.dumps(workspace, indent=2) + "\n")
    print(f"Wrote workspace: {ws_file}")

    if no_open:
        return

    if shutil.which("code"):
        subprocess.run(["code", str(ws_file), *extra_files], check=False)
        print("Opening in VS Code...")
    else:
        print(f"VS Code CLI (code) not found. Open manually: {ws_file}")


if __name__ == "__main__":
    main()
