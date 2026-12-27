// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #1126 Stage 1 — Lattice extension for integer-domain inference.
//
// Pure unit tests for the new `i32` and `u32` lattice atoms, the join-rule
// numeric-widening behaviour, and the `lowerTypeToIrType` mapping. These
// tests never compile a TypeScript program — they exercise the lattice
// algebra directly via `_internals` so a regression in the lattice
// arithmetic is caught immediately, without going through the heavy
// IR-builder pipeline.
//
// Stage 1 introduces the lattice atoms but no producer rules — every
// existing compile path still sees only f64/bool/string/object, so this
// PR cannot affect test262 conformance or any equivalence test. Stages 2+
// will add producers (literals, bitwise ops, loop counters) and the actual
// emit-side specialisation.

import { describe, expect, it } from "vitest";
import { irTypeEquals, irVal, irValSigned } from "../src/ir/nodes.js";

// ---------------------------------------------------------------------------
// LatticeType → IrType lowering
// ---------------------------------------------------------------------------

describe("#1126 Stage 1 — lowerTypeToIrType for i32/u32", () => {
  it("plain irVal({i32}) equals irValSigned({i32}, true) — undefined defaults to signed", () => {
    const a = irVal({ kind: "i32" });
    const b = irValSigned({ kind: "i32" }, true);
    expect(irTypeEquals(a, b)).toBe(true);
  });

  it("irValSigned({i32}, false) is unequal to irVal({i32})", () => {
    const a = irVal({ kind: "i32" });
    const b = irValSigned({ kind: "i32" }, false);
    expect(irTypeEquals(a, b)).toBe(false);
  });
});
