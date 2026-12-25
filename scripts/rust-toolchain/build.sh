#!/bin/bash
# build.sh <directory>: the driver, and Rust's standard library with the support crate and the MIR of everything, for
# `scripts/run-rust.mts`. Needs a Rust toolchain with the components `rustc-dev` and `rust-src`.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"
out=$(cd "$1" && pwd)
export RUSTC_BOOTSTRAP=1
cargo build --quiet --release --manifest-path "$here/driver/Cargo.toml" --target-dir "$out/build/driver" &
driver=$!
library=$out/sysroot/lib/rustlib/wasm32-wasip1/lib
mkdir -p "$library"
cd "$here/support"
RUSTFLAGS="-Zalways-encode-mir -Zmir-opt-level=3 -Cpanic=abort" cargo build --quiet --release --target wasm32-wasip1 \
  --target-dir "$out/build/support" -Zbuild-std=std,panic_abort -Zbuild-std-features= --message-format=json |
  grep -oE '/[^"]*\.rlib' | sort -u | while read -r file; do cp "$file" "$library/"; done
wait "$driver"
# Last, because its presence says that all is there.
cp "$out/build/driver/release/js2-rust-mir" "$out/"
