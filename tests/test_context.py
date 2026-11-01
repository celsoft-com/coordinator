import json
import time
from datetime import datetime, timedelta, timezone

import pytest

from conftest import inbox, register
from coordinator import agents, bus, cli, context, identity


@pytest.fixture
def transcript(tmp_path, monkeypatch):
    monkeypatch.setattr(agents, "PROJECTS", tmp_path / "projects")
    path = tmp_path / "projects" / "-r-api" / "s-conv-api.jsonl"
    path.parent.mkdir(parents=True)
    started = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    path.write_text(json.dumps({"type": "user", "timestamp": started}) + "\n")
    identity.launch("coord-conv", "coordinator", "conv", "overwatch")
    identity.launch("conv-api", "repo", "conv", "coord-conv", pane="w2:p1", cwd="/r/api")
    identity.claim("conv-api", "s-conv-api")
    bus.write(["herdr"], {"at": time.time(), "agents": [{"pane_id": "w2:p1", "agent_status": "idle"}]})
    return path


def compact(path):
    with path.open("a") as f:
        f.write(json.dumps({"type": "system", "subtype": "compact_boundary"}) + "\n")


def test_the_bus_tracks_each_sessions_age_and_compactions_reading_only_whats_new(transcript):
    context.step(background=False)
    c = bus.call("agent.get", id="conv-api")["context"]
    assert c["compactions"] == 0 and c["session"] == "s-conv-api" and c["offset"] == transcript.stat().st_size
    compact(transcript)
    context.step(background=False)
    record = bus.call("agent.get", id="conv-api")
    assert record["context"]["compactions"] == 1 and context.facts(record)["age"] == "2h0m" and "rotate_due" not in context.facts(record)


def test_a_due_rotation_starts_once_the_agent_is_at_rest(transcript, monkeypatch):
    rotated = []
    monkeypatch.setattr(cli, "cmd_rotate", lambda args: rotated.append((args.effort, args.agent)))
    compact(transcript)
    compact(transcript)
    bus.write(["herdr", "agents"], [{"pane_id": "w2:p1", "agent_status": "working"}])
    assert context.step(background=False)["rotating"] == [] and context.facts(bus.call("agent.get", id="conv-api"))["rotate_due"] == "yes"
    bus.write(["herdr", "agents"], [{"pane_id": "w2:p1", "agent_status": "idle"}])
    assert context.step(background=False)["rotating"] == ["conv-api"] and rotated == [("conv", "conv-api")]
    assert bus.call("agent.get", id="conv-api")["context"]["rotation"]["done"]
    assert context.step(background=False)["rotating"] == []


def test_a_refused_rotation_is_told_to_the_lead_and_tried_again_later(transcript, monkeypatch):
    def refuse(args):
        raise SystemExit("conv-api has unsaved work (a.py)")

    monkeypatch.setattr(cli, "cmd_rotate", refuse)
    for _ in range(2):
        compact(transcript)
    context.step(background=False)
    assert "unsaved work" in bus.call("agent.get", id="conv-api")["context"]["rotation"]["blocked"]
    assert "A Rotation of conv-api is due but was refused" in inbox("coord-conv")[-1]
    assert context.step(background=False)["rotating"] == []
    assert context.step(time.time() + context.RETRY_SECONDS + 5, background=False)["rotating"] == ["conv-api"]
