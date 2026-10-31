#!/usr/bin/env zsh
# Shared helpers for the layout tasks. Not a task itself (leading underscore).
# DEV_ROOT and the two path helpers below are the sole definition of the repo/worktree
# layout. SKILL.md documents it; every other skill defers to it rather than hardcoding.

[[ -n "${MISE_ORIGINAL_CWD}" ]] && cd "$MISE_ORIGINAL_CWD"

header()  { print -P "\n%B$*%b" >&2; }
success() { print -P "%F{green}✓%f $*" >&2; }
info()    { print -P "%F{cyan}•%f $*" >&2; }
warn()    { print -P "%F{yellow}!%f $*" >&2; }
error()   { print -P "%F{red}✗%f $*" >&2; }
dim()     { print -P "%F{8}$*%f" >&2; }
# Every task's only stdout is its final resolved path, printed with `path`, so a
# caller captures it with $(...) instead of re-deriving repo_path/worktree_path
# itself. Human-readable progress above goes to stderr and is unaffected.
path()    { print "$*"; }

DEV_ROOT="${DEVELOPMENT_ROOT:-$HOME/Development}"

repo_path()     { print "$DEV_ROOT/repos/$1/$2"; }
worktree_path() { print "$DEV_ROOT/worktrees/$3/$1/$2"; }

# Branches may contain slashes (e.g. env/sean/PROJ-7734), which nest as real
# directories. That makes the branch/org boundary unrecoverable from the path,
# so anything reading a worktree back asks git rather than parsing.
branch_of() { git -C "$1" branch --show-current; }

# A caller hands over whatever checkout it happens to be sitting in, which may be
# a linked worktree. Its refs, remotes and worktree list are the main checkout's,
# so resolve to that one and treat the two identically.
main_checkout() {
    local common
    common=$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || return 1
    print "${common:h}"
}

# org/repo comes from origin's URL, never from where the checkout sits on disk:
# that is what lets a clone outside repos/ - a tool's own source directory, say -
# still land its worktrees under its own org/repo with the rest of the set.
# Handles ssh aliases (git@github.com-seanodell:org/repo.git) and https alike.
repo_slug() {
    local url remote_path org repo
    url=$(git -C "$1" config --get remote.origin.url 2>/dev/null)
    if [[ -n "$url" ]]; then
        remote_path=${url%.git}
        remote_path=${remote_path#*://}
        remote_path=${remote_path#*@}
        remote_path=${remote_path/:/\/}
    else
        # No remote to ask: the checkout and its parent stand in for repo and org.
        remote_path=${1:A}
    fi
    repo=${remote_path:t}
    org=${${remote_path:h}:t}
    if [[ -z "$org" || -z "$repo" ]]; then
        error "Cannot determine org/repo for $1"
        dim "  Set a remote: git -C $1 remote add origin git@github.com:<org>/<repo>.git"
        return 1
    fi
    print "$org/$repo"
}

need_git() {
    if ! command -v git &>/dev/null; then
        error "'git' is not on PATH."
        exit 1
    fi
}

require_checkout() {
    if ! git -C "$1" rev-parse --git-dir &>/dev/null; then
        error "Not a git checkout: $1"
        exit 1
    fi
}

# origin/HEAD is only populated by a full clone or an explicit set-head, so ask the
# remote before giving up. Never guess a name: branching a new worktree off the wrong
# base looks like it worked, so an undeterminable default is a hard error the caller
# resolves with the user.
# An explicit base. Prefer the remote ref: a stale local branch of the same name is the
# likelier mistake. Never invent one: an unresolvable base is a hard error, because
# branching off the wrong commit reports success just as loudly as branching off the right
# one.
resolve_base() {
    local dir="$1" base="$2"
    git -C "$dir" show-ref --verify --quiet "refs/remotes/origin/$base" \
        && { print "origin/$base"; return }
    git -C "$dir" show-ref --verify --quiet "refs/heads/$base" \
        && { print "$base"; return }
    error "Base branch '$base' does not exist locally or on origin in $dir"
    dim "  Check the name, or fetch first: git -C $dir fetch origin"
    return 1
}

default_branch() {
    local dir="$1" ref
    ref=$(git -C "$dir" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null) \
        && { print "${ref#refs/remotes/origin/}"; return }
    git -C "$dir" remote set-head origin --auto >/dev/null 2>&1 \
        && ref=$(git -C "$dir" symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null) \
        && { print "${ref#refs/remotes/origin/}"; return }
    error "Cannot determine the default branch of origin in $dir"
    dim "  Set it explicitly: git -C $dir remote set-head origin <branch>"
    return 1
}
