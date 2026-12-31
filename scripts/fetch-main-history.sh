#!/usr/bin/env bash
# Gives a shallow CI checkout the history between main and HEAD, without file contents (#7563).
#
# A depth counts generations, and each merge on main brings in the commits of its branch: 200 generations were 16,000
# commits and 90 s (#10689). HEAD leaves main a few commits back, so 20 generations nearly always hold that place
# (`--deepen` then moves the limit of main too).
# If they do not, fetch 200: the change-scoped checks must never compare with an older place.
#
#   fetch-main-history.sh <commit that HEAD was fetched as>
set -euo pipefail

fetch_history() {
  local output rc=0
  local -a fetch=(git fetch --no-tags --filter=blob:none "$@")
  output=$("${fetch[@]}" 2>&1) || rc=$?
  printf '%s\n' "$output"
  if ((rc != 0)) && [[ "$output" == *"bad pack header"* || "$output" == *"early EOF"* ]]; then
    echo "::warning::Git transfer interrupted. Retrying once."
    sleep 3
    "${fetch[@]}"
  else
    return "$rc"
  fi
}

# With missing history the newest common commit can be hidden behind an older one, which a merged branch still shows.
# The place where HEAD left main lies on the first-parent line of both.
holds_fork() {
  local fork
  fork=$(git merge-base origin/main HEAD) || return 1
  [[ $'\n'$(git rev-list --first-parent HEAD)$'\n' == *$'\n'"$fork"$'\n'* ]] &&
    [[ $'\n'$(git rev-list --first-parent origin/main)$'\n' == *$'\n'"$fork"$'\n'* ]]
}

for depth in 20 200; do
  fetch_history --depth="$depth" origin +refs/heads/main:refs/remotes/origin/main
  fetch_history --deepen="$depth" origin "$1"
  if holds_fork; then exit; fi
  echo "The place where HEAD left main is not within $depth generations."
done
