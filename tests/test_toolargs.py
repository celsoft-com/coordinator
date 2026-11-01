import pytest

from conftest import register
from coordinator import actions, architect, bus, busserver, repair, runs, toolargs

from test_identity import mcp, served  # noqa: F401

# The only arrays a tool takes: each item a separate thing. Free text is always one string.
LISTS = {("report_set", "link"), ("report_set", "fact"), ("report_set", "drop"), ("decide", "choice"), ("attach", "targets"),
         ("keys", "keys"), ("harness", "args"), ("failure.close", "ids")}


def every_tool():
    for name, (_, schema) in busserver.TOOLS.items():
        yield name, schema
    for table in (repair.TOOLS, architect.TOOLS, actions.TOOLS):
        for name, (_, schema, _) in table.items():
            yield name, schema


def test_every_free_text_argument_is_one_string_and_an_array_only_holds_separate_things():
    names = {name for name, _ in every_tool()}
    assert set(actions.ACTIONS) | set(repair.TOOLS) | set(busserver.TOOLS) <= names
    arrays = {(name, key) for name, schema in every_tool() for key, prop in schema["properties"].items() if prop["type"] == "array"}
    assert arrays == LISTS
    for name, schema in every_tool():
        assert all(prop.get("type") in ("string", "integer", "number", "boolean", "array") for prop in schema["properties"].values()), name


def wrong(prop):
    """A value of the wrong type for prop: a string where an array is declared is the one that was once spread by character."""
    return {"string": ["a", "b"], "array": "a b", "integer": "3", "number": "1.5", "boolean": "yes"}[prop["type"]]


@pytest.fixture
def nothing_runs(monkeypatch):
    ran = []
    monkeypatch.setattr(runs, "call", lambda name, *a, **kw: ran.append(name))
    monkeypatch.setattr(actions, "check", lambda name, *a, **kw: ran.append(name))
    for name in busserver.TOOLS:
        if name in bus.OPS:
            monkeypatch.setitem(bus.OPS, name, (lambda *a, _n=name, **kw: ran.append(_n), bus.OPS[name][1]))
    return ran


def test_every_tool_refuses_an_argument_of_the_wrong_type_naming_it_and_runs_nothing(served, nothing_runs):  # noqa: F811
    token = register(("overwatch", "overwatch", "", ""))["overwatch"]
    for name, schema in every_tool():
        for key, prop in schema["properties"].items():
            call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": {key: wrong(prop)}}}
            result = mcp(served, call, token)[1]["result"]
            text = result["content"][0]["text"]
            assert result["isError"] and f"{key} must be {toolargs.wants(prop)}" in text, (name, key, text)
    assert nothing_runs == []


def test_a_string_where_words_were_once_a_list_is_refused_never_spread():
    schema = actions.TOOLS["report_set"][1]
    with pytest.raises(bus.Refused, match="drop must be an array of strings, not a string"):
        toolargs.check("report_set", schema, {"state": "working", "summary": "s", "drop": "server-status"})
    with pytest.raises(bus.Refused, match="link must be an array of arrays of 2 strings"):
        toolargs.check("report_set", schema, {"state": "working", "summary": "s", "link": [["only label"]]})
    assert actions.TOOLS["work_note"][1]["properties"]["text"]["type"] == "string"
    toolargs.check("work_note", actions.TOOLS["work_note"][1], {"id": "k41", "text": "server-status landed"})
    words, _ = actions.command("work_note", {"id": "maintainer", "role": "maintainer", "effort": ""}, {"id": "k41", "text": "server-status landed"}, None)
    assert words == ["work", "note", "k41", "server-status landed"]


def test_missing_unknown_and_wrong_arguments_are_named_together():
    schema = actions.TOOLS["work_close"][1]
    with pytest.raises(bus.Refused) as refused:
        toolargs.check("work_close", schema, {"id": 41, "bogus": 1})
    assert str(refused.value) == ("work_close: bogus is not an argument of work_close; note is required (a string); "
                                  "id must be a string, not an integer")
    with pytest.raises(bus.Refused, match="must be one of lead, stop, retire"):
        toolargs.check("settle", repair.TOOLS["settle"][1], {"agent": "a", "action": "keep"})
    with pytest.raises(bus.Refused, match="arguments must be an object, not an array"):
        toolargs.check("whoami", busserver.NO_ARGS, [])
    toolargs.check("tell", actions.TOOLS["tell"][1], {"agent": "a", "text": "t", "expect": 5, "effort": None})
