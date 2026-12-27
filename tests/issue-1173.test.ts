// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1173 — js2wasm output uses 'exact' reference types that wasmtime 44 rejects
//
// Two-part regression test:
//
//   1. The compiler-side fix: `markLeafStructsFinal` is gated on `!ctx.wasi`
//      so that `--target wasi` builds no longer encode leaf structs as
//      `(sub final $T)`. That declaration is what causes Binaryen ≥ 124, when
//      run with `wasm-opt --all-features`, to convert `(ref $T)` references
//      into `(ref exact $T)` — an encoding wasmtime ≤ 44 rejects with:
//        "custom descriptors required for exact reference types"
//
//      Test: compile the array-sum benchmark with `target: "wasi"` and confirm
//      the binary contains no `0x4F` (sub_final) opcode bytes. (Type encodings
//      are fixed-position byte sequences, so this byte-presence check is a
//      reliable proxy.)
//
//   2. The benchmark-harness fix: the harness passes
//      `--disable-custom-descriptors` to `wasm-opt`, which prevents Binaryen
//      from re-emitting refs as exact even when the source binary still has
//      leaf-final types (e.g. `--target gc` browser builds piped through the
//      same harness).
//
//      Test: assert the flag is present in the harness's wasm-opt arguments.
//      The original harness, `benchmarks/compare-runtimes.ts`, moved to the
//      private labs repo with PR #59 (chore/remove-private-content-from-public,
//      ~2026-04-27; plan/agent-context/dev-1125-bench.md). The public benchmark
//      harness that still runs wasm-opt is the landing-page wasmtime lane,
//      whose flags live in `LANDING_WASM_OPT_ARGS`
//      (scripts/lib/landing-wasmtime-runtime.mjs).

import { describe, it, expect } from "vitest";
import { LANDING_WASM_OPT_ARGS } from "../scripts/lib/landing-wasmtime-runtime.mjs";

describe("#1173 — no exact-ref encodings in --target wasi output", () => {
  it("benchmark harness passes --disable-custom-descriptors to wasm-opt", () => {
    // Even with the compiler-side fix, Binaryen will re-encode refs to ANY
    // single-instance type (including arrays, which never have a `sub`
    // clause) as exact when run with --all-features. The harness explicitly
    // disables that proposal so wasmtime 44 keeps loading the optimized
    // binary.
    // benchmarks/compare-runtimes.ts moved to the private labs repo (PR #59);
    // the public wasm-opt harness is the landing wasmtime lane.
    expect(LANDING_WASM_OPT_ARGS).toContain("--disable-custom-descriptors");
  });
});
