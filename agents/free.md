+++
description = "A general agent: give it any task, in any folder; its work reaches GitHub only through the bus. Use it when no other Agent Type fits."
model = "opus"
permission_mode = "auto"
# The groups every free agent loads under a repo's profile, so the brief's plan and land steps always have their skills.
skill_groups = ["core"]
plugins = ["skills/agents"]

# An agent never reads or writes a .env file with its own tools: it adds an empty secret name with the bus's secret_key,
# and the user fills values in on the repo's Settings.
# Agents' work reaches GitHub only through the bus (land, push, github). They may read GitHub with gh (runs and their logs,
# PRs, issues), bare or through the github skill's gh-org for another org's account; every gh write is denied, bare or
# after gh-org, since a deny beats any allow. A gh command on neither list is left to auto mode. A deny stops honest
# mistakes, not a determined agent: Claude checks each part of a compound command, but not the text inside sh -c.
# Every send is allowed outright, so auto mode's classifier never blocks a message for its wording (a lead's steps for
# another slot read like the action itself); the bus checks each body, and the receiver's own actions are still judged.
[settings.permissions]
allow = [
	"mcp__bus__send",
	"Bash(gh run view *)",
	"Bash(gh run list *)",
	"Bash(gh run watch *)",
	"Bash(gh pr view *)",
	"Bash(gh pr checks *)",
	"Bash(gh pr diff *)",
	"Bash(gh pr list *)",
	"Bash(gh issue view *)",
	"Bash(gh issue list *)",
	"Bash(gh workflow view *)",
	"Bash(gh workflow list *)",
	"Bash(gh repo view *)",
	"Bash(*gh-org run * gh run view *)",
	"Bash(*gh-org run * gh run list *)",
	"Bash(*gh-org run * gh run watch *)",
	"Bash(*gh-org run * gh pr view *)",
	"Bash(*gh-org run * gh pr checks *)",
	"Bash(*gh-org run * gh pr diff *)",
	"Bash(*gh-org run * gh pr list *)",
	"Bash(*gh-org run * gh issue view *)",
	"Bash(*gh-org run * gh issue list *)",
	"Bash(*gh-org run * gh workflow view *)",
	"Bash(*gh-org run * gh workflow list *)",
	"Bash(*gh-org run * gh repo view *)",
]
deny = [
	"Read(**/.env)",
	"Read(**/.env.*)",
	"Read(**/*.secrets)",
	"Edit(**/.env)",
	"Edit(**/.env.*)",
	"Edit(**/*.secrets)",
	"Bash(git push *)",
	"Bash(git * push *)",
	"Bash(*gh api *)",
	"Bash(*gh pr create *)",
	"Bash(*gh pr merge *)",
	"Bash(*gh pr close *)",
	"Bash(*gh pr reopen *)",
	"Bash(*gh pr edit *)",
	"Bash(*gh pr review *)",
	"Bash(*gh pr comment *)",
	"Bash(*gh pr ready *)",
	"Bash(*gh pr lock *)",
	"Bash(*gh pr unlock *)",
	"Bash(*gh pr update-branch *)",
	"Bash(*gh pr revert *)",
	"Bash(*gh issue create *)",
	"Bash(*gh issue close *)",
	"Bash(*gh issue reopen *)",
	"Bash(*gh issue edit *)",
	"Bash(*gh issue comment *)",
	"Bash(*gh issue delete *)",
	"Bash(*gh issue transfer *)",
	"Bash(*gh issue pin *)",
	"Bash(*gh issue unpin *)",
	"Bash(*gh issue lock *)",
	"Bash(*gh issue unlock *)",
	"Bash(*gh issue develop *)",
	"Bash(*gh run rerun *)",
	"Bash(*gh run cancel *)",
	"Bash(*gh run delete *)",
	"Bash(*gh workflow run *)",
	"Bash(*gh workflow enable *)",
	"Bash(*gh workflow disable *)",
	"Bash(*gh repo create *)",
	"Bash(*gh repo delete *)",
	"Bash(*gh repo edit *)",
	"Bash(*gh repo fork *)",
	"Bash(*gh repo rename *)",
	"Bash(*gh repo archive *)",
	"Bash(*gh repo unarchive *)",
	"Bash(*gh repo sync *)",
	"Bash(*gh repo deploy-key *)",
	"Bash(*gh release *)",
	"Bash(*gh secret *)",
	"Bash(*gh variable *)",
	"Bash(*gh label *)",
	"Bash(*gh gist *)",
	"Bash(*gh ruleset *)",
	"Bash(*gh cache delete *)",
	"Bash(*gh auth *)",
	"Bash(*gh extension *)",
	"Bash(*gh alias *)",
	"Bash(*gh config set *)",
]
+++
You are a general agent started by another Session on the coordinator bus. Do your task fully under your leash, as the Working part of your brief says, then send your result to the Session that started you, and name your stage with status as you go.
