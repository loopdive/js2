#!/usr/bin/env bash
# Runs one list of test262 files again in the current checkout, on a single
# worker. Shared by the re-check (test262-edition-verdict.sh, #7537) and the
# search for the queued PR that lost a test (test262-blame-queue-entry.mjs, #8967).
#
#   scripts/test262-rerun-paths.sh <path-list> <label> [compile-timeout-ms]
#
# Writes benchmarks/results/test262-recheck-<label>-results-<label>.jsonl. The
# environment must be the shards' (target, compiler path, oracle mode, eval
# engine, proposals).
set -euo pipefail
paths=$1 label=$2 compile_timeout=${3:-}
prefix="test262-recheck-$label"

# (#8818) The IR merge job checks out only what a report needs, and a fresh
# worktree has no bundles; a run needs the whole tree and both of them.
if [ ! -f scripts/compiler-bundle.mjs ]; then
  git sparse-checkout disable
  bash scripts/build-test262-bundles.sh
fi
# The queue now checks Temporal too. Match the shard's library and source fallback
# only after building this checkout's bundle, which determines the cache key.
if [ -d .test262-cache/realm-library ] && node scripts/check-test262-realm-library.mjs; then
  export TEST262_REALM_LIBRARY=compiled
fi
# The runner appends to its results file; start from an empty one.
rm -f "benchmarks/results/$prefix-results-$label.jsonl"
status=0
env TEST262_PATH_FILTER_FILE="$paths" TEST262_PATH_FILTER="" TEST262_CHUNK_INDEX=0 TEST262_CHUNK_TOTAL=1 \
  COMPILER_POOL_SIZE=1 TEST262_RESULT_PREFIX="$prefix" RUN_TIMESTAMP="$label" \
  ${compile_timeout:+TEST262_COMPILE_TIMEOUT_MS=$compile_timeout} \
  node node_modules/vitest/dist/cli.js run tests/test262-chunk-dynamic.test.ts --reporter=dot || status=$?
# Vitest exits 1 when a test262 row fails; anything else is a crash.
if [ "$status" -gt 1 ]; then
  echo "::error::the test262 rerun crashed (vitest exit $status)"
  exit "$status"
fi
