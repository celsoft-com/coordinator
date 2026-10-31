#!/bin/sh
# Re-inject the STYLE.md beside this hooks directory (harness/claude/STYLE.md in the coordinator
# repo) so the style rules survive a long session. It is found from this script's own location,
# never from ~/.claude.
#
# **The rules get forgotten two ways.** Compaction summarizes them away, and even
# uncompacted they sit thousands of tokens behind the turn being answered. Only
# UserPromptSubmit and SessionStart stdout lands in model context, so this is the
# only place the rules can be re-stated where the harness, not Claude, decides.
#
# **Throttled on purpose.** An injection stays in the transcript, so firing every
# turn costs quadratically: ~102k tokens over 50 turns versus ~1.2k at every 10th.

# Turns between reminders. Lower it if the rules still drift.
EVERY=10

set -u

style="$(cd "$(dirname "$0")/.." && pwd)/STYLE.md"
input=$(cat 2>/dev/null) || input=''

[ -f "$style" ] || exit 0

if [ "${1:-}" = session ]; then
  cat "$style"
  exit 0
fi

session_id=$(printf '%s' "$input" | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
[ -n "$session_id" ] || exit 0

state_dir="${TMPDIR:-/tmp}/claude-style-reminder"
mkdir -p "$state_dir" 2>/dev/null || exit 0
counter_file="$state_dir/$(printf '%s' "$session_id" | tr -c 'A-Za-z0-9._-' '_')"

count=$(cat "$counter_file" 2>/dev/null || echo 0)
case "$count" in ''|*[!0-9]*) count=0 ;; esac
count=$((count + 1))
printf '%s\n' "$count" >"$counter_file"

[ $((count % EVERY)) -eq 0 ] && cat "$style"
exit 0
