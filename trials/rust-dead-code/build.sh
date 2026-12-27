#!/bin/sh
# Builds every variant into $OUT. usage: OUT=<dir> sh build.sh
set -e
cd "$(dirname "$0")/core"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$OUT/target}"
wasm() { # name, target, RUSTFLAGS, profile, further cargo arguments
  name=$1 target=$2 flags=$3; shift 3
  profile=${1:-release} features=$2
  RUSTFLAGS="$flags" cargo build -q --lib --target "$target" --profile "$profile" $features
  cp "$CARGO_TARGET_DIR/$target/$profile/js2_dead_code.wasm" "$OUT/$name.wasm"
}
heap="-C link-arg=--export=__heap_base -C link-arg=--strip-all"
wasm rust wasm32-unknown-unknown "$heap"
wasm rust-small wasm32-unknown-unknown "$heap" small
wasm rust-unchecked wasm32-unknown-unknown "$heap" release "--features unchecked"
wasm rust-small-unchecked wasm32-unknown-unknown "$heap" small "--features unchecked"
wasm rust-simd wasm32-unknown-unknown "$heap -C target-feature=+simd128"
shared="$heap -C link-arg=--shared-memory -C link-arg=--import-memory -C link-arg=--max-memory=1073741824 -C link-arg=--export=__stack_pointer"
wasm rust-threads wasm32-wasip1-threads "$shared -C link-self-contained=no -C link-arg=--no-entry"
cargo build -q --release --bin bench --features bench && cp "$CARGO_TARGET_DIR/release/bench" "$OUT/bench"
RUSTFLAGS="-C target-cpu=native" cargo build -q --release --bin bench --features bench && cp "$CARGO_TARGET_DIR/release/bench" "$OUT/bench-cpu"
cargo build -q --release --bin bench --features bench,unchecked && cp "$CARGO_TARGET_DIR/release/bench" "$OUT/bench-unchecked"
cd ../c
for level in O3 Oz; do
  # -mbulk-memory: without a C library, memset has to be an instruction.
  clang --target=wasm32 -"$level" -flto -mbulk-memory -nostdlib -fvisibility=hidden -Wl,--no-entry,--export-dynamic,--export=__heap_base,--strip-all,--lto-O3 \
    dead_code.c -o "$OUT/c-$level.wasm"
done
