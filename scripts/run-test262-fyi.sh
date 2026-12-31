#!/bin/bash
# Refuse a target or compiler path that is gone before the package entrypoint builds the compiler bundle.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPILER_PATH="${TEST262_COMPILER_PATH:-ir}"
TARGET="standalone"
next=""
for arg in "$@"; do
  if [ "$next" = "path" ]; then COMPILER_PATH="$arg"; next=""; continue; fi
  if [ "$next" = "target" ]; then TARGET="$arg"; next=""; continue; fi
  case "$arg" in
    --compiler-path) next="path" ;;
    --compiler-path=*) COMPILER_PATH="${arg#--compiler-path=}" ;;
    --target) next="target" ;;
  esac
done
if [ -n "$next" ]; then echo "Missing value for $next" >&2; exit 2; fi
case "$TARGET" in
  standalone|wasi) ;;
  gc) echo "--target gc needs the JS host mode, which left main with #8057; use standalone or wasi, or branch js-host-mode." >&2; exit 2 ;;
  *) echo "Target must be standalone or wasi" >&2; exit 2 ;;
esac
case "$COMPILER_PATH" in
  ir) ;;
  legacy) echo "The old AST-to-Wasm compiler is gone (#8896); the only compiler path is ir" >&2; exit 2 ;;
  *) echo "Compiler path must be ir" >&2; exit 2 ;;
esac
cd "$ROOT"
if [ "${TEST262_FYI_SMOKE:-}" != "1" ]; then node scripts/test262-fyi-runtime.mjs; fi
pnpm run build:compiler-bundle
if [ "${TEST262_FYI_SMOKE:-}" = "1" ]; then
  exec node scripts/run-test262-fyi.mjs --non-authoritative-smoke "$@"
fi
exec node scripts/run-test262-fyi.mjs "$@"
