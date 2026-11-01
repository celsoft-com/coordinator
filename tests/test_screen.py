from coordinator.screen import approve_target, dialog, keys_to, last_message, same, typed, above_dialog

PERMISSION = """\
❯ Run the bash command: echo hi > /tmp/x.txt
⏺ Writing test file to tmp
  ⎿  $ echo hi > /tmp/x.txt
────────────────────────────────────────────
 Bash command
 Tip: auto mode handles these prompts for you — choose "switch to auto mode" below
 Write test file to tmp
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 echo hi > /tmp/x.txt
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and always allow access to /tmp from this project
   3. Yes, and switch to auto mode · auto mode handles these prompts for you
   4. No
 Esc to cancel · Tab to amend
"""

TRUST = """\
 Accessing workspace:

 /some/path

 Quick safety check: Is this a project you created or one you
 trust? (Like your own code, a well-known open source project, or
 work from your team). If not, take a moment to review what's in
 this folder first.

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
"""

QUESTION = """\
❯ Use the AskUserQuestion tool to ask me red or blue.
────────────────────────────────────────────
 ☐ Color
Do you prefer red or blue?
❯ 1. Red
     You prefer red.
  2. Blue
     You prefer blue.
  3. Type something.
────────────────────────────────────────────
  4. Chat about this
Enter to select · ↑/↓ to navigate · Esc to cancel
"""

TYPED = """\
❯ Use the AskUserQuestion tool once to ask me: which color for the logo? Options: Red, Blue. Single select. After I
  answer, reply with only the word I chose.
────────────────────────────────────────────
 ☐ Logo color

Which color for the logo?

  1. Red
     Red logo
  2. Blue
     Blue logo
❯ 3. Green please
────────────────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · ctrl+g to edit in Nvim · Esc to cancel
"""

EXPLAINED = """\
❯ First write a short explanation for me in 4 bullets about the tradeoffs between a red and a blue logo. Then, in the
  same turn, ask me with AskUserQuestion which color to use, options Red and Blue.

⏺ - Red: signals energy, urgency and appetite, so it grabs attention fast.
  - Red risk: it can read as danger or error, and it tires the eye in large areas.
  - Blue: signals trust, calm and competence, which is why tech and finance favor it.
  - Blue risk: it is the most common logo color, so it is harder to stand out.
────────────────────────────────────────────
 ☐ Logo color

Which color for the logo?

❯ 1. Red
     Energetic and attention-grabbing, can read as alarm
  2. Blue
     Trustworthy and calm, common so less distinctive
  3. Type something.
────────────────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
"""

DONE = """\
❯ Run the bash command: echo hi and keep going with a long prompt that
wraps onto a second line.
  Ran 1 shell command
⏺ The command ran and wrote hi.
  Second line of the reply.
✻ Worked for 4s · done 8:41 AM
                                                                          ◐ medium · /effort
────────────────────────────────────────────
❯
────────────────────────────────────────────
  ⏸ manual mode on
"""


def test_permission_dialog():
    d = dialog(PERMISSION)
    assert d["kind"] == "permission"
    assert d["title"] == "Bash command"
    assert d["detail"] == ["Write test file to tmp", "echo hi > /tmp/x.txt"]
    target = approve_target(d)
    assert target["label"] == "Yes"
    assert keys_to(d, target) == ["enter"]


def test_trust_dialog_moves_down_to_yes():
    d = dialog(TRUST)
    assert d["kind"] == "trust"
    assert keys_to(d, approve_target(d)) == ["down", "enter"]


def test_question_dialog():
    d = dialog(QUESTION)
    assert d["kind"] == "question"
    assert d["question"] == "Do you prefer red or blue?"
    assert [o["label"] for o in d["options"]] == ["Red", "Blue", "Type something."]
    assert keys_to(d, d["options"][1]) == ["down", "enter"]


def test_no_dialog_and_last_message():
    assert dialog(DONE) is None
    assert last_message(DONE, 500) == "Ran 1 shell command\n⏺ The command ran and wrote hi.\n  Second line of the reply."
    assert last_message(DONE, 10).startswith("…")


def test_typed_free_text_shows_in_dialog():
    d = dialog(TYPED)
    assert d["kind"] == "question"
    assert d["question"] == "Which color for the logo?"
    assert [o["label"] for o in d["options"]] == ["Red", "Blue", "Green please"]
    assert typed(d, "Green please")
    assert not typed(d, "Purple")
    assert not typed(dialog(QUESTION), "Green please")


