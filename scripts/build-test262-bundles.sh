#!/usr/bin/env bash
# The compiler bundle a test262 run loads. Shared by the runner setup of the
# shards and the re-check in test262-edition-verdict.sh.
set -euo pipefail

pnpm run build:compiler-bundle
