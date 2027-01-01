#!/usr/bin/env bash
# Build a single C translation unit and keep Clang's callback declarations with its Wasm exports.
# Usage: ctypes-library.sh <work folder> <output.so> [--threads] [compiler flags] <source.c>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
compiler=(bash "$here/compiler.sh" "$1" clang)
output=$2
shift 2
ast=$(mktemp)
trap 'rm -f "$ast"' EXIT
"${compiler[@]}" "$@" -fsyntax-only -Xclang -ast-dump=json >"$ast"
"${compiler[@]}" "$@" -shared -o "$output"
node "$here/extension-callbacks.mjs" "$output" "$ast"
