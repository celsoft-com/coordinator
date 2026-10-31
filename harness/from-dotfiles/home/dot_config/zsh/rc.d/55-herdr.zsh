# Herdr auto-tracks a space's label to the cwd's basename on every cd, but
# only until the label is set explicitly once - then that tracking is
# permanently disabled. Take over that job ourselves so it keeps tracking,
# using org/repo instead of just the basename.
_herdr_relabel_by_git_remote() {
  [[ -n "$HERDR_ENV" && -n "$HERDR_WORKSPACE_ID" ]] || return
  local url remote_path org repo repo_label label part git_dir common_dir branch
  local -a org_parts
  url=$(git config --get remote.origin.url 2>/dev/null)
  if [[ -n "$url" ]]; then
    remote_path=${url%.git}
    remote_path=${remote_path#*://}
    remote_path=${remote_path#*@}
    remote_path=${remote_path/:/\/}
  else
    # No remote: treat the cwd and its parent as repo and org.
    remote_path=$PWD
  fi
  repo=${remote_path##*/}
  [[ -n "$repo" ]] || return
  org=${remote_path%/*}
  org=${org##*/}
  # Abbreviate the org to the initials of its words, split on any
  # non-alphanumeric: Acme-Apps -> ja, Some_User-Acme -> soj
  org_parts=(${(s:-:)${org//[^[:alnum:]]/-}})
  org=""
  for part in $org_parts; do org+=${part[1]:l}; done
  if [[ -n "$org" ]]; then repo_label="$org/$repo"; else repo_label="$repo"; fi
  label="$repo_label"
  # A linked worktree's git-dir lives under the main checkout's .git/worktrees/,
  # so it diverges from git-common-dir; a main checkout's do not. Every worktree
  # of one repo would otherwise share this exact label - herdr's space view
  # nests them correctly but shows no branch subtitle for a nested child, only
  # for a top-level entry. The org/repo is already visible on the parent row a
  # worktree nests under, so the child's own label is just the branch.
  git_dir=$(git rev-parse --git-dir 2>/dev/null)
  common_dir=$(git rev-parse --git-common-dir 2>/dev/null)
  if [[ -n "$git_dir" && "$git_dir" != "$common_dir" ]]; then
    branch=$(git branch --show-current 2>/dev/null)
    if [[ -n "$branch" ]]; then
      # Branches nest as env/<user>/<ticket-slug>; the slug is the only part
      # that distinguishes one worktree from another, so drop everything
      # before the last "/".
      label="${branch##*/}"
      # The Agents window (`[ui.sidebar.agents]`) is flat and shows `workspace`
      # and `tab` side by side by default - unlike the nested space tree, it
      # has no parent row to inherit org/repo from when workspace is
      # branch-only. Put org/repo on the tab instead of putting it back on the
      # workspace label. Scoped to worktrees only: a main checkout's tabs are
      # real, user-named (edit/git/docker from the popup layout), and its
      # workspace label already carries org/repo - renaming its tab here would
      # clobber a meaningful name for no benefit.
      if [[ -n "$HERDR_TAB_ID" && "$repo_label" != "$_herdr_last_tab_label" ]]; then
        _herdr_last_tab_label="$repo_label"
        # Parenthesized subshell, not a bare `&`: a subshell isn't
        # interactive, so it never prints the "[N] <pid>" / "done" job
        # control chatter a background job gets in the pane's own shell.
        ( herdr tab rename "$HERDR_TAB_ID" "$repo_label" >/dev/null 2>&1 & )
      fi
    fi
  fi
  if [[ "$label" != "$_herdr_last_label" ]]; then
    _herdr_last_label="$label"
    ( herdr workspace rename "$HERDR_WORKSPACE_ID" "$label" >/dev/null 2>&1 & )
  fi
}
# Children inherit HERDR_WORKSPACE_ID and would rename the space to wherever
# they happen to start - Claude Code's `zsh -i` snapshot shells, for one.
# A pane's own top-level shell is always a login shell (`-zsh`), so trust
# that unconditionally too: a pane created from a client whose own shell
# already had this var exported (e.g. `herdr workspace create` run from an
# existing interactive shell) inherits that shell's pid here, which never
# equals our own $$ and would otherwise permanently block relabeling.
if [[ -z $_HERDR_RELABEL_SHELL || $_HERDR_RELABEL_SHELL == $$ || -o login ]]; then
  export _HERDR_RELABEL_SHELL=$$
  chpwd_functions+=(_herdr_relabel_by_git_remote)
  _herdr_relabel_by_git_remote
fi

# A --remote attach uses the *client's* keybindings by default, so binding
# edits on the server look like they do nothing. Pin them to the server's
# config instead.
hr() { herdr --remote "${1:?host}" --remote-keybindings server "${@:2}" }
