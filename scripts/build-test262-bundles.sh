#!/usr/bin/env bash
# The compiler and runtime bundles a test262 run loads. Shared by the runner
# setup of the shards and the re-check in test262-edition-verdict.sh.
set -euo pipefail

pnpm run build:compiler-bundle
./node_modules/.bin/esbuild scripts/runtime-bundle-entry.ts --bundle --platform=node --format=esm \
  --outfile=scripts/runtime-bundle.mjs --external:typescript --external:binaryen \
  --external:typescript7 --external:typescript7/*
