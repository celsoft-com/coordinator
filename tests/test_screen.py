from coordinator.screen import approve_target, dialog, keys_to, last_message, typed, above_dialog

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
