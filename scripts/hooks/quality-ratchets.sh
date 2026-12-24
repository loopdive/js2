#!/bin/sh
# (#8985) The quick, read-only gates of CI's `quality` job, four at a time. Pull requests do not run that job
# (#7558), so without this a finding costs a merge queue run and parks the PR. A gate belongs here when it takes
# seconds; dead-exports and dogfood-validation need about a minute and stay in the queue.
#
# Usage: quality-ratchets.sh <main ref>. Prints the output of the gates that fail and exits 1 if any did.
set -eu

ISSUE_COVERAGE_BASE=$1
VERDICT_ORACLE_BASE=$1
QUALITY_RATCHETS_OUT=$(mktemp -d)
export ISSUE_COVERAGE_BASE VERDICT_ORACLE_BASE QUALITY_RATCHETS_OUT
trap 'rm -rf "$QUALITY_RATCHETS_OUT"' EXIT

# The slow ones first, so that no worker is left with one at the end.
xargs -P 4 -I GATE sh -c '
  pnpm run -s check:GATE > "$QUALITY_RATCHETS_OUT/GATE" 2>&1 && exit 0
  { echo "--- check:GATE FAILED"; tail -40 "$QUALITY_RATCHETS_OUT/GATE"; } > "$QUALITY_RATCHETS_OUT/GATE.failed"
' <<'GATES' || true
import-cycles
ir-dialect
experimental-isolation
prepared-closure
done-status-integrity
pushraw
standalone-arms
orphaned-scripts
oracle-ratchet
coercion-sites
flat-dir-budget
ir-kind-neutrality
jstag-seam
ir-adoption
tracked-ignored
ir-layering
claude-md-paths
speculative-rollback
any-box-sites
issue-spec-coverage
verdict-oracle
GATES

set -- "$QUALITY_RATCHETS_OUT"/*.failed
[ -e "$1" ] || exit 0
cat "$@"
exit 1
