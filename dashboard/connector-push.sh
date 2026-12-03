#!/bin/bash -p
# The one command a Create with agent turn runs OUTSIDE its sandbox (#167):
# push the chat's branch from its clone and open the PR from it.
#
#   dashboard/connector-push.sh <clone> <branch>
#
# It trusts nothing in the clone. The agent can write the clone's git dir
# (`.git/config`, `.git/commondir`, hooks, or a whole new `.git`), and any
# git command that READS that dir as its own repository would run what the
# agent put there (core.sshCommand, core.hooksPath, core.fsmonitor, a
# `!cmd` credential helper) outside the sandbox. So this script never runs
# git in the clone or the cwd: it copies the branch into a fresh bare repo
# under a private temp dir and pushes and opens the PR from there.
#
# Trusted: this script and the harness it sits in (`createSandboxSettings`
# denies every write to the harness), and the host's own global git and gh
# config.
#
# `-p` on the shebang: bash ignores BASH_ENV and ENV, which the turn's
# environment could carry.
set -euo pipefail
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY \
  GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT

die() {
  echo "connector-push: $2" >&2
  exit "$1"
}

[[ $# -eq 2 ]] || die 2 "usage: connector-push.sh <clone> <branch>"
clone=$1
branch=$2
[[ $branch =~ ^connector/[a-z0-9-]+$ ]] || die 2 "refusing branch '$branch': not connector/<slug>"
[[ $clone == /* && -d $clone ]] || die 2 "refusing clone '$clone': not an absolute directory"

harness=$(cd "$(dirname "$0")/.." && pwd -P)
# Never the cwd: the turn's shell may sit in a directory holding its own `.git`.
cd /
# The URL as configured, not `remote get-url`'s: that applies the host's
# `url.*.insteadOf` rewrites, and the push applies them anyway.
origin=$(git -C "$harness" config --get remote.origin.url) || die 2 "the harness at $harness has no origin"
if [[ $origin =~ github\.com[:/]([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)$ ]]; then
  owner_repo="${BASH_REMATCH[1]}/${BASH_REMATCH[2]%.git}"
else
  die 2 "the harness's origin is not a GitHub repository: $origin"
fi

# An explicit template: `mktemp -d` alone follows TMPDIR, which the turn
# points into its sandbox-writable temp dir.
work=$(mktemp -d /tmp/ralph-connector-push.XXXXXX)
trap 'rm -rf "$work"' EXIT
repo="$work/repo.git"
bare() { git -C "$repo" -c core.hooksPath=/dev/null "$@"; }

git init --quiet --bare "$repo"
bare fetch --quiet --no-tags "$harness" refs/remotes/origin/main:refs/heads/base
# Fetching FROM the untrusted clone runs `git upload-pack` in it, which git
# documents as safe to run against an untrusted repository: its one
# command-running key, `uploadpack.packObjectsHook`, is honoured only from
# protected (system, global, command-line) config, never the repository's.
bare fetch --quiet --no-tags "$clone" "refs/heads/$branch:refs/heads/$branch"

# The whole list, then its first line: `| head -n1` under pipefail fails on
# rev-list's SIGPIPE when the branch has many commits.
first=$(bare rev-list --reverse "base..refs/heads/$branch")
first=${first%%$'\n'*}
[[ -n $first ]] || die 1 "nothing to push: $branch has no commit beyond main"
# What `gh pr create --fill-first` did: the first commit's subject and body.
title=$(bare log -1 --format=%s "$first")
body=$(bare log -1 --format=%b "$first")

# No force: a branch already on the remote is only fast-forwarded.
bare push --quiet "$origin" "refs/heads/$branch:refs/heads/$branch"
# `$work` holds no worktree, so gh reads no git from the clone or the cwd.
(cd "$work" && gh pr create --repo "$owner_repo" --base main --head "$branch" --title "$title" --body "$body")
