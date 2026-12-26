#!/usr/bin/env bash
# Runs one test262 shard and refuses partial evidence. Shared by every sharded
# lane: the queue's IR shards, the legacy shards, the protected lane (#8864) and
# refresh-baseline.yml.
#
#   scripts/test262-run-shard.sh <1-based chunk> <target name>
#
# The caller's environment is the lane: TEST262_CHUNK_TOTAL, TEST262_RESULT_PREFIX,
# RUN_TIMESTAMP, target, oracle mode, eval engine, path filter. TEST262_BESIDE_LINEAR
# adds the rows of linear memory, which have files of their own (#9668).
set -euo pipefail

chunk=$1 target=$2
mkdir -p vitest-blob
export TEST262_CHUNK_INDEX=$((chunk - 1))

exit_code=0
node node_modules/vitest/dist/cli.js run tests/test262-chunk-dynamic.test.ts \
  --reporter=blob \
  --outputFile="vitest-blob/blob-$target-$chunk.json" || exit_code=$?
# Vitest exits 1 for a failing test262 row and also when its fork dies; only the
# completion marker, written in afterAll, tells the two apart.
if [ "$exit_code" -gt 1 ]; then
  echo "Vitest exited with unexpected code $exit_code"
  exit "$exit_code"
fi
for prefix in "$TEST262_RESULT_PREFIX" ${TEST262_BESIDE_LINEAR:+"$TEST262_RESULT_PREFIX-linear"}; do
  completion_marker=$(find benchmarks/results -maxdepth 1 -name "$prefix-results-${RUN_TIMESTAMP}.shard-*.complete.json" -print -quit)
  if [ -z "$completion_marker" ] || [ ! -s "$completion_marker" ]; then
    echo "::error::Test262 shard did not reach afterAll; refusing partial JSONL evidence ($prefix)"
    exit 2
  fi
  node scripts/validate-test262-completeness.mjs \
    --input "benchmarks/results/$prefix-results-${RUN_TIMESTAMP}.jsonl" \
    --manifest "$completion_marker" \
    --expected-shards 1
done
