#!/bin/bash
# as.sh IN.wat OUT.wasm, from the checkout
node node_modules/binaryen/bin/wasm-as --all-features --disable-compact-imports --disable-custom-descriptors -g $1 -o $2 2>&1 | head -4 | cut -c1-300
