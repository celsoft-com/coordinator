"""The system: Sessions, Messages, starting and stopping agents, and keeping the bus in step with Herdr."""

import secrets
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

from coordinator import agents as agent_types
from coordinator import messages, settings
from coordinator.repos import Repos
from coordinator.bus import SEAN, Bus, Unknown, token_hash
from coordinator.herdr import Herdr, HerdrError
from coordinator.paths import now

WATCHED = ["pane.created", "pane.closed", "pane.updated", "pane.exited", "pane.agent_detected", "tab.created", "tab.closed"]
RESYNC_SECONDS = 10
STOP_SECONDS = 20
WAKE_EVERY = 3
WAKE_STATES = ("idle", "done")


class Refused(ValueError):
    pass


@dataclass
class System:
    bus: Bus
    state: Path
    bus_url: str
    herdr: Herdr = field(default_factory=Herdr)
    types_folder: Path | None = None
    workspace: str | None = None
    launches: bool = True

    def __post_init__(self):
        self.types = agent_types.load(self.types_folder) if self.types_folder else agent_types.load()
        self.woken: dict[str, float] = {}
        self.repos = Repos()

    # The catalog

    def catalog(self) -> dict:
        return {"kind": "catalog", "agents": [t.catalog() for t in self.types.values()],
                "messages": [t.catalog() for t in messages.TYPES.values()],
                "sessions": sorted(s["id"] for s in self.bus.sessions() if not s["ended"]), "repos": self.repo_list()}

    def repo_list(self) -> list[str]:
        return self.repos.list(self.setting("development_root"))

    def reload_types(self) -> None:
        self.types = agent_types.load(self.types_folder) if self.types_folder else agent_types.load()
        self.bus.bump_catalog()

    # Settings

    def setting(self, name: str):
        return settings.merged(self.bus.stored_settings())[name]

    def change_settings(self, changes: dict) -> list[dict]:
        self.bus.set_settings(settings.validate(changes))
        return settings.describe(self.bus.stored_settings())

    # Messages

    def send(self, sender: str, type_name: str, body: dict) -> dict:
        """Act on one typed Message from a Session (or sean) and return the bus's answer."""
        kind = messages.validate(type_name, body)
        if kind.name == "message":
            to = body["to"]
            if to != SEAN:
                self._live(to)
            msg = self.bus.record(sender, to, "message", body)
            return {"sent": msg["id"], "to": to}
        if kind.name == "status":
            self.bus.update_session(sender, status=body["text"], status_at=now())
            self.bus.record(sender, "bus", "status", body)
            return {"status": body["text"]}
        if kind.name == "start":
            name = self.start(body["type"], body["task"], parent=sender, repo=body.get("repo"))
            self.bus.record(sender, "bus", "start", body, started=name)
            return {"started": name}
        if kind.name == "stop":
            target = self._live(body["to"])
            if target["kind"] != "agent":
                raise Refused(f"{body['to']} is a User Session; only agents are stopped through the bus")
            self.bus.record(sender, "bus", "stop", body)
            self.stop(target["id"])
            return {"stopping": target["id"]}
        if kind.name == "read":
            got = self.next_events(sender, 0)
            self.ack(sender, [e["id"] for e in got["events"] if e["kind"] == "message"], got["catalog"])
            self.woken.pop(sender, None)
            out = {"messages": [{"id": e["id"], "from": e["from"], "type": e["type"], "body": e["body"], "at": e["at"]}
                                for e in got["events"] if e["kind"] == "message"]}
            if got["catalog"]:
                out["catalog"] = messages.render_catalog(self.catalog())
            return out
        raise Refused(f"no handler for {kind.name}")

    def _live(self, sid: str) -> dict:
        try:
            s = self.bus.session(sid)
        except Unknown as e:
            raise Refused(str(e)) from e
        if s["ended"]:
            raise Refused(f"{sid} ended at {s['ended']}")
        return s

    def next_events(self, sid: str, wait: float) -> dict:
        pending, stale = self.bus.wait_pending(sid, wait)
        events = [self.catalog()] if stale else []
        events += [{"kind": "message", **m} for m in pending]
        return {"events": events, "catalog": stale}

    def ack(self, sid: str, ids: list[int], catalog: bool) -> None:
        if ids:
            self.bus.deliver(sid, ids)
        if catalog:
            self.bus.catalog_seen(sid)

    # Starting and stopping

    def start(self, type_name: str, task: str, parent: str | None, repo: str | None = None) -> str:
        kind = self.types.get(type_name)
        if not kind:
            raise Refused(f"unknown Agent Type {type_name!r}; known: {', '.join(self.types)}")
        parent_rec = self.bus.session(parent) if parent and parent != SEAN else {}
        if repo:
            known = self.repo_list()
            if repo not in known:
                raise Refused(f"no repo {repo}; known: {', '.join(known) or 'none'}")
            cwd = str(self.repos.path(self.setting("development_root"), repo))
        elif parent_rec.get("cwd"):
            repo, cwd = parent_rec.get("repo"), parent_rec["cwd"]
        else:
            raise Refused("name the repo to start it in, as org/repo")
        name = self.bus.next_name(kind.name)
        token = secrets.token_urlsafe(32)
        version = self.bus.catalog_version()
        # Sean answers the agents he starts himself from his phone, so they always run with Remote Control.
        launch = agent_types.prepare(kind, name, token, self.bus_url, self.state, task, parent, messages.render_catalog(self.catalog(), changed=False),
                                     remote_control=parent == SEAN and self.setting("remote_control_for_sean"))
        workspace = parent_rec.get("workspace") or self.workspace
        self.bus.add_session(name, kind="agent", type=kind.name, parent=parent, task=task, cwd=cwd, repo=repo,
                             claude_session=launch.claude_session, token=token_hash(token), workspace=workspace, pane=None,
                             catalog_seen=version)
        if self.launches:
            try:
                pane = self.herdr.new_tab(workspace, cwd, name)
                self.bus.update_session(name, pane=pane)
                self.herdr.run(pane, agent_types.shell_command(launch, cwd))
            except HerdrError as e:
                self.bus.update_session(name, ended=now(), herdr="failed", status=f"start failed: {e}")
                raise Refused(f"could not start {name}: {e}") from e
        return name

    def stop(self, name: str) -> None:
        s = self.bus.session(name)
        if not self.launches or not s.get("pane"):
            self.bus.update_session(name, ended=now(), herdr="stopped")
            return
        threading.Thread(target=self._stop, args=(name, s["pane"]), daemon=True).start()

    def _stop(self, name: str, pane: str) -> None:
        try:
            self.herdr.keys(pane, "Escape")
            self.herdr.text(pane, "/exit")
            self.herdr.keys(pane, "Enter")
            end = time.time() + STOP_SECONDS
            while time.time() < end and self._pane_has_agent(pane):
                time.sleep(1)
            # Its Claude session is kept on disk (claude --resume <claude_session>), so the tab goes with it.
            self.herdr.close(pane)
        except HerdrError:
            pass
        self.bus.update_session(name, ended=now(), herdr="stopped")

    def _pane_has_agent(self, pane: str) -> bool:
        return any(p["pane_id"] == pane and p.get("agent") for p in self.herdr.panes())

    def wire_here(self, type_name: str, pane: str | None, workspace: str | None, cwd: str) -> agent_types.Launch:
        """A User Session Sean starts wired to the bus in his own pane, as an Agent Type with no parent."""
        kind = self.types.get(type_name)
        if not kind:
            raise Refused(f"unknown Agent Type {type_name!r}; known: {', '.join(self.types)}")
        name = self.bus.next_name("sean")
        token = secrets.token_urlsafe(32)
        version = self.bus.catalog_version()
        launch = agent_types.prepare(kind, name, token, self.bus_url, self.state, None, catalog=messages.render_catalog(self.catalog(), changed=False),
                                     remote_control=True)
        self.bus.add_session(name, kind="user", type=kind.name, parent=None, task=None, cwd=cwd, wired=True,
                             claude_session=launch.claude_session, token=token_hash(token), workspace=workspace, pane=pane,
                             catalog_seen=version)
        return launch

    # Waking Sessions

    def wake_step(self) -> list[str]:
        """Type one short line into each idle wired Session with unread Messages; Herdr refuses it while a Dialog is open."""
        woken = []
        for s in self.bus.sessions():
            sid = s["id"]
            wired = s.get("kind") == "agent" or s.get("wired")
            if not wired or s["ended"] or not s.get("pane") or s.get("herdr") not in WAKE_STATES:
                continue
            pending = self.bus.pending(sid)
            if not pending or time.time() - self.woken.get(sid, 0) < self.setting("wake_retry_seconds"):
                continue
            senders = ", ".join(sorted({m["from"] for m in pending}))
            try:
                self.herdr.prompt(s["pane"], f"BUS: {len(pending)} new from {senders}. Read them with the bus send tool, type read.")
            except HerdrError:
                continue
            self.woken[sid] = time.time()
            woken.append(sid)
        return woken

    def wake(self, stop) -> None:
        while not stop():
            try:
                self.wake_step()
            except Exception:
                pass
            time.sleep(WAKE_EVERY)

    # Herdr

    def sync(self, panes: list[dict]) -> None:
        """Bring every Session on the bus in step with what Herdr shows."""
        seen = set()
        for p in panes:
            cs = (p.get("agent_session") or {}).get("value")
            if p.get("agent") != "claude" or not cs:
                continue
            rec = self.bus.by_claude_session(cs)
            fields = {"pane": p["pane_id"], "workspace": p.get("workspace_id"), "herdr": p.get("agent_status") or "unknown",
                      "title": p.get("terminal_title_stripped") or None}
            if rec:
                if rec["ended"] and rec["kind"] == "user":
                    fields["ended"] = None
                self.bus.update_session(rec["id"], **fields)
                seen.add(rec["id"])
            else:
                sid = f"user-{cs[:8]}"
                self.bus.add_session(sid, kind="user", parent=None, task=None, cwd=p.get("cwd"), claude_session=cs, wired=False, **fields)
                seen.add(sid)
        open_panes = {p["pane_id"] for p in panes}
        for s in self.bus.sessions():
            if s["id"] in seen or s["ended"]:
                continue
            if s.get("kind") == "agent" and s.get("pane") in open_panes:
                # Its tab is still open but Herdr sees no Claude in it yet, for example on a screen before Claude's prompt.
                self.bus.update_session(s["id"], herdr="starting")
                continue
            if s["herdr"] == "starting" and not self._old(s):
                continue
            self.bus.update_session(s["id"], herdr="gone", ended=now())

    @staticmethod
    def _old(s: dict, seconds: int = 120) -> bool:
        from datetime import datetime
        return (datetime.now().astimezone() - datetime.fromisoformat(s["started"])).total_seconds() > seconds

    def track(self, stop) -> None:
        """Follow Herdr's events, resyncing on each and every RESYNC_SECONDS, until stop() is true."""
        while not stop():
            try:
                self.sync(self.herdr.panes())
                panes = [s["pane"] for s in self.bus.sessions() if s.get("pane") and not s["ended"]]
                subs = [{"type": t} for t in WATCHED] + [{"type": "pane.agent_status_changed", "pane_id": p} for p in panes]
                deadline = time.time() + RESYNC_SECONDS
                for event in self.herdr.events(subs, stop=lambda: stop() or time.time() > deadline):
                    if event.get("result", {}).get("type") == "subscription_started":
                        continue
                    break
            except (HerdrError, OSError, ValueError):
                time.sleep(3)
