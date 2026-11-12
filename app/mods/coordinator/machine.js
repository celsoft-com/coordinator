// Every command the mod runs on a machine goes through here, run as the user
// runs it: in their own login shell, interactive, as Herdr starts a terminal
// ($SHELL -lic), so their startup files (.zprofile, .zshrc, .bashrc) set PATH
// and the rest. The script itself is plain sh. Whatever the startup files print
// comes before a marker and is dropped, so it never mixes into what's read.

import { exec } from "herdr";

const MARK = "\u001e";

// The user's shell when it takes sh's -lic (zsh, bash, ksh, sh, dash), else sh.
const WRAP = `s="\${SHELL:-/bin/sh}"; case "\${s##*/}" in zsh|bash|ksh|sh|dash) ;; *) s=/bin/sh;; esac
exec "$s" -lic 'printf "\\036"; exec /bin/sh -c "$0" sh "$@"' "$@"`;

// { code, stdout, stderr } of an sh script run with args on a machine (null: this computer).
export async function sh(machine, script, args = [], { timeout = 30000 } = {}) {
  const r = await exec("sh", ["-c", WRAP, "sh", script, ...args], { on: machine, timeout });
  const at = r.stdout.indexOf(MARK);
  return { ...r, stdout: at >= 0 ? r.stdout.slice(at + 1) : r.stdout };
}
