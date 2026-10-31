#!/bin/sh
# Refuse any Bash command that would put a credential on screen.
#
# **This exists because the rule alone failed.** Two credentials were leaked into a transcript in
# one session: once by `cat .env.secrets`, once by `netlify env:list --json`, both while merely
# verifying work that had already succeeded. An instruction not to do that is advice; this is a
# gate. It runs as a PreToolUse hook and denies before the command executes.
#
# **Deny, never warn.** A warning is another thing to read past.
set -u

INPUT="$(cat)"

# The command, pulled out without needing jq — python3 is always present on macOS.
COMMAND="$(printf '%s' "$INPUT" | python3 -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    print("")
    sys.exit()
if d.get("tool_name") != "Bash":
    print("")
    sys.exit()
print(d.get("tool_input", {}).get("command", ""))
' 2>/dev/null)"

[ -n "$COMMAND" ] || { printf '{}\n'; exit 0; }

deny() {
	python3 -c '
import json, sys
print(json.dumps({
    "hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "deny",
        "permissionDecisionReason": sys.argv[1],
    }
}))' "$1"
	exit 0
}

# **Any mention of a dotenv path.** Not just `cat`: `grep`, `sed`, `awk`, `xxd`, `od`, `strings`,
# `base64`, a heredoc, a pipe into anything — enumerating readers is a game that is lost by
# default, so the file is what is guarded, whatever is pointed at it. Writing to one is caught
# too, which is the right trade: a redirect and a read differ by one character.
case "$COMMAND" in
	*.env|*.env\ *|*.env.*|*.envrc*|*/.env*|*.secrets*|*id_rsa*|*id_ed25519*|*.pem*|*.p12*|*.pfx*)
		deny 'Blocked: this command names a dotenv or key file, and reading one puts a live credential in the transcript. Two were leaked that way. If you need to know whether a variable is set, test it without printing: [ -n "${VAR:-}" ] && echo set. To change one, use a tool that takes the value without echoing it.'
		;;
esac

# **Commands that print secrets by design.** These are the second half of the same lesson:
# `netlify env:list --json` returns plaintext for anything not marked secret.
case "$COMMAND" in
	*"env:list"*--json*|*"env:get"*|*"gh auth token"*|*"--show-token"*|*"chezmoi"*"data"*)
		deny 'Blocked: this command prints credential values. `netlify env:list --json` returns plaintext for every variable not marked secret. Use the table form, which masks values, and match on the name only.'
		;;
	printenv|printenv\ *|env|env\ *)
		# `env VAR=x cmd` sets one and prints nothing; a bare dump prints everything.
		case "$COMMAND" in
			env\ *=*) : ;;
			*) deny 'Blocked: dumping the environment prints every credential in it. Test one variable without printing its value instead.' ;;
		esac
		;;
esac

printf '{}\n'