def test_above_dialog_returns_agent_message():
    said, complete = above_dialog(EXPLAINED)
    assert complete
    assert said.startswith("⏺ - Red: signals energy")
    assert said.endswith("harder to stand out.")
    assert dialog(EXPLAINED)["question"] == "Which color for the logo?"


def test_above_dialog_flags_scrolled_off_message():
    cut = EXPLAINED[EXPLAINED.index("  - Blue risk"):]
    said, complete = above_dialog(cut)
    assert not complete
    assert above_dialog(PERMISSION)[0].startswith("⏺ Writing test file")


MULTI_FIRST = """\
❯ Use the AskUserQuestion tool once with exactly two questions in the same call. Question 1, header Push: Push the fix-redirect branch to origin now? Options: Yes, push it;
  No, wait. Question 2, header Servers: Stop the two leftover dev servers on ports 3000 and 3001? Options: Stop both; Leave them running. Single select each. After I answer,
  reply with only my answers.
────────────────────────────────────────────
←  ☐ Push  ☐ Servers  ✔ Submit  →
Push the fix-redirect branch to origin now?
❯ 1. Yes, push it
     Push fix-redirect to origin.
  2. No, wait
     Leave the branch unpushed for now.
  3. Type something.
────────────────────────────────────────────
  4. Chat about this
Enter to select · Tab/Arrow keys to navigate · Esc to cancel
"""

MULTI_SECOND = """\
❯ Use the AskUserQuestion tool once with exactly two questions in the same call. Question 1, header Push: Push the fix-redirect branch to origin now? Options: Yes, push it;
  No, wait. Question 2, header Servers: Stop the two leftover dev servers on ports 3000 and 3001? Options: Stop both; Leave them running. Single select each. After I answer,
  reply with only my answers.
────────────────────────────────────────────
←  ☒ Push  ☐ Servers  ✔ Submit  →
Stop the two leftover dev servers on ports 3000 and 3001?
❯ 1. Stop both
     Kill the dev servers on ports 3000 and 3001.
  2. Leave them running
     Keep both dev servers running.
  3. Type something.
────────────────────────────────────────────
  4. Chat about this
Enter to select · Tab/Arrow keys to navigate · Esc to cancel
"""

REVIEW = """\
❯ Use the AskUserQuestion tool once with exactly two questions in the same call. Question 1, header Push: Push the fix-redirect branch to origin now? Options: Yes, push it;
  No, wait. Question 2, header Servers: Stop the two leftover dev servers on ports 3000 and 3001? Options: Stop both; Leave them running. Single select each. After I answer,
  reply with only my answers.
────────────────────────────────────────────
←  ☒ Push  ☒ Servers  ✔ Submit  →
Review your answers
 ● Push the fix-redirect branch to origin now?
   → Yes, push it
 ● Stop the two leftover dev servers on ports 3000 and 3001?
   → Leave them running
Ready to submit your answers?
❯ 1. Submit answers
  2. Cancel
"""


def test_multi_question_dialog_names_every_question_and_the_current_one():
    first, second = dialog(MULTI_FIRST), dialog(MULTI_SECOND)
    assert first["question"] == "Push the fix-redirect branch to origin now?"
    assert (first["questions"], first["answered"], first["current"]) == (["Push", "Servers"], [], "Push")
    assert [o["label"] for o in second["options"]] == ["Stop both", "Leave them running", "Type something."]
    assert (second["answered"], second["current"]) == (["Push"], "Servers")
    assert not same(first, second)
    assert above_dialog(MULTI_FIRST) == ("", True)
    assert dialog(QUESTION).get("questions") is None


def test_review_screen_is_its_own_dialog():
    d = dialog(REVIEW)
    assert d["kind"] == "review"
    assert d["answers"] == [
        {"question": "Push the fix-redirect branch to origin now?", "answer": "Yes, push it"},
        {"question": "Stop the two leftover dev servers on ports 3000 and 3001?", "answer": "Leave them running"},
    ]
    assert [o["label"] for o in d["options"]] == ["Submit answers", "Cancel"]
    assert keys_to(d, d["options"][0]) == ["enter"]
    assert d["current"] is None


SIDE_PANEL = (__import__("pathlib").Path(__file__).parent / "screens" / "side_panel.txt").read_text()


