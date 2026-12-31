#!/usr/bin/env bash
# Compiles QuickJS into src/stdlib/generated/quickjs-engine.ts (README.md). Usage: build.sh <work folder>
set -euo pipefail
QUICKJS=954dc53628e36891f93c359aa60895c2ae3dac6b # quickjs-ng 0.16.1
SDK=29
here=$(cd "$(dirname "$0")" && pwd)
out=$here/../../third_party/quickjs
work=$(realpath -m "$1")
source=$work/quickjs-$QUICKJS
sdk=$work/wasi-sdk
mkdir -p "$sdk" "$out"

if [ ! -e "$source/quickjs.c" ]; then
  mkdir -p "$source"
  curl -fsSL "https://codeload.github.com/quickjs-ng/quickjs/tar.gz/$QUICKJS" | tar xz --strip-components=1 -C "$source"
  patch -d "$source" -p1 <"$here/quickjs.patch"
fi
if [ ! -e "$sdk/bin/clang" ]; then
  curl -fsSL "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$SDK/wasi-sdk-$SDK.0-$(uname -m)-linux.tar.gz" |
    tar xz --strip-components=1 -C "$sdk"
fi

# The compiler takes all of it into a program (src/compiler/joined-engine.ts), which may use the first 64 KB of the memory
# for itself: they are the end of a stack that the engine leaves unused.
"$sdk/bin/clang" --target=wasm32-wasip1 -mexec-model=reactor -Oz -DNDEBUG -D_GNU_SOURCE \
  -ffunction-sections -fdata-sections -w -I"$source" \
  "$here/engine.c" "$source"/{quickjs,dtoa,libregexp,libunicode}.c \
  -Wl,--gc-sections,--allow-multiple-definition,--stack-first,-z,stack-size=589824,--strip-all \
  -o "$work/quickjs.wasm"
"$here/../../node_modules/.bin/wasm-opt" -Oz --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext \
  --enable-mutable-globals "$work/quickjs.wasm" -o "$work/quickjs-small.wasm"
node "$here/write-engine.mjs" "$work/quickjs-small.wasm"
cp "$source/LICENSE" "$out/LICENSE"
ls -l "$work/quickjs-small.wasm"
