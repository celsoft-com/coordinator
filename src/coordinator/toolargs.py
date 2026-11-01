"""Every bus MCP tool call's arguments checked against the tool's declared schema before anything runs.

A mismatch is refused naming the argument and the type it wants, never coerced: a string sent where a list of words
was declared was once spread into one word per character (FAILURES.md, 2026-11-01).
"""
from coordinator.bus import Refused

PYTHON = {"string": str, "boolean": bool, "object": dict, "array": list}


def check(name: str, schema: dict, arguments) -> None:
    """Refuse a tool call whose arguments do not fit its schema, naming each argument that is wrong and what it wants."""
    if not isinstance(arguments, dict):
        raise Refused(f"{name}: arguments must be an object, not {kind(arguments)}")
    props = schema.get("properties", {})
    problems = []
    if schema.get("additionalProperties") is False:
        problems += [f"{key} is not an argument of {name}" for key in sorted(set(arguments) - set(props))]
    problems += [f"{key} is required ({wants(props[key])})" for key in schema.get("required", []) if arguments.get(key) is None]
    problems += [f"{key} must be {wants(props[key])}, not {kind(value)}"
                 for key, value in arguments.items() if key in props and value is not None and not fits(props[key], value)]
    if problems:
        raise Refused(f"{name}: " + "; ".join(problems))


def fits(prop: dict, value) -> bool:
    expected = prop.get("type")
    if expected == "integer":
        ok = isinstance(value, int) and not isinstance(value, bool)
    elif expected == "number":
        ok = isinstance(value, (int, float)) and not isinstance(value, bool)
    elif expected in PYTHON:
        ok = isinstance(value, PYTHON[expected])
    else:
        ok = True
    if ok and "enum" in prop:
        ok = value in prop["enum"]
    if ok and expected == "array":
        ok = (prop.get("minItems", 0) <= len(value) <= prop.get("maxItems", len(value))
              and all(fits(prop.get("items", {}), item) for item in value))
    return ok


def wants(prop: dict) -> str:
    if "enum" in prop:
        return f"one of {', '.join(map(str, prop['enum']))}"
    if prop.get("type") == "array":
        return f"an array of {noun(prop)}"
    expected = prop.get("type", "any value")
    return f"an {expected}" if expected[0] in "aeiou" else f"a {expected}"


def noun(array: dict) -> str:
    """What an array holds, in the plural: strings, or arrays of 2 strings."""
    items = array.get("items", {})
    if items.get("type") != "array":
        return f"{items.get('type', 'value')}s"
    size = f"{items['minItems']} " if items.get("minItems") is not None and items.get("minItems") == items.get("maxItems") else ""
    return f"arrays of {size}{noun(items)}"


def kind(value) -> str:
    if value is None:
        return "null"
    return {bool: "a boolean", int: "an integer", float: "a number", str: "a string", list: "an array", dict: "an object"}.get(type(value), type(value).__name__)
