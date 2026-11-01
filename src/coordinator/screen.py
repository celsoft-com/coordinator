import re
from collections import Counter

OPTION = re.compile(r"^\s*(❯)?\s*(?:(\d+)\.\s+)?(\S.*?)\s*(✔)?\s*$")
RULE = re.compile(r"^[─╌]{10,}")
TAB = re.compile(r"([☐☒])\s+(.+?)(?=\s{2,}|$)")
UNSAFE = ("always", "don't ask", "switch to", "and allow")
# Claude's exit Dialog while background work (Monitors, shells) runs; ending a Session always takes this option.
STOP_TASKS = "Exit and stop tasks"


def strip_panel(text: str) -> str:
    # A side panel (a diff, say) sits right of a │ border in one column on most rows; drop it so it never leaks into questions or options.
    rows = text.splitlines()
    borders = Counter(i for row in rows for i, ch in enumerate(row) if ch == "│" and i >= 20)
    if not borders:
        return text
    col, count = borders.most_common(1)[0]
    if count < max(5, sum(1 for row in rows if row.strip()) // 2):
        return text
    return "\n".join(row[:col].rstrip() if len(row) > col and row[col] == "│" else row for row in rows)


def lines(text: str) -> list[str]:
    return [line.rstrip() for line in strip_panel(text).splitlines() if line.strip()]


def _options(rows: list[str], numbered: bool) -> list[dict]:
    opts = []
    for i, row in enumerate(rows):
        m = OPTION.match(row)
        if not m or (numbered and not m[2]):
            continue
        opts.append({"n": int(m[2]) if m[2] else len(opts) + 1, "label": m[3], "cursor": bool(m[1]), "row": i})
    return opts


def _tabs(rows: list[str]) -> dict:
    row = next((r for r in rows if r.lstrip().startswith("←") and r.rstrip().endswith("→")), None)
    tabs = TAB.findall(row[:row.rindex("→")]) if row else []
    if not tabs:
        return {}
    names = [name for _, name in tabs]
    answered = [name for mark, name in tabs if mark == "☒"]
    return {"questions": names, "answered": answered, "current": next((n for n in names if n not in answered), None)}


def _unbar(row: str) -> str:
    # Claude marks a wrapped question with a │ bar down its left edge.
    stripped = row.lstrip()
    return stripped[1:] if stripped.startswith("│") else row


def plain(label: str) -> str:
    return re.sub(r"\s*\(Recommended\)\s*$", "", label).strip().lower()


def dialog(text: str) -> dict | None:
    rows = [_unbar(r) for r in lines(text)]
    joined = "\n".join(rows)
    if exit_rows := _exit(rows):
        tasks = [r.strip() for r in exit_rows if not OPTION.match(r)[2] and not r.strip().startswith(("The following", "Enter to confirm"))]
        return {"kind": "exit", "title": "Background work is running", "detail": tasks, "options": _options(exit_rows, numbered=True)}
    if "Review your answers" in joined and "Submit answers" in joined:
        start = next(i for i, r in enumerate(rows) if "Review your answers" in r)
        ask = next((i for i in range(start, len(rows)) if "Ready to submit" in rows[i]), start)
        answers, field = [], "question"
        for row in (r.strip() for r in rows[start + 1:ask]):
            if row.startswith("●"):
                answers.append({"question": row[1:].strip(), "answer": ""})
                field = "question"
            elif row.startswith("→") and answers:
                answers[-1]["answer"], field = row[1:].strip(), "answer"
            elif answers:
                answers[-1][field] += " " + row
        return {"kind": "review", "title": "Review your answers", "answers": answers, "options": _options(rows[ask + 1:], numbered=True), **_tabs(rows)}
    if "trust this folder" in joined:
        opts = [o for o in _options(rows, numbered=False) if o["label"] in ("No, exit", "Yes, I trust this folder")]
        return {"kind": "trust", "title": "trust folder", "options": opts}
    if "Do you want to" in joined:
        start = max((i for i, r in enumerate(rows) if r.startswith("─")), default=-1)
        body = rows[start + 1:]
        ask = next(i for i, r in enumerate(body) if "Do you want to" in r)
        detail = [r.strip() for r in body[1:ask] if not RULE.match(r.strip()) and not r.strip().startswith("Tip:")]
        return {"kind": "permission", "title": body[0].strip(), "detail": detail, "options": _options(body[ask + 1:], numbered=True)}
    if "Enter to select" in joined:
        opts = _options(rows, numbered=True)
        if not opts:
            return None
        first = opts[0]["row"]
        above = []
        for row in (rows[i].strip() for i in range(first - 1, -1, -1)):
            if row.startswith(("☐", "☒", "←")) or RULE.match(row):
                break
            above.insert(0, row)
        question = " ".join(above)
        return {"kind": "question", "question": question, "options": [o for o in opts if o["label"] != "Chat about this"], **_tabs(rows)}
    return None


# Claude's usage-limit screen (2026-11-01, every Session 09:12 to 09:50 UTC): the account is out of usage until the reset,
# so the Session does nothing until then. Only the bottom of the screen counts, where Claude shows it while it waits, so a
# limit long past that has scrolled up never reads as current.
LIMIT_ROWS = 10
LIMIT_HIT = re.compile(r"You've hit your (.+?) limit(?:\s*·\s*resets\s+(.+))?")
LIMIT_WAIT = re.compile(r"Usage limit reached(?:\s*·\s*continuing automatically at\s+(.+))?")


def usage_limit(text: str) -> dict | None:
    """The usage limit holding this Session, with its reset time when the screen shows one, else None."""
    rows = [r.strip() for r in lines(text)[-LIMIT_ROWS:]]
    hit = next((m for r in rows if (m := LIMIT_HIT.search(r))), None)
    wait = next((m for r in rows if (m := LIMIT_WAIT.search(r))), None)
    if not hit and not wait:
        return None
    resets = (hit and hit[2]) or (wait and wait[1])
    return {"limit": hit[1] if hit else "usage", **({"resets": resets.strip()} if resets else {})}


def _exit(rows: list[str]) -> list[str] | None:
    start = next((i for i in range(len(rows) - 1, -1, -1) if rows[i].strip() == "Background work is running"), None)
    if start is None:
        return None
    body = rows[start + 1:]
    if not any(r.strip().startswith("Enter to confirm") for r in body) or not any(STOP_TASKS in r for r in body):
        return None
    return body


def above_dialog(text: str) -> tuple[str, bool]:
    rows = lines(text)
    mark = next((i for i, r in enumerate(rows) if "☐" in r or "☒" in r or "Do you want to" in r), None)
    if mark is None:
        return "", True
    top = max((i for i in range(mark) if rows[i].startswith("─")), default=0)
    above = rows[:top]
    complete = any(r.startswith("❯ ") and r[2:].strip() for r in above)
    return last_message("\n".join(above), 20000), complete


def approve_target(d: dict) -> dict:
    if d["kind"] == "trust":
        return next(o for o in d["options"] if o["label"].startswith("Yes"))
    return next(o for o in d["options"] if o["label"].startswith("Yes") and not any(u in o["label"] for u in UNSAFE))


def typed(d: dict, text: str) -> bool:
    cursor = next((o for o in d["options"] if o["cursor"]), None)
    if not cursor or cursor["label"].startswith("Type something"):
        return False
    return " ".join(text.split()).startswith(cursor["label"][:20])


def same(a: dict | None, b: dict | None) -> bool:
    key = lambda d: d and (d["kind"], d.get("question") or d.get("title"), tuple(d.get("answered", [])))
    return key(a) == key(b)


def keys_to(d: dict, target: dict) -> list[str]:
    cursor = next((o for o in d["options"] if o["cursor"]), d["options"][0])
    idx = {o["n"]: i for i, o in enumerate(d["options"])}
    steps = idx[target["n"]] - idx[cursor["n"]]
    return ["down"] * steps + ["up"] * -steps + ["enter"]


def last_message(text: str, limit: int) -> str:
    rows = lines(text)
    prompts = [i for i, r in enumerate(rows) if r.startswith("❯ ") and r[2:].strip()]
    start = prompts[-1] + 1 if prompts else 0
    start = next((i for i in range(start, len(rows)) if rows[i].startswith(("⏺", "  ⎿", "  Ran", "  Read"))), start if not prompts else len(rows))
    end = next((i for i in range(start, len(rows)) if rows[i].startswith("─")), len(rows))
    body = [r for r in rows[start:end] if not r.startswith("✻") and len(r) - len(r.lstrip()) < 40]
    msg = "\n".join(body).strip()
    return msg if len(msg) <= limit else "…" + msg[-limit:]
