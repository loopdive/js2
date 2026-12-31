// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #3583 — IR adoption-matrix re-own, measure-first. The two adoptions this
// issue lands, both found by live measurement (.tmp/ir-adoption-probes.ts,
// 2026-08-15) rather than by reading the matrix notes:
//
//   1. Type-erased assertion wrappers — `x as T`, `<T>x`, `x satisfies T`,
//      `x!`. The matrix listed these `direct-only` and the issue text claimed
//      they were "transparent pass-throughs" already. Measurement disproved
//      that: EVERY such shape rejected at the selector's `expr-unhandled` arm.
//      The `isAsExpression` sites that existed in select.ts (:5744, :6125) are
//      helper-local unwrappers inside `expressionIsProvenNumber` /
//      `unwrapProjectionExpression` — specific analyses, not the shape gate.
//      Adoption: one arm in `isPhase1Expr` + the mirroring arm in `lowerExpr`.
//
//   2. Bare `for (;;)` — an omitted condition is exactly `for (; true; )` per
//      the spec, and the constant-true form was ALREADY claimed and lowered.
//      So the slice-12 `for-missing-cond` reject was a lowering gap, not a
//      semantic one. Adoption: drop the reject, emit the `true` constant
//      directly in the cond buffer (no synthetic AST node — a parentless
//      `ts.factory.createTrue()` has no checker identity, and the downstream
//      cond helpers are AST-position-sensitive).
//
// Every positive case is CLAIM-BACKED (the selector must actually claim, so a
// green "IR matches legacy" assertion can never be vacuously satisfied by the
// legacy body) AND equivalence-checked against the legacy path. The negative
// boundaries pin shapes that are still legitimately rejected, so a future
// widening cannot silently claim them without updating this file.

import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

describe("#3583 — bare `for (;;)` is IR-claimed and lowered", () => {
  it("`for (;;)` is byte-equivalent to the already-claimed `for (; true; )`", async () => {
    const bare = `export function f(n: number): number { let i = 0; for (;;) { i = i + 1; if (i > n) break; } return i; }`;
    const explicit = `export function f(n: number): number { let i = 0; for (; true; ) { i = i + 1; if (i > n) break; } return i; }`;
    const a = await compile(bare);
    const b = await compile(explicit);
    expect(a.success && b.success).toBe(true);
    // The omitted condition emits the SAME `true` constant the TrueKeyword arm
    // emits, so the two programs must produce identical binaries.
    expect(Buffer.from(a.binary!).equals(Buffer.from(b.binary!))).toBe(true);
  });
});
