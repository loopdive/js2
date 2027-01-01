#!/usr/bin/env bash
# Build the original C libraries from scripts/node-tests/pin.json with WASI SDK 29.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root="$here/../../.."
work=${1:?pass a work directory}
sdk=${WASI_SDK_PATH:?set WASI_SDK_PATH to WASI SDK 29}
pin=$(node -p "require(process.argv[1]).commit" "$here/../../node-tests/pin.json")
checkout="$root/.node-tests-cache/$pin"
mkdir -p "$work"
source=$(mktemp -d "$work/codecs.XXXXXXXX")
git -C "$checkout" archive "$pin" deps/brotli deps/zstd | tar xf - -C "$source"
brotli="$source/deps/brotli/c"
zstd="$source/deps/zstd/lib"

"$sdk/bin/clang" --target=wasm32-wasip1 -mexec-model=reactor -Oz -DNDEBUG -DBROTLI_ENCODER_CLEANUP_ON_OOM \
  -DZSTD_DISABLE_ASM -DZSTD_LEGACY_SUPPORT=0 -D_WASI_EMULATED_PROCESS_CLOCKS \
  -ffunction-sections -fdata-sections -I"$brotli/include" -I"$zstd" \
  "$here/codecs.c" "$brotli"/{common,enc,dec}/*.c "$zstd"/{common,compress,decompress}/*.c \
  -Wl,--stack-first,-z,stack-size=1048576,--gc-sections,--strip-all \
  -o "$work/codecs.wasm"

out="$root/third_party/node-codecs"
mkdir -p "$out"
cp "$source/deps/brotli/LICENSE" "$out/Brotli.LICENSE"
cp "$source/deps/zstd/LICENSE" "$out/Zstd.LICENSE"
node "$here/pack.mjs" "$work/codecs.wasm"
