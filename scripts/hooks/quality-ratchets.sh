#!/bin/sh
# (#8985) The quick, read-only gates of CI's `quality` job, four at a time. Pull requests do not run that job
# (#7558), so without this a finding costs a merge queue run and parks the PR. A gate belongs here when it takes
# seconds. The push hook runs these; a pull request's cheap gate passes --all for the slower ones and the size budgets,
# which the hook runs on their own (#9619). dogfood-validation compiles real packages and stays in the queue.
#
# Usage: quality-ratchets.sh <main ref> [--all]. Prints the output of the gates that fail and exits 1 if any did.
set -eu

ISSUE_COVERAGE_BASE=$1
VERDICT_ORACLE_BASE=$1
QUALITY_RATCHETS_OUT=$(mktemp -d)
export ISSUE_COVERAGE_BASE VERDICT_ORACLE_BASE QUALITY_RATCHETS_OUT
trap 'rm -rf "$QUALITY_RATCHETS_OUT"' EXIT

# The slow ones first, so that no worker is left with one at the end.
gates="
import-cycles
package-imports
ir-dialect
prepared-closure
done-status-integrity
pushraw
orphaned-scripts
oracle-ratchet
coercion-sites
flat-dir-budget
ir-kind-neutrality
jstag-seam
tracked-ignored
ir-layering
claude-md-paths
issue-spec-coverage
verdict-oracle
"
[ "${2:-}" != "--all" ] || gates="dead-exports issues $gates loc-budget func-budget"

# Pass the gate as $1. BSD xargs limits the size of a command string rewritten with -I.
# shellcheck disable=SC2086 # one gate per word
printf '%s\n' $gates | xargs -P 4 -n 1 sh -c '
  log="$QUALITY_RATCHETS_OUT/$1"
  pnpm run -s "check:$1" > "$log" 2>&1 && exit 0
  { echo "--- check:$1 FAILED"; tail -40 "$log"; } > "$log.failed"
' quality-ratchet || {
  echo "quality-ratchets: could not run all checks" >&2
  exit 1
}

set -- "$QUALITY_RATCHETS_OUT"/*.failed
[ -e "$1" ] || exit 0
cat "$@"
exit 1
