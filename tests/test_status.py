import json

from coordinator import agents, llm, status, web


def write_transcript(tmp_path, monkeypatch, entries):
    monkeypatch.setattr(agents, "PROJECTS", tmp_path / "projects")
    path = agents.transcript("/w", "s1")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(e) + "\n" for e in entries))
    return path


ENTRIES = [
    {"type": "summary", "summary": "x"},
    {"type": "user", "message": {"content": "Add retries to webhook sends"}},
    {"type": "assistant", "message": {"content": [{"type": "text", "text": "Running the tests."}, {"type": "tool_use", "name": "Bash", "input": {"command": "pytest -n 4", "description": "Run the test suite"}}]}},
]


def test_recent_reads_the_newest_turns_as_short_lines(tmp_path, monkeypatch):
    path = write_transcript(tmp_path, monkeypatch, ENTRIES)
    assert status.recent(path) == "user: Add retries to webhook sends\nassistant: Running the tests.\ntool Bash: Run the test suite"


def test_a_line_is_written_only_when_the_transcript_changes(tmp_path, monkeypatch):
    path = write_transcript(tmp_path, monkeypatch, ENTRIES)
    calls = []
    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(llm, "complete", lambda model, system, user: calls.append(user) or {"content": "Running the webhook retry tests.\n"})
    assert status.refresh("/w", "s1", at=1000) and status.line("s1") == "Running the webhook retry tests"
    assert not status.refresh("/w", "s1", at=5000) and len(calls) == 1
    with path.open("a") as f:
        f.write(json.dumps({"type": "assistant", "message": {"content": "All green."}}) + "\n")
    assert not status.refresh("/w", "s1", at=1030) and len(calls) == 1
    assert status.refresh("/w", "s1", at=1100) and len(calls) == 2


def test_without_a_model_the_line_falls_back_to_the_last_tool(tmp_path, monkeypatch):
    write_transcript(tmp_path, monkeypatch, ENTRIES)
    monkeypatch.setattr(llm, "available", lambda: False)
    status.refresh("/w", "s1", at=1000)
    assert status.line("s1") == "Bash: Run the test suite"


def test_agent_cards_show_the_computed_line_over_a_stale_label(tmp_path, monkeypatch):
    write_transcript(tmp_path, monkeypatch, ENTRIES)
    monkeypatch.setattr(llm, "available", lambda: False)
    status.refresh("/w", "s1", at=1000)
    card = web._agent("conv-pages", {"pane_id": "w2:p3", "session": "s1", "cwd": "/w", "focus": "old label"}, {}, {})
    assert card["doing"] == "Bash: Run the test suite"
    assert web._agent("x", {"pane_id": "w2:p4", "session": "s2", "focus": "old label"}, {}, {})["doing"] == "old label"


def test_an_agent_that_stops_gets_its_line_redone_at_once_with_its_time(tmp_path, monkeypatch):
    path = write_transcript(tmp_path, monkeypatch, ENTRIES)
    lines = iter(["Running the webhook retry tests", "Finished the retry tests; all green", "Starting the docs", "Wrote the docs; waiting for review"])
    calls = []
    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(llm, "complete", lambda model, system, user: calls.append(1) or {"content": next(lines)})
    status.refresh("/w", "s1", at=1000, herdr_status="working")
    with path.open("a") as f:
        f.write(json.dumps({"type": "assistant", "message": {"content": "All green."}}) + "\n")
    assert status.refresh("/w", "s1", at=1010, herdr_status="done")
    seen = status.view("s1")
    assert seen["line"] == "Finished the retry tests; all green" and seen["stopped_at"] and len(calls) == 2
    card = web._agent("conv-pages", {"pane_id": "w2:p3", "session": "s1", "cwd": "/w"}, {}, {})["doing"]
    assert card.startswith("Finished the retry tests; all green (as of ")
    assert not status.refresh("/w", "s1", at=5000, herdr_status="done") and len(calls) == 2
    with path.open("a") as f:
        f.write(json.dumps({"type": "user", "message": {"content": "Now the docs"}}) + "\n")
    status.refresh("/w", "s1", at=6000, herdr_status="working")
    assert status.view("s1").get("stopped_at") is None and status.line("s1") == "Starting the docs"
    status.refresh("/w", "s1", at=6010, herdr_status="idle")
    assert status.view("s1")["stopped_at"] and status.line("s1") == "Wrote the docs; waiting for review"
