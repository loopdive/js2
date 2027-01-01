#!/usr/bin/env bash
# test262-paths-match.sh — does any of the changed paths on stdin (one per line)
# affect test262 conformance? Prints "true" or "false"; always exits 0.
#
# This is the single source of truth for that question. It MUST stay in sync with
# the `&test262-paths` allowlist in .github/workflows/test262-sharded.yml (the
# pull_request paths filter); tests/issue-3934.test.ts compares the two.
#
# Used by the `changes` job in test262-sharded.yml to gate the merge_group shard
# matrix: GitHub's merge_group event has no native `paths:` filter, so we diff
# base_sha..head_sha ourselves and pipe the file list through here.
#
# Fail-safe: an EMPTY input prints "false", so the CALLER must answer "true" by
# itself when the diff failed or its base is unknown.

set -euo pipefail

# `*` spans slashes in a bash `case`: `src/*` is everything under src/.
is_test262_path() {
  case "$1" in
    # The build environment.
    .github/actions/setup-node-pnpm/action.yml | scripts/node/prune-node-modules.mjs) ;;
    .github/actions/test262-runner-setup/action.yml | .github/workflows/test262-sharded.yml) ;;
    package.json | pnpm-lock.yaml | tsconfig.json | scripts/tsconfig.json | vitest.config.ts) ;;
    # The compiler: what is still in src/, and the packages of the repository (#10820).
    src/* | packages/*) ;;
    # The runner: what compiles and judges a row, and which rows a shard gets.
    scripts/build-test262-bundles.sh | scripts/compiler-bundle-entry.ts | scripts/compiler-pool.ts) ;;
    scripts/test262-worker.mjs | scripts/test262-row.mjs | scripts/test262-lane.mjs) ;;
    scripts/test262-prepared-request.mjs | scripts/test262-runtime-verdict.mjs | scripts/negative-verdict.mjs) ;;
    scripts/test262-native-drain.mjs | scripts/lib/wasm-exn-render.mjs | scripts/test262-concurrency.mjs) ;;
    # (#8908) The libraries the worker hands to the prepared IR path.
    scripts/test262-realm-library.mjs | scripts/test262-whole-library.mjs | scripts/lib/temporal-library.mjs) ;;
    tests/test262-chunk-dynamic.test.ts | tests/test262-runner.ts | tests/test262-original-harness.ts) ;;
    tests/test262-iterator-binding.mjs | tests/test262-module-goal.mjs) ;;
    tests/test262-categories.ts | tests/test262-shared.ts | tests/test262-recorder.ts | tests/test262-scope-classification.test.ts) ;;
    # (#1953) A weight refresh moves tests between shards, so the full matrix validates it.
    tests/test262-slow-tests*.json) ;;
    # The measurement: its scope (#7551), its verdict and timeout rule (#7537), its report.
    scripts/test262-edition-scope.ts | scripts/test262-current-edition.json) ;;
    scripts/test262-edition-reclassified.json | scripts/test262-edition-verdict.sh) ;;
    scripts/test262-rerun-paths.sh | scripts/test262-run-shard.sh | scripts/test262-blame-queue-entry.mjs) ;;
    scripts/test262-evergreen.ts | scripts/test262-post-merge-alarm.mjs) ;;
    scripts/validate-test262-completeness.mjs | scripts/diff-test262.ts | scripts/generate-editions.ts) ;;
    scripts/build-test262-report.mjs | scripts/lib/test262-timeout-watch.mjs) ;;
    scripts/lib/gh-api-retry.mjs | scripts/lib/regression-annotation.mjs) ;;
    # What decides whether the lane runs is validated by a run.
    scripts/test262-paths-match.sh | scripts/manifest-version-only.mjs) ;;
    *) return 1 ;;
  esac
}

result="false"
while IFS= read -r line || [ -n "$line" ]; do
  if is_test262_path "${line%$'\r'}"; then
    result="true"
    break
  fi
done
printf '%s\n' "$result"
