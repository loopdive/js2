// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #2713: null comparisons, optional elements, delete, void and defaults answer what Node answers.

import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";

function expectAnswer({ js2, node }: { js2: unknown; node: unknown }, expected: unknown): void {
  expect(node).toStrictEqual(expected);
  expect(js2).toStrictEqual(expected);
}

describe("#2713: js2 answers what Node answers", () => {
  // ── B2: `string === null` / `!== null` must NOT fold to a constant ──────
  // The pre-fix IR folded a `string`-typed operand's null-compare to a
  // constant (`=== null` → false, `!== null` → true), because the operand
  // was assumed statically non-null. A host caller can pass `null` for a
  describe("B2 — string null-compare not folded", () => {
    const eqSrc = `export function test(s: string): number { return s === null ? 1 : 0; }`;
    const neqSrc = `export function test(s: string): number { return s !== null ? 1 : 0; }`;
    const looseEqSrc = `export function test(s: string): number { return s == null ? 1 : 0; }`;
    const looseNeqSrc = `export function test(s: string): number { return s != null ? 1 : 0; }`;

    it("s === null  with s = null  → 1 (was folded to 0 on the IR path)", async () => {
      expectAnswer(await bothAnswers(eqSrc, "test", [null]), 1);
    });
    it("s !== null  with s = null  → 0 (was folded to 1 on the IR path)", async () => {
      expectAnswer(await bothAnswers(neqSrc, "test", [null]), 0);
    });
    it("s == null   with s = null  → 1", async () => {
      expectAnswer(await bothAnswers(looseEqSrc, "test", [null]), 1);
    });
    it("s != null   with s = null  → 0", async () => {
      expectAnswer(await bothAnswers(looseNeqSrc, "test", [null]), 0);
    });
    it("non-null scalar null-compare still folds correctly (fix must not over-bail)", async () => {
      // `n !== null` where n is f64 is provably non-null — IR may still fold.
      expectAnswer(
        await bothAnswers(`export function test(n: number): number { return n !== null ? 1 : 0; }`, "test", [7]),
        1,
      );
    });
  });

  // ── B3: `a?.[i]` must honour the optional short-circuit ─────────────────
  // The element-access lowering ignored `questionDotToken`, emitting an
  // unconditional vec.get that traps on a null receiver instead of yielding
  describe("B3 — optional element access", () => {
    it("a?.[1] on a non-null in-wasm array → element", async () => {
      const src = `export function test(): number { const a = [10, 20, 30]; return a?.[1] ?? -1; }`;
      expectAnswer(await bothAnswers(src, "test", []), 20);
    });
    it("plain a[1] (no optional) still compiles + agrees", async () => {
      const src = `export function test(): number { const a = [10, 20, 30]; return a[1]; }`;
      expectAnswer(await bothAnswers(src, "test", []), 20);
    });
  });

  // ── B1: `delete obj.x` — configurable delete returns true (spec) ────────
  // Slice 11 (#1169n) intentionally IR-claims `delete obj.prop` for the
  // common case where the property is configurable: `delete` evaluates to
  describe("B1 — delete result parity", () => {
    it("delete obj.x (configurable) → true → 1", async () => {
      const src = `export function test(): number {
        const obj: { x?: number } = { x: 1 };
        const res: boolean = delete obj.x;
        return res ? 1 : 0;
      }`;
      expectAnswer(await bothAnswers(src, "test", []), 1);
    });
    it("delete f().x still calls f (side-effect ordering)", async () => {
      const src = `let calls = 0;
      function mk(): { x?: number } { calls = calls + 1; return { x: 1 }; }
      export function test(): number { delete mk().x; return calls; }`;
      expectAnswer(await bothAnswers(src, "test", []), 1);
    });
  });

  // ── B4: `void <expr>` parity ────────────────────────────────────────────
  // `void <expr>` evaluates the operand for side effects and yields
  // `undefined` (NaN in numeric carrier). Slice 11 claims void in statement
  // position; the parity twin guards the operand is still evaluated and the
  // numeric carrier agrees across backends.
  describe("B4 — void expression parity", () => {
    it("void in statement position keeps side effect; function returns normally", async () => {
      const src = `export function test(): number {
        let n = 0;
        void (n = n + 5);
        return n;
      }`;
      expectAnswer(await bothAnswers(src, "test", []), 5);
    });
    it("void operand with a call side effect is still evaluated", async () => {
      const src = `let hits = 0;
      function bump(): number { hits = hits + 1; return hits; }
      export function test(): number { void bump(); void bump(); return hits; }`;
      expectAnswer(await bothAnswers(src, "test", []), 2);
    });
  });

  // ── B5: rest / default / optional params parity ─────────────────────────
  // The selector rejects top-level functions with rest/default/optional
  describe("B5 — rest/default/optional param parity", () => {
    it("nested closure with a default param", async () => {
      const src = `export function outer(n: number): number {
        function inner(x = 5): number { return x + n; }
        return inner();
      }`;
      expectAnswer(await bothAnswers(src, "outer", [10]), 15);
    });
    it("default param applied via internal call (missing arg)", async () => {
      const src = `function helper(x = 5): number { return x + 1; }
      export function test(): number { return helper(); }`;
      expectAnswer(await bothAnswers(src, "test", []), 6);
    });
    it("default param NOT applied when arg supplied via internal call", async () => {
      const src = `function helper(x = 5): number { return x + 1; }
      export function test(): number { return helper(40); }`;
      expectAnswer(await bothAnswers(src, "test", []), 41);
    });
    it("optional param bound when supplied via internal call", async () => {
      const src = `function helper(x?: number): number { return x === undefined ? 7 : x; }
      export function test(): number { return helper(3); }`;
      expectAnswer(await bothAnswers(src, "test", []), 3);
    });
  });
});
