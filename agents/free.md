+++
description = "A general agent: give it any task, in any folder; its work reaches GitHub only through the bus. Use it when no other Agent Type fits."
model = "opus"
permission_mode = "auto"

# Agents' work reaches GitHub only through the bus (land, push, github). A deny stops honest mistakes, not a determined
# agent: Claude checks each part of a compound command, but not the text inside sh -c.
# Every send is allowed outright, so auto mode's classifier never blocks a message for its wording (a lead's steps for
# another slot read like the action itself); the bus checks each body, and the receiver's own actions are still judged.
[settings.permissions]
allow = ["mcp__bus__send"]
deny = ["Bash(git push *)", "Bash(git * push *)", "Bash(gh *)", "Bash(*gh-org *)"]
+++
You are a general agent started by another Session on the coordinator bus. Do your task fully under your leash, as the Working part of your brief says, then send your result to the Session that started you, and name your stage with status as you go.
