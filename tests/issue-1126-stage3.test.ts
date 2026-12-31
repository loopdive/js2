// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #1126: comparisons as operands of integer and bit operators answer what Node answers, also past 2^31.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

/** Extract the WAT body of a single named function, parens-balanced. */

describe("#1126 Stage 3 — i32 fast path on bool/compare operands (no flag flip)", () => {
  // Both `(a < b)` and `(c < d)` produce i32 (bool) in the IR. Their
  // bitwise OR `(a < b) | (c < d)`
  // `lowerBinary` required matching `f64` operands. Stage 3 lets the IR
  // accept i32 operands and skips the JS-ToInt32 dance because the
  // operands already inhabit the [-2^31, 2^31) domain.
  it("|  on two compare results — equivalence", async () => {
    const source = `
      export function f(a: number, b: number, c: number, d: number): number {
        return ((a < b) ? 1 : 0) | ((c < d) ? 1 : 0);
      }
    `;
    for (const args of [
      [1, 2, 3, 4],
      [3, 2, 4, 1],
      [3, 2, 1, 4],
      [5, 5, 5, 5],
    ] as const) {
      const { js2, node } = await bothAnswers(source, "f", args);
      expect(js2).toEqual(node);
    }
  });

  // & on bools
  it("&  on two compare results — equivalence", async () => {
    const source = `
      export function f(a: number, b: number, c: number, d: number): number {
        return ((a < b) ? 1 : 0) & ((c < d) ? 1 : 0);
      }
    `;
    for (const args of [
      [1, 2, 3, 4],
      [3, 2, 4, 1],
      [3, 2, 1, 4],
    ] as const) {
      const { js2, node } = await bothAnswers(source, "f", args);
      expect(js2).toEqual(node);
    }
  });

  // ^ on bools — symmetric difference
  it("^  on two compare results — equivalence", async () => {
    const source = `
      export function f(a: number, b: number, c: number, d: number): number {
        return ((a < b) ? 1 : 0) ^ ((c < d) ? 1 : 0);
      }
    `;
    for (const args of [
      [1, 2, 3, 4],
      [3, 2, 4, 1],
      [3, 2, 1, 4],
    ] as const) {
      const { js2, node } = await bothAnswers(source, "f", args);
      expect(js2).toEqual(node);
    }
  });

  // <<, >>, >>> on i32-typed values
  // because of `requireF64`. Stage 3 admits them.
  it("<< on a compare result — equivalence", async () => {
    const source = `
      export function f(a: number, b: number, c: number): number {
        return ((a < b) ? 1 : 0) << c;
      }
    `;
    // shift count via c — JS spec is ToUint32(c) % 32. Stage 3 keeps that
    // because we still ToInt32 the f64 RHS.
    for (const args of [
      [1, 2, 3],
      [2, 1, 5],
      [3, 3, 8],
    ] as const) {
      const { js2, node } = await bothAnswers(source, "f", args);
      expect(js2).toEqual(node);
    }
  });
});

describe("#1126 Stage 3 — magnitude compares with i32 operands", () => {
  // Bool-coerced compares chain naturally: `((a < b) ? 1 : 0) < ((c < d) ? 1 : 0)`
  // is two i32 operands. Stage 3 routes this through `i32.lt_s`.
  it("< between two compare results — equivalence", async () => {
    const source = `
      export function f(a: number, b: number, c: number, d: number): boolean {
        return ((a < b) ? 1 : 0) < ((c < d) ? 1 : 0);
      }
    `;
    for (const args of [
      [1, 2, 3, 4],
      [3, 2, 4, 1],
      [3, 2, 1, 4],
    ] as const) {
      const { js2, node } = await bothAnswers(source, "f", args);
      expect(js2).toEqual(node);
    }
  });

  it(">= between two compare results — equivalence", async () => {
    const source = `
      export function f(a: number, b: number, c: number, d: number): boolean {
        return ((a < b) ? 1 : 0) >= ((c < d) ? 1 : 0);
      }
    `;
    for (const args of [
      [1, 2, 3, 4],
      [3, 2, 4, 1],
      [3, 2, 1, 4],
    ] as const) {
      const { js2, node } = await bothAnswers(source, "f", args);
      expect(js2).toEqual(node);
    }
  });
});

describe("#1126 Stage 3 — chained bitwise (i32 throughout)", () => {
  // Chains of bitwise ops should now stay in i32 in the IR. The lowerer's
  // i32 fast path means each `&`/`|`/`^` becomes a native `i32.and`/etc.
  // The result is converted back to f64 only at the OUTER boundary (return
  // value coerced to JS number).
  it("(a < b) | (c < d) | (e < f) — equivalence", async () => {
    const source = `
      export function f(a: number, b: number, c: number, d: number, e: number, g: number): number {
        return ((a < b) ? 1 : 0) | ((c < d) ? 1 : 0) | ((e < g) ? 1 : 0);
      }
    `;
    for (const args of [
      [1, 2, 3, 4, 5, 6],
      [3, 2, 4, 1, 1, 2],
      [3, 2, 1, 4, 7, 5],
      [5, 5, 5, 5, 5, 5],
    ] as const) {
      const { js2, node } = await bothAnswers(source, "f", args);
      expect(js2).toEqual(node);
    }
  });

  // & + | mixed — same i32 thread.
  it("(a < b) & (c < d) | (e < g) — equivalence", async () => {
    const source = `
      export function f(a: number, b: number, c: number, d: number, e: number, g: number): number {
        return (((a < b) ? 1 : 0) & ((c < d) ? 1 : 0)) | ((e < g) ? 1 : 0);
      }
    `;
    for (const args of [
      [1, 2, 3, 4, 5, 6],
      [3, 2, 4, 1, 1, 2],
      [3, 2, 1, 4, 7, 5],
    ] as const) {
      const { js2, node } = await bothAnswers(source, "f", args);
      expect(js2).toEqual(node);
    }
  });
});

describe("#1126 Stage 3 — sentinel: arithmetic on i32-domain stays widened (#1236)", () => {
  // Critical regression check: even with Stage 3, arithmetic on values
  // that the lattice would call `i32` must still produce f64 results
  // (not i32.add — that would trap-or-wrap on overflow). The sentinel
  // here is `(2^30) + (2^30) = 2^31` which is a safe-integer f64 but
  // an out-of-range signed i32. JS spec: result is the f64 number 2^31.
  // If Stage 3 mis-emitted `i32.add`, the result would wrap to -2^31.
  it("(2^30 | 0) + (2^30 | 0) = 2^31", async () => {
    const source = `
      export function f(): number {
        const a = 1073741824; // 2^30
        const b = 1073741824;
        return (a | 0) + (b | 0);
      }
    `;
    const { js2 } = await bothAnswers(source, "f", []);
    expect(js2).toBe(2147483648); // 2^31, NOT -2^31
  });

  // Same sentinel, multiplication: (2^15) * 2 fits in safe-integer f64.
  // (2^16) * (2^16) = 2^32 also fits. i32.mul would wrap to 0.
  it("(2^16) * (2^16) = 2^32", async () => {
    const source = `
      export function f(): number {
        const a = 65536; // 2^16
        const b = 65536;
        return a * b;
      }
    `;
    const { js2 } = await bothAnswers(source, "f", []);
    expect(js2).toBe(4294967296); // 2^32
  });
});