# Diff rows seen in the same agent's side panel moments before the capture above.
DIFF_PANEL = """\
│ 26 -  "Organization is a folder tree and nothing more. A path is a bundle an
│    -d holds everything at or under it: /trip " +
│ 27 -  "holds /trip/items, /trip/images/photo.jpg and /trip/day1/items alike,
│    - and /trip/day1 holds that last one too. " +
│ 28 -  "Pages, collections and assets are all just resources at paths. None o
│    -f them owns or belongs to another, there " +
│ 29 -  "is no owner and no owning page, and nothing is ever unfiled or ungrou
│    -ped: a resource's own path already says " +
│ 30 -  "which bundles hold it, so publishing a page at /trip changes nothing
│    -about what is under /trip. Matching is on " +
│ 31 -  "whole path segments, so /photos does not hold /photos-archive/lessons
│    -. One exception: / is not a bundle, " +
│ 32 -  "because it would hold the entire site. A resource may still sit at /.
│    - What a browser gets at / is the page " +
│ 33 -  "stored at /root, or the site contents, a generated list of every publ
│    -ic page, until one is published there. " +
│
""".splitlines()


def beside_panel(dialog_text: str) -> str:
    return "\n".join(left.ljust(98) + right for left, right in zip(dialog_text.splitlines(), DIFF_PANEL)) + "\n"


def test_side_panel_never_leaks_into_question_or_options():
    from coordinator.screen import strip_panel

    d = dialog(beside_panel(QUESTION))
    assert d["question"] == "Do you prefer red or blue?"
    assert [o["label"] for o in d["options"]] == ["Red", "Blue", "Type something."]
    review = dialog(beside_panel(REVIEW))
    assert review["answers"][0] == {"question": "Push the fix-redirect branch to origin now?", "answer": "Yes, push it"}
    assert [o["label"] for o in review["options"]] == ["Submit answers", "Cancel"]
    assert "│" not in strip_panel(SIDE_PANEL).replace("─", "")
    assert strip_panel(QUESTION) == QUESTION and strip_panel(TRUST) == TRUST


def test_side_panel_capture_reads_only_the_agent_side():
    said = last_message(SIDE_PANEL, 20000)
    assert said.startswith("⏺ I've hit two platform gaps")
    assert "/trip" not in said and "import" not in said


WRAPPED_SECOND = (__import__("pathlib").Path(__file__).parent / "screens" / "wrapped_second_question.txt").read_text()
WRAPPED_REVIEW = (__import__("pathlib").Path(__file__).parent / "screens" / "wrapped_review.txt").read_text()


def test_wrapped_question_reads_whole_and_without_its_bar():
    d = dialog(WRAPPED_SECOND)
    assert d["question"] == "Add a JSONPath query to the demo app in this PR, as the rule that the demo uses every feature asks?"
    assert (d["answered"], d["current"]) == (["Push"], "Demo")
    assert [o["label"] for o in d["options"]] == ["Add to demo (Recommended)", "Skip for now", "Type something."]


def test_review_keeps_free_text_on_its_own_question():
    d = dialog(WRAPPED_REVIEW)
    assert d["answers"] == [
        {"question": "Push these 2 commits to origin/feat/files-jsonpath and open the PR into main?",
         "answer": "Not yet: first add query to the demo app as the repo rule requires, in this branch, then ask again."},
        {"question": "Add a JSONPath query to the demo app in this PR, as the rule that the demo uses every feature asks?",
         "answer": "Add to demo (Recommended)"},
    ]
    assert [o["label"] for o in d["options"]] == ["Submit answers", "Cancel"]


EXIT_DIALOG = (__import__("pathlib").Path(__file__).parent / "screens" / "exit_dialog.txt").read_text()


def test_the_exit_dialog_over_running_monitors_is_parsed_and_stop_tasks_is_one_enter():
    # Captured from the Overwatcher's pane at 06:06 on 2026-11-01, when /exit met two running Monitors.
    from coordinator.screen import STOP_TASKS
    d = dialog(EXIT_DIALOG)
    assert d["kind"] == "exit" and d["detail"] == ["monitor · Web Page server events", "monitor · Coordinator and Maintainer events"]
    assert [o["label"] for o in d["options"]] == [STOP_TASKS, "Move to background and exit", "Stay"]
    assert keys_to(d, d["options"][0]) == ["enter"]
    moved = EXIT_DIALOG.replace("❯ 1. Exit", "  1. Exit").replace("  3. Stay", "❯ 3. Stay")
    assert keys_to(dialog(moved), d["options"][0]) == ["up", "up", "enter"]
    assert dialog(EXIT_DIALOG.replace("Enter to confirm", "")) is None
