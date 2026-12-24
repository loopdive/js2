#!/usr/bin/env bash
# Runs one test262 shard and refuses partial evidence. Shared by every sharded
# lane: the queue's IR shards, the legacy shards, the protected lane (#8864) and
# refresh-baseline.yml.
#
#   scripts/test262-run-shard.sh <1-based chunk> <target name>
#
# The caller's environment is the lane: TEST262_CHUNK_TOTAL, TEST262_RESULT_PREFIX,
# RUN_TIMESTAMP, target, oracle mode, eval engine, path filter.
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
completion_marker=$(find benchmarks/results -maxdepth 1 -name "${TEST262_RESULT_PREFIX}-results-${RUN_TIMESTAMP}.shard-*.complete.json" -print -quit)
if [ -z "$completion_marker" ] || [ ! -s "$completion_marker" ]; then
  echo "::error::Test262 shard did not reach afterAll; refusing partial JSONL evidence"
  exit 2
fi
node scripts/validate-test262-completeness.mjs \
  --input "benchmarks/results/${TEST262_RESULT_PREFIX}-results-${RUN_TIMESTAMP}.jsonl" \
  --manifest "$completion_marker" \
  --expected-shards 1
